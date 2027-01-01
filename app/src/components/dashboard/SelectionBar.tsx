import { AnimatePresence, motion } from 'framer-motion';
import { Download, FolderInput, Trash2, X } from 'lucide-react';

interface SelectionBarProps {
    count: number;
    onDownload: () => void;
    onMove: () => void;
    onDelete: () => void;
    onClear: () => void;
}

/** Floating actions for the current selection. */
export function SelectionBar({ count, onDownload, onMove, onDelete, onClear }: SelectionBarProps) {
    return (
        <AnimatePresence>
            {count > 0 && (
                <motion.div
                    key="selection-bar"
                    role="toolbar"
                    aria-label="Selected files"
                    initial={{ opacity: 0, y: 24, scale: 0.94 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 20, scale: 0.94 }}
                    transition={{ type: 'spring', stiffness: 440, damping: 32, mass: 0.7 }}
                    onClick={e => e.stopPropagation()}
                    className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[90] flex items-center gap-1 sm:gap-1.5 rounded-full bg-telegram-ink text-telegram-on-ink pl-4 pr-2 py-2 shadow-[0_12px_30px_rgba(11,17,40,0.35)] whitespace-nowrap text-sm"
                >
                    <span className="font-semibold mr-1 tabular-nums">{count}<span className="hidden sm:inline"> selected</span></span>
                    <button onClick={onDownload} className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-1.5 rounded-full bg-telegram-primary text-telegram-on-primary font-semibold hover:brightness-105 transition">
                        <Download className="w-3.5 h-3.5" /> Download
                    </button>
                    <button onClick={onMove} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full hover:bg-white/15 transition">
                        <FolderInput className="w-3.5 h-3.5" /> Move
                    </button>
                    <button onClick={onDelete} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full hover:bg-red-500/25 transition">
                        <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                    <button onClick={onClear} aria-label="Clear selection" className="p-1.5 rounded-full hover:bg-white/15 transition"><X className="w-4 h-4" /></button>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
