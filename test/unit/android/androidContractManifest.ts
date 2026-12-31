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
    'PluginLocalCoverHandler.kt',
    'IncomingIntentParser.kt',
    'IncomingShareIntentResolver.kt',
    'SystemThemeState.kt',
    'SystemBarsState.kt',
    'SystemGestureExclusionState.kt',
    'MainActivityLifecycleCoordinator.kt',
    'FoldablePostureState.kt',
] as const;

/** Additional Kotlin source files defining wire-protocol enum literals referenced by bridge methods and events. */
export const KOTLIN_PROTOCOL_ENUM_FILES = [
    'NetworkTransitionState.kt',
    'media/AudioInterruptionObserver.kt',
    'media/MediaPlaybackService.kt',
    'ai/AndroidAiHttpProxy.kt',
    'ai/AndroidKeystoreSecretStore.kt',
    'source/AndroidSourceHttpProxy.kt',
    'source/SoundCloudOAuthManager.kt',
    'local/AndroidLocalLibraryHelper.kt',
] as const;

export const ALL_KOTLIN_CONTRACT_FILES = [
    ...KOTLIN_BRIDGE_FILES,
    ...KOTLIN_PROTOCOL_ENUM_FILES,
] as const;

export type KotlinBridgeFile = (typeof KOTLIN_BRIDGE_FILES)[number];
export type KotlinContractFile = (typeof ALL_KOTLIN_CONTRACT_FILES)[number];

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

export type KotlinEnumExtractorSpec =
    | {
        mode: 'enumClass';
        /** Kotlin file path relative to the Android package dir. */
        file: KotlinContractFile;
        /** Kotlin `enum class` name containing `(val wireValue: String)` entries. */
        enumName: string;
        /** Optional allowlist of Kotlin enum constant identifiers (e.g. lyric-only subset). */
        includeEntries?: readonly string[];
        /** Optional wire values filtered out before serialization (e.g. internal `.foliaignore`). */
        excludeValues?: readonly string[];
    }
    | {
        mode: 'constValPrefix';
        /** Kotlin file path relative to the Android package dir. */
        file: KotlinContractFile;
        /** Constant name prefix (e.g. `REPEAT_MODE_`, `KIND_`, `KEY_`). */
        prefix: string;
    }
    | {
        mode: 'whenBranches';
        /** Kotlin function ref (`fnName` or `File.kt::Class.fnName`). */
        kotlinSourceRef: string;
        /** Optional anchor regex to select a specific `when (...)` block inside the function. */
        blockAnchor?: RegExp;
        /** Optional `val <varName> = ... ?: "<default>"` variable whose fallback literal is also valid. */
        defaultVarName?: string;
        /** Optional internal-only branch values mapped to other wire actions before emission. */
        excludeValues?: readonly string[];
    }
    | {
        mode: 'comparisonLiterals';
        /** Kotlin function ref (`fnName` or `File.kt::Class.fnName`). */
        kotlinSourceRef: string;
        /** Variable name compared via `==` / `!=` against wire string literals. */
        varName: string;
    }
    | {
        mode: 'putKeyLiterals';
        /** Kotlin function refs containing `put("<keyName>", ...)` calls for this response field. */
        kotlinSourceRefs: readonly string[];
        /** JSON key name written by `put("<keyName>", ...)`. */
        keyName: string;
    };

export interface EnumLiteralConstraint {
    /** Dot-separated property path on the TS type (e.g. `mode`, `pendingAction.action`, `files.kind`). */
    tsPropertyPath: string;
    /** For `@PluginMethod` entries, specifies whether `tsPropertyPath` is on the request or response type. */
    tsTarget?: 'request' | 'response';
    /** Precise Kotlin wire-literal extractor for bidirectional comparison. */
    kotlinExtractor: KotlinEnumExtractorSpec;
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
    /** Explicit bidirectional enum string literal constraints on the event payload. */
    enumConstraints?: readonly EnumLiteralConstraint[];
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
        enumConstraints?: readonly EnumLiteralConstraint[];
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

const MEDIA_REPEAT_MODE_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'constValPrefix',
    file: 'media/MediaPlaybackService.kt',
    prefix: 'REPEAT_MODE_',
};

const MEDIA_SHUFFLE_MODE_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'constValPrefix',
    file: 'media/MediaPlaybackService.kt',
    prefix: 'SHUFFLE_MODE_',
};

const MEDIA_ACTION_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'whenBranches',
    kotlinSourceRef: 'media/MediaPlaybackService.kt::MediaPlaybackService.handleControlAction',
    blockAnchor: /\bwhen\s*\(\s*rawAction\s*\)\s*\{\s*"toggle"/,
    // `stop` maps to wire `"pause"`; `fastForward`/`rewind` map to wire `"seekTo"` before invoking listeners.
    excludeValues: ['stop', 'fastForward', 'rewind'],
};

const AUDIO_INTERRUPTION_PHASE_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'enumClass',
    file: 'media/AudioInterruptionObserver.kt',
    enumName: 'AudioInterruptionPhase',
};

const AUDIO_INTERRUPTION_KIND_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'enumClass',
    file: 'media/AudioInterruptionObserver.kt',
    enumName: 'AudioInterruptionKind',
};

const NETWORK_TRANSPORT_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'enumClass',
    file: 'NetworkTransitionState.kt',
    enumName: 'NetworkTransportKind',
};

const NATIVE_THEME_MODE_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'enumClass',
    file: 'SystemThemeState.kt',
    enumName: 'NativeThemeMode',
};

const EXTERNAL_INTENT_KIND_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'constValPrefix',
    file: 'IncomingIntentParser.kt',
    prefix: 'KIND_',
};

const AI_KEY_NAME_EXTRACTOR: KotlinEnumExtractorSpec = {
    mode: 'constValPrefix',
    file: 'ai/AndroidKeystoreSecretStore.kt',
    prefix: 'KEY_',
};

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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'pendingAction.action',
                kotlinExtractor: MEDIA_ACTION_EXTRACTOR,
            },
            {
                tsTarget: 'response',
                tsPropertyPath: 'pendingAction.repeatMode',
                kotlinExtractor: MEDIA_REPEAT_MODE_EXTRACTOR,
            },
            {
                tsTarget: 'response',
                tsPropertyPath: 'pendingAction.shuffleMode',
                kotlinExtractor: MEDIA_SHUFFLE_MODE_EXTRACTOR,
            },
        ],
    },
    {
        name: 'getAudioInterruptionState',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildAudioInterruptionPayload'],
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'phase',
                kotlinExtractor: AUDIO_INTERRUPTION_PHASE_EXTRACTOR,
            },
            {
                tsTarget: 'response',
                tsPropertyPath: 'kind',
                kotlinExtractor: AUDIO_INTERRUPTION_KIND_EXTRACTOR,
            },
        ],
    },
    {
        name: 'getNetworkState',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildNetworkStatePayload'],
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'transport',
                kotlinExtractor: NETWORK_TRANSPORT_EXTRACTOR,
            },
        ],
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
        enumConstraints: [
            {
                tsTarget: 'request',
                tsPropertyPath: 'repeatMode',
                kotlinExtractor: MEDIA_REPEAT_MODE_EXTRACTOR,
            },
            {
                tsTarget: 'request',
                tsPropertyPath: 'shuffleMode',
                kotlinExtractor: MEDIA_SHUFFLE_MODE_EXTRACTOR,
            },
        ],
    },
    {
        name: 'clearMediaState',
        returnKind: 'void',
    },
    {
        name: 'setSleepTimer',
        returnKind: 'void',
    },
    {
        name: 'cancelSleepTimer',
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'mode',
                kotlinExtractor: NATIVE_THEME_MODE_EXTRACTOR,
            },
        ],
    },
    {
        name: 'getLaunchContext',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildLaunchContextPayload'],
    },
    {
        name: 'setNativeTheme',
        returnKind: 'object',
        includeMethodBodyPuts: false,
        kotlinResponseHelpers: ['buildSystemThemePayload'],
        enumConstraints: [
            {
                tsTarget: 'request',
                tsPropertyPath: 'mode',
                kotlinExtractor: NATIVE_THEME_MODE_EXTRACTOR,
            },
            {
                tsTarget: 'response',
                tsPropertyPath: 'mode',
                kotlinExtractor: NATIVE_THEME_MODE_EXTRACTOR,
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'intent.kind',
                kotlinExtractor: EXTERNAL_INTENT_KIND_EXTRACTOR,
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'mode',
                kotlinExtractor: {
                    mode: 'enumClass',
                    file: 'source/SoundCloudOAuthManager.kt',
                    enumName: 'BrowserLaunchMode',
                },
            },
        ],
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
                tsTarget: 'request',
                tsPropertyPath: 'keyName',
                kotlinExtractor: AI_KEY_NAME_EXTRACTOR,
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
                tsTarget: 'request',
                tsPropertyPath: 'keyName',
                kotlinExtractor: AI_KEY_NAME_EXTRACTOR,
            },
        ],
    },
    {
        name: 'aiHttpRequest',
        returnKind: 'object',
        enumConstraints: [
            {
                tsTarget: 'request',
                tsPropertyPath: 'method',
                kotlinExtractor: {
                    mode: 'comparisonLiterals',
                    kotlinSourceRef: 'ai/AndroidAiHttpProxy.kt::AndroidAiHttpProxy.execute',
                    varName: 'method',
                },
            },
            {
                tsTarget: 'request',
                tsPropertyPath: 'authSlot',
                kotlinExtractor: AI_KEY_NAME_EXTRACTOR,
            },
            {
                tsTarget: 'request',
                tsPropertyPath: 'authScheme',
                kotlinExtractor: {
                    mode: 'whenBranches',
                    kotlinSourceRef: 'ai/AndroidAiHttpProxy.kt::AndroidAiHttpProxy.execute',
                    blockAnchor: /\bwhen\s*\(\s*req\.authScheme\b/,
                },
            },
        ],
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
                tsTarget: 'request',
                tsPropertyPath: 'target',
                kotlinExtractor: {
                    mode: 'whenBranches',
                    kotlinSourceRef: 'openAppSettings',
                    blockAnchor: /\bwhen\s*\(\s*target\s*\)/,
                    defaultVarName: 'target',
                },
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'status',
                kotlinExtractor: {
                    mode: 'putKeyLiterals',
                    kotlinSourceRefs: ['beginStagedExport', 'buildFailedPayload'],
                    keyName: 'status',
                },
            },
        ],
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'status',
                kotlinExtractor: {
                    mode: 'putKeyLiterals',
                    kotlinSourceRefs: ['handleExportFileResult', 'shareStagedExportFile', 'buildFailedPayload'],
                    keyName: 'status',
                },
            },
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
                tsTarget: 'request',
                tsPropertyPath: 'encoding',
                kotlinExtractor: {
                    mode: 'comparisonLiterals',
                    kotlinSourceRef: 'exportFile',
                    varName: 'encoding',
                },
            },
            {
                tsTarget: 'response',
                tsPropertyPath: 'status',
                kotlinExtractor: {
                    mode: 'putKeyLiterals',
                    kotlinSourceRefs: ['handleExportFileResult', 'shareStagedExportFile', 'buildFailedPayload'],
                    keyName: 'status',
                },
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
        enumConstraints: [
            {
                tsTarget: 'request',
                tsPropertyPath: 'method',
                kotlinExtractor: {
                    mode: 'comparisonLiterals',
                    kotlinSourceRef: 'source/AndroidSourceHttpProxy.kt::AndroidSourceHttpProxy.execute',
                    varName: 'initialMethod',
                },
            },
        ],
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'status',
                kotlinExtractor: {
                    mode: 'putKeyLiterals',
                    kotlinSourceRefs: ['openSourceWebLogin'],
                    keyName: 'status',
                },
            },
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'status',
                kotlinExtractor: {
                    mode: 'putKeyLiterals',
                    kotlinSourceRefs: ['handlePickLocalDirectoryResult', 'buildFailedPayload'],
                    keyName: 'status',
                },
            },
        ],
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
        enumConstraints: [
            {
                tsTarget: 'response',
                tsPropertyPath: 'files.kind',
                kotlinExtractor: {
                    mode: 'enumClass',
                    file: 'local/AndroidLocalLibraryHelper.kt',
                    enumName: 'LocalFileKind',
                    // `.foliaignore` (`IGNORE_FILE`) is filtered out before emitting `files` in AndroidSafLocalLibrary.
                    excludeValues: ['ignore'],
                },
            },
            {
                tsTarget: 'response',
                tsPropertyPath: 'lyrics.kind',
                kotlinExtractor: {
                    mode: 'enumClass',
                    file: 'local/AndroidLocalLibraryHelper.kt',
                    enumName: 'LocalFileKind',
                    includeEntries: ['LYRIC', 'TRANSLATION_LYRIC'],
                },
            },
        ],
    },
    {
        name: 'hasLocalCoverAsset',
        returnKind: 'object',
    },
    {
        name: 'saveLocalCoverAsset',
        returnKind: 'object',
    },
    {
        name: 'removeLocalCoverAsset',
        returnKind: 'object',
    },
    {
        name: 'removeLocalCoverAssets',
        returnKind: 'object',
    },
    {
        name: 'clearLocalCoverAssets',
        returnKind: 'object',
    },
];

/** All 10 Capacitor `notifyListeners` events and their paired `evaluateJavascript` (`CustomEvent`) channels. */
export const NOTIFY_LISTENER_EVENT_MANIFEST: readonly NotifyListenerEventContractEntry[] = [
    {
        eventName: 'mediaAction',
        customEventName: 'folia-android-media-action',
        tsEventConstant: 'ANDROID_MEDIA_ACTION_EVENT',
        kotlinNotifySources: [{ ref: 'buildMediaActionPayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildMediaActionDispatchScript', mode: 'put' }],
        enumConstraints: [
            {
                tsPropertyPath: 'action',
                kotlinExtractor: MEDIA_ACTION_EXTRACTOR,
            },
            {
                tsPropertyPath: 'repeatMode',
                kotlinExtractor: MEDIA_REPEAT_MODE_EXTRACTOR,
            },
            {
                tsPropertyPath: 'shuffleMode',
                kotlinExtractor: MEDIA_SHUFFLE_MODE_EXTRACTOR,
            },
        ],
    },
    {
        eventName: 'sleepTimerExpired',
        customEventName: 'folia-android-sleep-timer-expired',
        tsEventConstant: 'ANDROID_SLEEP_TIMER_EXPIRED_EVENT',
        kotlinNotifySources: [{ ref: 'buildSleepTimerExpiredPayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildSleepTimerExpiredDispatchScript', mode: 'put' }],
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
        enumConstraints: [
            {
                tsPropertyPath: 'phase',
                kotlinExtractor: AUDIO_INTERRUPTION_PHASE_EXTRACTOR,
            },
            {
                tsPropertyPath: 'kind',
                kotlinExtractor: AUDIO_INTERRUPTION_KIND_EXTRACTOR,
            },
        ],
    },
    {
        eventName: 'networkStateChanged',
        customEventName: 'folia-android-network-changed',
        tsEventConstant: 'ANDROID_NETWORK_CHANGED_EVENT',
        kotlinNotifySources: [{ ref: 'buildNetworkStatePayload', mode: 'put' }],
        kotlinEvaluateJsSources: [{ ref: 'buildNetworkStateDispatchScript', mode: 'put' }],
        enumConstraints: [
            {
                tsPropertyPath: 'transport',
                kotlinExtractor: NETWORK_TRANSPORT_EXTRACTOR,
            },
        ],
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
        enumConstraints: [
            {
                tsPropertyPath: 'mode',
                kotlinExtractor: NATIVE_THEME_MODE_EXTRACTOR,
            },
        ],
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
        enumConstraints: [
            {
                tsPropertyPath: 'kind',
                kotlinExtractor: EXTERNAL_INTENT_KIND_EXTRACTOR,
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

/** All 14 native-injected browser `CustomEvent` names across the Kotlin bridge files. */
export const CUSTOM_EVENT_MANIFEST: readonly CustomEventContractEntry[] = [
    {
        eventName: 'folia-android-media-action',
        tsConstantName: 'ANDROID_MEDIA_ACTION_EVENT',
        kotlinFiles: ['PluginMediaBridgeHandler.kt'],
    },
    {
        eventName: 'folia-android-sleep-timer-expired',
        tsConstantName: 'ANDROID_SLEEP_TIMER_EXPIRED_EVENT',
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
            enumConstraints: [
                {
                    tsPropertyPath: 'posture',
                    kotlinExtractor: {
                        mode: 'enumClass',
                        file: 'FoldablePostureState.kt',
                        enumName: 'FoldPosture',
                    },
                },
                {
                    tsPropertyPath: 'orientation',
                    kotlinExtractor: {
                        mode: 'enumClass',
                        file: 'FoldablePostureState.kt',
                        enumName: 'FoldOrientation',
                    },
                },
                {
                    tsPropertyPath: 'occlusionType',
                    kotlinExtractor: {
                        mode: 'enumClass',
                        file: 'FoldablePostureState.kt',
                        enumName: 'FoldOcclusionType',
                    },
                },
            ],
        },
    },
];

/** Web-only `ANDROID_*_EVENT` constants in `nativePlugin.ts` that are dispatched exclusively by frontend JS. */
export const WEB_ONLY_TS_EVENT_CONSTANTS: readonly string[] = [
    'ANDROID_SOURCE_AUTH_REFRESHED_EVENT',
];

/** All 4 cold-start `window.__folia*` payload globals written by native Android before React mounts. */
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
    {
        globalName: '__foliaAndroidLaunchContext',
        tsConstantName: 'ANDROID_LAUNCH_CONTEXT_GLOBAL',
        kotlinFile: 'MainActivityLifecycleCoordinator.kt',
    },
];

/** Internal WebView-side dedupe cache keys written to `window` that are not cold-start payload handoffs. */
export const INTERNAL_WEBVIEW_DEDUPE_GLOBALS: readonly string[] = [
    '__foliaAndroidSystemBarsKey',
    '__foliaAndroidFoldPostureKey',
];
