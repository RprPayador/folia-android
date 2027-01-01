// packages/folium-source-kit/src/index.ts
// 音源模组共用的纯函数（Folium 2.0 方案 §6.1）。音源（sources/<id>/）和宿主都从这里取：
// `import { … } from '@folia/folium-source-kit'`（别名在 tsconfig、vite、vitest 与 dev/sources/build.mjs 里各配一处）。
// 只放纯 TypeScript：不 import 包外的任何东西（D308），不碰 DOM 以外的平台接口，不认识任何平台。

export { codeText, errorFields, errorMessage } from './errorText.ts';
export { MAX_KEPT, createHandedOut, cursorWords, stampCursor } from './exploreReads.ts';
export { PERSONAL_FM_MODE_INFO, personalFmModes, type PersonalFmModeId, type PersonalFmModeInfo } from './fmModes.ts';
export { buildByteRangeHeaders, buildUnsatisfiableRangeHeaders, parseByteRange, type ByteRangeHeadersOptions, type ByteRangeResult } from './httpRange.ts';
export {
    asRecord,
    asRecords,
    readBoolean,
    readNumber,
    readPath,
    readString,
    readText,
    toError,
    type JsonRecord,
} from './jsonRecord.ts';
export { krcDecrypt } from './krcDecrypt.ts';
export { LOGIN_REQUEST_LIMIT_MS, LoginRequestTimeout, dropLoginRequestLimits, isLoginRequestTimeout, withLoginRequestLimit } from './loginRequestLimit.ts';
export { isConnectionResetMessage, isNetworkFailureMessage } from './networkErrorText.ts';
export {
    DEFAULT_PAGED_FETCH_CONCURRENCY,
    fetchPagesConcurrently,
    type FetchPagesOptions,
    type FetchPagesResult,
} from './pagedFetch.ts';
export {
    createBridgeSourceEnv,
    createSourceTransportEnv,
    type BridgeAuthStatus,
    type BridgeProxyRequest,
    type BridgeProxyResponse,
    type BridgeSourceEnv,
    type BridgeSourceEnvHandle,
    type BridgeSourceTransport,
    type BridgeWebLoginResult,
    type SourceTransportEnv,
    type SourceTransportEnvHandle,
} from './sourceEnv.ts';
export {
    FOLIUM_SOURCE_ERROR_CODES,
    isFoliumSourceErrorCode,
    isSourceError,
    normalizeFoliumSourceErrorCode,
    type SourceErrorCode,
    type SourceErrorDetails,
    type SourceErrorShape,
} from './sourceErrors.ts';
