import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, LayoutGrid, List, Sun, Moon, Menu, Search, X, CopyMinus } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTheme } from '../../context/ThemeContext';
import { CATEGORIES, Category } from '../../fileTypes';

interface TopBarProps {
    accountInitial: string;
    profilePhotoUrl?: string | null;
    category: Category;
    onCategoryChange: (category: Category) => void;
    onDownloadFolder: () => void;
    viewMode: 'grid' | 'list';
    setViewMode: (mode: 'grid' | 'list') => void;
    searchTerm: string;
    onSearchChange: (term: string) => void;
    onToggleSidebar: () => void;
    onDeduplicate: () => void;
}

const iconButton = 'p-2 rounded-full text-telegram-text hover:bg-telegram-hover transition-colors';
const iconSpring = { type: 'spring' as const, stiffness: 320, damping: 26, mass: 0.75 };
const pillSpring = { type: 'spring' as const, stiffness: 260, damping: 28, mass: 0.9 };

export function TopBar({
    accountInitial, profilePhotoUrl, category, onCategoryChange, onDownloadFolder, viewMode, setViewMode,
    searchTerm, onSearchChange, onToggleSidebar, onDeduplicate
}: TopBarProps) {
    const { theme, toggleTheme } = useTheme();
    const trackRef = useRef<HTMLDivElement>(null);
    const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
    const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({ left: 0, width: 0, ready: false });

    useLayoutEffect(() => {
        const measure = () => {
            const btn = btnRefs.current[category];
            const track = trackRef.current;
            if (!btn || !track) return;
            setPill({ left: btn.offsetLeft, width: btn.offsetWidth, ready: true });
        };
        measure();
        const ro = new ResizeObserver(measure);
        if (trackRef.current) ro.observe(trackRef.current);
        window.addEventListener('resize', measure);
        return () => {
            ro.disconnect();
            window.removeEventListener('resize', measure);
        };
    }, [category]);

    // Gently scroll the active pill into view on narrow screens
    useEffect(() => {
        btnRefs.current[category]?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }, [category]);

    return (
        <header className="shrink-0 flex flex-wrap items-center gap-2 md:gap-3 px-3 md:px-6 pt-9 md:pt-4 pb-2" onClick={e => e.stopPropagation()}>
            <button onClick={onToggleSidebar} aria-label="Open menu" className="order-1 float !rounded-full h-12 flex items-center gap-2 pl-3 pr-3 md:pr-4 hover:brightness-[0.98] transition">
                <Menu className="w-5 h-5" />
                <img src="/logo.svg" alt="" className="w-7 h-7" />
                <span className="hidden md:inline text-sm font-bold whitespace-nowrap">Telegram Drive</span>
            </button>

            <nav aria-label="File types" className="order-4 xl:order-2 w-full xl:w-auto min-w-0">
                <div
                    ref={trackRef}
                    className="float !rounded-full h-12 inline-flex max-w-full items-center gap-0.5 px-1.5 overflow-x-auto no-scrollbar relative"
                >
                    {pill.ready && (
                        <motion.span
                            aria-hidden="true"
                            initial={false}
                            animate={{ x: pill.left, width: pill.width }}
                            transition={pillSpring}
                            className="absolute left-0 top-1.5 bottom-1.5 rounded-full bg-telegram-ink shadow-sm pointer-events-none will-change-[transform,width]"
                        />
                    )}
                    {CATEGORIES.map(c => {
                        const active = category === c.id;
                        return (
                            <button
                                key={c.id}
                                ref={el => { btnRefs.current[c.id] = el; }}
                                onClick={() => onCategoryChange(c.id)}
                                aria-pressed={active}
                                className={`relative z-10 px-3.5 py-1.5 rounded-full text-sm whitespace-nowrap transition-colors duration-300 ease-out select-none ${active ? 'text-telegram-on-ink font-semibold' : 'text-telegram-text hover:text-telegram-primary'}`}
                            >
                                {c.label}
                            </button>
                        );
                    })}
                </div>
            </nav>

            <div className="order-3 md:order-2 xl:order-3 w-full md:w-auto md:flex-1 min-w-0 relative">
                <Search className="w-4 h-4 absolute left-4 top-1/2 -translate-y-1/2 text-telegram-subtext pointer-events-none" />
                <input
                    type="text"
                    placeholder="Search files..."
                    aria-label="Search files"
                    className="w-full float !rounded-full h-12 pl-11 pr-10 text-sm placeholder:text-telegram-subtext focus:outline-none focus:!border-telegram-primary transition-colors"
                    value={searchTerm}
                    onChange={(e) => onSearchChange(e.target.value)}
                />
                {searchTerm && (
                    <button onClick={() => onSearchChange('')} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-telegram-subtext hover:text-telegram-text">
                        <X className="w-4 h-4" />
                    </button>
                )}
            </div>

            <div className="order-2 md:order-3 xl:order-4 ml-auto float !rounded-full h-12 flex items-center gap-0.5 px-1.5">
                <button onClick={() => setViewMode(viewMode === 'grid' ? 'list' : 'grid')} className={iconButton} title="Toggle Layout" aria-label="Toggle Layout">
                    <AnimatePresence mode="wait" initial={false}>
                        <motion.span
                            key={viewMode}
                            initial={{ opacity: 0, scale: 0.72, rotate: -18 }}
                            animate={{ opacity: 1, scale: 1, rotate: 0 }}
                            exit={{ opacity: 0, scale: 0.72, rotate: 18 }}
                            transition={iconSpring}
                            className="flex items-center justify-center"
                        >
                            {viewMode === 'grid' ? <List className="w-5 h-5" /> : <LayoutGrid className="w-5 h-5" />}
                        </motion.span>
                    </AnimatePresence>
                </button>
                <button onClick={onDownloadFolder} className={iconButton} title="Download Folder" aria-label="Download all shown files">
                    <Download className="w-5 h-5" />
                </button>
                <button onClick={onDeduplicate} className={iconButton} title="Clean Duplicates" aria-label="Clean Duplicates">
                    <CopyMinus className="w-5 h-5" />
                </button>
                <button onClick={toggleTheme} className={iconButton} title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'} aria-label="Toggle theme">
                    <AnimatePresence mode="wait" initial={false}>
                        <motion.span
                            key={theme}
                            initial={{ opacity: 0, scale: 0.65, rotate: -90 }}
                            animate={{ opacity: 1, scale: 1, rotate: 0 }}
                            exit={{ opacity: 0, scale: 0.65, rotate: 90 }}
                            transition={iconSpring}
                            className="flex items-center justify-center"
                        >
                            {theme === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
                        </motion.span>
                    </AnimatePresence>
                </button>
                <button
                    onClick={onToggleSidebar}
                    aria-label="Account"
                    className="ml-1 w-9 h-9 rounded-full bg-telegram-primary text-telegram-on-primary font-bold text-sm shrink-0 hover:brightness-105 transition overflow-hidden flex items-center justify-center ring-1 ring-telegram-border"
                >
                    {profilePhotoUrl ? (
                        <img src={profilePhotoUrl} alt="Profile" className="w-full h-full object-cover" />
                    ) : (
                        accountInitial
                    )}
                </button>
            </div>
        </header>
    );
}
