import {
    isAndroidApp,
    isCapacitorNativeAndroid,
    resolveAndroidNativeSourceApiBase as resolveRawAndroidNativeSourceApiBase,
} from '../utils/android/environment';
import {
    ANDROID_SYSTEM_THEME_CHANGED_EVENT,
    getAndroidNativePlugin,
    type AndroidPluginListenerHandle,
    type AndroidSystemThemeState,
    type FoliaAndroidNativePlugin,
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

/** Same-origin native source API path on Android, strictly gated by `isAndroidRuntime()` (never active in Electron). */
export const resolveAndroidNativeSourceApiBase = (sourceId: string): string => (
    isAndroidRuntime() ? resolveRawAndroidNativeSourceApiBase(sourceId) : ''
);

export { ANDROID_SYSTEM_THEME_CHANGED_EVENT, getAndroidNativePlugin, isCapacitorNativeAndroid };
export type { AndroidPluginListenerHandle, AndroidSystemThemeState, FoliaAndroidNativePlugin };
