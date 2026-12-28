// packages/folium-source-kit/src/sourceErrors.ts
// Folium 2.0 音源标准错误码单一事实源与跨模组安全的形状判定纯函数（不依赖 instanceof）。

/** 音源可上报给宿主的 10 个标准错误码，与宿主 ProviderErrorCode 一一对应。 */
export const FOLIUM_SOURCE_ERROR_CODES = Object.freeze([
    'auth-required',
    'unsupported',
    'not-public',
    'unavailable',
    'not-playable',
    'preview-only',
    'subscription-required',
    'region-restricted',
    'network',
    'invalid-response',
] as const);

export type SourceErrorCode = typeof FOLIUM_SOURCE_ERROR_CODES[number];

export interface SourceErrorDetails {
    httpStatus?: number;
    retryAfterMs?: number;
    cause?: unknown;
}

export interface SourceErrorShape extends Error {
    readonly code: SourceErrorCode;
    readonly httpStatus?: number;
    readonly retryAfterMs?: number;
    readonly cause?: unknown;
}

const SOURCE_ERROR_CODE_SET: ReadonlySet<string> = new Set(FOLIUM_SOURCE_ERROR_CODES);

/** 判断任意值是否为标准 FoliumSourceErrorCode。 */
export const isFoliumSourceErrorCode = (value: unknown): value is SourceErrorCode => (
    typeof value === 'string' && SOURCE_ERROR_CODE_SET.has(value)
);

/** 将未知错误码收敛为标准错误码，不认识的值回退到 fallback（默认 invalid-response）。 */
export const normalizeFoliumSourceErrorCode = (
    value: unknown,
    fallback: SourceErrorCode = 'invalid-response',
): SourceErrorCode => (
    isFoliumSourceErrorCode(value) ? value : fallback
);

/** 按结构而非 instanceof 判断一个值是否为携带标准错误码的音源错误对象。 */
export const isSourceError = <C extends SourceErrorCode = SourceErrorCode>(
    error: unknown,
    code?: C,
): error is SourceErrorShape & { readonly code: C } => {
    if (typeof error !== 'object' || error === null) return false;
    const candidate = error as { name?: unknown; message?: unknown; code?: unknown };
    if (typeof candidate.name !== 'string' || typeof candidate.message !== 'string') return false;
    if (!isFoliumSourceErrorCode(candidate.code)) return false;
    return code === undefined || candidate.code === code;
};
