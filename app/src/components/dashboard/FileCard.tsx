import React, { useState, useEffect } from 'react';
import { Folder, Eye, Trash2, MoreVertical, Download, Check } from 'lucide-react';
import { invoke } from '../../api';
import { TelegramFile } from '../../types';
import { FileTypeIcon } from '../FileTypeIcon';
import { formatBytes } from '../../utils';
import { useLongPress } from '../../hooks/useLongPress';

interface FileCardProps {
    file: TelegramFile;
    onDelete: () => void;
    onDownload: () => void;
    onPreview?: () => void;
    isSelected: boolean;
    onClick?: (e: React.MouseEvent) => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    onDrop?: (e: React.DragEvent, folderId: number) => void;
    onDragStart?: (fileId: number) => void;
    onDragEnd?: () => void;
    activeFolderId?: number | null;
    height?: number;
    onToggleSelection?: () => void;
    selectionMode?: boolean;
}

// Check if file is an image type that can have a thumbnail
function isImageFile(filename: string): boolean {
    const ext = filename.split('.').pop()?.toLowerCase() || '';
    return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext);
}

export function FileCard({
    file, onDelete, onDownload, onPreview, isSelected, onClick,
    onContextMenu, onDrop, onDragStart, onDragEnd, height = 200,
    onToggleSelection, selectionMode
}: FileCardProps) {
    const isFolder = file.type === 'folder';
    const [isDragOver, setIsDragOver] = useState(false);
    const [thumbnail, setThumbnail] = useState<string | null>(null);
    const [thumbnailLoading, setThumbnailLoading] = useState(false);

    // Disable HTML5 drag on touch devices to prevent conflict with long-press
    const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);

    const { handlers: longPressHandlers, consumeLongPress } = useLongPress({
        onLongPress: () => onToggleSelection?.(),
    });

    // Lazy load thumbnail for image files
    // Lazy load thumbnail for image files with a debounce to prevent IPC spam on fast scroll
    useEffect(() => {
        if (isFolder || !isImageFile(file.name)) return;

        let cancelled = false;
        
        const timer = setTimeout(() => {
            if (cancelled) return;
            setThumbnailLoading(true);
            invoke<string>('cmd_get_thumbnail', {
                messageId: file.id,
                folderId: file.folder_id
            }).then((result) => {
                if (!cancelled && result) {
                    setThumbnail(result);
                }
            }).catch(() => {
                // Silently fail - will show icon instead
            }).finally(() => {
                if (!cancelled) setThumbnailLoading(false);
            });
        }, 300); // 300ms delay

        return () => { 
            cancelled = true; 
            clearTimeout(timer);
        };
    }, [file.id, file.name, file.folder_id, isFolder]);

    return (
        <div
            className="relative no-callout"
            onContextMenu={(e) => {
                if (isTouch) {
                    e.preventDefault();
                    e.stopPropagation();
                } else {
                    onContextMenu?.(e);
                }
            }}
            onClick={(e) => {
                if (consumeLongPress()) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                onClick?.(e);
            }}
            {...longPressHandlers}
            onDragOver={(e) => {
                if (isFolder) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isDragOver) setIsDragOver(true);
                }
            }}
            onDragLeave={(e) => {
                if (isFolder) {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDragOver(false);
                }
            }}
            onDrop={(e) => {
                if (isFolder && onDrop) {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDragOver(false);
                    onDrop(e, file.id);
                }
            }}
        >
            <div
                draggable={!isFolder && !isTouch}
                onDragStart={(e: any) => {
                    if (onDragStart) onDragStart(file.id);
                    e.dataTransfer.setData("application/x-telegram-file-id", file.id.toString());
                    e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                    if (onDragEnd) onDragEnd();
                }}
                className={`group cursor-pointer float !rounded-[1.25rem] p-1.5 overflow-hidden hover:-translate-y-0.5 transition-all relative flex flex-col
                ${isSelected ? '!border-telegram-primary ring-2 ring-telegram-primary' : ''}
                ${isDragOver ? 'ring-2 ring-telegram-primary bg-telegram-primary/20 scale-105' : ''}`}
                style={height ? { height: `${height}px` } : { aspectRatio: '4/4.5' }}
            >
                {/* Thumbnail */}
                <div className="relative flex-1 min-h-0 w-full bg-telegram-tile rounded-2xl overflow-hidden">
                    {thumbnail ? (
                        <img
                            src={thumbnail}
                            alt={file.name}
                            className="w-full h-full object-cover"
                        />
                    ) : (
                        <div className="absolute inset-0 flex items-center justify-center">
                            {isFolder ? (
                                <Folder className="w-12 h-12 text-telegram-primary" />
                            ) : thumbnailLoading && isImageFile(file.name) ? (
                                <div className="w-8 h-8 border-2 border-telegram-primary/30 border-t-telegram-primary rounded-full animate-spin" />
                            ) : (
                                <FileTypeIcon filename={file.name} />
                            )}
                        </div>
                    )}
                    
                    {/* Top Right Actions (Menu) */}
                    <div className="absolute top-1.5 right-1.5 flex gap-1 z-20">
                        <button 
                            onClick={(e) => { 
                                e.stopPropagation(); 
                                if (onContextMenu) onContextMenu(e); 
                            }} 
                            className="p-1.5 float !rounded-full transition-colors"
                        >
                            <MoreVertical className="w-4 h-4" />
                        </button>
                    </div>

                    {/* Quick actions on hover (Desktop only) */}
                    <div className="absolute inset-0 bg-[#0b1128]/65 opacity-0 group-hover:opacity-100 transition-opacity hidden md:flex items-center justify-center gap-3 z-10">
                        {onPreview && !isFolder && (
                            <button onClick={(e) => { e.stopPropagation(); onPreview() }} className="p-2.5 bg-white/15 rounded-full hover:bg-telegram-primary hover:text-telegram-on-primary text-white transition-colors" title="Preview">
                                <Eye className="w-5 h-5" />
                            </button>
                        )}
                        <button onClick={(e) => { e.stopPropagation(); onDownload() }} className="p-2.5 bg-white/15 rounded-full hover:bg-green-500 text-white transition-colors" title="Download">
                            <Download className="w-5 h-5" />
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); onDelete() }} className="p-2.5 bg-white/15 rounded-full hover:bg-red-500 text-white transition-colors" title="Delete">
                            <Trash2 className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                {/* Selection Checkmark */}
                <div
                    onClick={(e) => {
                        e.stopPropagation();
                        if (onToggleSelection) onToggleSelection();
                    }}
                    className={`absolute top-3 left-3 w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all z-20 cursor-pointer shadow-sm
                    ${isSelected ? 'bg-telegram-primary border-telegram-primary text-telegram-on-primary scale-100 opacity-100' : (selectionMode ? 'border-telegram-text/50 bg-telegram-surface/90 opacity-100' : 'border-telegram-text/50 bg-telegram-surface/90 opacity-0 md:group-hover:opacity-100')}`}
                >
                    {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                </div>

                {/* File info */}
                <div className="flex flex-col shrink-0 px-2 pt-2 pb-1">
                    <h3 className="text-sm font-medium text-telegram-text truncate leading-tight" title={file.name}>{file.name}</h3>
                    <div className="flex items-center justify-between mt-1 text-[11px] text-telegram-subtext">
                        <span>{file.sizeStr || formatBytes(file.size ?? 0)}</span>
                        <span className="truncate ml-2">{file.created_at ? new Date(file.created_at).toLocaleDateString() : ''}</span>
                    </div>
                </div>
            </div>
        </div>
    )
}
