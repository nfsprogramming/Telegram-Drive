import { Download, X } from 'lucide-react';
import { open } from '@tauri-apps/plugin-shell';
import { useUpdateCheck } from '../hooks/useUpdateCheck';

export function UpdateBanner() {
    const { update, dismiss } = useUpdateCheck();
    if (!update) return null;

    return (
        <div role="status" className="fixed bottom-20 left-4 z-[120] flex items-center gap-3 rounded-xl border border-telegram-border bg-telegram-surface px-4 py-3 shadow-2xl">
            <span className="text-sm text-telegram-text">Version {update.version} is available</span>
            <button onClick={() => void open(update.url)} className="flex items-center gap-1.5 rounded-lg bg-telegram-primary px-3 py-1.5 text-sm font-medium text-telegram-on-primary hover:brightness-110">
                <Download className="w-4 h-4" /> Download
            </button>
            <button onClick={dismiss} aria-label="Dismiss" className="text-telegram-subtext hover:text-telegram-text">
                <X className="w-4 h-4" />
            </button>
        </div>
    );
}
