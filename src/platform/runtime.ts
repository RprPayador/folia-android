import { isAndroidApp, isCapacitorNativeAndroid } from '../utils/android/environment';
import { getAndroidNativePlugin, type FoliaAndroidNativePlugin } from '../utils/android/nativePlugin';

// Single source of truth for runtime platform detection and type-safe native bridge access.

export type RuntimePlatform = 'electron' | 'android' | 'web';

export type ElectronBridge = NonNullable<Window['electron']>;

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

export { getAndroidNativePlugin, isCapacitorNativeAndroid };
export type { FoliaAndroidNativePlugin };
