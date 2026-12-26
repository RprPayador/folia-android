import type { AndroidAppInfo } from './nativePlugin';

// Android runtime environment detection, version snapshots, capability gates, and LIFO hardware back handlers.

/** Build-time Android versionName injected from android/app/build.gradle via Vite define. */
export const ANDROID_APP_VERSION: string = typeof __ANDROID_APP_VERSION__ === 'string' && __ANDROID_APP_VERSION__.trim()
    ? __ANDROID_APP_VERSION__.trim()
    : '0.0.0-dev';

/** Build-time Android versionCode injected from android/app/build.gradle via Vite define. */
export const ANDROID_BUILD_VERSION_CODE: number = typeof __ANDROID_VERSION_CODE__ === 'number' && Number.isFinite(__ANDROID_VERSION_CODE__)
    ? __ANDROID_VERSION_CODE__
    : 0;

type AndroidBackHandler = () => boolean;
type AndroidBackHandlerCountListener = (count: number) => void;
const androidBackHandlers: AndroidBackHandler[] = [];
const androidBackHandlerCountListeners = new Set<AndroidBackHandlerCountListener>();

const notifyAndroidBackHandlerCountListeners = (): void => {
    const count = androidBackHandlers.length;
    for (const listener of Array.from(androidBackHandlerCountListeners)) {
        listener(count);
    }
};

/** Returns the number of currently registered LIFO Android Back handlers. */
export const getAndroidBackHandlerCount = (): number => androidBackHandlers.length;

/** Subscribes to changes in the registered Android Back handler stack depth. */
export const subscribeAndroidBackHandlerCount = (
    listener: AndroidBackHandlerCountListener,
): (() => void) => {
    androidBackHandlerCountListeners.add(listener);
    return () => {
        androidBackHandlerCountListeners.delete(listener);
    };
};

/**
 * Registers a LIFO Android hardware/gesture Back handler (e.g. a nested Settings drawer or StudioWindow).
 * Handlers run newest-first inside `useAndroidNativeBridge` before top-level overlay closing.
 */
export const registerAndroidBackHandler = (handler: AndroidBackHandler): (() => void) => {
    androidBackHandlers.push(handler);
    notifyAndroidBackHandlerCountListeners();
    let unregistered = false;
    return () => {
        if (unregistered) return;
        unregistered = true;
        const index = androidBackHandlers.lastIndexOf(handler);
        if (index >= 0) {
            androidBackHandlers.splice(index, 1);
            notifyAndroidBackHandlerCountListeners();
        }
    };
};

/** Runs registered Android Back handlers newest-first; returns true if any handler consumed the press. */
export const runAndroidBackHandlers = (): boolean => {
    for (let i = androidBackHandlers.length - 1; i >= 0; i -= 1) {
        if (androidBackHandlers[i]?.()) {
            return true;
        }
    }
    return false;
};

export interface AndroidVersionSnapshot {
    /** Real installed APK versionName (native) or build target versionName from build.gradle (web preview). */
    version: string;
    versionCode: number;
    /** True when running VITE_ANDROID_APP=true inside a desktop/mobile browser rather than an installed Capacitor APK. */
    isPreview: boolean;
    source: 'native-apk' | 'web-preview';
}

interface CapacitorEnvironmentGlobal {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
}

const getCapacitorGlobal = (): CapacitorEnvironmentGlobal | undefined => {
    if (typeof window === 'undefined') return undefined;
    return (window as Window & { Capacitor?: CapacitorEnvironmentGlobal }).Capacitor;
};

/** True when running inside the native Capacitor Android WebView container. */
export const isCapacitorNativeAndroid = (): boolean => {
    const cap = getCapacitorGlobal();
    return Boolean(cap?.isNativePlatform?.() && cap.getPlatform?.() === 'android');
};

/** True for Android APK builds or Android preview mode (`VITE_ANDROID_APP=true`). */
export const isAndroidApp = (): boolean => {
    if (isCapacitorNativeAndroid()) return true;
    return import.meta.env.MODE !== 'test' && String(import.meta.env.VITE_ANDROID_APP || '') === 'true';
};

/** True when the current runtime mounts PonderHost and supports interactive Ponder tutorials. */
export const supportsPonder = (): boolean => !isAndroidApp();

/** True when the current runtime mounts ScratchpadHost and supports the scratchpad drawer. */
export const supportsScratchpad = (): boolean => !isAndroidApp();

/** Same-origin path intercepted by Android's native WebViewClient for bundled sources. */
export const resolveAndroidNativeSourceApiBase = (sourceId: string): string => {
    if (!isAndroidApp()) return '';
    return `/__folia_source_api/${encodeURIComponent(sourceId)}`;
};

/** Resolves a single consistent Android version snapshot, clearly distinguishing installed APK from web preview. */
export const resolveAndroidVersionSnapshot = (
    nativeInfo: AndroidAppInfo | null | undefined,
    nativePlatform: boolean = isCapacitorNativeAndroid(),
    buildVersion: string = ANDROID_APP_VERSION,
    buildVersionCode: number = ANDROID_BUILD_VERSION_CODE,
): AndroidVersionSnapshot => {
    const cleanBuildVersion = buildVersion.trim() || '0.0.0-dev';
    const cleanNativeVersion = nativeInfo?.versionName?.trim() || '';
    const cleanNativeCode = typeof nativeInfo?.versionCode === 'number' && Number.isFinite(nativeInfo.versionCode) && nativeInfo.versionCode > 0
        ? nativeInfo.versionCode
        : buildVersionCode;
    if (nativePlatform) {
        return {
            version: cleanNativeVersion || cleanBuildVersion,
            versionCode: cleanNativeCode,
            isPreview: false,
            source: 'native-apk',
        };
    }
    return {
        version: cleanBuildVersion,
        versionCode: buildVersionCode,
        isPreview: true,
        source: 'web-preview',
    };
};

/** Caps canvas/WebGL devicePixelRatio on Android to sustain 60fps and limit thermal load. */
export const resolveAndroidDevicePixelRatioCap = (): number => {
    if (typeof window === 'undefined') return 1;
    const dpr = window.devicePixelRatio || 1;
    if (!isAndroidApp()) return dpr;
    return Math.min(dpr, 2);
};
