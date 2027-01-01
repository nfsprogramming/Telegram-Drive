import React, { useState } from 'react';
import { Folder, Download, Trash2, MoreVertical, Check } from 'lucide-react';
import { TelegramFile } from '../../types';
import { FileTypeIcon } from '../FileTypeIcon';
import { formatBytes } from '../../utils';
import { useLongPress } from '../../hooks/useLongPress';

interface FileListItemProps {
    file: TelegramFile;
    selectedIds: number[];
    onFileClick: (e: React.MouseEvent, id: number) => void;
    handleContextMenu: (e: React.MouseEvent, file: TelegramFile) => void;
    onDragStart?: (fileId: number) => void;
    onDragEnd?: () => void;
    onDrop?: (e: React.DragEvent, folderId: number) => void;
    onPreview: (file: TelegramFile) => void;
    onDownload: () => void;
    onDelete: () => void;
    selectionMode?: boolean;
    onToggleSelection?: () => void;
}

export function FileListItem({
    file, selectedIds, onFileClick, handleContextMenu,
    onDragStart, onDragEnd, onDrop,
    onPreview, onDownload, onDelete, selectionMode, onToggleSelection
}: FileListItemProps) {
    const [isDragOver, setIsDragOver] = useState(false);
    const isFolder = file.type === 'folder';
    const isSelected = selectedIds.includes(file.id);

    const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
    const { handlers: longPressHandlers, consumeLongPress } = useLongPress({
        onLongPress: () => onToggleSelection?.(),
    });

    // Get file extension for type column
    const fileExt = isFolder ? 'Folder' : (file.name.split('.').pop()?.toUpperCase() || 'FILE');
    
    // Format date
    const dateStr = file.created_at ? new Date(file.created_at).toLocaleDateString() : '-';

    return (
        <div
            onClick={(e) => {
                if (consumeLongPress()) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                onFileClick(e, file.id);
            }}
            onDoubleClick={() => { if (!isFolder) onPreview(file); }}
            onContextMenu={(e) => {
                e.preventDefault();
                if (!isTouch) {
                    handleContextMenu(e, file);
                }
            }}
            {...longPressHandlers}
            draggable={!isFolder && !isTouch}
            onDragStart={(e) => {
                if (onDragStart) onDragStart(file.id);
                e.dataTransfer.setData("application/x-telegram-file-id", file.id.toString());
                e.dataTransfer.effectAllowed = 'move';
            }}
            onDragEnd={() => {
                if (onDragEnd) onDragEnd();
            }}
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
            className={`group no-callout flex items-center px-2 sm:px-4 py-2 sm:py-3 gap-2 sm:gap-4 rounded-2xl cursor-pointer border transition-all bg-telegram-surface border-telegram-border hover:border-telegram-primary select-none
                ${isSelected ? '!border-telegram-primary ring-1 ring-telegram-primary' : ''}
                ${isDragOver ? 'ring-2 ring-telegram-primary bg-telegram-primary/20' : ''}
            `}
        >
            {/* Checkbox */}
            <div 
                className={`w-8 shrink-0 flex items-center justify-center transition-opacity ${selectionMode || isSelected ? 'opacity-100' : 'opacity-0 md:group-hover:opacity-100'}`}
                onClick={(e) => {
                    e.stopPropagation();
                    if (onToggleSelection) onToggleSelection();
                    else onFileClick(e, file.id);
                }}
            >
                <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors
                    ${isSelected ? 'bg-telegram-primary border-telegram-primary text-telegram-on-primary' : 'border-telegram-border group-hover:border-telegram-primary/60'}`}>
                    {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                </div>
            </div>

            {/* Icon */}
            <div className="w-8 sm:w-10 shrink-0 flex justify-center items-center">
                {isFolder ? <Folder className="w-6 h-6 text-telegram-primary" /> : <FileTypeIcon filename={file.name} size="sm" />}
            </div>

            {/* Name and Mobile details */}
            <div className="flex-1 min-w-0 flex flex-col justify-center py-1">
                <span className="text-sm text-telegram-text font-medium truncate">{file.name}</span>
                {/* Mobile Details: shown only on small screens */}
                <span className="sm:hidden text-[11px] text-telegram-subtext flex gap-2 mt-0.5">
                    <span>{file.sizeStr || formatBytes(file.size ?? 0)}</span>
                    <span>•</span>
                    <span>{dateStr}</span>
                </span>
            </div>

            {/* Desktop Columns */}
            <div className="hidden sm:block w-24 shrink-0 text-right text-xs text-telegram-subtext truncate">{file.sizeStr || formatBytes(file.size ?? 0)}</div>
            <div className="hidden md:block w-20 shrink-0 text-right text-xs text-telegram-subtext font-mono truncate">{fileExt}</div>
            <div className="hidden lg:block w-32 shrink-0 text-right text-xs text-telegram-subtext truncate pr-4">{dateStr}</div>

            {/* Actions */}
            <div className="w-10 sm:w-32 shrink-0 flex items-center justify-end">
                {/* Desktop Inline Actions - hidden on mobile, shown on hover */}
                <div className="hidden sm:flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button onClick={(e) => { e.stopPropagation(); onDownload() }} className="p-1.5 hover:bg-telegram-hover text-telegram-subtext hover:text-telegram-text rounded transition-colors" title="Download">
                        <Download className="w-4 h-4" />
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); onDelete() }} className="p-1.5 hover:bg-red-500/20 text-telegram-subtext hover:text-telegram-danger rounded transition-colors" title="Delete">
                        <Trash2 className="w-4 h-4" />
                    </button>
                </div>
                
                {/* 3-Dot Menu - Always visible on mobile, shown on hover on desktop */}
                <button 
                    onClick={(e) => { 
                        e.stopPropagation(); 
                        handleContextMenu(e, file); 
                    }} 
                    className="p-1.5 ml-1 sm:opacity-0 group-hover:opacity-100 hover:bg-telegram-hover text-telegram-subtext hover:text-telegram-text rounded transition-all" 
                    title="More Options"
                >
                    <MoreVertical className="w-4 h-4" />
                </button>
            </div>
        </div>
    );
}
