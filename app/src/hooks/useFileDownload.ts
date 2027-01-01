import { useState, useEffect, useRef } from 'react';
import { save, open } from '@tauri-apps/plugin-dialog';
import { downloadDir, join } from '@tauri-apps/api/path';
import { toast } from 'sonner';
import type { Store } from '@tauri-apps/plugin-store';
import { DownloadItem, TelegramFile } from '../types';
import { invoke, friendlyError } from '../api';
import { safeFileName } from '../utils';
import { usePersistedQueue, newTransferId } from './usePersistedQueue';
import { useTransferProgress } from './useTransferProgress';

const isAndroid = () => navigator.userAgent.includes('Android');

export function useFileDownload(store: Store | null, accountId: string | null, ready: boolean) {
    const [downloadQueue, setDownloadQueue] = usePersistedQueue<DownloadItem>(
        store, accountId && `${accountId}_downloadQueue`, 'downloading', 'downloads');
    const [processing, setProcessing] = useState(false);
    const cancelledRef = useRef<Set<string>>(new Set());

    useTransferProgress('download-progress', setDownloadQueue);

    const patch = (id: string, changes: Partial<DownloadItem>) =>
        setDownloadQueue(q => q.map(i => (i.id === id ? { ...i, ...changes } : i)));

    const processItem = async (item: DownloadItem) => {
        setProcessing(true);
        patch(item.id, { status: 'downloading', progress: 0 });
        try {
            let savePath = item.targetPath ?? null;
            // Batch downloads must not overwrite files; a path picked in the
            // save dialog was already confirmed by the user.
            let keepExisting = !!savePath;
            if (!savePath) {
                if (isAndroid()) {
                    savePath = await join(await downloadDir(), safeFileName(item.filename));
                    keepExisting = true;
                } else {
                    savePath = await save({ defaultPath: safeFileName(item.filename) });
                }
            }
            if (!savePath) {
                setDownloadQueue(q => q.filter(i => i.id !== item.id));
                return;
            }

            const writtenTo = await invoke<string>('cmd_download_file', {
                messageId: item.messageId, savePath, folderId: item.folderId, transferId: item.id, keepExisting,
            });
            patch(item.id, { status: 'success', progress: 100 });
            toast.success(`Downloaded to: ${writtenTo}`);
            // Auto-hide completed downloads after a few seconds so the panel clears itself.
            setTimeout(() => {
                setDownloadQueue(q => q.filter(i => !(i.id === item.id && i.status === 'success')));
            }, 3500);
        } catch (e) {
            if (cancelledRef.current.has(item.id) || String(e).includes('Transfer cancelled')) {
                patch(item.id, { status: 'cancelled' });
            } else {
                patch(item.id, { status: 'error', error: friendlyError(e) });
                toast.error(`Download failed: ${item.filename}`);
            }
        } finally {
            cancelledRef.current.delete(item.id);
            setProcessing(false);
        }
    };

    useEffect(() => {
        if (processing || !ready) return;
        const next = downloadQueue.find(i => i.status === 'pending');
        if (next) void processItem(next);
    }, [downloadQueue, processing, ready]);

    const hasActive = downloadQueue.some(i => i.status === 'pending' || i.status === 'downloading');
    useEffect(() => {
        if (hasActive) invoke('cmd_start_foreground_service').catch(() => {});
    }, [hasActive]);

    const toItem = (file: TelegramFile, targetPath?: string): DownloadItem => ({
        id: newTransferId(), messageId: file.id, filename: file.name, folderId: file.folder_id, targetPath, status: 'pending',
    });

    const queueDownload = (file: TelegramFile) => setDownloadQueue(prev => [...prev, toItem(file)]);

    const queueMany = async (files: TelegramFile[]) => {
        if (files.length === 0) return toast.info('There is nothing to download.');
        try {
            const dir = isAndroid()
                ? await downloadDir()
                : await open({ directory: true, multiple: false, title: 'Select Download Destination' });
            if (!dir) return;
            const items: DownloadItem[] = [];
            for (const file of files) {
                items.push(toItem(file, await join(dir, safeFileName(file.name))));
            }
            setDownloadQueue(prev => [...prev, ...items]);
            toast.info(`Queued ${items.length} file(s) for download`);
        } catch (e) {
            toast.error(`Could not start downloads: ${friendlyError(e)}`);
        }
    };

    const cancelRunning = (id: string) => {
        cancelledRef.current.add(id);
        invoke('cmd_cancel_transfer', { transferId: id }).catch(() => {});
    };

    const clearFinished = () => setDownloadQueue(q => q.filter(i => i.status === 'pending' || i.status === 'downloading'));

    const cancelAll = () => {
        downloadQueue.filter(i => i.status === 'downloading').forEach(i => cancelRunning(i.id));
        setDownloadQueue(q => q.filter(i => i.status !== 'pending').map(i => (i.status === 'downloading' ? { ...i, status: 'cancelled' } : i)));
        toast.info('All downloads cancelled');
    };

    const cancelItem = (id: string) => {
        const item = downloadQueue.find(i => i.id === id);
        if (item?.status === 'downloading') {
            cancelRunning(id);
            patch(id, { status: 'cancelled' });
        } else if (item?.status === 'pending') {
            setDownloadQueue(q => q.filter(i => i.id !== id));
        }
    };

    const retryItem = (id: string) => {
        setDownloadQueue(q => q.map(i => i.id === id && (i.status === 'error' || i.status === 'cancelled')
            ? { ...i, status: 'pending', error: undefined, progress: undefined, uploadedBytes: undefined, totalBytes: undefined, speedBytesPerSec: undefined }
            : i));
    };

    return { downloadQueue, queueDownload, queueMany, clearFinished, cancelAll, cancelItem, retryItem };
}
