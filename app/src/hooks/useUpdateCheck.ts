import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';

const LATEST = 'https://api.github.com/repos/nfsprogramming/Telegram-Drive/releases/latest';
const RELEASES = 'https://github.com/nfsprogramming/Telegram-Drive/releases';

const parts = (version: string) => (version.match(/\d+(\.\d+)*/)?.[0] ?? '0').split('.').map(Number);

export const isNewer = (latest: string, current: string) => {
    const a = parts(latest);
    const b = parts(current);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0) return diff > 0;
    }
    return false;
};

/**
 * Tells the user about a newer release. It only links to the download page:
 * installing automatically would need release signing keys.
 */
export function useUpdateCheck() {
    const [update, setUpdate] = useState<{ version: string; url: string } | null>(null);

    useEffect(() => {
        let cancelled = false;
        const timer = setTimeout(async () => {
            try {
                const response = await fetch(LATEST);
                if (!response.ok) return;
                const release = await response.json();
                const current = await getVersion();
                if (!cancelled && isNewer(String(release.tag_name), current)) {
                    setUpdate({ version: String(release.tag_name).replace(/^\D+/, ''), url: RELEASES });
                }
            } catch {
                // Offline or rate limited: try again at the next start.
            }
        }, 5000);
        return () => { cancelled = true; clearTimeout(timer); };
    }, []);

    return { update, dismiss: () => setUpdate(null) };
}
