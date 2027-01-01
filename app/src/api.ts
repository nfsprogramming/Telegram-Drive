import { invoke as tauriInvoke, InvokeArgs } from '@tauri-apps/api/core';

/** Fired when Telegram reports that the current session can no longer be used. */
export const SESSION_REVOKED_EVENT = 'telegram-session-revoked';

const REVOKED = /SESSION_REVOKED|SESSION_EXPIRED|AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|AUTH_KEY_DUPLICATED|USER_DEACTIVATED/;

export const isSessionRevoked = (error: unknown) => REVOKED.test(String(error));

/** `invoke` that reports dead sessions, whichever command runs into them first. */
export async function invoke<T>(command: string, args?: InvokeArgs): Promise<T> {
    try {
        return await tauriInvoke<T>(command, args);
    } catch (error) {
        if (isSessionRevoked(error)) {
            window.dispatchEvent(new CustomEvent(SESSION_REVOKED_EVENT));
        }
        throw error;
    }
}

/** Turns raw Telegram errors into something a person can act on. */
export function friendlyError(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    if (isSessionRevoked(text)) return 'Your Telegram session ended. Please sign in again.';
    const flood = text.match(/FLOOD_WAIT_(\d+)/);
    if (flood) return `Telegram is rate limiting requests. Try again in ${flood[1]} seconds.`;
    if (/API_ID_INVALID/.test(text)) return 'The API ID and API Hash do not match. Check them on my.telegram.org.';
    if (/PHONE_NUMBER_INVALID/.test(text)) return 'That phone number is not valid. Include the country code.';
    if (/CHAT_ADMIN_REQUIRED|CHAT_WRITE_FORBIDDEN/.test(text)) return 'You do not have permission to do that in this folder.';
    if (/CHAT_FORWARDS_RESTRICTED/.test(text)) return 'This chat does not allow copying its files.';
    if (/dropped|timed out|timeout|connection|network|read 0 bytes|io error/i.test(text)) {
        return 'Could not reach Telegram. Check your internet connection and try again.';
    }
    return text.replace(/^request error: /, '');
}
