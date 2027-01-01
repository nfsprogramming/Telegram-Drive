import type { Store } from '@tauri-apps/plugin-store';
import { invoke } from '../api';
import { TelegramAccount } from '../types';
import { clearIndex } from './db';

/**
 * Saves a freshly signed-in account. The new session always replaces the old one:
 * keeping the previous `session_name` would reconnect with a dead session and
 * fail with SESSION_REVOKED forever.
 */
export async function upsertAccount(store: Store, account: TelegramAccount) {
    const accounts = (await store.get<TelegramAccount[]>('accounts')) ?? [];
    const previous = accounts.find(a => a.id === account.id);
    const next = previous
        ? accounts.map(a => (a.id === account.id ? account : a))
        : [...accounts, account];

    await store.set('accounts', next);
    await store.set('active_account_id', account.id);
    await store.save();

    if (previous && previous.session_name !== account.session_name) {
        await invoke('cmd_discard_session', { sessionName: previous.session_name }).catch(() => {});
    }
}

/** Removes an account from the app. Returns the accounts that are left. */
export async function removeAccount(store: Store, accountId: string) {
    const accounts = (await store.get<TelegramAccount[]>('accounts')) ?? [];
    const remaining = accounts.filter(a => a.id !== accountId);
    const activeId = await store.get<string>('active_account_id');

    await store.set('accounts', remaining);
    await store.delete(`${accountId}_folders`);
    await store.delete(`${accountId}_activeFolderId`);
    await store.delete(`${accountId}_uploadQueue`);
    await store.delete(`${accountId}_downloadQueue`);
    if (activeId === accountId) {
        if (remaining.length > 0) await store.set('active_account_id', remaining[0].id);
        else await store.delete('active_account_id');
    }
    await store.save();
    await clearIndex(accountId).catch(() => {});
    return remaining;
}
