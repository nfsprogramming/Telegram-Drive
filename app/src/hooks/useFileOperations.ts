import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useConfirm } from '../context/ConfirmContext';
import { TelegramFile } from '../types';
import { invoke, friendlyError } from '../api';
import { searchFiles, removeFileFromIndex } from '../services/db';

export function useFileOperations(
    accountId: string | null,
    selectedIds: number[],
    setSelectedIds: (ids: number[]) => void,
    displayedFiles: TelegramFile[],
    onChanged: () => void,
) {
    const queryClient = useQueryClient();
    const { confirm } = useConfirm();
    const selected = () => displayedFiles.filter(f => selectedIds.includes(f.id));

    const refresh = () => {
        queryClient.invalidateQueries({ queryKey: ['files'] });
        onChanged();
    };

    // Always delete from the file's own chat: search results come from several.
    const deleteOne = async (file: TelegramFile) => {
        await invoke('cmd_delete_file', { messageId: file.id, folderId: file.folder_id });
        if (accountId) await removeFileFromIndex(accountId, file.folder_id, file.id).catch(() => {});
    };

    const handleDelete = async (file: TelegramFile) => {
        if (!await confirm({ title: 'Delete File', message: `Permanently delete "${file.name}"?`, confirmText: 'Delete', variant: 'danger' })) return;
        try {
            await deleteOne(file);
            refresh();
            toast.success('File deleted');
        } catch (e) {
            toast.error(`Delete failed: ${friendlyError(e)}`);
        }
    };

    const handleBulkDelete = async () => {
        const files = selected();
        if (files.length === 0) return;
        if (!await confirm({ title: 'Delete Files', message: `Permanently delete ${files.length} file(s)?`, confirmText: 'Delete All', variant: 'danger' })) return;

        let failed = 0;
        for (const file of files) {
            await deleteOne(file).catch(() => { failed++; });
        }
        setSelectedIds([]);
        refresh();
        if (files.length > failed) toast.success(`Deleted ${files.length - failed} file(s).`);
        if (failed > 0) toast.error(`Failed to delete ${failed} file(s).`);
    };

    /** Moves files, grouped by the chat each one currently lives in. */
    const moveFiles = async (files: TelegramFile[], targetFolderId: number | null) => {
        const groups = new Map<number | null, number[]>();
        for (const f of files) {
            if (f.folder_id !== targetFolderId) groups.set(f.folder_id, [...(groups.get(f.folder_id) ?? []), f.id]);
        }
        if (groups.size === 0) return;
        try {
            for (const [sourceFolderId, messageIds] of groups) {
                await invoke('cmd_move_files', { messageIds, sourceFolderId, targetFolderId });
            }
            toast.success(`Moved ${files.length} file(s).`);
            setSelectedIds([]);
        } catch (e) {
            toast.error(`Move failed: ${friendlyError(e)}`);
        } finally {
            refresh();
        }
    };

    const handleGlobalSearch = useCallback(async (query: string, folderIds: number[]): Promise<TelegramFile[]> => {
        const [local, remote] = await Promise.allSettled([
            accountId ? searchFiles(accountId, query) : Promise.resolve([]),
            invoke<TelegramFile[]>('cmd_search_global', { query, folderIds }),
        ]);
        if (remote.status === 'rejected') toast.error(`Search failed: ${friendlyError(remote.reason)}`);

        const byId = new Map<number, TelegramFile>();
        if (local.status === 'fulfilled') {
            local.value.forEach(f => byId.set(f.id, { ...f, size: 0 }));
        }
        // Telegram's answer is authoritative (real size and date).
        if (remote.status === 'fulfilled') remote.value.forEach(f => byId.set(f.id, f));
        return [...byId.values()];
    }, [accountId]);

    return { handleDelete, handleBulkDelete, moveFiles, handleGlobalSearch };
}
