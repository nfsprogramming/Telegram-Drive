import { useState, useEffect, useRef, useCallback } from 'react';
import { Store } from '@tauri-apps/plugin-store';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useConfirm } from '../context/ConfirmContext';
import { TelegramFolder, TelegramAccount } from '../types';
import { useNetworkStatus } from './useNetworkStatus';
import { invoke, friendlyError, isSessionRevoked, SESSION_REVOKED_EVENT } from '../api';
import { removeAccount } from '../services/accounts';

export const isVaultFolder = (folder: TelegramFolder) => folder.name.includes('🔒');

export function useTelegramConnection(onLogoutParent: () => void) {
    const queryClient = useQueryClient();
    const { confirm } = useConfirm();

    const [accounts, setAccounts] = useState<TelegramAccount[]>([]);
    const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
    const [folders, setFolders] = useState<TelegramFolder[]>([]);
    const [activeFolderId, setActiveFolderId] = useState<number | null>(null);
    const [store, setStore] = useState<Store | null>(null);
    const [isSyncing, setIsSyncing] = useState(false);
    const [isSessionReady, setIsSessionReady] = useState(false);
    const [unlockedVaults, setUnlockedVaults] = useState<Set<number>>(new Set());
    const isConnected = useNetworkStatus();

    // The parent passes a new function on every render; keeping it in a ref stops
    // that from re-running the connect effect (which used to reconnect constantly).
    const onLogoutRef = useRef(onLogoutParent);
    onLogoutRef.current = onLogoutParent;
    const started = useRef(false);
    const recovering = useRef(false);

    const saveFolders = useCallback(async (next: TelegramFolder[]) => {
        setFolders(next);
        if (store && activeAccountId) {
            await store.set(`${activeAccountId}_folders`, next);
            await store.save();
        }
    }, [store, activeAccountId]);

    const scanFolders = useCallback(async (target: Store, accountId: string, silent: boolean) => {
        if (!silent) setIsSyncing(true);
        try {
            const found = await invoke<TelegramFolder[]>('cmd_scan_folders');
            const known = (await target.get<TelegramFolder[]>(`${accountId}_folders`)) ?? [];
            const added = found.filter(f => !known.some(k => k.id === f.id));
            if (added.length > 0) {
                const merged = [...known, ...added];
                await target.set(`${accountId}_folders`, merged);
                await target.save();
                setFolders(merged);
            }
            if (!silent) {
                if (added.length > 0) toast.success(`Found ${added.length} new folder(s).`);
                else toast.info('No new folders found.');
            }
        } catch (e) {
            if (!silent) toast.error(`Sync failed: ${friendlyError(e)}`);
        } finally {
            if (!silent) setIsSyncing(false);
        }
    }, []);

    /** Telegram killed the session: forget it and ask the user to sign in again. */
    const recoverFromRevokedSession = useCallback(async () => {
        if (recovering.current) return;
        recovering.current = true;
        try {
            // Confirm before discarding anything.
            const status = await invoke<string>('cmd_session_status').catch(() => 'unknown');
            if (status !== 'revoked') return;

            setIsSessionReady(false);
            queryClient.clear();
            const target = await Store.load('config.json');
            const id = await target.get<string>('active_account_id');
            const all = (await target.get<TelegramAccount[]>('accounts')) ?? [];
            const dead = all.find(a => a.id === id);
            if (dead) {
                await invoke('cmd_discard_session', { sessionName: dead.session_name }).catch(() => {});
            }
            // Folders and search index are kept so signing in again restores them.
            const remaining = all.filter(a => a.id !== id);
            await target.set('accounts', remaining);
            if (remaining.length > 0) await target.set('active_account_id', remaining[0].id);
            else await target.delete('active_account_id');
            await target.save();

            toast.error('Your Telegram session was ended (revoked). Please sign in again.', { duration: 10000 });
            if (remaining.length > 0) window.location.reload();
            else onLogoutRef.current();
        } finally {
            recovering.current = false;
        }
    }, [queryClient]);

    useEffect(() => {
        const onRevoked = () => { void recoverFromRevokedSession(); };
        window.addEventListener(SESSION_REVOKED_EVENT, onRevoked);
        return () => window.removeEventListener(SESSION_REVOKED_EVENT, onRevoked);
    }, [recoverFromRevokedSession]);

    useEffect(() => {
        if (started.current) return;
        started.current = true;

        const connect = async () => {
            let _store = await Store.load('config.json');
            if (!(await _store.get<string>('api_id'))) {
                _store = await Store.load('settings.json');
            }
            setStore(_store);

            const saved = (await _store.get<TelegramAccount[]>('accounts')) ?? [];
            setAccounts(saved);
            const storedId = await _store.get<string>('active_account_id');
            const account = saved.find(a => a.id === storedId) ?? saved[0];
            const apiId = parseInt((await _store.get<string>('api_id')) ?? '', 10);
            if (!account || !Number.isFinite(apiId)) {
                await _store.delete('active_account_id');
                await _store.save();
                onLogoutRef.current();
                return;
            }
            setActiveAccountId(account.id);

            const savedFolders = (await _store.get<TelegramFolder[]>(`${account.id}_folders`)) ?? [];
            setFolders(savedFolders);
            const lastFolder = await _store.get<number | null>(`${account.id}_activeFolderId`);
            const last = savedFolders.find(f => f.id === lastFolder);
            // Vaults start locked, so never reopen straight into one.
            if (last && !isVaultFolder(last)) setActiveFolderId(last.id);

            for (;;) {
                try {
                    await invoke('cmd_connect', { apiId, sessionName: account.session_name });
                    const me = await invoke<{ phone: string; first_name: string }>('cmd_get_me');
                    if ((me.phone && me.phone !== account.phone) || (me.first_name && me.first_name !== account.first_name)) {
                        const updated = saved.map(a => (a.id === account.id ? { ...a, phone: me.phone, first_name: me.first_name } : a));
                        await _store.set('accounts', updated);
                        await _store.save();
                        setAccounts(updated);
                    }
                    break;
                } catch (e) {
                    // Confirmed revocations are handled by the listener. Anything
                    // unconfirmed still gets the retry prompt, never an endless spinner.
                    if (isSessionRevoked(e) && await invoke<string>('cmd_session_status').catch(() => 'unknown') === 'revoked') return;
                    const retry = await confirm({
                        title: 'Connection Failed',
                        message: friendlyError(e),
                        confirmText: 'Retry',
                        cancelText: 'Back to sign in',
                        variant: 'danger',
                    });
                    if (!retry) {
                        onLogoutRef.current();
                        return;
                    }
                }
            }

            setIsSessionReady(true);
            void scanFolders(_store, account.id, true);
        };

        connect().catch(e => {
            console.error('Startup failed', e);
            toast.error(`Could not start: ${friendlyError(e)}`);
        });
    }, [confirm, scanFolders]);

    const handleLogout = async () => {
        if (!await confirm({ title: 'Sign Out', message: 'Sign out of this account and end its session on this device?', confirmText: 'Sign Out', variant: 'danger' })) return;
        if (!store || !activeAccountId) return onLogoutRef.current();
        try {
            setIsSessionReady(false);
            await invoke('cmd_logout');
            await invoke('cmd_clean_cache').catch(() => {});
        } catch (e) {
            toast.error(`Sign out was not clean: ${friendlyError(e)}`);
        }
        queryClient.clear();
        const remaining = await removeAccount(store, activeAccountId);
        if (remaining.length > 0) window.location.reload();
        else onLogoutRef.current();
    };

    const handleSyncFolders = () => {
        if (store && activeAccountId && isSessionReady) void scanFolders(store, activeAccountId, false);
    };

    const handleCreateFolder = async (name: string, password?: string) => {
        try {
            const finalName = password ? `🔒 ${name.trim()}` : name.trim();
            const newFolder = await invoke<TelegramFolder>('cmd_create_folder', { name: finalName });
            await saveFolders([...folders, newFolder]);
            if (password) {
                await invoke('cmd_unlock_vault', { folderId: newFolder.id, password });
                setUnlockedVaults(prev => new Set(prev).add(newFolder.id));
            }
            toast.success(`Folder "${finalName}" created.`);
        } catch (e) {
            toast.error(`Failed to create folder: ${friendlyError(e)}`);
            throw e;
        }
    };

    const forgetFolder = async (folderId: number) => {
        await saveFolders(folders.filter(f => f.id !== folderId));
        if (activeFolderId === folderId) await handleSetActiveFolderId(null);
    };

    const handleFolderDelete = async (folderId: number, folderName: string) => {
        if (!await confirm({
            title: 'Remove Folder',
            message: `Leave the channel "${folderName}" and remove it from this app?`,
            confirmText: 'Remove',
            variant: 'danger',
        })) return;

        try {
            await invoke('cmd_delete_folder', { folderId });
            await forgetFolder(folderId);
            toast.success(`Folder "${folderName}" removed.`);
        } catch (e) {
            if (String(e).includes('not found')) {
                if (await confirm({
                    title: 'Folder Not Found',
                    message: `"${folderName}" no longer exists on Telegram. Remove it from this app?`,
                    confirmText: 'Remove',
                })) await forgetFolder(folderId);
            } else {
                toast.error(`Failed to remove folder: ${friendlyError(e)}`);
            }
        }
    };

    const handleSetActiveFolderId = useCallback(async (id: number | null) => {
        setActiveFolderId(id);
        if (store && activeAccountId) {
            await store.set(`${activeAccountId}_activeFolderId`, id);
            await store.save();
        }
    }, [store, activeAccountId]);

    const handleSwitchAccount = async (accountId: string) => {
        if (!store || accountId === activeAccountId) return;
        await store.set('active_account_id', accountId);
        await store.save();
        queryClient.clear();
        await invoke('cmd_clear_peer_cache').catch(() => {});
        window.location.reload();
    };

    const handleUnlockVault = async (folderId: number, password: string) => {
        try {
            await invoke('cmd_unlock_vault', { folderId, password });
            setUnlockedVaults(prev => new Set(prev).add(folderId));
            return true;
        } catch (e) {
            toast.error(`Failed to unlock vault: ${friendlyError(e)}`);
            return false;
        }
    };

    const handleLockVault = useCallback(async (folderId: number) => {
        try {
            await invoke('cmd_lock_vault', { folderId });
            setUnlockedVaults(prev => {
                const next = new Set(prev);
                next.delete(folderId);
                return next;
            });
            queryClient.removeQueries({ predicate: q => q.queryKey[0] === 'files' && q.queryKey[2] === folderId });
            setActiveFolderId(current => (current === folderId ? null : current));
        } catch (e) {
            toast.error(`Failed to lock vault: ${friendlyError(e)}`);
        }
    }, [queryClient]);

    return {
        store, accounts, activeAccountId, handleSwitchAccount, folders, activeFolderId,
        setActiveFolderId: handleSetActiveFolderId, isSyncing, isConnected, isSessionReady,
        unlockedVaults, handleUnlockVault, handleLockVault, handleLogout, handleSyncFolders,
        handleCreateFolder, handleFolderDelete,
    };
}
