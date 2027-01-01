import { useState, useEffect, useRef } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Store } from '@tauri-apps/plugin-store';
import { TelegramFile, QueueItem } from '../types';
import { invoke, friendlyError } from '../api';
import { runBackgroundIndexing, isIndexable, MAX_INDEX_BYTES } from '../services/indexer';
import { usePersistedQueue, newTransferId } from './usePersistedQueue';
import { useTransferProgress } from './useTransferProgress';

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

export function useFileUpload(
    activeFolderId: number | null,
    store: Store | null,
    accountId: string | null,
    ready: boolean,
    currentFiles: TelegramFile[],
    vaultFolderIds: number[],
) {
    const queryClient = useQueryClient();
    const [uploadQueue, setUploadQueue] = usePersistedQueue<QueueItem>(
        store, accountId && `${accountId}_uploadQueue`, 'uploading', 'uploads');
    const [processing, setProcessing] = useState(false);
    const cancelledRef = useRef<Set<string>>(new Set());

    useTransferProgress('upload-progress', setUploadQueue);

    const patch = (id: string, changes: Partial<QueueItem>) =>
        setUploadQueue(q => q.map(i => (i.id === id ? { ...i, ...changes } : i)));

    const processItem = async (item: QueueItem) => {
        setProcessing(true);
        patch(item.id, { status: 'uploading', progress: 0 });
        try {
            const messageId = await invoke<number>('cmd_upload_file', { path: item.path, folderId: item.folderId, transferId: item.id });
            patch(item.id, { status: 'success', progress: 100 });
            queryClient.invalidateQueries({ queryKey: ['files'] });
            setTimeout(() => {
                setUploadQueue(q => q.filter(i => !(i.id === item.id && i.status === 'success')));
            }, 3500);

            // Index text for search. Large files are skipped to limit memory use.
            const name = item.name || baseName(item.path);
            // Never index vault files: the search index is not encrypted.
            const inVault = item.folderId !== null && vaultFolderIds.includes(item.folderId);
            if (accountId && !inVault && (item.size ?? 0) <= MAX_INDEX_BYTES && isIndexable(name)) {
                void runBackgroundIndexing(accountId, { id: messageId, folder_id: item.folderId, name }, item.path);
            }
        } catch (e) {
            if (cancelledRef.current.has(item.id) || String(e).includes('Transfer cancelled')) {
                patch(item.id, { status: 'cancelled' });
            } else {
                patch(item.id, { status: 'error', error: friendlyError(e) });
                toast.error(`Upload failed for ${item.name || baseName(item.path)}: ${friendlyError(e)}`);
            }
        } finally {
            cancelledRef.current.delete(item.id);
            setProcessing(false);
        }
    };

    useEffect(() => {
        if (processing || !ready) return;
        const next = uploadQueue.find(i => i.status === 'pending');
        if (next) void processItem(next);
    }, [uploadQueue, processing, ready]);

    const hasActive = uploadQueue.some(i => i.status === 'pending' || i.status === 'uploading');
    useEffect(() => {
        invoke(hasActive ? 'cmd_start_foreground_service' : 'cmd_stop_foreground_service').catch(() => {});
    }, [hasActive]);

    const enqueue = (files: { path: string; name: string; size: number }[]) => {
        // Never upload into a different folder than the one that was open when picking.
        const fresh = files.filter(f => !currentFiles.some(c => c.name === f.name && c.size === f.size));
        const skipped = files.length - fresh.length;
        if (skipped > 0) toast.info(`Skipped ${skipped} file(s) that already exist here`);
        if (fresh.length === 0) return;
        setUploadQueue(prev => [...prev, ...fresh.map(f => ({
            id: newTransferId(), ...f, folderId: activeFolderId, status: 'pending' as const,
        }))]);
        toast.info(`Queued ${fresh.length} file(s) for upload`);
    };

    const handleManualUpload = async () => {
        try {
            const selected = await open({ multiple: true, directory: false });
            if (!selected) return;
            const picked: { path: string; name: string; size: number }[] = [];
            for (const path of Array.isArray(selected) ? selected : [selected]) {
                try {
                    const info = await invoke<{ name: string; size: number }>('cmd_get_file_info', { uri: path });
                    picked.push({ path, name: info.name || baseName(path), size: info.size });
                } catch (e) {
                    toast.error(`Failed to read ${baseName(path)}: ${friendlyError(e)}`);
                }
            }
            enqueue(picked);
        } catch (e) {
            toast.error(`Failed to open file dialog: ${friendlyError(e)}`);
        }
    };

    const cancelRunning = (id: string) => {
        cancelledRef.current.add(id);
        invoke('cmd_cancel_transfer', { transferId: id }).catch(() => {});
    };

    const cancelAll = () => {
        uploadQueue.filter(i => i.status === 'uploading').forEach(i => cancelRunning(i.id));
        setUploadQueue(q => q.filter(i => i.status !== 'pending').map(i => (i.status === 'uploading' ? { ...i, status: 'cancelled' } : i)));
        toast.info('All uploads cancelled');
    };

    const cancelItem = (id: string) => {
        const item = uploadQueue.find(i => i.id === id);
        if (item?.status === 'uploading') {
            cancelRunning(id);
            patch(id, { status: 'cancelled' });
        } else if (item?.status === 'pending') {
            setUploadQueue(q => q.filter(i => i.id !== id));
        }
    };

    const retryItem = (id: string) => {
        setUploadQueue(q => q.map(i => i.id === id && (i.status === 'error' || i.status === 'cancelled')
            ? { ...i, status: 'pending', error: undefined, progress: undefined, uploadedBytes: undefined, totalBytes: undefined, speedBytesPerSec: undefined }
            : i));
    };

    const clearFinished = () => setUploadQueue(q => q.filter(i => i.status === 'pending' || i.status === 'uploading'));

    return { uploadQueue, handleManualUpload, clearFinished, cancelAll, cancelItem, retryItem };
}
