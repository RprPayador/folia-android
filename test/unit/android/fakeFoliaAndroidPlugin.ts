import { vi } from 'vitest';
import type {
    AndroidAppInfo,
    AndroidAudioInterruptionEvent,
    AndroidGestureExclusionRect,
    AndroidImmersiveModeState,
    AndroidLaunchContext,
    AndroidMediaBridgeReadyResult,
    AndroidMediaStatePayload,
    AndroidNativeThemeMode,
    AndroidNetworkStateEvent,
    AndroidPendingExternalIntentResult,
    AndroidPluginListenerHandle,
    AndroidSystemBarsState,
    AndroidSystemThemeState,
} from '@/utils/androidRuntime';

// Reusable controllable `FoliaAndroid` native plugin test double for Android bridge unit tests.

export type FakeAddListenerFn = (
    eventName: string,
    listener: (event: unknown) => void,
) => Promise<AndroidPluginListenerHandle>;

export interface DeferredHandle<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

export const createDeferred = <T = void>(): DeferredHandle<T> => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

export interface FakeFoliaAndroidPluginOptions {
    initialSafeAreaInsets?: Partial<AndroidSystemBarsState>;
    initialImmersiveState?: Partial<AndroidImmersiveModeState>;
    initialSystemTheme?: Partial<AndroidSystemThemeState>;
    initialLaunchContext?: Partial<AndroidLaunchContext>;
    getSafeAreaInsets?: () => Promise<AndroidSystemBarsState>;
    getAppInfo?: () => Promise<AndroidAppInfo>;
    getAudioInterruptionState?: () => Promise<AndroidAudioInterruptionEvent>;
    getNetworkState?: () => Promise<AndroidNetworkStateEvent>;
    getImmersiveMode?: () => Promise<AndroidImmersiveModeState>;
    setImmersiveMode?: (options: { enabled: boolean }) => Promise<AndroidSystemBarsState>;
    setKeepScreenOn?: (options: { enabled: boolean }) => Promise<void>;
    setSystemBarAppearance?: (options: { light: boolean }) => Promise<void>;
    getSystemTheme?: () => Promise<AndroidSystemThemeState>;
    getLaunchContext?: () => Promise<AndroidLaunchContext>;
    setNativeTheme?: (options: { mode: AndroidNativeThemeMode }) => Promise<AndroidSystemThemeState>;
    consumePendingExternalIntent?: () => Promise<AndroidPendingExternalIntentResult>;
    notifyMediaBridgeReady?: () => Promise<AndroidMediaBridgeReadyResult>;
    setBackInterceptionEnabled?: (options: { enabled: boolean }) => Promise<void>;
    setGestureExclusionRects?: (options: { rects: AndroidGestureExclusionRect[] }) => Promise<void>;
    addListener?: (
        eventName: string,
        listener: (event: unknown) => void,
        defaultAddListener: FakeAddListenerFn,
    ) => Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
}

const DEFAULT_SYSTEM_BARS_STATE: AndroidSystemBarsState = {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    immersive: false,
    statusBarVisible: true,
    navigationBarVisible: true,
};

const DEFAULT_IMMERSIVE_STATE: AndroidImmersiveModeState = {
    immersive: false,
    statusBarVisible: true,
    navigationBarVisible: true,
};

const DEFAULT_SYSTEM_THEME_STATE: AndroidSystemThemeState = {
    mode: 'system',
    systemIsDaylight: false,
    effectiveIsDaylight: false,
    surfaceColorHex: '#09090b',
};

export const createFakeFoliaAndroidPlugin = (options: FakeFoliaAndroidPluginOptions = {}) => {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const removeSpies = new Map<string, ReturnType<typeof vi.fn>[]>();
    const safeAreaSnapshot: AndroidSystemBarsState = {
        ...DEFAULT_SYSTEM_BARS_STATE,
        ...options.initialSafeAreaInsets,
    };
    const immersiveSnapshot: AndroidImmersiveModeState = {
        ...DEFAULT_IMMERSIVE_STATE,
        ...options.initialImmersiveState,
    };
    let systemThemeSnapshot: AndroidSystemThemeState = {
        ...DEFAULT_SYSTEM_THEME_STATE,
        ...options.initialSystemTheme,
    };

    const launchContextSnapshot: AndroidLaunchContext = {
        restoredFromSavedState: false,
        immersiveRequested: false,
        lightSystemBarsRequested: false,
        ...options.initialLaunchContext,
    };

    const defaultAddListener: FakeAddListenerFn = async (eventName, listener) => {
        let bucket = listeners.get(eventName);
        if (!bucket) {
            bucket = new Set();
            listeners.set(eventName, bucket);
        }
        bucket.add(listener);
        const remove = vi.fn(async () => {
            bucket?.delete(listener);
        });
        const spyBucket = removeSpies.get(eventName) ?? [];
        spyBucket.push(remove);
        removeSpies.set(eventName, spyBucket);
        return { remove };
    };

    const plugin = {
        updateMediaState: vi.fn<(payload: AndroidMediaStatePayload) => Promise<void>>(async () => undefined),
        clearMediaState: vi.fn(async () => undefined),
        notifyMediaBridgeReady: vi.fn(options.notifyMediaBridgeReady ?? (async () => ({ pendingAction: null }))),
        moveTaskToBack: vi.fn(async () => undefined),
        getSafeAreaInsets: vi.fn(options.getSafeAreaInsets ?? (async () => ({ ...safeAreaSnapshot }))),
        getAppInfo: vi.fn(options.getAppInfo ?? (async () => ({ versionName: '', versionCode: 0 }))),
        getAudioInterruptionState: vi.fn(options.getAudioInterruptionState ?? (async () => ({
            active: false,
            phase: 'idle' as const,
            kind: 'none' as const,
        }))),
        getNetworkState: vi.fn(options.getNetworkState ?? (async () => ({
            connected: true,
            validated: true,
            transport: 'wifi' as const,
        }))),
        getImmersiveMode: vi.fn(options.getImmersiveMode ?? (async () => ({ ...immersiveSnapshot }))),
        setImmersiveMode: vi.fn(options.setImmersiveMode ?? (async ({ enabled }: { enabled: boolean }) => ({
            ...safeAreaSnapshot,
            immersive: enabled,
            statusBarVisible: !enabled,
            navigationBarVisible: !enabled,
        }))),
        setKeepScreenOn: vi.fn(options.setKeepScreenOn ?? (async () => undefined)),
        setSystemBarAppearance: vi.fn(options.setSystemBarAppearance ?? (async () => undefined)),
        getSystemTheme: vi.fn(options.getSystemTheme ?? (async () => ({ ...systemThemeSnapshot }))),
        getLaunchContext: vi.fn(options.getLaunchContext ?? (async () => ({ ...launchContextSnapshot }))),
        setNativeTheme: vi.fn(options.setNativeTheme ?? (async ({ mode }: { mode: AndroidNativeThemeMode }) => {
            const effectiveIsDaylight = mode === 'light'
                ? true
                : mode === 'dark'
                    ? false
                    : systemThemeSnapshot.systemIsDaylight;
            systemThemeSnapshot = {
                mode,
                systemIsDaylight: systemThemeSnapshot.systemIsDaylight,
                effectiveIsDaylight,
                surfaceColorHex: effectiveIsDaylight ? '#ffffff' : '#09090b',
            };
            return { ...systemThemeSnapshot };
        })),
        consumePendingExternalIntent: vi.fn(options.consumePendingExternalIntent ?? (async () => ({ intent: null }))),
        setBackInterceptionEnabled: vi.fn(options.setBackInterceptionEnabled ?? (async () => undefined)),
        setGestureExclusionRects: vi.fn(options.setGestureExclusionRects ?? (async () => undefined)),
        addListener: vi.fn((eventName: string, listener: (event: unknown) => void) => (
            options.addListener
                ? options.addListener(eventName, listener, defaultAddListener)
                : defaultAddListener(eventName, listener)
        )),
    };

    let previousCapacitor: unknown;
    let installed = false;

    const install = () => {
        if (!installed) {
            previousCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;
            installed = true;
        }
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: plugin,
            },
        };
    };

    const restore = () => {
        if (installed) {
            (window as unknown as { Capacitor?: unknown }).Capacitor = previousCapacitor;
            installed = false;
        }
        listeners.clear();
        removeSpies.clear();
    };

    const emitPluginEvent = (eventName: string, payload: unknown) => {
        const bucket = listeners.get(eventName);
        if (!bucket) return;
        for (const cb of Array.from(bucket)) {
            cb(payload);
        }
    };

    const emitBrowserEvent = <T,>(eventName: string, detail?: T, init?: CustomEventInit<T>) => {
        const event = new CustomEvent(eventName, {
            cancelable: true,
            ...init,
            detail,
        });
        window.dispatchEvent(event);
        return event;
    };

    return {
        plugin,
        listeners,
        removeSpies,
        install,
        restore,
        emitPluginEvent,
        emitBrowserEvent,
    };
};

export const resetAndroidDocumentRootStyles = () => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.removeAttribute('data-android-app');
    root.removeAttribute('data-android-immersive');
    root.removeAttribute('data-android-multi-window');
    root.style.removeProperty('--android-safe-top');
    root.style.removeProperty('--android-safe-right');
    root.style.removeProperty('--android-safe-bottom');
    root.style.removeProperty('--android-safe-left');
};
