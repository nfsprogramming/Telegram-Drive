import { useEffect, useRef, useId } from 'react';

const backStack: { id: string, onBack: () => void }[] = [];
let ignoreNextPopState = false;

// Queue to serialize history operations and avoid race conditions
const historyOpQueue: (() => Promise<void>)[] = [];
let isProcessingQueue = false;

async function processQueue() {
    if (isProcessingQueue) return;
    isProcessingQueue = true;
    while (historyOpQueue.length > 0) {
        const op = historyOpQueue.shift();
        if (op) {
            try {
                await op();
            } catch (e) {
                console.error("History operation failed", e);
            }
        }
    }
    isProcessingQueue = false;
}

function enqueueHistoryOp(op: () => Promise<void>) {
    historyOpQueue.push(op);
    processQueue();
}

let isGlobalListenerAdded = false;

function setupGlobalListener() {
    if (isGlobalListenerAdded || typeof window === 'undefined') return;
    isGlobalListenerAdded = true;
    
    window.addEventListener('popstate', () => {
        if (ignoreNextPopState) {
            ignoreNextPopState = false;
            return;
        }
        if (backStack.length > 0) {
            const top = backStack.pop();
            if (top) {
                // Note: we don't need to manually update isPushed here because
                // top.onBack() will cause the component to render with active=false,
                // which will run the useEffect cleanup and set isPushed=false.
                top.onBack();
            }
        }
    });
}

/**
 * Hook to handle Android hardware back button (via browser history)
 * Pushes state to a global stack so only the top-most component handles the back event.
 * @param active Whether the state is currently active
 * @param onBack Callback to run when the back button is pressed
 */
export function useHardwareBack(active: boolean, onBack: () => void) {
    const id = useId();
    const isPushed = useRef(false);

    useEffect(() => {
        setupGlobalListener();
    }, []);

    useEffect(() => {
        if (active && !isPushed.current) {
            isPushed.current = true;
            enqueueHistoryOp(() => {
                return new Promise<void>(resolve => {
                    backStack.push({ id, onBack });
                    window.history.pushState({ isHardwareBackHook: true, id }, '', window.location.pathname + window.location.search + '#dialog');
                    resolve();
                });
            });
        } else if (!active && isPushed.current) {
            isPushed.current = false;
            enqueueHistoryOp(() => {
                return new Promise<void>(resolve => {
                    // Remove from stack
                    const index = backStack.findIndex(item => item.id === id);
                    if (index !== -1) {
                        backStack.splice(index, 1);
                    }
                    if (window.history.state?.isHardwareBackHook && window.history.state?.id === id) {
                        ignoreNextPopState = true;
                        
                        // Wait for popstate to ensure history.back() has completed
                        const handler = () => {
                            window.removeEventListener('popstate', handler);
                            resolve();
                        };
                        window.addEventListener('popstate', handler);
                        window.history.back();
                        
                        // Fallback in case popstate doesn't fire
                        setTimeout(() => {
                            window.removeEventListener('popstate', handler);
                            resolve();
                        }, 50);
                    } else {
                        resolve();
                    }
                });
            });
        }
    }, [active, id, onBack]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            const index = backStack.findIndex(item => item.id === id);
            if (index !== -1) {
                backStack.splice(index, 1);
            }
        };
    }, [id]);
}

