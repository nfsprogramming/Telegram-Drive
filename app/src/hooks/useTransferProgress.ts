import { useEffect, Dispatch, SetStateAction } from 'react';
import { listen } from '@tauri-apps/api/event';

interface ProgressPayload {
    id: string;
    percent: number;
    uploaded_bytes: number;
    total_bytes: number;
    speed_bytes_per_sec: number;
}

export function useTransferProgress<T extends { id: string }>(event: string, setQueue: Dispatch<SetStateAction<T[]>>) {
    useEffect(() => {
        // Keep the promise: unmounting before it resolves must still unsubscribe.
        const subscription = listen<ProgressPayload>(event, ({ payload }) => {
            setQueue(q => q.map(i => i.id === payload.id ? {
                ...i,
                progress: payload.percent,
                uploadedBytes: payload.uploaded_bytes,
                totalBytes: payload.total_bytes,
                speedBytesPerSec: payload.speed_bytes_per_sec,
            } : i));
        });
        return () => { void subscription.then(unlisten => unlisten()); };
    }, [event, setQueue]);
}
