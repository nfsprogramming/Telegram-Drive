import { useRef, useCallback, useEffect } from 'react';

interface LongPressOptions {
    delay?: number;
    moveThreshold?: number;
    onLongPress: () => void;
}

/** Reliable touch long-press handler that cancels on scroll and swallows the trailing click. */
export function useLongPress({ delay = 450, moveThreshold = 10, onLongPress }: LongPressOptions) {
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const startPosRef = useRef<{ x: number; y: number } | null>(null);
    const firedRef = useRef(false);
    const clearFiredTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const callbackRef = useRef(onLongPress);
    callbackRef.current = onLongPress;

    const clearTimer = useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        startPosRef.current = null;
    }, []);

    useEffect(() => () => {
        clearTimer();
        if (clearFiredTimerRef.current) clearTimeout(clearFiredTimerRef.current);
    }, [clearTimer]);

    const onTouchStart = useCallback((e: React.TouchEvent) => {
        if (e.touches.length !== 1) {
            clearTimer();
            return;
        }
        const touch = e.touches[0];
        startPosRef.current = { x: touch.clientX, y: touch.clientY };
        firedRef.current = false;
        if (clearFiredTimerRef.current) {
            clearTimeout(clearFiredTimerRef.current);
            clearFiredTimerRef.current = null;
        }
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            firedRef.current = true;
            if (typeof navigator !== 'undefined' && navigator.vibrate) {
                try { navigator.vibrate(35); } catch { /* ignore */ }
            }
            callbackRef.current();
        }, delay);
    }, [clearTimer, delay]);

    const onTouchMove = useCallback((e: React.TouchEvent) => {
        if (!startPosRef.current || e.touches.length !== 1) return;
        const touch = e.touches[0];
        if (
            Math.abs(touch.clientX - startPosRef.current.x) > moveThreshold ||
            Math.abs(touch.clientY - startPosRef.current.y) > moveThreshold
        ) {
            clearTimer();
        }
    }, [clearTimer, moveThreshold]);

    const onTouchEnd = useCallback((e: React.TouchEvent) => {
        clearTimer();
        if (firedRef.current) {
            e.preventDefault();
            // Keep firedRef set briefly so the browser's synthetic click is swallowed.
            clearFiredTimerRef.current = setTimeout(() => {
                firedRef.current = false;
                clearFiredTimerRef.current = null;
            }, 350);
        }
    }, [clearTimer]);

    const onTouchCancel = useCallback(() => {
        clearTimer();
        firedRef.current = false;
    }, [clearTimer]);

    const consumeLongPress = useCallback(() => {
        if (firedRef.current) {
            firedRef.current = false;
            if (clearFiredTimerRef.current) {
                clearTimeout(clearFiredTimerRef.current);
                clearFiredTimerRef.current = null;
            }
            return true;
        }
        return false;
    }, []);

    return {
        handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel },
        consumeLongPress,
    };
}
