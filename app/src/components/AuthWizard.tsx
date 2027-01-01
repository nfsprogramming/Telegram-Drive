import { useState, useEffect, useRef } from "react";
import { invoke, friendlyError } from "../api";
import { upsertAccount } from "../services/accounts";
import { motion, AnimatePresence } from "framer-motion";
import { Phone, Key, Lock, ArrowRight, Settings, ShieldCheck, Sun, Moon, HelpCircle, ExternalLink, X, Heart, QrCode } from "lucide-react";
import { load } from '@tauri-apps/plugin-store';
import { useTheme } from '../context/ThemeContext';
import { open } from '@tauri-apps/plugin-shell';
import { QRCodeSVG } from 'qrcode.react';

type Step = "setup" | "phone" | "code" | "password";

function AuthThemeToggle() {
    const { theme, toggleTheme } = useTheme();
    return (
        <button
            onClick={toggleTheme}
            className="absolute top-4 right-4 p-3 rounded-full bg-telegram-hover hover:bg-telegram-hover transition-colors z-10"
            title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
        >
            {theme === 'dark' ? (
                <Sun className="w-5 h-5 text-telegram-text" />
            ) : (
                <Moon className="w-5 h-5 text-telegram-text" />
            )}
        </button>
    );
}
export function AuthWizard({ onLogin, isAddingAccount, onCancelAdd }: { onLogin: () => void, isAddingAccount?: boolean, onCancelAdd?: () => void }) {
    const isBrowser = typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window);

    if (isBrowser) {
        return (
            <div className="flex flex-col items-center justify-center h-full max-w-lg mx-auto p-8 text-center">
                <div className="w-20 h-20 bg-red-500/20 rounded-full flex items-center justify-center mb-6">
                    <ShieldCheck className="w-10 h-10 text-telegram-danger" />
                </div>
                <h1 className="text-2xl font-bold text-telegram-text mb-4">Desktop App Required</h1>
                <p className="text-telegram-subtext mb-6 leading-relaxed">
                    You are viewing the internal development server in a browser.
                    This application cannot function here because it requires access to the system backend (Rust).
                </p>
                <div className="p-4 bg-telegram-surface rounded-xl border border-telegram-border text-sm text-telegram-subtext">
                    Please open the <strong>Telegram Drive</strong> window in your OS taskbar/dock to continue.
                </div>
            </div>
        )
    }

    const [step, setStep] = useState<Step>("setup");
    const [loading, setLoading] = useState(false);

    const [apiId, setApiId] = useState("");
    const [apiHash, setApiHash] = useState("");
    const [sessionName] = useState(() => Date.now().toString());

    const [phone, setPhone] = useState("");
    const [code, setCode] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [floodWait, setFloodWait] = useState<number | null>(null);
    const [showHelp, setShowHelp] = useState(false);
    const [showDonate, setShowDonate] = useState(false);
    const [loginMethod, setLoginMethod] = useState<'phone' | 'qr'>('phone');
    const [qrUrl, setQrUrl] = useState<string | null>(null);
    const [qrPolling, setQrPolling] = useState(false);
    const qrActiveRef = useRef(false);


    useEffect(() => {
        if (!floodWait) return;
        const interval = setInterval(() => {
            setFloodWait(prev => {
                if (prev === null || prev <= 1) return null;
                return prev - 1;
            });
        }, 1000);
        return () => clearInterval(interval);
    }, [floodWait]);

    useEffect(() => {
        const initStore = async () => {
            try {
                const store = await load('config.json');
                const savedId = await store.get<string>('api_id');
                const savedHash = await store.get<string>('api_hash');

                if (savedId && savedHash) {
                    setApiId(savedId);
                    setApiHash(savedHash);
                }
            } catch {
                // config not found, starting fresh
            }
        };
        initStore();
    }, [isAddingAccount]);

    const saveCredentials = async (id: string, hash: string) => {
        try {
            const store = await load('config.json');
            await store.set('api_id', id);
            await store.set('api_hash', hash);
            await store.save();
        } catch {
            // store write failure, non-critical
        }
    };

    /**
     * Records the signed-in account and opens the dashboard. Needs the real
     * Telegram user id, so a failure is shown rather than guessed around.
     */
    const finishLogin = async () => {
        try {
            const getMe = () => invoke<{ id: number; phone: string; first_name: string }>('cmd_get_me');
            const me = await getMe().catch(async () => {
                await new Promise(r => setTimeout(r, 1500));
                return getMe();
            });
            const store = await load('config.json');
            await upsertAccount(store, {
                id: me.id.toString(),
                phone: me.phone || phone,
                session_name: sessionName,
                first_name: me.first_name || '',
            });
            onLogin();
        } catch (e) {
            setError(`Signed in, but the account could not be saved: ${friendlyError(e)}`);
        }
    };

    const showError = (err: unknown) => {
        const seconds = String(err).match(/FLOOD_WAIT_(\d+)/)?.[1];
        if (seconds) setFloodWait(Number(seconds));
        else setError(friendlyError(err));
    };

    const handleSetupSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        const id = apiId.trim();
        const hash = apiHash.trim();
        if (!id || !hash) {
            setError("Both API ID and Hash are required.");
            return;
        }
        if (!/^\d+$/.test(id) || Number(id) > 2147483647) {
            setError("API ID must be the number shown on my.telegram.org.");
            return;
        }
        if (/\s/.test(hash)) {
            setError("API Hash cannot contain spaces.");
            return;
        }
        setApiId(id);
        setApiHash(hash);
        setError(null);
        await saveCredentials(id, hash);
        setStep("phone");
        setLoginMethod('phone');
        setQrUrl(null);
        setQrPolling(false);
    };

    const stopQr = () => {
        qrActiveRef.current = false;
        setQrPolling(false);
        setQrUrl(null);
    };

    /** Fetches a QR token. `silent` is used for the periodic refresh. */
    const handleQrLogin = async (silent = false) => {
        qrActiveRef.current = true;
        if (!silent) {
            setError(null);
            setLoading(true);
        }
        try {
            const url = await invoke<string>("cmd_auth_qr_login", {
                apiId: Number(apiId),
                apiHash,
                sessionName,
            });
            // The user may have left the QR tab while this was in flight.
            if (!qrActiveRef.current) return;

            if (url === "__authorized__") {
                stopQr();
                await finishLogin();
            } else if (url === "__password__") {
                stopQr();
                setStep("password");
            } else {
                setQrUrl(url);
                setQrPolling(true);
            }
        } catch (err) {
            if (!silent && qrActiveRef.current) showError(err);
        } finally {
            if (!silent) setLoading(false);
        }
    };

    // QR polling. Tokens expire after about 30 seconds, so renew them as well.
    useEffect(() => {
        if (!qrPolling) return;
        let busy = false;
        let ticks = 0;
        const interval = setInterval(async () => {
            if (busy) return;
            busy = true;
            try {
                const res = await invoke<{ success: boolean; next_step?: string }>("cmd_auth_qr_poll");
                if (!qrActiveRef.current) return;
                if (res.success) {
                    stopQr();
                    if (res.next_step === "password") setStep("password");
                    else await finishLogin();
                } else if (++ticks % 8 === 0) {
                    await handleQrLogin(true);
                }
            } catch {
                // Transient polling error: keep waiting.
            } finally {
                busy = false;
            }
        }, 3000);
        return () => clearInterval(interval);
    }, [qrPolling]);

    useEffect(() => () => { qrActiveRef.current = false; }, []);

    const handlePhoneSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!phone.trim()) {
            setError("Enter your phone number, including the country code.");
            return;
        }
        setLoading(true);
        setError(null);
        try {
            await invoke("cmd_auth_request_code", { phone, apiId: Number(apiId), apiHash, sessionName });
            setCode("");
            setStep("code");
        } catch (err) {
            showError(err);
        } finally {
            setLoading(false);
        }
    };

    const handleCodeSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError(null);
        try {
            const res = await invoke<{ success: boolean; next_step?: string }>("cmd_auth_sign_in", { code: code.replace(/\s/g, '') });
            if (res.success) {
                await finishLogin();
            } else if (res.next_step === "password") {
                setStep("password");
            } else {
                setError("Unknown error");
            }
        } catch (err: unknown) {
            showError(err);
        } finally {
            setLoading(false);
        }
    };

    const handlePasswordSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setLoading(true);
        setError(null);
        try {
            const res = await invoke<{ success: boolean; next_step?: string }>("cmd_auth_check_password", { password });
            if (res.success) {
                await finishLogin();
            } else {
                setError("Password verification failed.");
            }
        } catch (err: unknown) {
            showError(err);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="h-full w-full auth-gradient flex items-center justify-center p-6 relative">
            {isAddingAccount && onCancelAdd && (
                <button 
                    onClick={onCancelAdd} 
                    className="absolute top-4 left-4 p-3 rounded-full bg-telegram-hover hover:bg-telegram-hover transition-colors z-10 text-telegram-text"
                >
                    <X className="w-5 h-5" />
                </button>
            )}
            <AuthThemeToggle />

            <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className="float p-8 !rounded-[2rem] max-h-full overflow-y-auto w-full max-w-md"
            >
                <div className="text-center mb-8">
                    <div className="w-20 h-20 mb-6 mx-auto flex items-center justify-center filter drop-shadow-lg">
                        <img src="/logo.svg" alt="Logo" className="w-full h-full" />
                    </div>
                    <h1 className="text-2xl font-bold text-telegram-text mb-1 tracking-tight">Telegram Drive</h1>
                    <p className="text-sm text-telegram-subtext font-medium">Self-Hosted Secure Storage</p>
                </div>

                <AnimatePresence mode="wait">
                    {floodWait ? (
                        <motion.div
                            key="flood"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            className="text-center space-y-6"
                        >
                            <div className="w-16 h-16 bg-red-500/20 rounded-full flex items-center justify-center mx-auto animate-pulse">
                                <span className="text-2xl">⏳</span>
                            </div>
                            <div>
                                <h2 className="text-xl font-bold text-telegram-text mb-2">Too Many Requests</h2>
                                <p className="text-sm text-telegram-subtext">Telegram has temporarily limited your actions.</p>
                                <p className="text-sm text-telegram-subtext">Please wait before trying again.</p>
                            </div>

                            <div className="text-5xl font-mono items-center justify-center flex text-telegram-primary font-bold">
                                {Math.floor(floodWait / 60)}:{(floodWait % 60).toString().padStart(2, '0')}
                            </div>

                            <p className="text-xs text-telegram-danger mt-4">
                                Do not restart the app. The timer will reset if you do.
                            </p>
                        </motion.div>
                    ) : (
                        <>


                            {step === "setup" && (
                                <motion.form
                                    key="setup"
                                    initial={{ x: 20, opacity: 0 }}
                                    animate={{ x: 0, opacity: 1 }}
                                    exit={{ x: -20, opacity: 0 }}
                                    onSubmit={handleSetupSubmit}
                                    className="space-y-5"
                                >
                                    <div className="space-y-4">
                                        <div>
                                            <label className="block text-xs font-semibold text-telegram-subtext uppercase tracking-wider mb-2">API ID</label>
                                            <div className="relative">
                                                <Key className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-telegram-subtext pointer-events-none" />
                                                <input
                                                    type="text"
                                                    value={apiId}
                                                    onChange={(e) => setApiId(e.target.value)}
                                                    placeholder="12345678"
                                                    className="w-full field rounded-full pl-12 pr-4 py-3.5 text-telegram-text placeholder:text-telegram-subtext/60 focus:outline-none focus:border-telegram-primary transition-all font-mono text-sm"
                                                />
                                            </div>
                                        </div>
                                        <div>
                                            <label className="block text-xs font-semibold text-telegram-subtext uppercase tracking-wider mb-2">API Hash</label>
                                            <div className="relative">
                                                <Key className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-telegram-subtext pointer-events-none" />
                                                <input
                                                    type="text"
                                                    value={apiHash}
                                                    onChange={(e) => setApiHash(e.target.value)}
                                                    placeholder="abcdef123456..."
                                                    className="w-full field rounded-full pl-12 pr-4 py-3.5 text-telegram-text placeholder:text-telegram-subtext/60 focus:outline-none focus:border-telegram-primary transition-all font-mono text-sm"
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    <button
                                        type="submit"
                                        className="w-full bg-telegram-primary hover:brightness-110 text-telegram-on-primary font-bold py-4 rounded-full flex items-center justify-center gap-2 transition-all shadow-lg shadow-black/10 active:scale-[0.98]"
                                    >
                                        Configure <Settings className="w-4 h-4" />
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => setShowHelp(true)}
                                        className="w-full text-xs text-telegram-subtext hover:text-telegram-text transition-colors flex items-center justify-center gap-1.5 py-1"
                                    >
                                        <HelpCircle className="w-3 h-3" />
                                        How do I get my API credentials?
                                    </button>

                                </motion.form>
                            )}


                            {step === "phone" && (
                                <motion.div
                                    key="phone"
                                    initial={{ x: 20, opacity: 0 }}
                                    animate={{ x: 0, opacity: 1 }}
                                    exit={{ x: -20, opacity: 0 }}
                                    className="space-y-6"
                                >
                                    {/* Phone / QR Toggle */}
                                    <div className="flex rounded-full overflow-hidden border border-telegram-border p-1 gap-1">
                                        <button
                                            type="button"
                                            onClick={() => { setLoginMethod('phone'); stopQr(); setError(null); }}
                                            className={`flex-1 rounded-full py-2 text-sm font-medium flex items-center justify-center gap-2 transition-all ${
                                                loginMethod === 'phone'
                                                    ? 'bg-telegram-ink text-telegram-on-ink'
                                                    : 'text-telegram-subtext hover:text-telegram-text'
                                            }`}
                                        >
                                            <Phone className="w-4 h-4" /> Phone Number
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => { setLoginMethod('qr'); void handleQrLogin(); }}
                                            className={`flex-1 rounded-full py-2 text-sm font-medium flex items-center justify-center gap-2 transition-all ${
                                                loginMethod === 'qr'
                                                    ? 'bg-telegram-ink text-telegram-on-ink'
                                                    : 'text-telegram-subtext hover:text-telegram-text'
                                            }`}
                                        >
                                            <QrCode className="w-4 h-4" /> QR Code
                                        </button>
                                    </div>

                                    {loginMethod === 'phone' ? (
                                        <form onSubmit={handlePhoneSubmit} className="space-y-6">
                                            <div className="space-y-2">
                                                <label className="block text-xs font-semibold text-telegram-subtext uppercase tracking-wider">Phone Number</label>
                                                <div className="relative">
                                                    <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-telegram-subtext pointer-events-none" />
                                                    <input
                                                        type="tel"
                                                        value={phone}
                                                        onChange={(e) => setPhone(e.target.value)}
                                                        placeholder="+1 234 567 8900"
                                                        className="w-full field rounded-full pl-12 pr-4 py-4 text-telegram-text placeholder:text-telegram-subtext/60 focus:outline-none focus:border-telegram-primary transition-all text-lg tracking-wide"
                                                    />
                                                </div>
                                            </div>

                                            <div className="flex flex-col gap-3">
                                                <button
                                                    type="submit"
                                                    disabled={loading}
                                                    className="w-full bg-telegram-primary text-telegram-on-primary hover:brightness-105 font-bold py-4 rounded-full flex items-center justify-center gap-2 transition-all shadow-lg active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                                                >
                                                    {loading ? "Connecting..." : <>Continue <ArrowRight className="w-5 h-5" /></>}
                                                </button>
                                                <button type="button" onClick={() => setStep("setup")} className="text-xs text-telegram-subtext hover:text-telegram-text transition-colors py-2">
                                                    Back to Configuration
                                                </button>
                                            </div>
                                        </form>
                                    ) : (
                                        <div className="flex flex-col items-center gap-5">
                                            {loading && !qrUrl && (
                                                <div className="w-52 h-52 rounded-2xl bg-telegram-hover flex items-center justify-center">
                                                    <div className="w-8 h-8 border-2 border-telegram-primary border-t-transparent rounded-full animate-spin" />
                                                </div>
                                            )}
                                            {!qrUrl && !loading && (
                                                <button type="button" onClick={() => void handleQrLogin()} className="px-4 py-2 rounded-lg bg-telegram-primary text-telegram-on-primary text-sm font-medium hover:brightness-110">
                                                    Try again
                                                </button>
                                            )}
                                            {qrUrl && (
                                                <>
                                                    <div className="p-4 bg-white rounded-2xl shadow-xl">
                                                        <QRCodeSVG
                                                            value={qrUrl}
                                                            size={200}
                                                            level="M"
                                                            bgColor="#ffffff"
                                                            fgColor="#000000"
                                                        />
                                                    </div>
                                                    <div className="text-center space-y-1">
                                                        <p className="text-sm text-telegram-text">Scan with your Telegram app</p>
                                                        <p className="text-xs text-telegram-subtext">Settings &gt; Devices &gt; Link Desktop Device</p>
                                                    </div>
                                                    {qrPolling && (
                                                        <div className="flex items-center gap-2 text-xs text-telegram-subtext">
                                                            <div className="w-3 h-3 border-2 border-telegram-primary border-t-transparent rounded-full animate-spin" />
                                                            Waiting for scan...
                                                        </div>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={() => void handleQrLogin()}
                                                        className="text-xs text-telegram-subtext hover:text-telegram-text transition-colors"
                                                    >
                                                        Refresh QR Code
                                                    </button>
                                                </>
                                            )}
                                            <button type="button" onClick={() => { setStep("setup"); stopQr(); }} className="text-xs text-telegram-subtext hover:text-telegram-text transition-colors py-2">
                                                Back to Configuration
                                            </button>
                                        </div>
                                    )}
                                </motion.div>
                            )}


                            {step === "code" && (
                                <motion.form
                                    key="code"
                                    initial={{ x: 20, opacity: 0 }}
                                    animate={{ x: 0, opacity: 1 }}
                                    exit={{ x: -20, opacity: 0 }}
                                    onSubmit={handleCodeSubmit}
                                    className="space-y-6"
                                >
                                    <div className="space-y-2">
                                        <label className="block text-xs font-semibold text-telegram-subtext uppercase tracking-wider">Telegram Code</label>
                                        <div className="relative">
                                            <Key className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-telegram-subtext pointer-events-none" />
                                            <input
                                                type="text"
                                                value={code}
                                                onChange={(e) => setCode(e.target.value)}
                                                placeholder="1 2 3 4 5"
                                                className="w-full field rounded-full pl-12 pr-4 py-4 text-telegram-text placeholder:text-telegram-subtext/60 focus:outline-none focus:border-telegram-primary transition-all text-2xl tracking-[0.5em] font-mono text-center"
                                            />
                                        </div>
                                    </div>

                                    <div className="flex flex-col gap-3">
                                        <button
                                            type="submit"
                                            disabled={loading}
                                            className="w-full bg-telegram-primary text-telegram-on-primary hover:brightness-105 font-bold py-4 rounded-full flex items-center justify-center gap-2 transition-all shadow-lg active:scale-[0.98]"
                                        >
                                            {loading ? "Verifying..." : "Sign In"}
                                        </button>
                                        <button type="button" onClick={() => setStep("phone")} className="text-xs text-telegram-subtext hover:text-telegram-text transition-colors py-2">
                                            Change Phone Number
                                        </button>
                                    </div>
                                </motion.form>
                            )}


                            {step === "password" && (
                                <motion.form
                                    key="password"
                                    initial={{ x: 20, opacity: 0 }}
                                    animate={{ x: 0, opacity: 1 }}
                                    exit={{ x: -20, opacity: 0 }}
                                    onSubmit={handlePasswordSubmit}
                                    className="space-y-6"
                                >
                                    <div className="space-y-2">
                                        <div className="p-3 bg-telegram-hover border border-telegram-border rounded-xl mb-4">
                                            <p className="text-xs text-telegram-subtext text-center">
                                                Your account has Two-Factor Authentication enabled.
                                                Please enter your cloud password to continue.
                                            </p>
                                        </div>
                                        <label className="block text-xs font-semibold text-telegram-subtext uppercase tracking-wider">Cloud Password</label>
                                        <div className="relative">
                                            <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-telegram-subtext pointer-events-none" />
                                            <input
                                                type="password"
                                                value={password}
                                                onChange={(e) => setPassword(e.target.value)}
                                                placeholder="Enter your password"
                                                className="w-full field rounded-full pl-12 pr-4 py-4 text-telegram-text placeholder:text-telegram-subtext/60 focus:outline-none focus:border-telegram-primary transition-all text-lg"
                                                autoFocus
                                            />
                                        </div>
                                    </div>

                                    <div className="flex flex-col gap-3">
                                        <button
                                            type="submit"
                                            disabled={loading || !password}
                                            className="w-full bg-telegram-primary text-telegram-on-primary hover:brightness-105 font-bold py-4 rounded-full flex items-center justify-center gap-2 transition-all shadow-lg active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            {loading ? "Verifying..." : "Unlock"}
                                        </button>
                                        <button type="button" onClick={() => { setStep("phone"); setLoginMethod('phone'); setPassword(""); setError(null); }} className="text-xs text-telegram-subtext hover:text-telegram-text transition-colors py-2">
                                            Start Over
                                        </button>
                                    </div>
                                </motion.form>
                            )}
                        </>
                    )}
                </AnimatePresence>

                {error && (
                    <motion.div
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="mt-6 p-4 bg-red-500/10 border border-red-500/20 rounded-xl flex items-start gap-3"
                    >
                        <div className="w-1.5 h-1.5 rounded-full bg-red-500 mt-2 shrink-0" />
                        <p className="text-telegram-danger text-sm leading-snug">{error}</p>
                    </motion.div>
                )}

                <div className="mt-8 pt-4 border-t border-telegram-border text-center">
                    <button
                        onClick={() => setShowDonate(true)}
                        className="text-xs text-telegram-subtext hover:text-telegram-text transition-colors flex items-center justify-center gap-1.5 mx-auto"
                    >
                        <Heart className="w-3.5 h-3.5 text-telegram-primary" />
                        About Developer
                    </button>
                </div>
            </motion.div>


            <AnimatePresence>
                {showHelp && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
                        onClick={() => setShowHelp(false)}
                    >
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="glass float p-6 max-w-lg w-full max-h-[80vh] overflow-y-auto shadow-2xl"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center justify-between mb-6">
                                <h2 className="text-xl font-bold text-telegram-text">Getting Started</h2>
                                <button onClick={() => setShowHelp(false)} className="p-2 hover:bg-telegram-hover rounded-lg transition-colors">
                                    <X className="w-5 h-5 text-telegram-subtext" />
                                </button>
                            </div>

                            <div className="space-y-6 text-telegram-text">
                                <div className="p-4 bg-telegram-primary/10 border border-telegram-primary/20 rounded-xl">
                                    <p className="text-sm text-telegram-subtext">
                                        <strong className="text-telegram-primary">Telegram Drive</strong> uses your Telegram account as secure cloud storage. You'll need a Telegram account and API credentials to get started.
                                    </p>
                                </div>

                                <div className="space-y-4">
                                    <h3 className="font-semibold flex items-center gap-2">
                                        <span className="w-6 h-6 bg-telegram-primary text-telegram-on-primary text-xs font-bold rounded-full flex items-center justify-center">1</span>
                                        Go to Telegram's Developer Portal
                                    </h3>
                                    <p className="text-sm text-telegram-subtext ml-8">
                                        Visit <button type="button" onClick={(e) => { e.preventDefault(); open('https://my.telegram.org'); }} className="text-telegram-primary underline hover:text-telegram-text cursor-pointer">my.telegram.org</button> and log in with your phone number.
                                    </p>
                                </div>

                                <div className="space-y-4">
                                    <h3 className="font-semibold flex items-center gap-2">
                                        <span className="w-6 h-6 bg-telegram-primary text-telegram-on-primary text-xs font-bold rounded-full flex items-center justify-center">2</span>
                                        Create a New Application
                                    </h3>
                                    <p className="text-sm text-telegram-subtext ml-8">
                                        Click on <strong>"API development tools"</strong> and create a new application. Use any name and description you like.
                                    </p>
                                </div>

                                <div className="space-y-4">
                                    <h3 className="font-semibold flex items-center gap-2">
                                        <span className="w-6 h-6 bg-telegram-primary text-telegram-on-primary text-xs font-bold rounded-full flex items-center justify-center">3</span>
                                        Copy Your Credentials
                                    </h3>
                                    <p className="text-sm text-telegram-subtext ml-8">
                                        After creating the app, you'll see your <strong>API ID</strong> (a number) and <strong>API Hash</strong> (a string). Copy both and paste them into the fields on the previous screen.
                                    </p>
                                </div>

                                <div className="p-4 bg-telegram-hover rounded-xl border border-telegram-border">
                                    <p className="text-xs text-telegram-subtext">
                                        <strong>🔒 Privacy:</strong> Your credentials are stored locally on your device and are never sent to any third-party servers. All data goes directly between you and Telegram.
                                    </p>
                                </div>

                                <button
                                    type="button"
                                    onClick={(e) => { e.preventDefault(); open('https://my.telegram.org'); }}
                                    className="w-full bg-telegram-primary text-telegram-on-primary font-semibold py-3 rounded-xl flex items-center justify-center gap-2 hover:bg-telegram-primary/90 transition-colors"
                                >
                                    <ExternalLink className="w-4 h-4" />
                                    Open my.telegram.org
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            <AnimatePresence>
                {showDonate && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
                        onClick={() => setShowDonate(false)}
                    >
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="glass float p-6 max-w-sm w-full shadow-2xl"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="relative flex items-center justify-center mb-6">
                                <h2 className="text-xl font-bold text-telegram-text text-center">
                                    About the Developer
                                </h2>
                                <button onClick={() => setShowDonate(false)} className="absolute right-0 p-2 hover:bg-telegram-hover rounded-lg transition-colors">
                                    <X className="w-5 h-5 text-telegram-subtext" />
                                </button>
                            </div>

                            <div className="space-y-4 text-center">
                                <p className="text-sm text-telegram-subtext mb-6">
                                    Telegram Drive is proudly created and maintained by:
                                </p>

                                <div className="space-y-2 mb-6">
                                    <h3 className="text-lg font-bold text-telegram-text">NFS Programming</h3>
                                    <p className="text-sm text-telegram-subtext">Author: Nifras</p>
                                </div>

                                <a href="mailto:mohammed.nifras.000555@gmail.com" className="w-full bg-telegram-primary/10 text-telegram-primary hover:bg-telegram-primary/20 font-semibold py-3 rounded-xl flex items-center justify-center gap-2 transition-colors">
                                    <ExternalLink className="w-4 h-4" />
                                    Contact Support
                                </a>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

        </div>
    );
}
