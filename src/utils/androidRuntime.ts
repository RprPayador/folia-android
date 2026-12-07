// Runtime helpers for the Android Capacitor build and adaptive tablet/phone layout.

/** Build-time Android versionName injected from android/app/build.gradle via Vite define. */
export const ANDROID_APP_VERSION: string = typeof __ANDROID_APP_VERSION__ === 'string' && __ANDROID_APP_VERSION__.trim()
    ? __ANDROID_APP_VERSION__.trim()
    : '0.0.0-dev';

/** Build-time Android versionCode injected from android/app/build.gradle via Vite define. */
export const ANDROID_BUILD_VERSION_CODE: number = typeof __ANDROID_VERSION_CODE__ === 'number' && Number.isFinite(__ANDROID_VERSION_CODE__)
    ? __ANDROID_VERSION_CODE__
    : 0;

export const ANDROID_BACK_EVENT = 'folia-android-back';
export const ANDROID_BACKGROUND_EVENT = 'folia-android-background';
/** Browser-side twin of the plugin's `safeAreaInsetsChanged`: the native shell dispatches it on `window`. */
export const ANDROID_INSETS_CHANGED_EVENT = 'folia-android-insets-changed';

export type AndroidViewportProfile =
    | 'tablet-landscape'
    | 'tablet-portrait'
    | 'phone-landscape'
    | 'phone-portrait';

export interface AndroidSafeAreaInsets {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

/** Native system-bar snapshot: safe-area insets plus whether the bars are hidden (immersive). */
export interface AndroidSystemBarsState extends AndroidSafeAreaInsets {
    immersive: boolean;
    statusBarVisible: boolean;
    navigationBarVisible: boolean;
}

export interface AndroidImmersiveModeState {
    immersive: boolean;
    statusBarVisible: boolean;
    navigationBarVisible: boolean;
}

export interface AndroidMediaStatePayload {
    title: string;
    artist: string;
    album: string;
    coverUrl: string;
    isPlaying: boolean;
    durationMs: number;
    positionMs: number;
}

export interface AndroidMediaActionEvent {
    action: 'play' | 'pause' | 'next' | 'previous' | 'seekTo';
    positionMs?: number;
}

export interface AndroidBackgroundEvent {
    background: boolean;
}

export interface AndroidAppInfo {
    versionName: string;
    versionCode: number;
    packageName?: string;
}

export interface AndroidVersionSnapshot {
    /** Real installed APK versionName (native) or build target versionName from build.gradle (web preview). */
    version: string;
    versionCode: number;
    /** True when running VITE_ANDROID_APP=true inside a desktop/mobile browser rather than an installed Capacitor APK. */
    isPreview: boolean;
    source: 'native-apk' | 'web-preview';
}

export interface AndroidPluginListenerHandle {
    remove: () => Promise<void> | void;
}

export interface FoliaAndroidNativePlugin {
    updateMediaState(payload: AndroidMediaStatePayload): Promise<void>;
    clearMediaState(): Promise<void>;
    moveTaskToBack(): Promise<void>;
    getSafeAreaInsets(): Promise<AndroidSystemBarsState>;
    setKeepScreenOn(options: { enabled: boolean }): Promise<void>;
    setSystemBarAppearance(options: { light: boolean; immersive?: boolean }): Promise<void>;
    /** Hides (true) or restores (false) the system status and navigation bars. */
    setImmersiveMode(options: { enabled: boolean }): Promise<AndroidSystemBarsState>;
    getImmersiveMode(): Promise<AndroidImmersiveModeState>;
    /** Returns the installed Android package's versionName and versionCode. */
    getAppInfo?: () => Promise<AndroidAppInfo>;
    /** Opens an HTTPS URL in the Android system browser. */
    openExternalUrl?: (options: { url: string }) => Promise<void>;
    addListener(
        eventName: 'mediaAction',
        listenerFunc: (event: AndroidMediaActionEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'appBackgroundChanged',
        listenerFunc: (event: AndroidBackgroundEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'safeAreaInsetsChanged',
        listenerFunc: (event: AndroidSystemBarsState) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
}

interface CapacitorBridgeGlobal {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
        FoliaAndroid?: FoliaAndroidNativePlugin;
    };
}

const getCapacitorGlobal = (): CapacitorBridgeGlobal | undefined => {
    if (typeof window === 'undefined') return undefined;
    return (window as Window & { Capacitor?: CapacitorBridgeGlobal }).Capacitor;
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

/** Same-origin path intercepted by Android's native WebViewClient for bundled sources. */
export const resolveAndroidNativeSourceApiBase = (sourceId: string): string => {
    if (!isAndroidApp()) return '';
    return `/__folia_source_api/${encodeURIComponent(sourceId)}`;
};

/** Returns the native Capacitor FoliaAndroid plugin when available on Android. */
export const getAndroidNativePlugin = (): FoliaAndroidNativePlugin | null => {
    if (!isCapacitorNativeAndroid()) return null;
    return getCapacitorGlobal()?.Plugins?.FoliaAndroid ?? null;
};

/**
 * Classifies viewport dimensions for Samsung Galaxy Tab S8 Ultra (1480x924 / 924x1480 dp)
 * and common Android phones in both portrait and landscape orientations.
 */
export const classifyAndroidViewport = (width: number, height: number): AndroidViewportProfile => {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    const shortest = Math.min(safeWidth, safeHeight);
    const isTablet = shortest >= 600;
    const isLandscape = safeWidth > safeHeight;
    if (isTablet) {
        return isLandscape ? 'tablet-landscape' : 'tablet-portrait';
    }
    return isLandscape ? 'phone-landscape' : 'phone-portrait';
};

/** Responsive grid column counts tuned for Tab S8 Ultra and phones. */
export const resolveAndroidGridColumns = (width: number, height: number, hasDetailPane: boolean): number => {
    const profile = classifyAndroidViewport(width, height);
    if (profile === 'tablet-landscape') {
        if (hasDetailPane) return width >= 1320 ? 4 : 3;
        return width >= 1320 ? 6 : 5;
    }
    if (profile === 'tablet-portrait') {
        return width >= 820 ? 4 : 3;
    }
    if (profile === 'phone-landscape') {
        return width >= 760 ? 4 : 3;
    }
    return width >= 460 ? 3 : 2;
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
