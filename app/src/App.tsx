import { useState, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthWizard } from "./components/AuthWizard";
import { Dashboard } from "./components/Dashboard";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { UpdateBanner } from "./components/UpdateBanner";
import "./App.css";

import { Toaster } from "sonner";
import { ConfirmProvider } from "./context/ConfirmContext";
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { DropZoneProvider } from "./contexts/DropZoneContext";

const queryClient = new QueryClient({
  // A dead session or a rate limit will not fix itself on an immediate retry.
  defaultOptions: { queries: { retry: (count, error) => count < 2 && !/SESSION_|AUTH_KEY|FLOOD_WAIT/.test(String(error)) } },
});

import { load } from '@tauri-apps/plugin-store';

function AppContent() {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [isAddingAccount, setIsAddingAccount] = useState(false);
  const { theme } = useTheme();

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const store = await load('config.json');
        const activeId = await store.get<string>('active_account_id');
        if (activeId) {
          setIsAuthenticated(true);
        } else {
          setIsAuthenticated(false);
        }
      } catch {
        setIsAuthenticated(false);
      }
    };
    checkAuth();
  }, []);

  if (isAuthenticated === null) {
    return <div className="h-[100dvh] w-screen bg-telegram-bg flex items-center justify-center"><div className="w-8 h-8 border-2 border-telegram-primary border-t-transparent rounded-full animate-spin" /></div>;
  }

  return (
    <main className="h-[100dvh] w-screen text-telegram-text overflow-hidden selection:bg-telegram-primary/30 relative">
      <Toaster
        theme={theme}
        position="bottom-center"
        offset={88}
        richColors
        closeButton
        toastOptions={{
          style: {
            background: 'var(--color-telegram-surface)',
            color: 'var(--color-telegram-text)',
            border: '1px solid var(--color-telegram-border)',
            borderRadius: '1rem',
            boxShadow: 'var(--float-shadow)',
          },
        }}
      />
      <UpdateBanner />
      {isAuthenticated && !isAddingAccount ? (
        <Dashboard onLogout={() => setIsAuthenticated(false)} onAddAccount={() => setIsAddingAccount(true)} />
      ) : (
        <AuthWizard onLogin={() => { setIsAuthenticated(true); setIsAddingAccount(false); }} isAddingAccount={isAddingAccount} onCancelAdd={() => setIsAddingAccount(false)} />
      )}
    </main>
  );
}


function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <ConfirmProvider>
            <DropZoneProvider>
              <AppContent />
            </DropZoneProvider>
          </ConfirmProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
