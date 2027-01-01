import { useState, useEffect } from 'react';
import { HardDrive, Folder, Plus, RefreshCw, LogOut, ArrowUp, ArrowDown } from 'lucide-react';

import { SidebarItem } from './SidebarItem';
import { BandwidthWidget } from './BandwidthWidget';
import { invoke } from '../../api';
import { toast } from 'sonner';
import { TelegramFolder, BandwidthStats, TelegramAccount } from '../../types';
import { Menu, Transition } from '@headlessui/react';
import { Fragment } from 'react';
import { Trash2 } from 'lucide-react';

interface SidebarProps {
    folders: TelegramFolder[];
    unlockedVaults: Set<number>;
    handleUnlockVault: (folderId: number, password: string) => Promise<boolean>;
    handleLockVault: (folderId: number) => Promise<void>;
    activeFolderId: number | null;
    setActiveFolderId: (id: number | null) => void;
    onDrop: (e: React.DragEvent, folderId: number | null) => void;
    onDelete: (id: number, name: string) => void;
    onCreate: (name: string, password?: string) => Promise<void>;
    isSyncing: boolean;
    isConnected: boolean;
    isReady: boolean;
    onSync: () => void;
    onLogout: () => void;
    bandwidth: BandwidthStats | null;
    accounts: TelegramAccount[];
    activeAccountId: string | null;
    profilePhotoUrl?: string | null;
    onSwitchAccount: (id: string) => void;
    onAddAccount: () => void;
    onRemoveAccount: (id: string) => void;
    isOpen: boolean;
    onClose: () => void;
    /** A locked vault picked on the main screen: ask for its password here. */
    promptUnlockId: number | null;
    /** Bumped when "New folder" is pressed on the main screen. */
    newFolderRequest: number;
}

export function Sidebar({
    folders, unlockedVaults, handleUnlockVault, handleLockVault, activeFolderId, setActiveFolderId, onDrop, onDelete, onCreate,
    isSyncing, isConnected, isReady, onSync, onLogout, bandwidth,
    accounts, activeAccountId, profilePhotoUrl, onSwitchAccount, onAddAccount, onRemoveAccount,
    isOpen, onClose, promptUnlockId, newFolderRequest
}: SidebarProps) {
    const [showNewFolderInput, setShowNewFolderInput] = useState(false);
    const [newFolderName, setNewFolderName] = useState('');
    const [newFolderPassword, setNewFolderPassword] = useState('');
    const [isVault, setIsVault] = useState(false);
    const [unlockPromptId, setUnlockPromptId] = useState<number | null>(null);
    const [unlockPassword, setUnlockPassword] = useState('');
    const [totalStorage, setTotalStorage] = useState<number | null>(null);
    const [isCalculatingStorage, setIsCalculatingStorage] = useState(false);

    useEffect(() => {
        if (promptUnlockId === null) return;
        setUnlockPromptId(promptUnlockId);
        setUnlockPassword('');
    }, [promptUnlockId]);

    useEffect(() => {
        if (newFolderRequest > 0) setShowNewFolderInput(true);
    }, [newFolderRequest]);

    // Nothing typed into the drawer should survive closing it, least of all a vault password.
    useEffect(() => {
        if (isOpen) return;
        setUnlockPromptId(null);
        setUnlockPassword('');
        setShowNewFolderInput(false);
        setNewFolderName('');
        setNewFolderPassword('');
        setIsVault(false);
    }, [isOpen]);

    // Adding up storage walks every chat, so it only runs when asked.
    const fetchStorage = () => {
        setIsCalculatingStorage(true);
        invoke<number>('cmd_get_total_storage')
            .then(setTotalStorage)
            .catch(() => toast.error('Could not calculate storage used. Try again in a moment.'))
            .finally(() => setIsCalculatingStorage(false));
    };

    useEffect(() => setTotalStorage(null), [activeAccountId]);

    const formatSize = (bytes: number) => {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
    };

    const submitCreate = async () => {
        if (!newFolderName.trim()) return;
        // Without this an "encrypted" folder would silently be created unencrypted.
        if (isVault && !newFolderPassword) {
            toast.error('Enter a password for the vault.');
            return;
        }
        try {
            await onCreate(newFolderName, isVault ? newFolderPassword : undefined);
            setNewFolderName("");
            setNewFolderPassword("");
            setIsVault(false);
            setShowNewFolderInput(false);
        } catch {
            // handled by parent
        }
    }

    return (
        <>
            <div
                className={`fixed inset-0 bg-[#0b1128]/45 backdrop-blur-[2px] z-40 transition-opacity duration-300 ${isOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
                onClick={onClose}
            />

            <aside
                aria-label="Folders and account"
                aria-hidden={!isOpen}
                className={`fixed top-3 bottom-3 left-3 z-50 w-72 max-w-[calc(100vw-1.5rem)] bg-telegram-bg border border-telegram-border rounded-[1.5rem] shadow-[var(--float-shadow)] overflow-hidden flex flex-col pt-6 md:pt-0
                    transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform
                    ${isOpen ? 'translate-x-0 pointer-events-auto' : '-translate-x-[calc(100%+1.5rem)] pointer-events-none'}`}
                onClick={e => e.stopPropagation()}
            >
                <div className="p-4 flex items-center justify-between border-b border-telegram-border">
                <div className="flex items-center gap-2">
                    <img src="/logo.svg" className="w-8 h-8 drop-shadow-sm" alt="Logo" />
                    <span className="font-bold text-lg text-telegram-text tracking-tight">Telegram Drive</span>
                </div>
            </div>
            
            <div className="px-3 py-3 border-b border-telegram-border relative z-10">
                <Menu as="div" className="relative inline-block text-left w-full">
                    <div>
                        <Menu.Button className="inline-flex w-full justify-between items-center rounded-2xl bg-telegram-surface px-3 py-2 text-sm font-medium text-telegram-text hover:brightness-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-telegram-primary border border-telegram-border shadow-sm transition gap-2.5">
                            <div className="w-8 h-8 rounded-full bg-telegram-primary text-telegram-on-primary font-bold text-xs shrink-0 overflow-hidden flex items-center justify-center border border-telegram-border">
                                {profilePhotoUrl ? (
                                    <img src={profilePhotoUrl} alt="Profile" className="w-full h-full object-cover" />
                                ) : (
                                    (accounts.find(a => a.id === activeAccountId)?.first_name || accounts.find(a => a.id === activeAccountId)?.phone || 'A').charAt(0).toUpperCase()
                                )}
                            </div>
                            <div className="flex flex-col items-start min-w-0 flex-1">
                                <span className="truncate font-semibold w-full text-left">{accounts.find(a => a.id === activeAccountId)?.first_name || accounts.find(a => a.id === activeAccountId)?.phone || 'Account'}</span>
                                <span className="text-xs text-telegram-subtext truncate w-full text-left">{accounts.find(a => a.id === activeAccountId)?.phone || ''}</span>
                            </div>
                            <RefreshCw className="w-3 h-3 opacity-50 shrink-0" />
                        </Menu.Button>
                    </div>
                    <Transition
                        as={Fragment}
                        enter="transition ease-out duration-100"
                        enterFrom="transform opacity-0 scale-95"
                        enterTo="transform opacity-100 scale-100"
                        leave="transition ease-in duration-75"
                        leaveFrom="transform opacity-100 scale-100"
                        leaveTo="transform opacity-0 scale-95"
                    >
                        <Menu.Items className="absolute right-0 mt-2 w-full origin-top-right divide-y divide-telegram-border rounded-md bg-telegram-surface shadow-lg ring-1 ring-black/5 focus:outline-none border border-telegram-border overflow-hidden">
                            <div className="p-1">
                                {accounts.map((account) => (
                                    <Menu.Item key={account.id}>
                                        {({ active }) => (
                                            <div className={`group flex w-full items-center justify-between rounded-md px-2 py-1 ${active ? 'bg-telegram-hover text-telegram-text' : 'text-telegram-subtext'}`}>
                                                <button
                                                    onClick={() => onSwitchAccount(account.id)}
                                                    className={`flex-1 text-left min-w-0 ${account.id === activeAccountId ? 'font-bold' : ''}`}
                                                >
                                                    <div className="text-sm truncate">{account.first_name || account.phone}</div>
                                                    {account.first_name && <div className="text-xs text-telegram-subtext truncate">{account.phone}</div>}
                                                </button>
                                                <button
                                                    onClick={(e) => { e.stopPropagation(); onRemoveAccount(account.id); }}
                                                    className="p-1 text-telegram-danger hover:text-telegram-danger opacity-0 group-hover:opacity-100 transition-opacity rounded hover:bg-telegram-hover"
                                                    title="Remove Account"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        )}
                                    </Menu.Item>
                                ))}
                            </div>
                            <div className="p-1">
                                <Menu.Item>
                                    {({ active }) => (
                                        <button
                                            onClick={onAddAccount}
                                            className={`${
                                                active ? 'bg-telegram-hover text-telegram-text' : 'text-telegram-subtext'
                                            } group flex w-full items-center rounded-md px-2 py-2 text-sm text-telegram-primary`}
                                        >
                                            <Plus className="w-4 h-4 mr-2" />
                                            Add Account
                                        </button>
                                    )}
                                </Menu.Item>
                            </div>
                        </Menu.Items>
                    </Transition>
                </Menu>
            </div>

            {/* Scrollable folder list */}
            <nav className="flex-1 px-2 py-4 space-y-1 overflow-y-auto min-h-0">
                <SidebarItem
                    icon={HardDrive}
                    label="Saved Messages"
                    active={activeFolderId === null}
                    onClick={() => setActiveFolderId(null)}
                    onDrop={(e: React.DragEvent) => onDrop(e, null)}
                    folderId={null}
                />
                {folders.map(folder => {
                    const isVaultFolder = folder.name.includes('🔒');
                    const isUnlocked = unlockedVaults.has(folder.id);
                    const isPrompting = unlockPromptId === folder.id;

                    return (
                        <div key={folder.id} className="flex flex-col">
                            <SidebarItem
                                icon={Folder}
                                label={folder.name.replace('[TD]', '').trim()}
                                active={activeFolderId === folder.id}
                                onClick={() => {
                                    if (isVaultFolder && !isUnlocked) {
                                        if (isPrompting) {
                                            setUnlockPromptId(null);
                                        } else {
                                            setUnlockPromptId(folder.id);
                                            setUnlockPassword('');
                                        }
                                    } else {
                                        setActiveFolderId(folder.id);
                                    }
                                }}
                                onDrop={(e: React.DragEvent) => onDrop(e, folder.id)}
                                onDelete={() => onDelete(folder.id, folder.name)}
                                folderId={folder.id}
                            />
                            {isVaultFolder && isUnlocked && activeFolderId === folder.id && (
                                <button 
                                    onClick={(e) => { e.stopPropagation(); handleLockVault(folder.id); }}
                                    className="ml-8 mt-1 text-xs text-telegram-danger hover:text-telegram-danger flex items-center gap-1 w-fit"
                                >
                                    Lock Vault
                                </button>
                            )}
                            {isPrompting && (
                                <div className="mt-1 ml-4 pl-3 py-1.5 border-l-2 border-telegram-border/50 animate-fade-in flex flex-col gap-2">
                                    <input
                                        autoFocus
                                        type="password"
                                        className="w-full bg-telegram-surface border border-telegram-border rounded-lg px-2.5 py-1.5 text-sm text-telegram-text focus:outline-none focus:ring-1 focus:ring-telegram-primary"
                                        placeholder="Vault Password"
                                        value={unlockPassword}
                                        onChange={e => setUnlockPassword(e.target.value)}
                                        onKeyDown={async (e) => {
                                            if (e.key === 'Enter' && unlockPassword) {
                                                const success = await handleUnlockVault(folder.id, unlockPassword);
                                                if (success) {
                                                    setUnlockPromptId(null);
                                                    setUnlockPassword('');
                                                    setActiveFolderId(folder.id);
                                                }
                                            }
                                        }}
                                    />
                                    <div className="flex gap-2">
                                        <button 
                                            onClick={() => { setUnlockPromptId(null); setUnlockPassword(''); }}
                                            className="px-2 py-1 text-xs text-telegram-danger hover:bg-red-400/10 rounded transition-colors"
                                        >
                                            Cancel
                                        </button>
                                        <button 
                                            onClick={async () => {
                                                if (!unlockPassword) return;
                                                const success = await handleUnlockVault(folder.id, unlockPassword);
                                                if (success) {
                                                    setUnlockPromptId(null);
                                                    setUnlockPassword('');
                                                    setActiveFolderId(folder.id);
                                                }
                                            }}
                                            className="px-2 py-1 text-xs text-telegram-primary hover:bg-telegram-primary/10 rounded transition-colors font-medium"
                                        >
                                            Unlock
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </nav>

            {/* Sticky Create Folder section — always visible above the footer */}
            <div className="px-2 pb-2 border-b border-telegram-border">
                {showNewFolderInput ? (
                    <div className="px-3 py-2.5 bg-telegram-surface rounded-xl border border-telegram-border space-y-2 shadow-sm">
                        <input
                            autoFocus
                            type="text"
                            className="w-full bg-telegram-tile border border-telegram-border rounded-lg px-2.5 py-1.5 text-sm text-telegram-text focus:outline-none focus:ring-1 focus:ring-telegram-primary"
                            placeholder="Folder Name"
                            value={newFolderName}
                            onChange={e => setNewFolderName(e.target.value)}
                            onKeyDown={e => e.key === 'Enter' && submitCreate()}
                        />
                        <label className="flex items-center gap-2 text-xs text-telegram-subtext cursor-pointer">
                            <input 
                                type="checkbox" 
                                checked={isVault} 
                                onChange={e => setIsVault(e.target.checked)} 
                                className="rounded border-telegram-border bg-telegram-tile text-telegram-primary focus:ring-telegram-primary"
                            />
                            <span>Encrypted Vault</span>
                        </label>
                        {isVault && (
                            <input
                                type="password"
                                className="w-full bg-telegram-tile border border-telegram-border rounded-lg px-2.5 py-1.5 text-sm text-telegram-text focus:outline-none focus:ring-1 focus:ring-telegram-primary"
                                placeholder="Vault Password"
                                value={newFolderPassword}
                                onChange={e => setNewFolderPassword(e.target.value)}
                                onKeyDown={e => e.key === 'Enter' && submitCreate()}
                            />
                        )}
                        <div className="flex gap-2 pt-1">
                            <button 
                                onClick={() => {
                                    setShowNewFolderInput(false);
                                    setNewFolderName("");
                                    setNewFolderPassword("");
                                    setIsVault(false);
                                }}
                                className="flex-1 px-2 py-1.5 text-xs text-telegram-danger hover:bg-red-400/10 rounded transition-colors"
                            >
                                Cancel
                            </button>
                            <button 
                                onClick={submitCreate}
                                className="flex-1 px-2 py-1.5 text-xs text-telegram-primary hover:bg-telegram-primary/10 rounded transition-colors font-medium"
                            >
                                Create
                            </button>
                        </div>
                    </div>
                ) : (
                    <button
                        onClick={() => setShowNewFolderInput(true)}
                        className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-sm font-medium text-telegram-text bg-telegram-surface/70 hover:bg-telegram-surface transition-colors border border-dashed border-telegram-subtext/40"
                    >
                        <Plus className="w-4 h-4" />
                        Create Folder
                    </button>
                )}
            </div>

            <div className="p-4 border-t border-telegram-border">
                <div className="flex items-center gap-2 text-telegram-subtext text-xs mb-3">
                    <div className={`w-2 h-2 rounded-full ${isConnected ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`}></div>
                    <span>{isConnected ? 'Connected to Telegram' : 'Disconnected from Telegram'}</span>
                </div>

                {bandwidth && (
                    <div className="mb-3 bg-telegram-surface rounded-xl p-3 border border-telegram-border shadow-sm">
                        <div className="flex items-center justify-between text-xs text-telegram-subtext mb-1">
                            <span>Used Today</span>
                            <span className="flex items-center gap-2 text-[11px] tabular-nums">
                                <span className="inline-flex items-center gap-0.5" title="Uploaded today">
                                    <ArrowUp className="w-3 h-3 text-telegram-primary" />
                                    {formatSize(bandwidth.up_bytes || 0)}
                                </span>
                                <span className="inline-flex items-center gap-0.5" title="Downloaded today">
                                    <ArrowDown className="w-3 h-3 text-telegram-primary" />
                                    {formatSize(bandwidth.down_bytes || 0)}
                                </span>
                            </span>
                        </div>
                        <div className="text-sm font-bold text-telegram-text tabular-nums">
                            {formatSize((bandwidth.up_bytes || 0) + (bandwidth.down_bytes || 0))}
                        </div>
                    </div>
                )}

                <div className="flex gap-2">
                    <button
                        onClick={() => onSync()}
                        disabled={isSyncing}
                        className={`flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-telegram-text bg-telegram-surface hover:bg-telegram-hover border border-telegram-border rounded-xl transition-colors shadow-sm ${isSyncing ? 'opacity-50 cursor-not-allowed' : ''}`}
                        title="Scan for existing folders"
                    >
                        <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                        {isSyncing ? 'Syncing...' : 'Sync'}
                    </button>
                    <button
                        onClick={onLogout}
                        className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-telegram-danger bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 rounded-xl transition-colors"
                        title="Sign Out"
                    >
                        <LogOut className="w-3 h-3" />
                        Logout
                    </button>
                </div>

                {isReady && (
                    <BandwidthWidget
                        totalStorage={totalStorage}
                        isCalculating={isCalculatingStorage}
                        onCalculate={fetchStorage}
                    />
                )}
            </div>

        </aside>
        </>
    );
}
