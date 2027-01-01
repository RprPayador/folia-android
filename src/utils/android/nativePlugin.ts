import type { AccountReadOutcome } from '../../services/onlineMusic/account/accountRead';
import { isCapacitorNativeAndroid } from './environment';

// Capacitor FoliaAndroid native plugin contract, browser event names, and SAF local media URL helpers.

export const ANDROID_BACK_EVENT = 'folia-android-back';
export const ANDROID_BACKGROUND_EVENT = 'folia-android-background';
/** Browser-side twin of the plugin's `mediaAction`: the native shell dispatches it directly on `window`. */
export const ANDROID_MEDIA_ACTION_EVENT = 'folia-android-media-action';
/** Browser-side twin of the plugin's `sleepTimerExpired`: native MediaPlaybackService sleep-timer expiry handoff. */
export const ANDROID_SLEEP_TIMER_EXPIRED_EVENT = 'folia-android-sleep-timer-expired';
/** Browser-side twin of the plugin's `audioInterruption`: passive native call/noisy/external-audio transitions. */
export const ANDROID_AUDIO_INTERRUPTION_EVENT = 'folia-android-audio-interruption';
/** Browser-side twin of the plugin's `networkStateChanged`: native ConnectivityManager transition snapshots. */
export const ANDROID_NETWORK_CHANGED_EVENT = 'folia-android-network-changed';
/** Browser-side twin of the plugin's `safeAreaInsetsChanged`: the native shell dispatches it on `window`. */
export const ANDROID_INSETS_CHANGED_EVENT = 'folia-android-insets-changed';
/** Browser-side event emitted when Android WindowManager reports a foldable posture or hinge geometry change. */
export const ANDROID_FOLD_POSTURE_CHANGED_EVENT = 'folia-android-fold-posture-changed';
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
/** Browser-side twin of the plugin's `systemThemeChanged`: native uiMode or theme preference updates. */
export const ANDROID_SYSTEM_THEME_CHANGED_EVENT = 'folia-android-system-theme-changed';
/** Browser-side event emitted after native clears gesture exclusion rects on config/multi-window changes. */
export const ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT = 'folia-android-gesture-exclusion-resync';
/** Browser-side twin of the plugin's `externalIntent`: unified share, Deep Link, and external audio handoff. */
export const ANDROID_EXTERNAL_INTENT_EVENT = 'folia-android-external-intent';
/** Window global used to hand off a cold-start external intent payload before React mounts listeners. */
export const ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL = '__foliaPendingExternalIntent';
/** Read-only window global injected by MainActivity exposing savedInstanceState recreation context. */
export const ANDROID_LAUNCH_CONTEXT_GLOBAL = '__foliaAndroidLaunchContext';
/** Sentinel treeUri shared with AndroidLocalMediaProxy for staged external audio URIs. */
export const ANDROID_EXTERNAL_AUDIO_TREE_URI = 'folia-external-audio://session';
/** Same-origin path intercepted by Android's native WebViewClient for SAF local media streaming. */
export const ANDROID_LOCAL_MEDIA_PROXY_PATH = '/__folia_local_media';
/** Canonical query parameter contract shared with AndroidLocalMediaProxy.kt. */
export const ANDROID_LOCAL_MEDIA_QUERY_PARAMS = {
    treeUri: 'treeUri',
    documentUri: 'documentUri',
    kind: 'kind',
} as const;

export interface AndroidSafeAreaInsets {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

export type AndroidFoldPosture = 'flat' | 'tabletop' | 'book';
export type AndroidFoldOrientation = 'none' | 'horizontal' | 'vertical';
export type AndroidFoldOcclusionType = 'none' | 'full';

/** WebView-relative CSS-pixel foldable posture snapshot synced from Jetpack WindowManager. */
export interface AndroidFoldPostureState {
    posture: AndroidFoldPosture;
    orientation: AndroidFoldOrientation;
    isSeparating: boolean;
    occlusionType?: AndroidFoldOcclusionType;
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

/** CSS-pixel bounding rectangle reported to Android for system gesture exclusion (API 29+). */
export interface AndroidGestureExclusionRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
    priority?: number;
}

/** Native system-bar snapshot: safe-area insets plus whether the bars are hidden (immersive). */
export interface AndroidSystemBarsState extends AndroidSafeAreaInsets {
    immersive: boolean;
    statusBarVisible: boolean;
    navigationBarVisible: boolean;
    isInMultiWindowMode?: boolean;
}

export interface AndroidImmersiveModeState {
    immersive: boolean;
    immersiveRequested?: boolean;
    statusBarVisible: boolean;
    navigationBarVisible: boolean;
}

export interface AndroidMediaQueueItemPayload {
    mediaId: string;
    title: string;
    artist: string;
    album: string;
    coverUrl?: string;
    durationMs?: number;
    requiresNetwork?: boolean;
}

export type AndroidMediaRepeatMode = 'off' | 'all' | 'one';
export type AndroidMediaShuffleMode = 'none' | 'all';

export interface AndroidMediaStatePayload {
    title: string;
    artist: string;
    album: string;
    coverUrl?: string;
    isPlaying: boolean;
    isBuffering?: boolean;
    pendingNetworkRecovery?: boolean;
    activeMediaStreamCount?: number;
    requiresNetwork?: boolean;
    mediaId?: string;
    durationMs: number;
    positionMs: number;
    closeAckGeneration?: number;
    repeatMode?: AndroidMediaRepeatMode;
    shuffleMode?: AndroidMediaShuffleMode;
    queue?: AndroidMediaQueueItemPayload[];
}

export interface AndroidMediaActionEvent {
    action:
        | 'play'
        | 'pause'
        | 'toggle'
        | 'next'
        | 'previous'
        | 'seekTo'
        | 'close'
        | 'playFromMediaId'
        | 'playFromSearch'
        | 'setRepeatMode'
        | 'setShuffleMode';
    positionMs?: number;
    mediaId?: string;
    query?: string;
    mediaFocus?: string;
    title?: string;
    artist?: string;
    album?: string;
    repeatMode?: AndroidMediaRepeatMode;
    shuffleMode?: AndroidMediaShuffleMode;
    closeGeneration?: number;
    seq?: number;
}

export interface AndroidMediaBridgeReadyResult {
    pendingAction?: AndroidMediaActionEvent | null;
}

export interface AndroidSetSleepTimerOptions {
    deadlineMs: number;
    token: string;
}

export interface AndroidSleepTimerExpiredEvent {
    token: string;
    deadlineMs: number;
    firedAtMs: number;
    seq?: number;
}

export interface AndroidBackgroundEvent {
    background: boolean;
}

export type AndroidAudioInterruptionPhase = 'idle' | 'began' | 'ended' | 'noisy' | 'conflict';
export type AndroidAudioInterruptionKind = 'none' | 'call' | 'external_playback' | 'becoming_noisy' | 'external_media_conflict';

export interface AndroidAudioInterruptionEvent {
    seq?: number;
    serviceGeneration?: number;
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
    metered?: boolean;
    dataSaver?: boolean;
    networkHandle?: string;
    generation?: number;
    reason?: string;
}

export interface AndroidAppInfo {
    versionName: string;
    versionCode: number;
    packageName?: string;
}

export type AndroidSystemSettingsTarget = 'notifications' | 'notification_channel' | 'battery' | 'app';

export interface AndroidSystemHealthStatus {
    sdkInt: number;
    ignoringBatteryOptimizations: boolean;
    powerSaveMode: boolean;
    backgroundRestricted: boolean;
    notificationsEnabled: boolean;
    notificationPermissionGranted: boolean;
    mediaChannelMuted: boolean;
    mediaChannelId: string;
    notificationsUsable: boolean;
    hasBatteryRestriction: boolean;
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

export interface AndroidNeteaseApiRequest {
    route: string;
    query?: string;
    timeoutMs?: number;
}

export interface AndroidNeteaseApiResponse {
    statusCode: number;
    bodyJson: string;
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
    /** Whether `omni.readAccount` verified the signed-in session after native auth completion. */
    verified?: boolean;
    /** Raw outcome returned by `omni.readAccount` during the bridge refresh pass. */
    readOutcome?: AccountReadOutcome;
}

/** JS-side enriched payload dispatched on `ANDROID_SOURCE_AUTH_REFRESHED_EVENT`. */
export interface AndroidSourceAuthRefreshedEvent extends AndroidSourceAuthChangedEvent {
    /** Distinguishes background credential expiry ('expired') from active login flows. */
    reason?: 'login' | 'expired';
}

export interface AndroidSharedContentEvent {
    text: string;
    url?: string | null;
    subject?: string | null;
    queryHint?: string | null;
    seq?: number;
}

export type AndroidNativeThemeMode = 'light' | 'dark' | 'system';

export interface AndroidSystemThemeState {
    mode: AndroidNativeThemeMode;
    systemIsDaylight: boolean;
    effectiveIsDaylight: boolean;
    surfaceColorHex: string;
    seq?: number;
}

/** Read-only native Activity launch context exposed to distinguish cold starts from savedInstanceState recreations. */
export interface AndroidLaunchContext {
    restoredFromSavedState: boolean;
    immersiveRequested?: boolean;
    lightSystemBarsRequested?: boolean;
}

export type AndroidExternalIntentKind = 'share' | 'deeplink' | 'audio' | 'voice_search' | 'unsupported';

export interface AndroidExternalAudioItem {
    audioUri: string;
    audioProxyUrl?: string | null;
    mimeType?: string | null;
    displayName?: string | null;
    durationMs?: number | null;
    fileSize?: number | null;
    title?: string | null;
    artist?: string | null;
    album?: string | null;
    hasEmbeddedCover?: boolean | null;
}

export interface AndroidExternalIntentEvent {
    seq?: number;
    kind: AndroidExternalIntentKind;
    action?: string | null;
    text?: string | null;
    url?: string | null;
    subject?: string | null;
    queryHint?: string | null;
    route?: string | null;
    query?: string | null;
    mediaFocus?: string | null;
    target?: string | null;
    sourceId?: string | null;
    trackId?: string | null;
    audioUri?: string | null;
    audioProxyUrl?: string | null;
    mimeType?: string | null;
    displayName?: string | null;
    durationMs?: number | null;
    fileSize?: number | null;
    title?: string | null;
    artist?: string | null;
    album?: string | null;
    hasEmbeddedCover?: boolean | null;
    audioItems?: AndroidExternalAudioItem[] | null;
    skippedCount?: number | null;
    reason?: string | null;
}

export interface AndroidPendingExternalIntentResult {
    intent: AndroidExternalIntentEvent | null;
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
    hasEmbeddedCover?: boolean;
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

export interface AndroidLocalCoverExistsRequest {
    assetId: string;
}

export interface AndroidLocalCoverExistsResult {
    exists: boolean;
}

export interface AndroidSaveLocalCoverAssetRequest {
    assetId: string;
    mimeType: string;
    dataBase64: string;
}

export interface AndroidSaveLocalCoverAssetResult {
    saved: boolean;
    mimeType: string;
    size: number;
}

export interface AndroidLocalCoverRemoveRequest {
    assetId: string;
}

export interface AndroidLocalCoverRemoveResult {
    removed: boolean;
}

export interface AndroidLocalCoverRemoveManyRequest {
    assetIds: string[];
}

export interface AndroidLocalCoverRemoveManyResult {
    removedCount: number;
}

export interface AndroidLocalCoverClearResult {
    cleared: boolean;
}

export interface AndroidPluginListenerHandle {
    remove: () => Promise<void> | void;
}

export interface FoliaAndroidNativePlugin {
    updateMediaState(payload: AndroidMediaStatePayload): Promise<void>;
    clearMediaState(): Promise<void>;
    /** Signals that the JS mediaAction listener is attached and playback state has hydrated, returning any buffered action. */
    notifyMediaBridgeReady?: () => Promise<AndroidMediaBridgeReadyResult>;
    /** Schedules a single-active native sleep timer in MediaPlaybackService. */
    setSleepTimer?: (options: AndroidSetSleepTimerOptions) => Promise<void>;
    /** Cancels any active native sleep timer in MediaPlaybackService. */
    cancelSleepTimer?: () => Promise<void>;
    moveTaskToBack(): Promise<void>;
    /** Enables or disables native OnBackPressedCallback interception so Android 13+ can run predictive back-to-home preview on root views. */
    setBackInterceptionEnabled?: (options: { enabled: boolean }) => Promise<void>;
    /** Reports visible edge-interactive CSS rectangles to Android for per-edge 200dp system gesture exclusion (API 29+). */
    setGestureExclusionRects?: (options: { rects: AndroidGestureExclusionRect[] }) => Promise<void>;
    getSafeAreaInsets(): Promise<AndroidSystemBarsState>;
    setKeepScreenOn(options: { enabled: boolean }): Promise<void>;
    setSystemBarAppearance(options: { light: boolean; immersive?: boolean }): Promise<AndroidSystemBarsState> | Promise<void>;
    /** Reads the current Android native system theme snapshot (mode, uiMode daylight state, and surface color). */
    getSystemTheme?: () => Promise<AndroidSystemThemeState>;
    /** Reads the native Activity launch context (whether recreated from savedInstanceState and initial bar state). */
    getLaunchContext?: () => Promise<AndroidLaunchContext>;
    /** Persists and applies the user-selected native theme preference (`light` | `dark` | `system`). */
    setNativeTheme?: (options: { mode: AndroidNativeThemeMode }) => Promise<AndroidSystemThemeState>;
    /** Consumes and returns any cold-start pending external intent (share, Deep Link, or external audio). */
    consumePendingExternalIntent?: () => Promise<AndroidPendingExternalIntentResult>;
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
    /** Executes a NetEase Cloud Music API request asynchronously on the native plugin thread pool. */
    neteaseApiRequest?: (options: AndroidNeteaseApiRequest) => Promise<AndroidNeteaseApiResponse>;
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
    /** Queries current Android power/background restriction and media notification health status. */
    getSystemHealthStatus?: () => Promise<AndroidSystemHealthStatus>;
    /** Opens Android App Notification / Media Channel / Battery / Application Details settings. */
    openAppSettings?: (options: { target: 'notifications' | 'notification_channel' | 'battery' | 'app' }) => Promise<void>;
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
    /** Checks whether a content-addressed local cover asset exists in Android app-private storage. */
    hasLocalCoverAsset?: (options: AndroidLocalCoverExistsRequest) => Promise<AndroidLocalCoverExistsResult>;
    /** Persists a validated content-addressed local cover binary to Android app-private storage. */
    saveLocalCoverAsset?: (options: AndroidSaveLocalCoverAssetRequest) => Promise<AndroidSaveLocalCoverAssetResult>;
    /** Deletes a single local cover binary and its derived thumbnails from Android app-private storage. */
    removeLocalCoverAsset?: (options: AndroidLocalCoverRemoveRequest) => Promise<AndroidLocalCoverRemoveResult>;
    /** Deletes a batch of local cover binaries and derived thumbnails from Android app-private storage. */
    removeLocalCoverAssets?: (options: AndroidLocalCoverRemoveManyRequest) => Promise<AndroidLocalCoverRemoveManyResult>;
    /** Clears all local cover binaries and derived thumbnails from Android app-private storage. */
    clearLocalCoverAssets?: () => Promise<AndroidLocalCoverClearResult>;
    /** Queries the latest passive native audio interruption snapshot. */
    getAudioInterruptionState?: () => Promise<AndroidAudioInterruptionEvent>;
    /** Queries the latest native ConnectivityManager network snapshot. */
    getNetworkState?: () => Promise<AndroidNetworkStateEvent>;
    addListener(
        eventName: 'mediaAction',
        listenerFunc: (event: AndroidMediaActionEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'sleepTimerExpired',
        listenerFunc: (event: AndroidSleepTimerExpiredEvent) => void,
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
    addListener(
        eventName: 'systemThemeChanged',
        listenerFunc: (event: AndroidSystemThemeState) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
    addListener(
        eventName: 'externalIntent',
        listenerFunc: (event: AndroidExternalIntentEvent) => void,
    ): Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle;
}

interface CapacitorPluginBridgeGlobal {
    Plugins?: {
        FoliaAndroid?: FoliaAndroidNativePlugin;
    };
}

/** Returns the native Capacitor FoliaAndroid plugin when available on Android. */
export const getAndroidNativePlugin = (): FoliaAndroidNativePlugin | null => {
    if (!isCapacitorNativeAndroid() || typeof window === 'undefined') return null;
    const cap = (window as Window & { Capacitor?: CapacitorPluginBridgeGlobal }).Capacitor;
    return cap?.Plugins?.FoliaAndroid ?? null;
};

/** Reads and validates the native-injected read-only launch context global when present. */
export const readAndroidLaunchContextGlobal = (): AndroidLaunchContext | null => {
    if (typeof window === 'undefined') return null;
    const raw = (window as unknown as Record<string, unknown>)[ANDROID_LAUNCH_CONTEXT_GLOBAL];
    if (!raw || typeof raw !== 'object') return null;
    const candidate = raw as Record<string, unknown>;
    if (typeof candidate.restoredFromSavedState !== 'boolean') return null;
    const result: AndroidLaunchContext = {
        restoredFromSavedState: candidate.restoredFromSavedState,
    };
    if (typeof candidate.immersiveRequested === 'boolean') {
        result.immersiveRequested = candidate.immersiveRequested;
    }
    if (typeof candidate.lightSystemBarsRequested === 'boolean') {
        result.lightSystemBarsRequested = candidate.lightSystemBarsRequested;
    }
    return result;
};

export interface AndroidLocalCoverNativeBridge {
    hasLocalCoverAsset: (options: AndroidLocalCoverExistsRequest) => Promise<AndroidLocalCoverExistsResult>;
    saveLocalCoverAsset: (options: AndroidSaveLocalCoverAssetRequest) => Promise<AndroidSaveLocalCoverAssetResult>;
    removeLocalCoverAsset: (options: AndroidLocalCoverRemoveRequest) => Promise<AndroidLocalCoverRemoveResult>;
    removeLocalCoverAssets?: (options: AndroidLocalCoverRemoveManyRequest) => Promise<AndroidLocalCoverRemoveManyResult>;
    clearLocalCoverAssets?: () => Promise<AndroidLocalCoverClearResult>;
}

/** Returns the Android native local cover storage bridge when the installed APK supports it. */
export const getAndroidLocalCoverBridge = (): AndroidLocalCoverNativeBridge | null => {
    const plugin = getAndroidNativePlugin();
    if (
        !plugin
        || typeof plugin.hasLocalCoverAsset !== 'function'
        || typeof plugin.saveLocalCoverAsset !== 'function'
        || typeof plugin.removeLocalCoverAsset !== 'function'
    ) {
        return null;
    }
    return plugin as AndroidLocalCoverNativeBridge;
};

/** True when the installed Android APK exposes the native local cover binary storage bridge. */
export const hasAndroidLocalCoverBridge = (): boolean => getAndroidLocalCoverBridge() !== null;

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
