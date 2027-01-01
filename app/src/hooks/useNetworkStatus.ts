import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

/**
 * Online status from two sources: the WebView's own flag and a lightweight TCP
 * probe of Telegram. One failed probe is ignored to avoid flickering.
 */
export function useNetworkStatus() {
    const [isOnline, setIsOnline] = useState(true);

    useEffect(() => {
        let failures = 0;
        let active = true;
        const check = async () => {
            const reachable = await invoke<boolean>('cmd_is_network_available').catch(() => false);
            failures = reachable ? 0 : failures + 1;
            if (active) setIsOnline(navigator.onLine && failures < 2);
        };
        void check();
        const interval = setInterval(check, 15000);
        window.addEventListener('online', check);
        window.addEventListener('offline', check);
        return () => {
            active = false;
            clearInterval(interval);
            window.removeEventListener('online', check);
            window.removeEventListener('offline', check);
        };
    }, []);

    return isOnline;
}
