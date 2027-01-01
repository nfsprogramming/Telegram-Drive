import { createContext, useContext, useState, useRef, useCallback, useEffect, useMemo, ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';

interface ConfirmOptions {
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    variant?: 'danger' | 'info';
}

interface ConfirmContextType {
    confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const ConfirmContext = createContext<ConfirmContextType | undefined>(undefined);

export function ConfirmProvider({ children }: { children: ReactNode }) {
    const [options, setOptions] = useState<ConfirmOptions | null>(null);
    const resolver = useRef<((value: boolean) => void) | null>(null);

    const close = useCallback((result: boolean) => {
        resolver.current?.(result);
        resolver.current = null;
        setOptions(null);
    }, []);

    // Stable identity: effects that depend on `confirm` must not re-run when a dialog opens.
    const confirm = useCallback((opts: ConfirmOptions) => {
        resolver.current?.(false);
        setOptions(opts);
        return new Promise<boolean>(resolve => { resolver.current = resolve; });
    }, []);

    useEffect(() => {
        if (!options) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                close(false);
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [options, close]);

    const value = useMemo(() => ({ confirm }), [confirm]);
    const danger = options?.variant === 'danger';

    return (
        <ConfirmContext.Provider value={value}>
            {children}
            {options && (
                <div className="fixed inset-0 z-[300] flex items-center justify-center bg-[#0b1128]/55 backdrop-blur-sm p-4 animate-fade-overlay" onClick={e => { e.stopPropagation(); close(false); }}>
                    <div
                        role="alertdialog"
                        aria-modal="true"
                        aria-label={options.title}
                        className="float p-6 w-full max-w-sm shadow-2xl animate-pop-in"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className={`w-11 h-11 rounded-full flex items-center justify-center mb-4 ${danger ? 'bg-red-500/15 text-telegram-danger' : 'bg-telegram-primary/15 text-telegram-primary'}`}>
                            {danger ? <AlertTriangle className="w-5 h-5" /> : <Info className="w-5 h-5" />}
                        </div>
                        <h3 className="text-lg font-semibold text-telegram-text mb-1">{options.title}</h3>
                        <p className="text-telegram-subtext text-sm mb-6 whitespace-pre-line break-words">{options.message}</p>
                        <div className="flex justify-end gap-2">
                            <button onClick={() => close(false)} className="px-4 py-2 rounded-full text-sm font-medium bg-telegram-tile border border-telegram-border hover:bg-telegram-hover text-telegram-text transition">
                                {options.cancelText || 'Cancel'}
                            </button>
                            <button
                                autoFocus
                                onClick={() => close(true)}
                                className={`px-4 py-2 rounded-full text-sm font-semibold transition ${danger ? 'bg-red-600 hover:bg-red-500 text-white' : 'bg-telegram-primary text-telegram-on-primary hover:brightness-105'}`}
                            >
                                {options.confirmText || 'Confirm'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </ConfirmContext.Provider>
    );
}

export const useConfirm = () => {
    const context = useContext(ConfirmContext);
    if (!context) throw new Error('useConfirm must be used within a ConfirmProvider');
    return context;
};
