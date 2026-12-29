import {
    getAndroidNativePlugin,
    isCapacitorNativeAndroid,
    type AndroidNetworkStateEvent,
    type AndroidNetworkTransportKind,
} from '../platform/runtime';

// Tracks native Android ConnectivityManager and browser online/offline transitions for playback recovery.

export interface AndroidNetworkRecoveryRecord {
    readonly generation: number;
    readonly timestampMs: number;
    readonly seq: number;
    readonly transport: AndroidNetworkTransportKind;
    readonly networkHandle?: string;
    readonly reason?: string;
}

let lastNetworkSeq = 0;
let nativeNetworkState: AndroidNetworkStateEvent | null = null;
let hasAuthoritativeNativeState = false;
let stateGeneration = 0;
let recoveryGeneration = 0;
let lastNetworkRecovery: AndroidNetworkRecoveryRecord | null = null;
let pendingNetworkRecoveryActive = false;
const recoveryListeners = new Set<(state: AndroidNetworkStateEvent) => void>();
const changeListeners = new Set<(state: AndroidNetworkStateEvent) => void>();
const pendingNetworkRecoveryListeners = new Set<(active: boolean) => void>();
let browserEventsBound = false;

const normalizeNetworkHandle = (raw: unknown): string | undefined => {
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        return String(raw);
    }
    return undefined;
};

const isMeaningfulNetworkHandle = (handle: string | undefined): handle is string => (
    typeof handle === 'string' && handle.length > 0 && handle !== '0'
);

const normalizeGeneration = (raw: unknown): number | undefined => (
    typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
        ? Math.floor(raw)
        : undefined
);

const recordRecoveryTransition = (state: AndroidNetworkStateEvent, seq: number): AndroidNetworkRecoveryRecord => {
    const incomingGen = normalizeGeneration(state.generation);
    if (incomingGen !== undefined && incomingGen > recoveryGeneration) {
        recoveryGeneration = incomingGen;
    } else {
        recoveryGeneration += 1;
    }
    const record: AndroidNetworkRecoveryRecord = {
        generation: recoveryGeneration,
        timestampMs: Date.now(),
        seq,
        transport: state.transport ?? 'other',
        networkHandle: state.networkHandle,
        reason: state.reason,
    };
    lastNetworkRecovery = record;
    return record;
};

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
    const record = recordRecoveryTransition(next, 0);
    const enriched: AndroidNetworkStateEvent = { ...next, generation: record.generation };
    nativeNetworkState = enriched;
    emitChange(enriched);
    emitRecovery(enriched);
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
    lastNetworkRecovery = null;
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

export const getLastAndroidNetworkRecovery = (): AndroidNetworkRecoveryRecord | null => lastNetworkRecovery;

export const isPendingNetworkRecoveryActive = (): boolean => pendingNetworkRecoveryActive;

export const setPendingNetworkRecoveryActive = (active: boolean): void => {
    if (pendingNetworkRecoveryActive === active) {
        return;
    }
    pendingNetworkRecoveryActive = active;
    for (const listener of pendingNetworkRecoveryListeners) {
        listener(active);
    }
};

export const subscribePendingNetworkRecovery = (
    listener: (active: boolean) => void,
): (() => void) => {
    pendingNetworkRecoveryListeners.add(listener);
    return () => {
        pendingNetworkRecoveryListeners.delete(listener);
    };
};

export const recordAndroidNetworkState = (event: AndroidNetworkStateEvent): boolean => {
    hasAuthoritativeNativeState = true;
    const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0;
    if (seq > 0 && seq <= lastNetworkSeq) {
        return false;
    }
    if (seq > 0) {
        lastNetworkSeq = seq;
    }

    const prev = nativeNetworkState;
    const wasOffline = isNetworkDefinitelyOffline();
    const prevConnected = prev?.connected ?? false;
    const prevValidated = prev?.validated ?? false;
    const prevTransport = prev?.transport ?? 'none';
    const prevHandle = prev?.networkHandle;
    const prevGeneration = normalizeGeneration(prev?.generation);
    const nextTransport = event.connected ? (event.transport ?? 'other') : 'none';
    const rawHandle = normalizeNetworkHandle(event.networkHandle);
    const nextHandle = event.connected ? rawHandle : (rawHandle !== undefined ? '0' : undefined);
    const nextGeneration = normalizeGeneration(event.generation);
    const normalized: AndroidNetworkStateEvent = {
        ...event,
        connected: event.connected,
        validated: event.connected ? (event.validated ?? true) : false,
        transport: nextTransport,
        metered: event.connected ? Boolean(event.metered) : false,
        dataSaver: Boolean(event.dataSaver),
        ...(nextHandle !== undefined ? { networkHandle: nextHandle } : {}),
        ...(nextGeneration !== undefined ? { generation: nextGeneration } : {}),
    };

    nativeNetworkState = normalized;
    if (!normalized.connected) {
        lastNetworkRecovery = null;
    }
    emitChange(normalized);

    const transportSwitched = normalized.connected
        && !wasOffline
        && prevTransport !== 'none'
        && nextTransport !== 'none'
        && prevTransport !== nextTransport;
    const validatedBecameTrue = normalized.connected
        && prevConnected
        && !prevValidated
        && normalized.validated === true;
    const handleSwitched = normalized.connected
        && prevConnected
        && isMeaningfulNetworkHandle(prevHandle)
        && isMeaningfulNetworkHandle(normalized.networkHandle)
        && prevHandle !== normalized.networkHandle;
    const generationAdvanced = normalized.connected
        && prevConnected
        && nextGeneration !== undefined
        && nextGeneration > 0
        && (prevGeneration === undefined || nextGeneration > prevGeneration);

    if (
        normalized.connected
        && (wasOffline || transportSwitched || validatedBecameTrue || handleSwitched || generationAdvanced)
    ) {
        recordRecoveryTransition(normalized, seq);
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
    recoveryGeneration = 0;
    lastNetworkRecovery = null;
    pendingNetworkRecoveryActive = false;
    nativeNetworkState = null;
    hasAuthoritativeNativeState = false;
    recoveryListeners.clear();
    changeListeners.clear();
    pendingNetworkRecoveryListeners.clear();
    if (browserEventsBound && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', handleBrowserOnline);
        window.removeEventListener('offline', handleBrowserOffline);
        browserEventsBound = false;
    }
};
