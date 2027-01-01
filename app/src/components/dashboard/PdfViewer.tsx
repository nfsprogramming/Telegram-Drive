import { useEffect, useState, useRef } from 'react';
import { X, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Maximize } from 'lucide-react';
import { invoke } from '../../api';
// Use the legacy build — the modern build uses Map.getOrInsertComputed()
// which isn't available in Tauri's WebKit WebView
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { TelegramFile } from '../../types';

// Use Vite's ?url suffix to get a properly bundled asset URL for the worker
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

interface StreamInfo {
    token: string;
    base_url: string;
}

interface PdfViewerProps {
    file: TelegramFile;
    onClose: () => void;
    onNext?: () => void;
    onPrev?: () => void;
    currentIndex?: number;
    totalItems?: number;
    activeFolderId: number | null;
}

export function PdfViewer({ file, onClose, onNext, onPrev, currentIndex, totalItems, activeFolderId }: PdfViewerProps) {
    const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
    const [pdf, setPdf] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
    const [numPages, setNumPages] = useState<number>(0);
    const [scale, setScale] = useState<number>(() => (typeof window !== 'undefined' && window.innerWidth < 768 ? 0.75 : 1.15));
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    // Fetch stream info once
    useEffect(() => {
        invoke<StreamInfo>('cmd_get_stream_info').then(setStreamInfo).catch((err) => {
            console.error("Failed to get stream info:", err);
            setError("Failed to initialize stream");
        });
    }, []);

    // Load PDF document when stream URL is ready or file changes
    useEffect(() => {
        if (!streamInfo) return;

        let cancelled = false;
        setLoading(true);
        setError(null);
        setPdf(null);
        setNumPages(0);

        const folderIdParam = activeFolderId !== null ? activeFolderId.toString() : 'home';
        const streamUrl = `${streamInfo.base_url}/stream/${folderIdParam}/${file.id}?token=${streamInfo.token}`;

        const loadingTask = pdfjsLib.getDocument({
            url: streamUrl,
            cMapUrl: '/pdfjs/cmaps/',
            cMapPacked: true,
            standardFontDataUrl: '/pdfjs/standard_fonts/',
            useSystemFonts: true,
        });

        loadingTask.promise.then(
            (pdfDoc) => {
                if (cancelled) return;
                setPdf(pdfDoc);
                setNumPages(pdfDoc.numPages);
                setLoading(false);
            },
            (err) => {
                if (cancelled) return;
                console.error("Error loading PDF:", err);
                setError("Failed to load PDF document.");
                setLoading(false);
            }
        );

        return () => {
            cancelled = true;
            loadingTask.destroy();
        };
    }, [streamInfo, activeFolderId, file.id]);

    // Keyboard shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement;
            if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) {
                return;
            }

            const key = e.key.toLowerCase();

            if (e.key === 'ArrowRight' || key === 'l') {
                e.preventDefault();
                onNext?.();
                return;
            }

            if (e.key === 'ArrowLeft' || key === 'j') {
                e.preventDefault();
                onPrev?.();
                return;
            }

            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
                return;
            }

            if (e.key === '=' || key === '+') {
                e.preventDefault();
                setScale(s => Math.min(s + 0.2, 3));
            }

            if (e.key === '-') {
                e.preventDefault();
                setScale(s => Math.max(s - 0.2, 0.5));
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose, onNext, onPrev]);

    const handleZoomIn = (e: React.MouseEvent) => {
        e.stopPropagation();
        setScale(s => Math.min(+(s + 0.2).toFixed(2), 3));
    };

    const handleZoomOut = (e: React.MouseEvent) => {
        e.stopPropagation();
        setScale(s => Math.max(+(s - 0.2).toFixed(2), 0.5));
    };

    const handleFitWidth = (e: React.MouseEvent) => {
        e.stopPropagation();
        setScale(window.innerWidth < 768 ? 0.75 : 1.15);
    };

    return (
        <div
            className="fixed inset-0 z-[200] bg-telegram-bg/95 flex flex-col backdrop-blur-md animate-fade-overlay text-telegram-text"
            onClick={onClose}
        >
            {/* Header / Controls — clean flex row so buttons never overlap */}
            <div
                className="shrink-0 flex items-center justify-between gap-2 sm:gap-4 px-3 sm:px-6 pt-8 md:pt-4 pb-2 z-10"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="float !rounded-full px-4 py-2 min-w-0">
                    <h3 className="text-xs sm:text-sm font-semibold text-telegram-text truncate max-w-[40vw] sm:max-w-sm">
                        {file.name}
                    </h3>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    <div className="float !rounded-full flex items-center gap-1 p-1">
                        <button onClick={handleZoomOut} className="p-1.5 sm:p-2 text-telegram-text hover:bg-telegram-hover rounded-full transition-colors" title="Zoom Out (-)">
                            <ZoomOut className="w-4 h-4" />
                        </button>
                        <span className="text-xs text-telegram-text font-semibold min-w-[2.75rem] text-center tabular-nums">
                            {Math.round(scale * 100)}%
                        </span>
                        <button onClick={handleZoomIn} className="p-1.5 sm:p-2 text-telegram-text hover:bg-telegram-hover rounded-full transition-colors" title="Zoom In (+)">
                            <ZoomIn className="w-4 h-4" />
                        </button>
                        <div className="w-px h-4 bg-telegram-border mx-0.5"></div>
                        <button onClick={handleFitWidth} className="p-1.5 sm:p-2 text-telegram-text hover:bg-telegram-hover rounded-full transition-colors" title="Fit Width">
                            <Maximize className="w-4 h-4" />
                        </button>
                    </div>

                    <button
                        onClick={onClose}
                        aria-label="Close viewer"
                        className="float !rounded-full p-2.5 sm:p-3 text-telegram-text hover:bg-telegram-hover transition-colors"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>
            </div>

            {/* Navigation Buttons */}
            {totalItems && totalItems > 1 && (
                <>
                    <button
                        onClick={(e) => { e.stopPropagation(); onPrev?.(); }}
                        className="fixed left-3 sm:left-4 top-1/2 -translate-y-1/2 p-2.5 sm:p-3 float !rounded-full text-telegram-text hover:bg-telegram-hover transition-all z-10"
                        title="Previous file (ArrowLeft / J)"
                        aria-label="Previous file"
                    >
                        <ChevronLeft className="w-5 h-5 sm:w-6 sm:h-6" />
                    </button>

                    <button
                        onClick={(e) => { e.stopPropagation(); onNext?.(); }}
                        className="fixed right-3 sm:right-4 top-1/2 -translate-y-1/2 p-2.5 sm:p-3 float !rounded-full text-telegram-text hover:bg-telegram-hover transition-all z-10"
                        title="Next file (ArrowRight / L)"
                        aria-label="Next file"
                    >
                        <ChevronRight className="w-5 h-5 sm:w-6 sm:h-6" />
                    </button>
                </>
            )}

            {/* Scrollable Document Container */}
            <div
                ref={containerRef}
                className="flex-1 w-full overflow-auto custom-scrollbar flex flex-col items-center px-3 sm:px-6 pt-2 pb-20 relative"
                onClick={(e) => e.stopPropagation()}
            >
                {loading && (
                    <div className="flex flex-col items-center justify-center flex-1 text-telegram-text absolute inset-0">
                        <div className="w-10 h-10 border-4 border-telegram-primary border-t-transparent rounded-full animate-spin mb-4"></div>
                        <p className="font-medium">Loading document...</p>
                        <p className="text-xs text-telegram-subtext mt-1">Downloading from Telegram...</p>
                    </div>
                )}

                {error && (
                    <div className="flex flex-col items-center justify-center float p-6 rounded-2xl border-red-500/40 mt-20 max-w-sm text-center">
                        <p className="font-bold text-telegram-danger mb-2">Error</p>
                        <p className="text-sm text-telegram-subtext">{error}</p>
                    </div>
                )}

                {pdf && numPages > 0 && (
                    <div className="flex flex-col gap-4 w-full items-center">
                        {Array.from({ length: numPages }, (_, index) => (
                            <PdfPage
                                key={`${file.id}_page_${index + 1}`}
                                pageNumber={index + 1}
                                pdf={pdf}
                                scale={scale}
                            />
                        ))}
                    </div>
                )}
            </div>

            {/* Footer Navigation Info */}
            {!loading && numPages > 0 && (
                <div className="fixed bottom-4 left-1/2 -translate-x-1/2 text-telegram-text text-xs sm:text-sm font-medium float !rounded-full px-4 py-1.5 pointer-events-none">
                    {typeof currentIndex === 'number' && typeof totalItems === 'number' && totalItems > 0 && (
                        <span className="mr-3 border-r border-telegram-border pr-3">File {currentIndex + 1} of {totalItems}</span>
                    )}
                    <span>{numPages} {numPages === 1 ? 'page' : 'pages'}</span>
                </div>
            )}
        </div>
    );
}

// Individual Page Component — lazy-loaded via IntersectionObserver
function PdfPage({ pageNumber, pdf, scale }: { pageNumber: number; pdf: pdfjsLib.PDFDocumentProxy; scale: number }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const renderTaskRef = useRef<ReturnType<pdfjsLib.PDFPageProxy['render']> | null>(null);
    const [isVisible, setIsVisible] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const [page, setPage] = useState<pdfjsLib.PDFPageProxy | null>(null);

    // Intersection Observer — load page data when within 1000px of viewport
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0].isIntersecting) {
                    setIsVisible(true);
                }
            },
            { rootMargin: '1000px 0px' }
        );

        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // Fetch the PDF page object when visible
    useEffect(() => {
        if (!isVisible || !pdf) return;

        let cancelled = false;
        pdf.getPage(pageNumber).then(loadedPage => {
            if (!cancelled) {
                setPage(loadedPage);
            }
        }).catch(err => console.error(`Error loading page ${pageNumber}:`, err));

        return () => {
            cancelled = true;
        };
    }, [isVisible, pdf, pageNumber]);

    // Render the page to canvas at full devicePixelRatio with solid white backing
    useEffect(() => {
        if (!page || !canvasRef.current || !isVisible) return;

        const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');

        if (!context) return;

        if (renderTaskRef.current) {
            renderTaskRef.current.cancel();
            renderTaskRef.current = null;
        }

        // Physical pixel buffer for crisp text, CSS size keeps logical layout exact
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        context.setTransform(1, 0, 0, 1, 0, 0);
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({
            canvasContext: context,
            viewport,
            canvas,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
            background: '#ffffff',
        });
        renderTaskRef.current = renderTask;

        renderTask.promise.catch((err) => {
            if (err?.name !== 'RenderingCancelledException') {
                console.error(`Render error on page ${pageNumber}:`, err);
            }
        });

        return () => {
            renderTask.cancel();
            renderTaskRef.current = null;
        };
    }, [page, scale, isVisible, pageNumber]);

    const estimatedHeight = 1056 * scale;
    const estimatedWidth = 816 * scale;

    return (
        <div
            ref={containerRef}
            className="relative flex flex-col items-center my-1 shadow-[0_10px_30px_rgba(27,39,74,0.18)] border border-telegram-border rounded-lg overflow-hidden bg-white"
            style={{
                minHeight: !page ? `${estimatedHeight}px` : undefined,
                minWidth: !page ? `${estimatedWidth}px` : undefined,
            }}
        >
            <canvas ref={canvasRef} className="block max-w-full h-auto bg-white" />

            {!page && isVisible && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none text-telegram-subtext">
                    <div className="w-8 h-8 border-2 border-telegram-border border-t-telegram-primary rounded-full animate-spin"></div>
                </div>
            )}
        </div>
    );
}
