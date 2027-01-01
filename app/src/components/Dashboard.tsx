import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { AnimatePresence } from 'framer-motion';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke, friendlyError, isSessionRevoked } from '../api';
import { removeAccount } from '../services/accounts';
import { onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { toast } from 'sonner';

import { TelegramFile, BandwidthStats } from '../types';
import { isMediaFile, isPdfFile } from '../utils';
import { useConfirm } from '../context/ConfirmContext';

// Components
import { Sidebar } from './dashboard/Sidebar';
import { TopBar } from './dashboard/TopBar';
import { Hero } from './dashboard/Hero';
import { SelectionBar } from './dashboard/SelectionBar';
import { Category, CATEGORIES, inCategory } from '../fileTypes';
import { FileExplorer } from './dashboard/FileExplorer';
import { UploadQueue } from './dashboard/UploadQueue';
import { DownloadQueue } from './dashboard/DownloadQueue';
import { MoveToFolderModal } from './dashboard/MoveToFolderModal';
import { PreviewModal, clearPreviewCache } from './dashboard/PreviewModal';
import { MediaPlayer } from './dashboard/MediaPlayer';
import { ExternalDropBlocker } from './dashboard/ExternalDropBlocker';
import { PdfViewer } from './dashboard/PdfViewer';

// Hooks
import { useTelegramConnection, isVaultFolder } from '../hooks/useTelegramConnection';
import { useFileOperations } from '../hooks/useFileOperations';
import { useFileUpload } from '../hooks/useFileUpload';
import { useFileDownload } from '../hooks/useFileDownload';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useHardwareBack } from '../hooks/useHardwareBack';
import { useAutoLock } from '../hooks/useAutoLock';

export function Dashboard({ onLogout, onAddAccount }: { onLogout: () => void, onAddAccount: () => void }) {
    const queryClient = useQueryClient();

    const {
        store, accounts, activeAccountId, handleSwitchAccount, folders, activeFolderId, setActiveFolderId, isSyncing, isConnected, isSessionReady,
        unlockedVaults, handleUnlockVault, handleLockVault,
        handleLogout, handleSyncFolders, handleCreateFolder, handleFolderDelete
    } = useTelegramConnection(onLogout);

    useAutoLock(unlockedVaults, handleLockVault);

    const { confirm } = useConfirm();
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);

    const handleRemoveAccount = async (accountId: string) => {
        // Signing out has its own confirmation.
        if (accountId !== activeAccountId && !await confirm({ title: "Remove Account", message: "Remove this account from the app?", confirmText: "Remove", variant: 'danger' })) return;

        try {
            if (accountId === activeAccountId) {
                await handleLogout();
            } else if (store) {
                const account = accounts.find(a => a.id === accountId);
                await removeAccount(store, accountId);
                if (account) await invoke('cmd_discard_session', { sessionName: account.session_name });
                window.location.reload();
            }
        } catch {
            toast.error("Error removing account");
        }
    };

    const [previewFile, setPreviewFile] = useState<TelegramFile | null>(null);
    const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
    const [selectedIds, setSelectedIds] = useState<number[]>([]);
    const [showMoveModal, setShowMoveModal] = useState(false);
    const [searchTerm, setSearchTerm] = useState("");
    const [searchResults, setSearchResults] = useState<TelegramFile[]>([]);
    const [isSearching, setIsSearching] = useState(false);
    const [searchNonce, setSearchNonce] = useState(0);
    const [category, setCategory] = useState<Category>('all');
    const [vaultPrompt, setVaultPrompt] = useState<number | null>(null);
    const [newFolderRequest, setNewFolderRequest] = useState(0);
    const internalDragRef = useRef<number | null>(null);
    const [pendingDeepLinkFileId, setPendingDeepLinkFileId] = useState<number | null>(null);

    const setInternalDragFileId = (id: number | null) => {
        internalDragRef.current = id;
    };
    const [playingFile, setPlayingFile] = useState<TelegramFile | null>(null);
    const [pdfFile, setPdfFile] = useState<TelegramFile | null>(null);
    const [previewContextFiles, setPreviewContextFiles] = useState<TelegramFile[]>([]);
    const [previewContextIndex, setPreviewContextIndex] = useState(-1);

    // Hardware back button handlers (stack-based, order matters: lowest to highest priority)
    useHardwareBack(activeFolderId !== null, useCallback(() => {
        // Find parent folder and navigate up if possible. 
        // For now, just go to root since we don't have breadcrumbs state natively accessible here without a tree lookup.
        // Or better, just let it be null.
        setActiveFolderId(null);
    }, [setActiveFolderId]));

    useHardwareBack(selectedIds.length > 0, useCallback(() => {
        setSelectedIds([]);
    }, []));

    useHardwareBack(showMoveModal, useCallback(() => {
        setShowMoveModal(false);
    }, []));

    // Deep Link Handling
    useEffect(() => {
        const unlisten = onOpenUrl((urls) => {
            if (!urls || urls.length === 0) return;
            const urlStr = urls[0];
            try {
                const url = new URL(urlStr);
                if (url.protocol !== 'tgdrive:') return;
                
                const type = url.hostname; // 'file' or 'folder'
                const idStr = url.searchParams.get('id');
                const folderStr = url.searchParams.get('folder');
                
                if (!idStr) return;
                const targetId = parseInt(idStr, 10);
                if (!Number.isSafeInteger(targetId) || targetId <= 0) return;
                
                if (type === 'folder') {
                    setActiveFolderId(targetId);
                } else if (type === 'file') {
                    let folderId: number | null = null;
                    if (folderStr && folderStr !== 'null') {
                        const parsedFolder = parseInt(folderStr, 10);
                        if (!Number.isSafeInteger(parsedFolder) || parsedFolder <= 0) return;
                        folderId = parsedFolder;
                    }
                    setActiveFolderId(folderId);
                    setPendingDeepLinkFileId(targetId);
                }
            } catch (e) {
                console.error("Failed to parse deep link", e);
            }
        });

        return () => {
            unlisten.then(fn => fn()).catch(console.error);
        };
    }, [setActiveFolderId]);

    useHardwareBack(!!previewFile || !!playingFile || !!pdfFile, useCallback(() => {
        setPreviewFile(null);
        setPlayingFile(null);
        setPdfFile(null);
    }, []));

    useEffect(() => {
        if (store) {
            store.get<'grid' | 'list'>('viewMode').then((saved) => {
                if (saved) setViewMode(saved);
            });
        }
    }, [store]);

    useEffect(() => {
        if (store) {
            store.set('viewMode', viewMode).then(() => store.save());
        }
    }, [store, viewMode]);


    const { data: allFiles = [], isLoading, error, refetch } = useQuery({
        queryKey: ['files', activeAccountId, activeFolderId],
        queryFn: () => invoke<TelegramFile[]>('cmd_get_files', { folderId: activeFolderId }),
        enabled: isSessionReady && activeAccountId !== null,
        // Listing reads the whole chat, so refresh sparingly to avoid flood limits.
        refetchInterval: 120000,
        staleTime: 30000,
        retry: (count, err) => count < 2 && !isSessionRevoked(err) && !/FLOOD_WAIT|locked|not found/.test(String(err)),
    });

    const isGlobalSearch = searchTerm.trim().length > 2;
    const matchingFiles = useMemo(() => isGlobalSearch
        ? searchResults
        : allFiles.filter(f => f.name.toLowerCase().includes(searchTerm.toLowerCase())),
    [isGlobalSearch, searchResults, allFiles, searchTerm]);
    const displayedFiles = useMemo(() => category === 'all'
        ? matchingFiles
        : matchingFiles.filter(f => f.type !== 'folder' && inCategory(f.name, category)),
    [matchingFiles, category]);
    // Never act on files the filter has hidden.
    useEffect(() => setSelectedIds([]), [category]);

    const closeSidebar = useCallback(() => {
        setIsSidebarOpen(false);
        setVaultPrompt(null);
        setNewFolderRequest(0);
    }, []);
    useHardwareBack(isSidebarOpen, closeSidebar);
    // While the drawer covers the files, no selection or shortcut may act on them.
    useEffect(() => {
        if (!isSidebarOpen) return;
        setSelectedIds([]);
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeSidebar(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isSidebarOpen, closeSidebar]);

    const { data: bandwidth } = useQuery({
        queryKey: ['bandwidth'],
        queryFn: () => invoke<BandwidthStats>('cmd_get_bandwidth'),
        refetchInterval: 5000,
        enabled: !!store
    });

    const { data: profilePhotoUrl = null } = useQuery({
        queryKey: ['profilePhoto', activeAccountId],
        queryFn: () => invoke<string>('cmd_get_profile_photo').then(u => u || null).catch(() => null),
        enabled: isSessionReady && activeAccountId !== null,
        staleTime: 1000 * 60 * 30,
        retry: false,
    });

    // Handle opening the pending deep link file once it loads
    useEffect(() => {
        if (pendingDeepLinkFileId && allFiles.length > 0) {
            const file = allFiles.find((f: TelegramFile) => f.id === pendingDeepLinkFileId);
            if (file) {
                // handlePreview is hoisted by JS or we can just set the state directly
                if (isMediaFile(file.name)) {
                    setPlayingFile(file);
                } else if (isPdfFile(file.name)) {
                    setPdfFile(file);
                } else {
                    setPreviewFile(file);
                }
                setPreviewContextFiles(allFiles);
                setPreviewContextIndex(allFiles.indexOf(file));
                setSelectedIds([file.id]);
                setPendingDeepLinkFileId(null);
                toast.success("Opened shared file");
            }
        }
    }, [pendingDeepLinkFileId, allFiles]);


    const { handleDelete, handleBulkDelete, moveFiles, handleGlobalSearch } = useFileOperations(
        activeAccountId, selectedIds, setSelectedIds, displayedFiles,
        useCallback(() => setSearchNonce(n => n + 1), []),
    );
    const selectedFiles = () => displayedFiles.filter(f => selectedIds.includes(f.id));

    const { uploadQueue, handleManualUpload, clearFinished: clearUploads, cancelAll: cancelUploads, cancelItem: cancelUploadItem, retryItem: retryUploadItem } =
        useFileUpload(activeFolderId, store, activeAccountId, isSessionReady, allFiles, folders.filter(isVaultFolder).map(f => f.id));
    const { downloadQueue, queueDownload, queueMany, clearFinished: clearDownloads, cancelAll: cancelDownloads, cancelItem: cancelDownloadItem, retryItem: retryDownloadItem } =
        useFileDownload(store, activeAccountId, isSessionReady);


    const handlePreview = useCallback((file: TelegramFile, orderedFiles?: TelegramFile[]) => {
        const contextFiles = (orderedFiles || displayedFiles).filter((f) => f.type !== 'folder');
        const contextIndex = contextFiles.findIndex((f) => f.id === file.id);

        setPreviewContextFiles(contextFiles);
        setPreviewContextIndex(contextIndex);

        const isMedia = isMediaFile(file.name);
        const isPdf = isPdfFile(file.name);

        if (isMedia) {
            setPlayingFile(file);
            setPreviewFile(null);
            setPdfFile(null);
        } else if (isPdf) {
            setPdfFile(file);
            setPreviewFile(null);
            setPlayingFile(null);
        } else {
            // ALWAYS show preview file. The PreviewModal handles unsupported files gracefully
            setPreviewFile(file);
            setPlayingFile(null);
            setPdfFile(null);
        }
    }, [displayedFiles]);

    const handleSelectAll = useCallback(() => {
        setSelectedIds(displayedFiles.map(f => f.id));
    }, [displayedFiles]);

    const handleKeyboardDelete = useCallback(() => {
        if (selectedIds.length > 0) {
            handleBulkDelete();
        }
    }, [selectedIds, handleBulkDelete]);

    const handleEscape = useCallback(() => {
        setSelectedIds([]);
        setSearchTerm("");
        setPreviewFile(null);
        setPlayingFile(null);
        setPdfFile(null);
        closeSidebar();
    }, [closeSidebar]);

    const handleFocusSearch = useCallback(() => {
        const searchInput = document.querySelector('input[placeholder="Search files..."]') as HTMLInputElement;
        if (searchInput) {
            searchInput.focus();
            searchInput.select();
        }
    }, []);

    const handleEnter = useCallback(() => {
        if (selectedIds.length === 1) {
            const selected = displayedFiles.find(f => f.id === selectedIds[0]);
            if (selected) {
                if (selected.type === 'folder') {
                    setActiveFolderId(selected.id);
                } else {
                    handlePreview(selected, displayedFiles);
                }
            }
        }
    }, [selectedIds, displayedFiles, setActiveFolderId, handlePreview]);

    useKeyboardShortcuts({
        onSelectAll: handleSelectAll,
        onDelete: handleKeyboardDelete,
        onEscape: handleEscape,
        onSearch: handleFocusSearch,
        onEnter: handleEnter,
        enabled: !previewFile && !playingFile && !pdfFile && !showMoveModal && !isSidebarOpen // Disable when modals are open
    });


    // Message ids repeat between accounts.
    useEffect(() => clearPreviewCache(), [activeAccountId]);

    useEffect(() => {
        setSelectedIds([]);
        setShowMoveModal(false);
        setSearchTerm("");
        setSearchResults([]);
        setCategory('all');
        setPreviewFile(null);
        setPlayingFile(null);
        setPdfFile(null);
        setPreviewContextFiles([]);
        setPreviewContextIndex(-1);
    }, [activeFolderId]);


    const folderIdsKey = folders.map(f => f.id).join(',');
    useEffect(() => {
        if (!isGlobalSearch) {
            setSearchResults([]);
            setIsSearching(false);
            return;
        }
        let stale = false;
        setIsSearching(true);
        const timer = setTimeout(async () => {
            const results = await handleGlobalSearch(searchTerm.trim(), folderIdsKey ? folderIdsKey.split(',').map(Number) : []);
            // A slower answer to an older query must not replace a newer one.
            if (stale) return;
            setSearchResults(results);
            setIsSearching(false);
        }, 500);
        return () => { stale = true; clearTimeout(timer); };
    }, [searchTerm, isGlobalSearch, folderIdsKey, searchNonce, handleGlobalSearch]);


    const handleFileClick = (e: React.MouseEvent, id: number) => {
        e.stopPropagation();
        const file = displayedFiles.find(f => f.id === id);
        if (!file) return;

        if (e.metaKey || e.ctrlKey || selectedIds.length > 0) {
            setSelectedIds(ids => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]);
            return;
        }

        if (file.type === 'folder') {
            setActiveFolderId(file.id);
            setSearchTerm('');
        } else {
            handlePreview(file);
        }
    }

    const handleToggleSelection = useCallback((id: number) => {
        setSelectedIds(ids => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]);
    }, []);

    const navigatePreview = useCallback((step: 1 | -1) => {
        if (previewContextFiles.length === 0) return;
        if (previewContextIndex === -1) return;
        const nextIndex = (previewContextIndex + step + previewContextFiles.length) % previewContextFiles.length;
        handlePreview(previewContextFiles[nextIndex], previewContextFiles);
    }, [previewContextFiles, previewContextIndex]);

    const handleNextPreview = useCallback(() => navigatePreview(1), [navigatePreview]);
    const handlePrevPreview = useCallback(() => navigatePreview(-1), [navigatePreview]);

    const handleRename = async (file: TelegramFile, newName: string) => {
        try {
            await invoke('cmd_rename_file', { messageId: file.id, folderId: file.folder_id, newName });
            queryClient.invalidateQueries({ queryKey: ['files'] });
            setSearchNonce(n => n + 1);
            toast.success("File renamed");
        } catch (e) {
            toast.error("Failed to rename file: " + friendlyError(e));
        }
    };

    const handleDeduplicate = async () => {
        if (!await confirm({ title: "Clean Duplicates", message: "Permanently delete documents in this folder that have the same name, size and type? The newest copy of each is kept.", confirmText: "Clean Now", variant: 'danger' })) return;

        const toastId = toast.loading("Scanning for duplicates...");
        try {
            const deletedCount = await invoke<number>('cmd_deduplicate_folder', { folderId: activeFolderId });
            if (deletedCount > 0) {
                toast.success(`Removed ${deletedCount} duplicate file(s)`);
                queryClient.invalidateQueries({ queryKey: ['files'] });
            } else {
                toast.info("No duplicates found in this folder");
            }
        } catch (e) {
            toast.error("Failed to clean duplicates: " + friendlyError(e));
        } finally {
            toast.dismiss(toastId);
        }
    };

    const previewNeighborFiles = useCallback(() => {
        if (previewContextFiles.length === 0) {
            return { nextFile: null as TelegramFile | null, prevFile: null as TelegramFile | null };
        }

        const currentFileId = previewFile?.id ?? playingFile?.id ?? pdfFile?.id;
        if (!currentFileId) {
            return { nextFile: null as TelegramFile | null, prevFile: null as TelegramFile | null };
        }

        const currentIdx = previewContextFiles.findIndex((f) => f.id === currentFileId);
        if (currentIdx === -1) {
            return { nextFile: null as TelegramFile | null, prevFile: null as TelegramFile | null };
        }

        const nextIdx = (currentIdx + 1) % previewContextFiles.length;
        const prevIdx = (currentIdx - 1 + previewContextFiles.length) % previewContextFiles.length;

        return {
            nextFile: previewContextFiles[nextIdx] || null,
            prevFile: previewContextFiles[prevIdx] || null,
        };
    }, [previewContextFiles, previewFile, playingFile, pdfFile]);

    const handleDropOnFolder = async (e: React.DragEvent, targetFolderId: number | null) => {
        e.preventDefault();
        e.stopPropagation();

        const dataTransferFileId = e.dataTransfer.getData("application/x-telegram-file-id");

        const fileId = internalDragRef.current || (dataTransferFileId ? parseInt(dataTransferFileId) : null);

        if (fileId) {
            const ids = selectedIds.includes(fileId) ? selectedIds : [fileId];
            setInternalDragFileId(null);
            await moveFiles(displayedFiles.filter(f => ids.includes(f.id)), targetFolderId);
        }
    }


    const handleRootDragOver = (e: React.DragEvent) => {
        if (internalDragRef.current) {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
        }
    };

    const handleRootDragEnter = (e: React.DragEvent) => {
        if (internalDragRef.current) {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
        }
    };

    const handleDownloadFolder = async () => {
        if (displayedFiles.length === 0) {
            toast.info('No files to download.');
            return;
        }
        if (displayedFiles.length > 1) {
            const ok = await confirm({
                title: 'Download Files',
                message: `Queue ${displayedFiles.length} file(s) for download?`,
                confirmText: 'Download All',
            });
            if (!ok) return;
        }
        void queueMany(displayedFiles);
    };

    const previewNeighbors = previewNeighborFiles();

    return (
        <div 
            className="flex flex-col h-[100dvh] w-full bg-telegram-bg text-telegram-text overflow-hidden relative selection:bg-telegram-primary/30"
            onClick={() => {
                setSelectedIds([]);
                if (isSidebarOpen) closeSidebar();
            }}
            onDragOver={handleRootDragOver}
            onDragEnter={handleRootDragEnter}
        >

            <ExternalDropBlocker onUploadClick={handleManualUpload} />

            <AnimatePresence>
                {showMoveModal && (
                    <MoveToFolderModal
                        // Moving into a vault would copy files unencrypted, so it is not offered.
                        folders={folders.filter(f => !isVaultFolder(f))}
                        onClose={() => setShowMoveModal(false)}
                        onSelect={(target) => {
                            setShowMoveModal(false);
                            void moveFiles(selectedFiles(), target);
                        }}
                        activeFolderId={activeFolderId}
                        key="move-modal"
                    />
                )}
                {playingFile && (
                    <MediaPlayer
                        file={playingFile}
                        onClose={() => setPlayingFile(null)}
                        onNext={handleNextPreview}
                        onPrev={handlePrevPreview}
                        currentIndex={previewContextIndex}
                        totalItems={previewContextFiles.length}
                        activeFolderId={playingFile.folder_id}
                        key="media-player"
                    />
                )}
                {pdfFile && (
                    <PdfViewer
                        file={pdfFile}
                        onClose={() => setPdfFile(null)}
                        onNext={handleNextPreview}
                        onPrev={handlePrevPreview}
                        currentIndex={previewContextIndex}
                        totalItems={previewContextFiles.length}
                        activeFolderId={pdfFile.folder_id}
                        key="pdf-viewer"
                    />
                )}
            </AnimatePresence>

            <Sidebar
                folders={folders}
                unlockedVaults={unlockedVaults}
                handleUnlockVault={handleUnlockVault}
                handleLockVault={handleLockVault}
                activeFolderId={activeFolderId}
                setActiveFolderId={(id) => { setActiveFolderId(id); closeSidebar(); }}
                onDrop={handleDropOnFolder}
                onDelete={handleFolderDelete}
                onCreate={handleCreateFolder}
                isSyncing={isSyncing}
                isConnected={isConnected}
                isReady={isSessionReady}
                onSync={handleSyncFolders}
                onLogout={handleLogout}
                bandwidth={bandwidth || null}
                accounts={accounts}
                activeAccountId={activeAccountId}
                profilePhotoUrl={profilePhotoUrl}
                onSwitchAccount={handleSwitchAccount}
                onAddAccount={onAddAccount}
                onRemoveAccount={handleRemoveAccount}
                isOpen={isSidebarOpen}
                onClose={closeSidebar}
                promptUnlockId={vaultPrompt}
                newFolderRequest={newFolderRequest}
            />

            <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden" onClick={(e) => { if (e.target === e.currentTarget) setSelectedIds([]); }}>
                <TopBar
                    accountInitial={(accounts.find(a => a.id === activeAccountId)?.first_name || 'A').charAt(0).toUpperCase()}
                    profilePhotoUrl={profilePhotoUrl}
                    category={category}
                    onCategoryChange={setCategory}
                    onDownloadFolder={() => void handleDownloadFolder()}
                    viewMode={viewMode}
                    setViewMode={setViewMode}
                    searchTerm={searchTerm}
                    onSearchChange={setSearchTerm}
                    onToggleSidebar={() => setIsSidebarOpen(true)}
                    onDeduplicate={handleDeduplicate}
                />
                <FileExplorer
                    files={displayedFiles}
                    loading={isLoading || isSearching || (!isSessionReady && !error)}
                    error={isGlobalSearch || allFiles.length > 0 ? null : error}
                    viewMode={viewMode}
                    selectedIds={selectedIds}
                    activeFolderId={activeFolderId}
                    onFileClick={handleFileClick}
                    onDelete={handleDelete}
                    isSearch={searchTerm.length > 0}
                    onDownload={queueDownload}
                    onPreview={handlePreview}
                    onManualUpload={handleManualUpload}
                    onSelectionClear={() => setSelectedIds([])}
                    onSelectAll={handleSelectAll}
                    onToggleSelection={handleToggleSelection}
                    onDrop={handleDropOnFolder}
                    onDragStart={(fileId) => setInternalDragFileId(fileId)}
                    onDragEnd={() => setTimeout(() => setInternalDragFileId(null), 50)}
                    onRename={handleRename}
                    onRefresh={refetch}
                    emptyMessage={category !== 'all' && matchingFiles.length > 0 ? `No ${CATEGORIES.find(c => c.id === category)!.label.toLowerCase()} here.` : undefined}
                    header={
                        <Hero
                            folders={folders}
                            unlockedVaults={unlockedVaults}
                            activeFolderId={activeFolderId}
                            searchTerm={isGlobalSearch ? searchTerm : ''}
                            onUpload={handleManualUpload}
                            onLockVault={handleLockVault}
                            onDrop={handleDropOnFolder}
                            onNewFolder={() => { setNewFolderRequest(n => n + 1); setIsSidebarOpen(true); }}
                            onOpenFolder={(folder) => {
                                if (folder && isVaultFolder(folder) && !unlockedVaults.has(folder.id)) {
                                    setVaultPrompt(folder.id);
                                    setIsSidebarOpen(true);
                                } else {
                                    setSearchTerm('');
                                    setActiveFolderId(folder?.id ?? null);
                                }
                            }}
                        />
                    }
                />
            </main>

            <SelectionBar
                count={selectedIds.length}
                onDownload={() => { void queueMany(selectedFiles()); setSelectedIds([]); }}
                onMove={() => setShowMoveModal(true)}
                onDelete={handleBulkDelete}
                onClear={() => setSelectedIds([])}
            />

            {previewFile && (
                <PreviewModal
                    file={previewFile}
                    activeFolderId={previewFile.folder_id}
                    onClose={() => setPreviewFile(null)}
                    onNext={handleNextPreview}
                    onPrev={handlePrevPreview}
                    currentIndex={previewContextIndex}
                    totalItems={previewContextFiles.length}
                    nextFile={previewNeighbors.nextFile}
                    prevFile={previewNeighbors.prevFile}
                    onDownload={() => queueDownload(previewFile)}
                />
            )}


            {/* Stacked so the two panels never cover each other. */}
            <div className={`fixed right-4 z-[100] flex flex-col gap-3 items-end max-h-[80vh] ${selectedIds.length ? 'bottom-20' : 'bottom-4'}`} onClick={e => e.stopPropagation()}>
                <UploadQueue
                    items={uploadQueue}
                    onClearFinished={clearUploads}
                    onCancelAll={cancelUploads}
                    onCancelItem={cancelUploadItem}
                    onRetryItem={retryUploadItem}
                />
                <DownloadQueue
                    items={downloadQueue}
                    onClearFinished={clearDownloads}
                    onCancelAll={cancelDownloads}
                    onCancelItem={cancelDownloadItem}
                    onRetryItem={retryDownloadItem}
                />
            </div>
        </div>
    );
}
