export interface TelegramFile {
    id: number;
    /** Chat the file lives in (null = Saved Messages). Always act on this, not on the open folder. */
    folder_id: number | null;
    name: string;
    size: number;
    sizeStr?: string; // Formatted size (optional, computed on frontend if missing)
    created_at?: string;
    type?: 'folder' | 'file'; // implied icon_type
    // Add other fields if backend sends them
}

export interface TelegramAccount {
    id: string;
    phone: string;
    session_name: string;
    first_name?: string;
}

export interface TelegramFolder {
    id: number;
    name: string;
    parent_id?: number;
}

export interface QueueItem {
    id: string;
    path: string;
    name?: string;
    size?: number;
    folderId: number | null;
    status: 'pending' | 'uploading' | 'success' | 'error' | 'cancelled';
    error?: string;
    progress?: number; // 0-100
    uploadedBytes?: number;
    totalBytes?: number;
    speedBytesPerSec?: number;
}

export interface BandwidthStats {
    up_bytes: number;
    down_bytes: number;
}

export interface DownloadItem {
    id: string;
    messageId: number;
    filename: string;
    targetPath?: string; // Predefined path to bypass save dialog
    folderId: number | null;
    status: 'pending' | 'downloading' | 'success' | 'error' | 'cancelled';
    error?: string;
    progress?: number; // 0-100
    uploadedBytes?: number;
    totalBytes?: number;
    speedBytesPerSec?: number;
}

