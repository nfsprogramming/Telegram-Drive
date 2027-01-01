import { Upload, SearchX } from 'lucide-react';

interface EmptyStateProps {
    onUpload: () => void;
    isSearch?: boolean;
    message?: string;
}

export function EmptyState({ onUpload, isSearch, message }: EmptyStateProps) {
    const searchKeys = navigator.userAgent.includes('Mac') ? 'Cmd + F' : 'Ctrl + F';
    if (message) {
        return <p className="py-16 text-center text-telegram-subtext">{message}</p>;
    }
    if (isSearch) {
        return (
            <div className="flex flex-col items-center justify-center py-8 px-8 text-center">
                <SearchX className="w-10 h-10 mb-3 text-telegram-subtext" />
                <h3 className="text-lg font-semibold text-telegram-text mb-1">No matching files</h3>
                <p className="text-sm text-telegram-subtext">Try a different word from the file name.</p>
            </div>
        );
    }
    return (
        <div className="flex flex-col items-center justify-center py-8 px-8 text-center">
            {/* Custom SVG Illustration */}
            <svg
                className="w-36 h-36 mb-4"
                viewBox="0 0 200 200"
                fill="none"
            >
                {/* Cloud shape - Light: Blue-ish tint, Dark: Subtle overlay */}
                <ellipse cx="100" cy="120" rx="70" ry="40" className="fill-telegram-primary/10 dark:fill-telegram-primary/5 opacity-50 dark:opacity-30" />

                {/* Folder base - Light: White with Blue Border, Dark: Dark Blue with Border */}
                <path
                    d="M40 80 L40 140 C40 145 44 150 50 150 L150 150 C156 150 160 145 160 140 L160 80 Z"
                    className="fill-telegram-surface stroke-telegram-primary/40"
                    strokeWidth="1"
                />

                {/* Folder tab */}
                <path
                    d="M40 80 L40 70 C40 65 44 60 50 60 L80 60 L90 70 L90 80 Z"
                    className="fill-telegram-surface stroke-telegram-primary/40"
                    strokeWidth="1"
                />

                {/* Plus icon in center */}
                <circle cx="100" cy="110" r="20" className="fill-telegram-primary/10 stroke-telegram-primary/50" strokeWidth="2" strokeDasharray="4 2" />
                <path d="M100 100 L100 120 M90 110 L110 110" className="stroke-telegram-primary" strokeWidth="2" strokeLinecap="round" />

                {/* Floating documents */}
                <g className="animate-pulse">
                    <rect x="130" y="50" width="25" height="30" rx="3" className="fill-telegram-primary" />
                    <rect x="135" y="56" width="15" height="2" rx="1" className="fill-white/80" />
                    <rect x="135" y="62" width="12" height="2" rx="1" className="fill-white/80" />
                </g>

                <g opacity="0.6">
                    <rect x="45" y="40" width="20" height="25" rx="3" className="fill-telegram-ink" />
                    <rect x="49" y="45" width="12" height="2" rx="1" className="fill-white/80" />
                    <rect x="49" y="50" width="8" height="2" rx="1" className="fill-white/80" />
                </g>
            </svg>

            <h3 className="text-xl font-semibold text-telegram-text mb-2">
                This folder is empty
            </h3>
            <p className="text-telegram-subtext text-sm mb-6 max-w-xs">
                Upload files from your device to keep them in this folder.
            </p>

            <button
                onClick={onUpload}
                className="inline-flex items-center gap-2 px-6 py-3 bg-telegram-primary text-telegram-on-primary font-medium rounded-full hover:bg-telegram-primary/90 transition-all hover:scale-105 shadow-lg shadow-telegram-primary/20"
            >
                <Upload className="w-5 h-5" />
                Upload Files
            </button>

            <p className="text-xs text-telegram-subtext mt-6">
                Tip: Use <kbd className="px-1.5 py-0.5 bg-telegram-hover rounded text-telegram-subtext">{searchKeys}</kbd> to search
            </p>
        </div>
    );
}
