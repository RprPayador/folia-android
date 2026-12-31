import {
    ANDROID_APP_VERSION,
    ANDROID_BUILD_VERSION_CODE,
    getAndroidBackHandlerCount,
    isAndroidApp,
    isCapacitorNativeAndroid,
    registerAndroidBackHandler,
    resolveAndroidNativeSourceApiBase as resolveRawAndroidNativeSourceApiBase,
    resolveAndroidVersionSnapshot,
    runAndroidBackHandlers,
    subscribeAndroidBackHandlerCount,
    type AndroidVersionSnapshot,
} from '../utils/android/environment';
import {
    ANDROID_AUDIO_INTERRUPTION_EVENT,
    ANDROID_BACK_EVENT,
    ANDROID_BACKGROUND_EVENT,
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    ANDROID_EXTERNAL_INTENT_EVENT,
    ANDROID_FOLD_POSTURE_CHANGED_EVENT,
    ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    ANDROID_LAUNCH_CONTEXT_GLOBAL,
    ANDROID_LOCAL_MEDIA_PROXY_PATH,
    ANDROID_LOCAL_MEDIA_QUERY_PARAMS,
    ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
    ANDROID_MEDIA_ACTION_EVENT,
    ANDROID_NETWORK_CHANGED_EVENT,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    ANDROID_PENDING_SHARED_CONTENT_GLOBAL,
    ANDROID_SHARED_CONTENT_EVENT,
    ANDROID_SLEEP_TIMER_EXPIRED_EVENT,
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    ANDROID_SYSTEM_THEME_CHANGED_EVENT,
    buildAndroidLocalMediaUrl,
    getAndroidLocalCoverBridge as getRawAndroidLocalCoverBridge,
    getAndroidNativePlugin,
    hasAndroidLocalCoverBridge as hasRawAndroidLocalCoverBridge,
    hasAndroidLocalLibraryBridge as hasRawAndroidLocalLibraryBridge,
    readAndroidLaunchContextGlobal,
    type AndroidLocalCoverNativeBridge,
} from '../utils/android/nativePlugin';

// Single source of truth for runtime platform detection and type-safe native bridge access.

export type RuntimePlatform = 'electron' | 'android' | 'web';

export type ElectronBridge = NonNullable<Window['electron']>;

export type ElectronMethodKey = {
    [K in keyof ElectronBridge]-?: NonNullable<ElectronBridge[K]> extends (...args: never[]) => unknown ? K : never;
}[keyof ElectronBridge];

export type ElectronBridgeWithMethods<K extends ElectronMethodKey> = ElectronBridge & {
    [P in K]-?: NonNullable<ElectronBridge[P]>;
};

/** Returns the Electron preload bridge when running inside Electron, or null in SSR/non-Electron runtimes. */
export const getElectronBridge = (): ElectronBridge | null => {
    if (typeof window === 'undefined') return null;
    return window.electron ?? null;
};

/** Checks whether the Electron bridge exposes a callable method with the given name. */
export const hasElectronMethod = (method: keyof ElectronBridge): boolean => {
    const bridge = getElectronBridge();
    return Boolean(bridge && typeof bridge[method] === 'function');
};

/** Checks whether the Electron bridge exposes all specified callable methods. */
export const hasElectronMethods = (...methods: readonly (keyof ElectronBridge)[]): boolean => {
    const bridge = getElectronBridge();
    return Boolean(bridge && methods.every(method => typeof bridge[method] === 'function'));
};

/** Returns a callable Electron bridge method when present, or null outside Electron / older preloads. */
export const getElectronMethod = <K extends ElectronMethodKey>(method: K): NonNullable<ElectronBridge[K]> | null => {
    const bridge = getElectronBridge();
    if (!bridge) return null;
    const candidate = bridge[method];
    return typeof candidate === 'function' ? candidate : null;
};

/** Returns the Electron bridge narrowed to guarantee all requested methods exist and are callable, or null. */
export const getElectronBridgeWithMethods = <K extends ElectronMethodKey>(
    ...methods: readonly K[]
): ElectronBridgeWithMethods<K> | null => {
    const bridge = getElectronBridge();
    if (!bridge || !methods.every(method => typeof bridge[method] === 'function')) {
        return null;
    }
    return bridge as ElectronBridgeWithMethods<K>;
};

/** True when running inside the Electron desktop shell (`window.electron` is present). */
export const isElectronRuntime = (): boolean => getElectronBridge() !== null;

/** True when running on Android (native Capacitor APK or Android Web preview) and not inside Electron. */
export const isAndroidRuntime = (): boolean => !isElectronRuntime() && isAndroidApp();

/** Resolves the active runtime platform with strict precedence: Electron > Android > Web. */
export const getRuntimePlatform = (): RuntimePlatform => {
    if (isElectronRuntime()) return 'electron';
    if (isAndroidApp()) return 'android';
    return 'web';
};

/** True when running in the standard Web runtime (neither Electron nor Android). */
export const isWebRuntime = (): boolean => getRuntimePlatform() === 'web';

/** True when the current runtime mounts PonderHost and supports interactive Ponder tutorials (Electron > Android > Web). */
export const supportsPonder = (): boolean => !isAndroidRuntime();

/** True when the current runtime mounts ScratchpadHost and supports the scratchpad drawer (Electron > Android > Web). */
export const supportsScratchpad = (): boolean => !isAndroidRuntime();

/** Caps canvas/WebGL devicePixelRatio on Android to sustain 60fps and limit thermal load (never caps Electron). */
export const resolveAndroidDevicePixelRatioCap = (): number => {
    if (typeof window === 'undefined') return 1;
    const dpr = window.devicePixelRatio || 1;
    if (!isAndroidRuntime()) return dpr;
    return Math.min(dpr, 2);
};

/** True when the installed Android APK exposes the native SAF local music library bridge (never active in Electron). */
export const hasAndroidLocalLibraryBridge = (): boolean => (
    isAndroidRuntime() && hasRawAndroidLocalLibraryBridge()
);

/** Returns the Android native local cover storage bridge, strictly gated by `isAndroidRuntime()` (never active in Electron). */
export const getAndroidLocalCoverBridge = (): AndroidLocalCoverNativeBridge | null => (
    isAndroidRuntime() ? getRawAndroidLocalCoverBridge() : null
);

/** True when the installed Android APK exposes the native local cover storage bridge (never active in Electron). */
export const hasAndroidLocalCoverBridge = (): boolean => (
    isAndroidRuntime() && hasRawAndroidLocalCoverBridge()
);

/** Same-origin native source API path on Android, strictly gated by `isAndroidRuntime()` (never active in Electron). */
export const resolveAndroidNativeSourceApiBase = (sourceId: string): string => (
    isAndroidRuntime() ? resolveRawAndroidNativeSourceApiBase(sourceId) : ''
);

/** True when Android recreated MainActivity from a non-null savedInstanceState bundle (never active in Electron/Web). */
export const isAndroidRestoredFromSavedState = (): boolean => (
    isAndroidRuntime() && readAndroidLaunchContextGlobal()?.restoredFromSavedState === true
);

/** True when native Android staged a pending external intent or shared content payload before React mounted. */
export const hasPendingAndroidExternalIntentGlobal = (): boolean => {
    if (!isAndroidRuntime() || typeof window === 'undefined') return false;
    const host = window as unknown as Record<string, unknown>;
    const pendingExternal = host[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL];
    if (pendingExternal && typeof pendingExternal === 'object') return true;
    const pendingShared = host[ANDROID_PENDING_SHARED_CONTENT_GLOBAL];
    return Boolean(pendingShared && typeof pendingShared === 'object');
};

export {
    ANDROID_APP_VERSION,
    ANDROID_AUDIO_INTERRUPTION_EVENT,
    ANDROID_BACK_EVENT,
    ANDROID_BACKGROUND_EVENT,
    ANDROID_BUILD_VERSION_CODE,
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    ANDROID_EXTERNAL_INTENT_EVENT,
    ANDROID_FOLD_POSTURE_CHANGED_EVENT,
    ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    ANDROID_LAUNCH_CONTEXT_GLOBAL,
    ANDROID_LOCAL_MEDIA_PROXY_PATH,
    ANDROID_LOCAL_MEDIA_QUERY_PARAMS,
    ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
    ANDROID_MEDIA_ACTION_EVENT,
    ANDROID_NETWORK_CHANGED_EVENT,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    ANDROID_PENDING_SHARED_CONTENT_GLOBAL,
    ANDROID_SHARED_CONTENT_EVENT,
    ANDROID_SLEEP_TIMER_EXPIRED_EVENT,
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    ANDROID_SYSTEM_THEME_CHANGED_EVENT,
    buildAndroidLocalMediaUrl,
    getAndroidBackHandlerCount,
    getAndroidNativePlugin,
    isCapacitorNativeAndroid,
    readAndroidLaunchContextGlobal,
    registerAndroidBackHandler,
    resolveAndroidVersionSnapshot,
    runAndroidBackHandlers,
    subscribeAndroidBackHandlerCount,
};
export type { AndroidVersionSnapshot };
export type * from '../utils/android/nativePlugin';
