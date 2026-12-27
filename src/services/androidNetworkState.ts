import { getAndroidNativePlugin, isCapacitorNativeAndroid } from '../platform/runtime';
import type { AndroidNetworkStateEvent } from '../utils/androidRuntime';

// Tracks native Android ConnectivityManager and browser online/offline transitions for playback recovery.

let lastNetworkSeq = 0;
let nativeNetworkState: AndroidNetworkStateEvent | null = null;
let hasAuthoritativeNativeState = false;
let stateGeneration = 0;
const recoveryListeners = new Set<(state: AndroidNetworkStateEvent) => void>();
const changeListeners = new Set<(state: AndroidNetworkStateEvent) => void>();
let browserEventsBound = false;

const emitRecovery = (state: AndroidNetworkStateEvent): void => {
    for (const listener of recoveryListeners) {
        listener(state);
    }
};

const emitChange = (state: AndroidNetworkStateEvent): void => {
    for (const listener of changeListeners) {
        listener(state);
    }
};

const isNativeAuthoritative = (): boolean => hasAuthoritativeNativeState || isCapacitorNativeAndroid();

const requestNativeNetworkStateRefresh = (): void => {
    const plugin = getAndroidNativePlugin();
    if (!plugin || typeof plugin.getNetworkState !== 'function') {
        return;
    }
    const generation = stateGeneration;
    Promise.resolve()
        .then(() => plugin.getNetworkState?.())
        .then(snapshot => {
            if (generation !== stateGeneration || !snapshot) return;
            recordAndroidNetworkState(snapshot);
        })
        .catch(() => {
            // Silently preserve the current authoritative native snapshot when a read-only refresh fails.
        });
};

const handleBrowserOnline = (): void => {
    if (isNativeAuthoritative()) {
        requestNativeNetworkStateRefresh();
        return;
    }
    const next: AndroidNetworkStateEvent = {
        connected: true,
        validated: true,
        transport: nativeNetworkState?.transport && nativeNetworkState.transport !== 'none'
            ? nativeNetworkState.transport
            : 'other',
        metered: nativeNetworkState?.metered ?? false,
        dataSaver: nativeNetworkState?.dataSaver ?? false,
        reason: 'browser-online',
    };
    nativeNetworkState = next;
    emitChange(next);
    emitRecovery(next);
};

const handleBrowserOffline = (): void => {
    if (isNativeAuthoritative()) {
        requestNativeNetworkStateRefresh();
        return;
    }
    const next: AndroidNetworkStateEvent = {
        connected: false,
        validated: false,
        transport: 'none',
        metered: false,
        dataSaver: nativeNetworkState?.dataSaver ?? false,
        reason: 'browser-offline',
    };
    nativeNetworkState = next;
    emitChange(next);
};

const ensureBrowserNetworkListeners = (): void => {
    if (browserEventsBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return;
    }
    browserEventsBound = true;
    window.addEventListener('online', handleBrowserOnline);
    window.addEventListener('offline', handleBrowserOffline);
};

export const isNetworkDefinitelyOffline = (): boolean => {
    if (nativeNetworkState !== null) {
        return !nativeNetworkState.connected;
    }
    return typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' && !navigator.onLine;
};

export const isAndroidNetworkMetered = (): boolean =>
    nativeNetworkState !== null && nativeNetworkState.connected && Boolean(nativeNetworkState.metered);

export const isAndroidDataSaverEnabled = (): boolean => Boolean(nativeNetworkState?.dataSaver);

export const getAndroidNetworkState = (): AndroidNetworkStateEvent | null => nativeNetworkState;

export const recordAndroidNetworkState = (event: AndroidNetworkStateEvent): boolean => {
    hasAuthoritativeNativeState = true;
    const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0;
    if (seq > 0 && seq <= lastNetworkSeq) {
        return false;
    }
    if (seq > 0) {
        lastNetworkSeq = seq;
    }

    const wasOffline = isNetworkDefinitelyOffline();
    const prevTransport = nativeNetworkState?.transport ?? 'none';
    const nextTransport = event.connected ? (event.transport ?? 'other') : 'none';
    const normalized: AndroidNetworkStateEvent = {
        ...event,
        connected: event.connected,
        validated: event.connected ? (event.validated ?? true) : false,
        transport: nextTransport,
        metered: event.connected ? Boolean(event.metered) : false,
        dataSaver: Boolean(event.dataSaver),
    };

    nativeNetworkState = normalized;
    emitChange(normalized);

    const transportSwitched = normalized.connected
        && !wasOffline
        && prevTransport !== 'none'
        && nextTransport !== 'none'
        && prevTransport !== nextTransport;

    if (normalized.connected && (wasOffline || transportSwitched)) {
        emitRecovery(normalized);
    }

    return true;
};

export const subscribeNetworkRecovery = (
    listener: (state: AndroidNetworkStateEvent) => void,
): (() => void) => {
    ensureBrowserNetworkListeners();
    recoveryListeners.add(listener);
    return () => {
        recoveryListeners.delete(listener);
    };
};

export const subscribeAndroidNetworkState = (
    listener: (state: AndroidNetworkStateEvent) => void,
): (() => void) => {
    ensureBrowserNetworkListeners();
    changeListeners.add(listener);
    return () => {
        changeListeners.delete(listener);
    };
};

export const resetAndroidNetworkStateForTests = (): void => {
    stateGeneration += 1;
    lastNetworkSeq = 0;
    nativeNetworkState = null;
    hasAuthoritativeNativeState = false;
    recoveryListeners.clear();
    changeListeners.clear();
    if (browserEventsBound && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', handleBrowserOnline);
        window.removeEventListener('offline', handleBrowserOffline);
        browserEventsBound = false;
    }
};
