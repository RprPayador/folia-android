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
/** Browser-side twin of the plugin's `mediaAction`: the native shell dispatches it directly on `window`. */
export const ANDROID_MEDIA_ACTION_EVENT = 'folia-android-media-action';
/** Browser-side twin of the plugin's `audioInterruption`: passive native call/noisy/external-audio transitions. */
export const ANDROID_AUDIO_INTERRUPTION_EVENT = 'folia-android-audio-interruption';
/** Browser-side twin of the plugin's `networkStateChanged`: native ConnectivityManager transition snapshots. */
export const ANDROID_NETWORK_CHANGED_EVENT = 'folia-android-network-changed';
/** Browser-side twin of the plugin's `safeAreaInsetsChanged`: the native shell dispatches it on `window`. */
export const ANDROID_INSETS_CHANGED_EVENT = 'folia-android-insets-changed';
/** Browser-side event emitted when a shared verification link or OAuth callback finishes source sign-in natively. */
export const ANDROID_SOURCE_AUTH_CHANGED_EVENT = 'folia-android-source-auth-changed';
/** Browser-side event emitted after the root Android bridge refreshes account state for a native source auth change. */
export const ANDROID_SOURCE_AUTH_REFRESHED_EVENT = 'folia-android-source-auth-refreshed';
/** Browser-side event emitted during native Android SAF directory scanning. */
export const ANDROID_LOCAL_SCAN_PROGRESS_EVENT = 'folia-android-local-scan-progress';
/** Browser-side event emitted when Android receives a non-verification ACTION_SEND share intent. */
export const ANDROID_SHARED_CONTENT_EVENT = 'folia-android-shared-content';
/** Window global used to hand off a cold-start shared content payload before React mounts listeners. */
export const ANDROID_PENDING_SHARED_CONTENT_GLOBAL = '__foliaPendingSharedContent';
/** Same-origin path intercepted by Android's native WebViewClient for SAF local media streaming. */
export const ANDROID_LOCAL_MEDIA_PROXY_PATH = '/__folia_local_media';
/** Canonical query parameter contract shared with AndroidLocalMediaProxy.kt. */
export const ANDROID_LOCAL_MEDIA_QUERY_PARAMS = {
    treeUri: 'treeUri',
    documentUri: 'documentUri',
    kind: 'kind',
} as const;

type AndroidBackHandler = () => boolean;
const androidBackHandlers: AndroidBackHandler[] = [];

/**
 * Registers a LIFO Android hardware/gesture Back handler (e.g. a nested Settings drawer or StudioWindow).
 * Handlers run newest-first inside `useAndroidNativeBridge` before top-level overlay closing.
 */
export const registerAndroidBackHandler = (handler: AndroidBackHandler): (() => void) => {
    androidBackHandlers.push(handler);
    return () => {
        const index = androidBackHandlers.lastIndexOf(handler);
        if (index >= 0) {
            androidBackHandlers.splice(index, 1);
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
    isBuffering?: boolean;
    requiresNetwork?: boolean;
    mediaId?: string;
    durationMs: number;
    positionMs: number;
    closeAckGeneration?: number;
}

export interface AndroidMediaActionEvent {
    action: 'play' | 'pause' | 'toggle' | 'next' | 'previous' | 'seekTo' | 'close';
    positionMs?: number;
    closeGeneration?: number;
    seq?: number;
}

export interface AndroidBackgroundEvent {
    background: boolean;
}

export type AndroidAudioInterruptionPhase = 'idle' | 'began' | 'ended' | 'noisy';
export type AndroidAudioInterruptionKind = 'none' | 'call' | 'external_playback' | 'becoming_noisy';

export interface AndroidAudioInterruptionEvent {
    seq?: number;
    active: boolean;
    phase: AndroidAudioInterruptionPhase;
    kind: AndroidAudioInterruptionKind;
    audioMode?: number;
    timestampMs?: number;
}

export type AndroidNetworkTransportKind = 'none' | 'wifi' | 'cellular' | 'ethernet' | 'vpn' | 'other';

export interface AndroidNetworkStateEvent {
    seq?: number;
    connected: boolean;
    validated?: boolean;
    transport?: AndroidNetworkTransportKind;
    reason?: string;
}

export interface AndroidAppInfo {
    versionName: string;
    versionCode: number;
    packageName?: string;
}

export interface AndroidAiCredentialStatus {
    GEMINI_API_KEY: boolean;
    OPENAI_API_KEY: boolean;
    OPENAI_API_KEY_ENDPOINT: string | null;
}

export interface AndroidAiProxyRequest {
    method: 'GET' | 'POST';
    url: string;
    headers?: Record<string, string>;
    body?: string;
    authSlot: 'GEMINI_API_KEY' | 'OPENAI_API_KEY';
    authScheme: 'bearer' | 'x-api-key' | 'x-goog-api-key';
    endpointUrl?: string;
    draftApiKey?: string;
    timeoutMs?: number;
}

export interface AndroidAiProxyResponse {
    ok: boolean;
    status: number;
    statusText: string;
    bodyText: string;
    durationMs: number;
    errorCode?: string;
    errorMessage?: string;
}

export interface AndroidSourceProxyRequest {
    sourceId: string;
    method?: 'GET' | 'POST';
    url: string;
    headers?: Record<string, string>;
    body?: string;
    includeAuth?: boolean;
    timeoutMs?: number;
}

export interface AndroidSourceProxyResponse {
    ok: boolean;
    status: number;
    statusText: string;
    bodyText: string;
    contentType?: string;
    finalUrl?: string;
    durationMs: number;
    errorCode?: string;
    errorMessage?: string;
}

export interface AndroidSourceAuthStatus {
    sourceId: string;
    hasCookie: boolean;
    updatedAt: number | null;
}

export interface AndroidSourceWebLoginResult extends AndroidSourceAuthStatus {
    status: 'authenticated' | 'cancelled' | 'failed';
    errorCode?: string | null;
    errorMessage?: string | null;
    browserPackage?: string | null;
    url?: string | null;
}

export interface AndroidExternalUrlLaunchResult {
    launched: boolean;
    mode?: 'custom_tabs' | 'browser_action_view' | 'none';
    browserPackage?: string | null;
    errorCode?: string | null;
    url?: string | null;
}

export interface AndroidSourceExternalAppInfo {
    sourceId: string;
    packageName: string;
    loginUrl: string;
    installed: boolean;
}

export type AndroidSourceExternalAppsMap = Record<string, AndroidSourceExternalAppInfo>;

export interface AndroidOfficialAppLaunchResult {
    launched: boolean;
    installed: boolean;
    packageName: string;
}

export interface AndroidSourceAuthChangedEvent {
    sourceId: string;
    authenticated: boolean;
    seq?: number;
}

export interface AndroidSharedContentEvent {
    text: string;
    url?: string | null;
    subject?: string | null;
    queryHint?: string | null;
    seq?: number;
}

export interface AndroidStorageInfo {
    cacheBytes: number;
    filesBytes: number;
    cachePath: string;
    filesPath: string;
}

export interface AndroidClipboardReadResult {
    text: string;
}

export interface AndroidClipboardWriteOptions {
    text: string;
    label?: string;
    sensitive?: boolean;
}

export interface AndroidFileExportRequest {
    fileName: string;
    mimeType: string;
    encoding: 'utf8' | 'base64';
    data: string;
}

export interface AndroidStagedExportBeginRequest {
    fileName?: string;
    mimeType?: string;
    expectedBytes?: number;
}

export interface AndroidStagedExportBeginResult {
    status?: 'ready' | 'failed';
    sessionId?: string;
    uploadUrl?: string;
    token?: string;
    maxBytes?: number;
    reason?: string;
    message?: string;
}

export interface AndroidStagedExportCommitRequest {
    sessionId: string;
    fileName: string;
    mimeType: string;
}

export interface AndroidStagedExportAbortRequest {
    sessionId: string;
}

export interface AndroidFileExportResult {
    status: 'saved' | 'cancelled' | 'failed';
    uri?: string;
    bytesWritten?: number;
    reason?: string;
    message?: string;
}

export interface AndroidLocalDirectoryPickResult {
    status: 'selected' | 'cancelled' | 'failed';
    treeUri?: string;
    displayName?: string;
    persisted?: boolean;
    reason?: string;
    message?: string;
}

export interface AndroidLocalDirectoryInfo {
    treeUri: string;
    displayName: string;
    readable: boolean;
}

export interface AndroidLocalDirectoryListResult {
    directories: AndroidLocalDirectoryInfo[];
}

export interface AndroidLocalDirectoryPermissionResult {
    granted: boolean;
    readable: boolean;
    displayName: string;
}

export interface AndroidLocalDirectoryReleaseResult {
    released: boolean;
}

export interface AndroidScannedFileRecord {
    name: string;
    relativePath: string;
    kind: 'audio' | 'lyric' | 'translationLyric' | 'cover' | 'other';
    size: number;
    lastModified: number;
    documentUri: string;
    mimeType: string;
}

export interface AndroidScannedAudioTrack {
    documentUri: string;
    fileName: string;
    folderName: string;
    relativePath: string;
    size: number;
    lastModified: number;
    mimeType: string;
    reused: boolean;
    durationMs: number;
    bitrate: number;
    title?: string;
    artist?: string;
    albumArtist?: string;
    album?: string;
    trackNumber?: number;
    discNumber?: number;
    hasEmbeddedCover: boolean;
}

export interface AndroidScannedLyricRecord {
    name: string;
    relativePath: string;
    kind: 'lyric' | 'translationLyric';
    size: number;
    lastModified: number;
    documentUri?: string;
    content?: string;
}

export interface AndroidScannedCoverRecord {
    name: string;
    relativePath: string;
    folderName: string;
    size: number;
    lastModified: number;
    documentUri: string;
    mimeType: string;
}

export interface AndroidLocalScanRequest {
    treeUri: string;
    rootFolderName?: string;
    ignoredFolderPaths?: string[];
    knownSignatures?: Record<string, string>;
}

export interface AndroidLocalScanResult {
    treeUri: string;
    rootFolderName: string;
    relevantFileCount: number;
    ignoreRuleCount: number;
    unreadablePaths: string[];
    files: AndroidScannedFileRecord[];
    audioTracks: AndroidScannedAudioTrack[];
    lyrics: AndroidScannedLyricRecord[];
    covers: AndroidScannedCoverRecord[];
}

export interface AndroidLocalScanProgressEvent {
    active: boolean;
    folderName: string;
    completedSongs: number;
    totalSongs: number;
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
    /** Opens an HTTPS URL in a package-locked real Android system browser / Custom Tabs. */
    openExternalUrl?: (options: { url: string }) => Promise<AndroidExternalUrlLaunchResult | undefined>;
    /** Reads which AI provider keys are stored in Android Keystore (never returns plaintext keys). */
    getAiCredentialStatus?: () => Promise<AndroidAiCredentialStatus>;
    /** Encrypts and persists an AI provider API key in Android Keystore. */
    saveAiApiKey?: (options: { keyName: 'GEMINI_API_KEY' | 'OPENAI_API_KEY'; apiKey: string; endpointUrl?: string }) => Promise<AndroidAiCredentialStatus>;
    /** Removes a saved AI provider API key from Android Keystore. */
    clearAiApiKey?: (options: { keyName: 'GEMINI_API_KEY' | 'OPENAI_API_KEY' }) => Promise<AndroidAiCredentialStatus>;
    /** Executes an HTTPS AI provider request through native OkHttp with Keystore credential injection. */
    aiHttpRequest?: (options: AndroidAiProxyRequest) => Promise<AndroidAiProxyResponse>;
    /** Executes an HTTPS streaming-source request through native OkHttp with domain allowlist and Keystore cookies. */
    sourceHttpRequest?: (options: AndroidSourceProxyRequest) => Promise<AndroidSourceProxyResponse>;
    /** Returns whether a streaming source currently has an encrypted session cookie in Android Keystore. */
    getSourceAuthStatus?: (options: { sourceId: string }) => Promise<AndroidSourceAuthStatus>;
    /** Encrypts and persists a streaming source cookie directly in Android Keystore (manual fallback). */
    saveSourceCookie?: (options: { sourceId: string; cookie: string }) => Promise<AndroidSourceAuthStatus>;
    /** Clears a streaming source cookie from Android Keystore and WebView CookieManager. */
    clearSourceAuth?: (options: { sourceId: string }) => Promise<AndroidSourceAuthStatus>;
    /** Opens interactive streaming-source login (browser-locked Custom Tabs OAuth for SoundCloud, or explicit embedded WebView fallback). */
    openSourceWebLogin?: (options: {
        sourceId: string;
        initialUrl?: string;
        preferEmbeddedWebView?: boolean;
    }) => Promise<AndroidSourceWebLoginResult>;
    /** Detects whether official Android companion apps (Bandcamp / SoundCloud) are installed. */
    getSourceExternalApps?: () => Promise<AndroidSourceExternalAppsMap>;
    /** Launches an installed official companion app for the given streaming source. */
    openOfficialSourceApp?: (options: { sourceId: string }) => Promise<AndroidOfficialAppLaunchResult>;
    /** Opens Android App Notification / Battery / Application Details settings. */
    openAppSettings?: (options: { target: 'notifications' | 'battery' | 'app' }) => Promise<void>;
    /** Opens the native Android Share Sheet with plain text content. */
    shareText?: (options: { title?: string; text: string }) => Promise<void>;
    /** Reads plain text from Android's ClipboardManager on the main thread. */
    readClipboardText?: () => Promise<AndroidClipboardReadResult>;
    /** Writes plain text to Android's ClipboardManager on the main thread (supports Android 13+ sensitive flag). */
    writeClipboardText?: (options: AndroidClipboardWriteOptions) => Promise<void>;
    /** Exports a UTF-8 text or base64 binary file via Android Storage Access Framework (ACTION_CREATE_DOCUMENT). */
    exportFile?: (options: AndroidFileExportRequest) => Promise<AndroidFileExportResult>;
    /** Starts a single-flight loopback streaming staging session for binary/large Android SAF exports. */
    beginStagedExport?: (options?: AndroidStagedExportBeginRequest) => Promise<AndroidStagedExportBeginResult>;
    /** Opens Android SAF (or share fallback) to save a previously uploaded staged export session. */
    commitStagedExport?: (options: AndroidStagedExportCommitRequest) => Promise<AndroidFileExportResult>;
    /** Aborts an active staged export session and removes its temporary file. */
    abortStagedExport?: (options: AndroidStagedExportAbortRequest) => Promise<{ aborted?: boolean }>;
    /** Inspects Android app-scoped cache and files directory usage. */
    getStorageInfo?: () => Promise<AndroidStorageInfo>;
    /** Clears the native Android cacheDir safely. */
    clearNativeCache?: () => Promise<AndroidStorageInfo>;
    /** Purges unreferenced in-memory Blink/Skia bitmaps without deleting HTTP disk cache. */
    trimWebViewMemory?: () => Promise<void>;
    /** Opens Android Storage Access Framework directory picker (ACTION_OPEN_DOCUMENT_TREE). */
    pickLocalDirectory?: () => Promise<AndroidLocalDirectoryPickResult>;
    /** Lists persisted SAF directory permissions held by the app. */
    listLocalDirectories?: () => Promise<AndroidLocalDirectoryListResult>;
    /** Verifies whether a persisted SAF tree URI is still granted and readable. */
    checkLocalDirectoryPermission?: (options: { treeUri: string }) => Promise<AndroidLocalDirectoryPermissionResult>;
    /** Releases a persisted SAF tree URI permission. */
    releaseLocalDirectory?: (options: { treeUri: string }) => Promise<AndroidLocalDirectoryReleaseResult>;
    /** Recursively scans a persisted SAF directory tree for audio, lyrics, covers, and metadata. */
    scanLocalDirectory?: (options: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>;
    /** Queries the latest passive native audio interruption snapshot. */
    getAudioInterruptionState?: () => Promise<AndroidAudioInterruptionEvent>;
    /** Queries the latest native ConnectivityManager network snapshot. */
    getNetworkState?: () => Promise<AndroidNetworkStateEvent>;
    addListener(
        eventName: 'mediaAction',
        listenerFunc: (event: AndroidMediaActionEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'audioInterruption',
        listenerFunc: (event: AndroidAudioInterruptionEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'networkStateChanged',
        listenerFunc: (event: AndroidNetworkStateEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'appBackgroundChanged',
        listenerFunc: (event: AndroidBackgroundEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'safeAreaInsetsChanged',
        listenerFunc: (event: AndroidSystemBarsState) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'sourceAuthChanged',
        listenerFunc: (event: AndroidSourceAuthChangedEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'localLibraryScanProgress',
        listenerFunc: (event: AndroidLocalScanProgressEvent) => void,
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

/** True when the current runtime mounts PonderHost and supports interactive Ponder tutorials. */
export const supportsPonder = (): boolean => !isAndroidApp();

/** True when the current runtime mounts ScratchpadHost and supports the scratchpad drawer. */
export const supportsScratchpad = (): boolean => !isAndroidApp();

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

/** True when the installed Android APK exposes the native SAF local music library bridge. */
export const hasAndroidLocalLibraryBridge = (): boolean => {
    const plugin = getAndroidNativePlugin();
    return Boolean(
        plugin
        && typeof plugin.pickLocalDirectory === 'function'
        && typeof plugin.scanLocalDirectory === 'function',
    );
};

/** Builds a same-origin URL served by Android's native Range-capable SAF media proxy. */
export const buildAndroidLocalMediaUrl = (
    treeUri: string,
    documentUri: string,
    kind: 'audio' | 'cover' | 'embeddedCover' | 'lyric' = 'audio',
): string => {
    const params = new URLSearchParams({
        [ANDROID_LOCAL_MEDIA_QUERY_PARAMS.treeUri]: treeUri,
        [ANDROID_LOCAL_MEDIA_QUERY_PARAMS.documentUri]: documentUri,
        [ANDROID_LOCAL_MEDIA_QUERY_PARAMS.kind]: kind,
    });
    return `${ANDROID_LOCAL_MEDIA_PROXY_PATH}?${params.toString()}`;
};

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

export type AndroidScreenOrientation = 'portrait' | 'landscape';

/**
 * Resolves physical screen orientation on full-screen native Android so soft-keyboard height
 * reductions do not flip portrait screens into landscape layouts. Returns `null` outside native
 * Android or in multi-window / freeform windows so callers fall back to viewport aspect ratio.
 */
export const resolveAndroidScreenOrientation = (
    viewportWidth?: number,
    viewportHeight?: number,
): AndroidScreenOrientation | null => {
    if (typeof window === 'undefined' || !isCapacitorNativeAndroid()) return null;

    const screenObj = (window as { screen?: Partial<Screen> }).screen;
    const orientationObj = screenObj?.orientation as { type?: unknown } | undefined;
    let detected: AndroidScreenOrientation | null = null;
    const orientationType = orientationObj?.type;
    if (typeof orientationType === 'string') {
        if (orientationType.startsWith('landscape')) detected = 'landscape';
        else if (orientationType.startsWith('portrait')) detected = 'portrait';
    }
    if (!detected && typeof window.matchMedia === 'function') {
        detected = window.matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait';
    }
    if (!detected) return null;

    const screenWidth = typeof screenObj?.width === 'number' ? screenObj.width : 0;
    const screenHeight = typeof screenObj?.height === 'number' ? screenObj.height : 0;
    if (
        typeof viewportWidth === 'number'
        && viewportWidth > 0
        && screenWidth > 0
        && screenHeight > 0
    ) {
        const dpr = typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0
            ? window.devicePixelRatio
            : 1;
        const maxViewport = Math.max(viewportWidth, viewportHeight ?? viewportWidth);
        const maxScreen = Math.max(screenWidth, screenHeight);
        const scale = dpr > 1 && maxScreen > maxViewport * 1.5 ? dpr : 1;
        const normScreenWidth = screenWidth / scale;
        const normScreenHeight = screenHeight / scale;
        const expectedFullWidth = detected === 'landscape'
            ? Math.max(normScreenWidth, normScreenHeight)
            : Math.min(normScreenWidth, normScreenHeight);
        // Narrow multi-window / freeform windows should classify by their own aspect ratio.
        if (expectedFullWidth > 0 && viewportWidth < expectedFullWidth * 0.8) {
            return null;
        }
    }

    return detected;
};

/**
 * Classifies viewport dimensions for Samsung Galaxy Tab S8 Ultra (1480x924 / 924x1480 dp)
 * and common Android phones in both portrait and landscape orientations.
 */
export const classifyAndroidViewport = (
    width: number,
    height: number,
    orientation?: AndroidScreenOrientation | null,
): AndroidViewportProfile => {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    const resolvedOrientation = orientation ?? resolveAndroidScreenOrientation(safeWidth, safeHeight);
    const isLandscape = resolvedOrientation
        ? resolvedOrientation === 'landscape'
        : safeWidth > safeHeight;
    // When portrait is locked by screen orientation, IME height reduction only shrinks height,
    // so width remains the physical shortest edge for tablet vs phone classification.
    const shortest = resolvedOrientation === 'portrait'
        ? safeWidth
        : Math.min(safeWidth, safeHeight);
    const isTablet = shortest >= 600;
    if (isTablet) {
        return isLandscape ? 'tablet-landscape' : 'tablet-portrait';
    }
    return isLandscape ? 'phone-landscape' : 'phone-portrait';
};

const ANDROID_QUEUE_SHEET_MAX_VH = 0.78;
const ANDROID_QUEUE_SHEET_CHROME_PX = 96;

/**
 * Computes the virtualized play-queue list height inside the 78vh Android player sheet so short
 * landscape viewports (e.g. 360dp tall) and bottom gesture safe areas do not clip the list while
 * very small heights still keep at least one visible row.
 */
export const computeAndroidQueueListHeight = (
    viewportHeight: number,
    queueLength: number,
    rowHeight = 62,
    safeBottomPx = 0,
): number => {
    if (queueLength <= 0) return 0;
    const safeRowHeight = Math.max(1, rowHeight);
    const safeViewportHeight = Math.max(1, viewportHeight);
    const safeBottom = Number.isFinite(safeBottomPx) ? Math.max(0, Math.ceil(safeBottomPx)) : 0;
    const maxSheetHeight = Math.floor(safeViewportHeight * ANDROID_QUEUE_SHEET_MAX_VH);
    const availableHeight = Math.max(safeRowHeight, maxSheetHeight - ANDROID_QUEUE_SHEET_CHROME_PX - safeBottom);
    const preferredHeight = Math.max(safeRowHeight, Math.round(safeViewportHeight * 0.56));
    return Math.min(queueLength * safeRowHeight, Math.min(availableHeight, preferredHeight));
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

/**
 * Computes the fixed row height (including vertical row gap) for a virtualized Android collection
 * grid row so square artwork, 2-line title, and 1-line subtitle never clip or overlap across
 * column changes (e.g. 6 <-> 4 when opening/closing the tablet landscape split detail pane).
 */
export const computeAndroidCollectionRowHeight = (
    containerWidth: number,
    columns: number,
    isWideViewport: boolean,
): number => {
    const safeColumns = Math.max(1, Math.round(columns));
    const horizontalPadding = isWideViewport ? 28 : 16;
    const gap = isWideViewport ? 20 : 16;
    const innerWidth = Math.max(160, containerWidth - horizontalPadding * 2);
    const cardWidth = Math.max(88, (innerWidth - gap * (safeColumns - 1)) / safeColumns);
    // Card has p-2.5 (10px * 2) + 1px border each side = 22px around the square cover box.
    const coverHeight = Math.max(64, cardWidth - 22);
    // Title (mt-2.5 + 2 lines) + subtitle (mt-1 + 1 line) + card vertical padding/border (22px).
    const metaHeight = isWideViewport ? 102 : 94;
    return Math.ceil(coverHeight + metaHeight + gap);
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
