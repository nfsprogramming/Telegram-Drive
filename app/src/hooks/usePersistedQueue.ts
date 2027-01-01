import { useEffect, useState } from 'react';
import type { Store } from '@tauri-apps/plugin-store';
import { toast } from 'sonner';

/**
 * A transfer queue whose unfinished items survive restarts. Stored per account,
 * so one account's transfers can never run against another.
 */
export function usePersistedQueue<T extends { status: string }>(
    store: Store | null,
    key: string | null,
    activeStatus: T['status'],
    label: string,
) {
    const [queue, setQueue] = useState<T[]>([]);
    const [loadedKey, setLoadedKey] = useState<string | null>(null);

    useEffect(() => {
        if (!store || !key) return;
        let cancelled = false;
        store.get<T[]>(key).then(saved => {
            if (cancelled) return;
            if (saved?.length) {
                setQueue(current => [...saved, ...current]);
                toast.info(`Restored ${saved.length} unfinished ${label}`);
            }
            setLoadedKey(key);
        });
        return () => { cancelled = true; };
    }, [store, key, label]);

    useEffect(() => {
        if (!store || !key || loadedKey !== key) return;
        const unfinished = queue
            .filter(i => i.status === 'pending' || i.status === activeStatus)
            .map(i => ({ ...i, status: 'pending' }));
        store.set(key, unfinished).then(() => store.save());
    }, [store, key, loadedKey, queue, activeStatus]);

    return [queue, setQueue] as const;
}

export const newTransferId = () => crypto.randomUUID();
