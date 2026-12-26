import { isCapacitorNativeAndroid } from './environment';
import { getAndroidNativePlugin } from './nativePlugin';

// Two-stage native Android WebView RAM/GPU cache trim scheduler after heavy artwork surfaces unmount.

let pendingWebViewTrimTimers: number[] = [];

/** Cancels any queued post-close WebView RAM/GPU trim timers (e.g. when a wall immediately re-opens). */
export const cancelAndroidWebViewMemoryTrim = (): void => {
    if (typeof window === 'undefined' || pendingWebViewTrimTimers.length === 0) return;
    for (const timer of pendingWebViewTrimTimers) {
        window.clearTimeout(timer);
    }
    pendingWebViewTrimTimers = [];
};

/**
 * Schedules a two-stage native WebView RAM/GPU cache trim after heavy artwork surfaces unmount:
 * stage 1 (`delayMs`, default 180ms) clears Blink MemoryCache right after DOM unmount; stage 2
 * (`followUpDelayMs`, default 850ms) runs after exit/home transitions settle and the compositor
 * commits clean frames without the detached wall layers so Chromium's TileManager / Skia GPU pool
 * drops within ~1-2s instead of waiting ~10-12s for idle eviction. Safe no-op outside native Android.
 */
export const scheduleAndroidWebViewMemoryTrim = (delayMs = 180, followUpDelayMs = 850): void => {
    if (typeof window === 'undefined' || !isCapacitorNativeAndroid()) return;
    cancelAndroidWebViewMemoryTrim();
    const invokeTrim = () => {
        void getAndroidNativePlugin()?.trimWebViewMemory?.().catch(() => undefined);
    };
    const firstDelay = Math.max(0, delayMs);
    const firstTimer = window.setTimeout(() => {
        pendingWebViewTrimTimers = pendingWebViewTrimTimers.filter(id => id !== firstTimer);
        invokeTrim();
    }, firstDelay);
    pendingWebViewTrimTimers.push(firstTimer);
    if (followUpDelayMs > firstDelay) {
        const secondTimer = window.setTimeout(() => {
            pendingWebViewTrimTimers = pendingWebViewTrimTimers.filter(id => id !== secondTimer);
            invokeTrim();
        }, followUpDelayMs);
        pendingWebViewTrimTimers.push(secondTimer);
    }
};
