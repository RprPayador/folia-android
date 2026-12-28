// Single declarative cross-platform contract manifest between Android Kotlin bridge files and src/utils/android/nativePlugin.ts.

export const KOTLIN_BRIDGE_FILES = [
    'FoliaAndroidPlugin.kt',
    'PluginBridgeRuntime.kt',
    'PluginMediaBridgeHandler.kt',
    'PluginSystemBridgeHandler.kt',
    'PluginAiBridgeHandler.kt',
    'PluginExportCacheCoordinator.kt',
    'PluginSourceAuthCoordinator.kt',
    'PluginSafLibraryHandler.kt',
    'IncomingIntentParser.kt',
    'IncomingShareIntentResolver.kt',
    'SystemThemeState.kt',
    'SystemBarsState.kt',
    'SystemGestureExclusionState.kt',
    'MainActivityLifecycleCoordinator.kt',
    'FoldablePostureState.kt',
] as const;

export type KotlinBridgeFile = (typeof KOTLIN_BRIDGE_FILES)[number];

export interface NestedRequestObjectContract {
    /** Property path on the TS request parameter type (e.g. `queue`, `rects`). */
    tsProperty: string;
    /** Kotlin helper function that parses items via `optString` / `optDouble` / `optInt` / `optBoolean`. */
    kotlinParserHelper: string;
}

export interface NestedResponseObjectContract {
    /** Property path on the TS return type (dot-separated, e.g. `pendingAction`, `intent`, `intent.audioItems`, `audioTracks`). */
    tsPropertyPath: string;
    /** Kotlin function ref (`fnName` or `File.kt::Class.fnName`) containing the nested object construction. */
    kotlinSourceRef: string;
    /** Optional anchor regex to isolate an inline `JSObject().apply { ... }` inside `kotlinSourceRef`. */
    kotlinBlockAnchor?: RegExp;
    /** If true, ignores nested `JSObject().apply` blocks inside `kotlinSourceRef` when extracting `put(...)` keys. */
    topLevelOnly?: boolean;
    /** Optional TS-only fields populated on the Web side rather than emitted by Kotlin. */
    tsWebOnlyKeys?: readonly string[];
}

export interface EnumLiteralConstraint {
    /** Request property name on the TS parameter type whose string literal union values are verified. */
    tsRequestProperty: string;
    /** Kotlin function or class ref (`fnName` or `File.kt::ClassName`) where all enum wire literals must appear. */
    kotlinSourceRef: string;
    /** Whether `kotlinSourceRef` targets a Kotlin class/enum (`type`) or function (`function`). */
    kotlinTargetKind?: 'function' | 'type';
}

export interface PluginMethodContractEntry {
    name: string;
    returnKind: 'void' | 'object' | 'objectOrVoid' | 'record';
    /** Whether to extract `put(...)` keys from the `@PluginMethod` body itself (defaults to true for non-void when no anchor). */
    includeMethodBodyPuts?: boolean;
    /** Optional anchor regex to extract only the top-level `JSObject().apply` block inside the method body. */
    kotlinTopLevelResponseAnchor?: RegExp;
    /** Kotlin helper function refs that build response payloads for this method. */
    kotlinResponseHelpers?: readonly string[];
    /** If true, Kotlin resolves via an async ActivityCallback / helper rather than directly inside the method body. */
    resolvesViaHelper?: boolean;
    /** Backward-compatible request keys accepted by Kotlin in addition to the canonical TS contract. */
    allowedKotlinCompatRequestKeys?: readonly string[];
    /** Nested request object / array item contracts. */
    nestedRequestObjects?: readonly NestedRequestObjectContract[];
    /** Nested response object / array item contracts. */
    nestedResponseObjects?: readonly NestedResponseObjectContract[];
    /** Explicit enum string literal constraints to verify across TS and Kotlin. */
    enumConstraints?: readonly EnumLiteralConstraint[];
}

export interface KotlinPayloadSourceSpec {
    /** Kotlin function ref (`fnName` or `File.kt::Class.fnName`). */
    ref: string;
    /** How payload keys are constructed in `ref`: `put` calls or inline JS `detail: { ... }` object literal. */
    mode: 'put' | 'inlineJsDetail';
    /** If true, ignores nested `JSObject().apply` / `JSONObject().apply` blocks inside `ref`. */
    topLevelOnly?: boolean;
    /** Optional anchor regex to isolate a nested `JSObject().apply` block. */
    blockAnchor?: RegExp;
}

export interface DualChannelNestedContract {
    tsProperty: string;
    kotlinNotifySource: KotlinPayloadSourceSpec;
    kotlinEvaluateJsSource: KotlinPayloadSourceSpec;
}

export interface NotifyListenerEventContractEntry {
    /** Capacitor `notifyListeners` / `addListener` event name. */
    eventName: string;
    /** Paired native-injected `CustomEvent` name on `window`. */
    customEventName: string;
    /** Exported constant name in `src/utils/android/nativePlugin.ts`. */
    tsEventConstant: string;
    /** Kotlin payload source(s) for the `notifyListeners` channel. */
    kotlinNotifySources: readonly KotlinPayloadSourceSpec[];
    /** Kotlin payload source(s) for the `evaluateJavascript` (`CustomEvent`) channel. */
    kotlinEvaluateJsSources: readonly KotlinPayloadSourceSpec[];
    /** Nested object / array item contracts verified across both channels and TS. */
    nestedObjects?: readonly DualChannelNestedContract[];
    /** Optional TS-only fields added by the Web bridge (e.g. `verified`, `readOutcome`). */
    tsWebOnlyPayloadKeys?: readonly string[];
}

export interface CustomEventContractEntry {
    /** Exact browser `CustomEvent` name dispatched by native Android into WebView. */
    eventName: string;
    /** Exported constant name in `src/utils/android/nativePlugin.ts`. */
    tsConstantName: string;
    /** Kotlin file(s) where `new CustomEvent(...)` is constructed. */
    kotlinFiles: readonly KotlinBridgeFile[];
    /** Optional TS interface name + Kotlin payload source for CustomEvent-only payloads (e.g. shared content). */
    payloadCheck?: {
        tsInterfaceName: string;
        kotlinSource: KotlinPayloadSourceSpec;
    };
}

export interface ColdStartGlobalContractEntry {
    /** Exact `window.<globalName>` property assigned by native Android for cold-start handoff. */
    globalName: string;
    /** Exported constant name in `src/utils/android/nativePlugin.ts`, or `null` if not yet exported as a TS constant. */
    tsConstantName: string | null;
    /** Kotlin file that writes `window.<globalName>`. */
    kotlinFile: KotlinBridgeFile;
}

/** All 46 `@PluginMethod` declarations in `FoliaAndroidPlugin.kt`. */
export const PLUGIN_METHOD_MANIFEST: readonly PluginMethodContractEntry[] = [
    {
        name: 'notifyMediaBridgeReady',
        returnKind: 'object',
        nestedResponseObjects: [
            {
                tsPropertyPath: 'pendingAction',
                kotlinSourceRef: 'buildMediaActionPayload',
            },
        ],
    },
    {
        name: 'getAudioInterruptionState',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildAudioInterruptionPayload'],
    },
    {
        name: 'getNetworkState',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildNetworkStatePayload'],
    },
    {
        name: 'updateMediaState',
        returnKind: 'void',
        nestedRequestObjects: [
            {
                tsProperty: 'queue',
                kotlinParserHelper: 'parseMediaQueueItems',
            },
        ],
    },
    {
        name: 'clearMediaState',
        returnKind: 'void',
    },
    {
        name: 'moveTaskToBack',
        returnKind: 'void',
    },
    {
        name: 'setBackInterceptionEnabled',
        returnKind: 'void',
    },
    {
        name: 'setGestureExclusionRects',
        returnKind: 'void',
        nestedRequestObjects: [
            {
                tsProperty: 'rects',
                kotlinParserHelper: 'parseCssExclusionRects',
            },
        ],
    },
    {
        name: 'getSafeAreaInsets',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSystemBarsPayload'],
    },
    {
        name: 'setImmersiveMode',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSystemBarsPayload'],
        allowedKotlinCompatRequestKeys: ['immersive'],
    },
    {
        name: 'getImmersiveMode',
        returnKind: 'object',
    },
    {
        name: 'setKeepScreenOn',
        returnKind: 'void',
    },
    {
        name: 'setSystemBarAppearance',
        returnKind: 'objectOrVoid',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSystemBarsPayload'],
    },
    {
        name: 'getSystemTheme',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSystemThemePayload'],
    },
    {
        name: 'setNativeTheme',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSystemThemePayload'],
        enumConstraints: [
            {
                tsRequestProperty: 'mode',
                kotlinSourceRef: 'SystemThemeState.kt::NativeThemeMode',
                kotlinTargetKind: 'type',
            },
        ],
    },
    {
        name: 'consumePendingExternalIntent',
        returnKind: 'object',
        nestedResponseObjects: [
            {
                tsPropertyPath: 'intent',
                kotlinSourceRef: 'buildExternalIntentPayload',
                topLevelOnly: true,
            },
            {
                tsPropertyPath: 'intent.audioItems',
                kotlinSourceRef: 'buildExternalIntentPayload',
                kotlinBlockAnchor: /arr\.put\(/,
            },
        ],
    },
    {
        name: 'getAppInfo',
        returnKind: 'object',
    },
    {
        name: 'openExternalUrl',
        returnKind: 'object',
    },
    {
        name: 'getAiCredentialStatus',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildAiStatusPayload'],
    },
    {
        name: 'saveAiApiKey',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildAiStatusPayload'],
        enumConstraints: [
            {
                tsRequestProperty: 'keyName',
                kotlinSourceRef: 'buildAiStatusPayload',
            },
        ],
    },
    {
        name: 'clearAiApiKey',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildAiStatusPayload'],
        enumConstraints: [
            {
                tsRequestProperty: 'keyName',
                kotlinSourceRef: 'buildAiStatusPayload',
            },
        ],
    },
    {
        name: 'aiHttpRequest',
        returnKind: 'object',
    },
    {
        name: 'getSystemHealthStatus',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSystemHealthPayload'],
    },
    {
        name: 'openAppSettings',
        returnKind: 'void',
        enumConstraints: [
            {
                tsRequestProperty: 'target',
                kotlinSourceRef: 'openAppSettings',
            },
        ],
    },
    {
        name: 'shareText',
        returnKind: 'void',
    },
    {
        name: 'readClipboardText',
        returnKind: 'object',
    },
    {
        name: 'writeClipboardText',
        returnKind: 'void',
    },
    {
        name: 'beginStagedExport',
        returnKind: 'object',
        kotlinResponseHelpers: ['buildFailedPayload'],
    },
    {
        name: 'commitStagedExport',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: [
            'handleExportFileResult',
            'shareStagedExportFile',
            'buildFailedPayload',
        ],
    },
    {
        name: 'abortStagedExport',
        returnKind: 'object',
    },
    {
        name: 'exportFile',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: [
            'handleExportFileResult',
            'shareStagedExportFile',
            'buildFailedPayload',
        ],
        enumConstraints: [
            {
                tsRequestProperty: 'encoding',
                kotlinSourceRef: 'exportFile',
            },
        ],
    },
    {
        name: 'getStorageInfo',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildStorageInfoPayload'],
    },
    {
        name: 'clearNativeCache',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildStorageInfoPayload'],
    },
    {
        name: 'trimWebViewMemory',
        returnKind: 'void',
    },
    {
        name: 'sourceHttpRequest',
        returnKind: 'object',
    },
    {
        name: 'getSourceAuthStatus',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSourceAuthStatusPayload'],
    },
    {
        name: 'saveSourceCookie',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSourceAuthStatusPayload'],
    },
    {
        name: 'clearSourceAuth',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSourceAuthStatusPayload'],
    },
    {
        name: 'openSourceWebLogin',
        returnKind: 'object',
        kotlinResponseHelpers: [
            'buildSourceAuthStatusPayload',
            'resolveSoundCloudOAuthCall',
        ],
    },
    {
        name: 'getSourceExternalApps',
        returnKind: 'record',
        kotlinTopLevelResponseAnchor: /val\s+info\s*=/,
    },
    {
        name: 'openOfficialSourceApp',
        returnKind: 'object',
    },
    {
        name: 'pickLocalDirectory',
        returnKind: 'object',
        kotlinResponseHelpers: ['handlePickLocalDirectoryResult', 'buildFailedPayload'],
    },
    {
        name: 'listLocalDirectories',
        returnKind: 'object',
        kotlinTopLevelResponseAnchor: /safeResolve\s*\(\s*call\s*,\s*JSObject\s*\(\s*\)\s*\.apply/,
        nestedResponseObjects: [
            {
                tsPropertyPath: 'directories',
                kotlinSourceRef: 'listLocalDirectories',
                kotlinBlockAnchor: /arr\.put\(/,
            },
        ],
    },
    {
        name: 'checkLocalDirectoryPermission',
        returnKind: 'object',
    },
    {
        name: 'releaseLocalDirectory',
        returnKind: 'object',
    },
    {
        name: 'scanLocalDirectory',
        returnKind: 'object',
        kotlinTopLevelResponseAnchor: /safeResolve\s*\(\s*call\s*,\s*JSObject\s*\(\s*\)\s*\.apply/,
        nestedResponseObjects: [
            {
                tsPropertyPath: 'files',
                kotlinSourceRef: 'scanLocalDirectory',
                kotlinBlockAnchor: /filesArr\.put\(/,
            },
            {
                tsPropertyPath: 'audioTracks',
                kotlinSourceRef: 'scanLocalDirectory',
                kotlinBlockAnchor: /tracksArr\.put\(/,
            },
            {
                tsPropertyPath: 'lyrics',
                kotlinSourceRef: 'scanLocalDirectory',
                kotlinBlockAnchor: /lyricsArr\.put\(/,
                tsWebOnlyKeys: ['content'],
            },
            {
                tsPropertyPath: 'covers',
                kotlinSourceRef: 'scanLocalDirectory',
                kotlinBlockAnchor: /coversArr\.put\(/,
            },
        ],
    },
];

/** All 9 Capacitor `notifyListeners` events and their paired `evaluateJavascript` (`CustomEvent`) channels. */
export const NOTIFY_LISTENER_EVENT_MANIFEST: readonly NotifyListenerEventContractEntry[] = [
    {
        eventName: 'mediaAction',
        customEventName: 'folia-android-media-action',
        tsEventConstant: 'ANDROID_MEDIA_ACTION_EVENT',
        kotlinNotifySources: [{ ref: 'buildMediaActionPayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildMediaActionDispatchScript', mode: 'put' }],
    },
    {
        eventName: 'appBackgroundChanged',
        customEventName: 'folia-android-background',
        tsEventConstant: 'ANDROID_BACKGROUND_EVENT',
        kotlinNotifySources: [{ ref: 'emitBackgroundState', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildBackgroundStateDispatchScript', mode: 'put' }],
    },
    {
        eventName: 'audioInterruption',
        customEventName: 'folia-android-audio-interruption',
        tsEventConstant: 'ANDROID_AUDIO_INTERRUPTION_EVENT',
        kotlinNotifySources: [{ ref: 'buildAudioInterruptionPayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildAudioInterruptionDispatchScript', mode: 'put' }],
    },
    {
        eventName: 'networkStateChanged',
        customEventName: 'folia-android-network-changed',
        tsEventConstant: 'ANDROID_NETWORK_CHANGED_EVENT',
        kotlinNotifySources: [{ ref: 'buildNetworkStatePayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildNetworkStateDispatchScript', mode: 'put' }],
    },
    {
        eventName: 'safeAreaInsetsChanged',
        customEventName: 'folia-android-insets-changed',
        tsEventConstant: 'ANDROID_INSETS_CHANGED_EVENT',
        kotlinNotifySources: [{ ref: 'buildSystemBarsPayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'SystemBarsState.kt::SystemBarsState.buildWebSyncScript', mode: 'inlineJsDetail' }],
    },
    {
        eventName: 'systemThemeChanged',
        customEventName: 'folia-android-system-theme-changed',
        tsEventConstant: 'ANDROID_SYSTEM_THEME_CHANGED_EVENT',
        kotlinNotifySources: [{ ref: 'buildSystemThemePayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'SystemThemeState.kt::SystemThemeSnapshot.toJsonObject', mode: 'put' }],
    },
    {
        eventName: 'externalIntent',
        customEventName: 'folia-android-external-intent',
        tsEventConstant: 'ANDROID_EXTERNAL_INTENT_EVENT',
        kotlinNotifySources: [{ ref: 'buildExternalIntentPayload', mode: 'put', topLevelOnly: true }],
        kotlinEvaluateJsSources: [{ ref: 'IncomingIntentParser.kt::ExternalIntentPayload.toJsonObject', mode: 'put', topLevelOnly: true }],
        nestedObjects: [
            {
                tsProperty: 'audioItems',
                kotlinNotifySource: {
                    ref: 'buildExternalIntentPayload',
                    mode: 'put',
                    blockAnchor: /arr\.put\(/,
                },
                kotlinEvaluateJsSource: {
                    ref: 'IncomingIntentParser.kt::ExternalAudioIntentItem.toJsonObject',
                    mode: 'put',
                },
            },
        ],
    },
    {
        eventName: 'sourceAuthChanged',
        customEventName: 'folia-android-source-auth-changed',
        tsEventConstant: 'ANDROID_SOURCE_AUTH_CHANGED_EVENT',
        kotlinNotifySources: [{ ref: 'emitSourceAuthChanged', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildSourceAuthChangedDispatchScript', mode: 'put' }],
        tsWebOnlyPayloadKeys: ['verified', 'readOutcome'],
    },
    {
        eventName: 'localLibraryScanProgress',
        customEventName: 'folia-android-local-scan-progress',
        tsEventConstant: 'ANDROID_LOCAL_SCAN_PROGRESS_EVENT',
        kotlinNotifySources: [{ ref: 'emitLocalScanProgress', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildLocalScanProgressDispatchScript', mode: 'put' }],
    },
];

/** All 13 native-injected browser `CustomEvent` names across the Kotlin bridge files. */
export const CUSTOM_EVENT_MANIFEST: readonly CustomEventContractEntry[] = [
    {
        eventName: 'folia-android-media-action',
        tsConstantName: 'ANDROID_MEDIA_ACTION_EVENT',
        kotlinFiles: ['PluginMediaBridgeHandler.kt'],
    },
    {
        eventName: 'folia-android-background',
        tsConstantName: 'ANDROID_BACKGROUND_EVENT',
        kotlinFiles: ['PluginSystemBridgeHandler.kt'],
    },
    {
        eventName: 'folia-android-audio-interruption',
        tsConstantName: 'ANDROID_AUDIO_INTERRUPTION_EVENT',
        kotlinFiles: ['PluginMediaBridgeHandler.kt'],
    },
    {
        eventName: 'folia-android-network-changed',
        tsConstantName: 'ANDROID_NETWORK_CHANGED_EVENT',
        kotlinFiles: ['PluginMediaBridgeHandler.kt'],
    },
    {
        eventName: 'folia-android-source-auth-changed',
        tsConstantName: 'ANDROID_SOURCE_AUTH_CHANGED_EVENT',
        kotlinFiles: ['PluginSourceAuthCoordinator.kt'],
    },
    {
        eventName: 'folia-android-local-scan-progress',
        tsConstantName: 'ANDROID_LOCAL_SCAN_PROGRESS_EVENT',
        kotlinFiles: ['PluginSafLibraryHandler.kt'],
    },
    {
        eventName: 'folia-android-external-intent',
        tsConstantName: 'ANDROID_EXTERNAL_INTENT_EVENT',
        kotlinFiles: ['IncomingIntentParser.kt'],
    },
    {
        eventName: 'folia-android-shared-content',
        tsConstantName: 'ANDROID_SHARED_CONTENT_EVENT',
        kotlinFiles: ['IncomingShareIntentResolver.kt'],
        payloadCheck: {
            tsInterfaceName: 'AndroidSharedContentEvent',
            kotlinSource: {
                ref: 'IncomingShareIntentResolver.kt::IncomingShareIntentResolver.buildWebDispatchScript',
                mode: 'inlineJsDetail',
            },
        },
    },
    {
        eventName: 'folia-android-system-theme-changed',
        tsConstantName: 'ANDROID_SYSTEM_THEME_CHANGED_EVENT',
        kotlinFiles: ['SystemThemeState.kt'],
    },
    {
        eventName: 'folia-android-insets-changed',
        tsConstantName: 'ANDROID_INSETS_CHANGED_EVENT',
        kotlinFiles: ['SystemBarsState.kt'],
    },
    {
        eventName: 'folia-android-gesture-exclusion-resync',
        tsConstantName: 'ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT',
        kotlinFiles: ['SystemGestureExclusionState.kt'],
    },
    {
        eventName: 'folia-android-back',
        tsConstantName: 'ANDROID_BACK_EVENT',
        kotlinFiles: ['MainActivityLifecycleCoordinator.kt'],
    },
    {
        eventName: 'folia-android-fold-posture-changed',
        tsConstantName: 'ANDROID_FOLD_POSTURE_CHANGED_EVENT',
        kotlinFiles: ['FoldablePostureState.kt'],
        payloadCheck: {
            tsInterfaceName: 'AndroidFoldPostureState',
            kotlinSource: {
                ref: 'FoldablePostureState.kt::FoldablePostureState.buildWebSyncScript',
                mode: 'inlineJsDetail',
            },
        },
    },
];

/** Web-only `ANDROID_*_EVENT` constants in `nativePlugin.ts` that are dispatched exclusively by frontend JS. */
export const WEB_ONLY_TS_EVENT_CONSTANTS: readonly string[] = [
    'ANDROID_SOURCE_AUTH_REFRESHED_EVENT',
];

/** All 3 cold-start `window.__folia*` payload globals written by native Android before React mounts. */
export const COLD_START_GLOBAL_MANIFEST: readonly ColdStartGlobalContractEntry[] = [
    {
        globalName: '__foliaPendingExternalIntent',
        tsConstantName: 'ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL',
        kotlinFile: 'IncomingIntentParser.kt',
    },
    {
        globalName: '__foliaPendingSharedContent',
        tsConstantName: 'ANDROID_PENDING_SHARED_CONTENT_GLOBAL',
        kotlinFile: 'IncomingShareIntentResolver.kt',
    },
    {
        globalName: '__foliaSystemTheme',
        tsConstantName: null,
        kotlinFile: 'SystemThemeState.kt',
    },
];

/** Internal WebView-side dedupe cache keys written to `window` that are not cold-start payload handoffs. */
export const INTERNAL_WEBVIEW_DEDUPE_GLOBALS: readonly string[] = [
    '__foliaAndroidSystemBarsKey',
    '__foliaAndroidFoldPostureKey',
];
