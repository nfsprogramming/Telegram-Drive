import { useState } from 'react';
import { Upload, Folder, FolderPlus, HardDrive, Lock } from 'lucide-react';
import { TelegramFolder } from '../../types';
import { isVaultFolder } from '../../hooks/useTelegramConnection';

interface HeroProps {
    folders: TelegramFolder[];
    unlockedVaults: Set<number>;
    activeFolderId: number | null;
    searchTerm: string;
    onOpenFolder: (folder: TelegramFolder | null) => void;
    onNewFolder: () => void;
    onUpload: () => void;
    onLockVault: (folderId: number) => void;
    onDrop: (e: React.DragEvent, folderId: number | null) => void;
}

const folderLabel = (name: string) => name.replace('🔒', '').replace('[TD]', '').trim();

/** Headline, upload button and the folder cards shown above the files. */
export function Hero({ folders, unlockedVaults, activeFolderId, searchTerm, onOpenFolder, onNewFolder, onUpload, onLockVault, onDrop }: HeroProps) {
    const [over, setOver] = useState<number | 'root' | null>(null);
    const active = folders.find(f => f.id === activeFolderId);

    const card = (key: number | 'root', folder: TelegramFolder | null) => {
        const selected = (folder?.id ?? null) === activeFolderId;
        const vault = !!folder && isVaultFolder(folder);
        const Icon = !folder ? HardDrive : vault && !unlockedVaults.has(folder.id) ? Lock : Folder;
        return (
            <button
                key={key}
                onClick={() => onOpenFolder(folder)}
                onDragOver={e => { e.preventDefault(); e.stopPropagation(); setOver(key); }}
                onDragLeave={() => setOver(null)}
                onDrop={e => { e.preventDefault(); e.stopPropagation(); setOver(null); onDrop(e, folder?.id ?? null); }}
                aria-current={selected ? 'true' : undefined}
                className={`float !rounded-[1.25rem] shrink-0 w-36 md:w-44 p-3 md:p-4 text-left transition hover:-translate-y-0.5 ${selected ? '!bg-telegram-ink !text-telegram-on-ink' : ''} ${over === key ? '!border-telegram-primary ring-2 ring-telegram-primary' : ''}`}
            >
                <Icon className="w-6 h-6 mb-2" style={{ color: 'var(--color-telegram-primary)' }} />
                <span className="block text-sm font-semibold truncate">{folder ? folderLabel(folder.name) : 'Saved Messages'}</span>
                <span className="block text-[11px] opacity-70">{!folder ? 'Your drive' : vault ? 'Encrypted vault' : 'Folder'}</span>
            </button>
        );
    };

    return (
        <section className="mb-5 space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-end justify-between gap-4">
                <h1 className="text-3xl md:text-4xl font-extrabold tracking-tight leading-[1.05] break-words min-w-0">
                    {searchTerm ? <>results for “{searchTerm}”</>
                        : active ? folderLabel(active.name)
                            : <>your files,<br />always close</>}
                    <span style={{ color: 'var(--color-telegram-primary)' }}>.</span>
                </h1>
                {active && isVaultFolder(active) && unlockedVaults.has(active.id) && (
                    <button onClick={() => onLockVault(active.id)} className="float !rounded-full shrink-0 ml-auto flex items-center gap-2 h-12 px-5 font-semibold">
                        <Lock className="w-4 h-4" /> Lock vault
                    </button>
                )}
                <button onClick={onUpload} className="shrink-0 hidden sm:flex items-center gap-2 h-12 px-6 rounded-full bg-telegram-primary text-telegram-on-primary font-bold shadow-[var(--float-shadow)] hover:brightness-105 transition">
                    <Upload className="w-4 h-4" /> Upload
                </button>
            </div>

            <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-2 px-2 py-2">
                {card('root', null)}
                {folders.map(f => card(f.id, f))}
                <button onClick={onNewFolder} className="shrink-0 w-32 md:w-36 rounded-[1.25rem] border-2 border-dashed border-telegram-subtext/40 flex flex-col items-center justify-center gap-1 text-sm font-medium hover:bg-telegram-hover transition">
                    <FolderPlus className="w-5 h-5" /> New folder
                </button>
            </div>
        </section>
    );
}
