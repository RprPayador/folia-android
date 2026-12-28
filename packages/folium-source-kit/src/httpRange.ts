// packages/folium-source-kit/src/httpRange.ts
// RFC 9110 §14.1.2 / §14.2 单段 HTTP 字节范围（Range）解析与响应头构造。
// 纯 TypeScript，零外部与 Node 运行时依赖（D308），供宿主各协议通道与 Folium 2.0 音源模组共用。

export type ByteRangeResult =
    | { readonly kind: 'none' }
    | { readonly kind: 'ignore' }
    | { readonly kind: 'range'; readonly start: number; readonly end: number }
    | { readonly kind: 'unsatisfiable' };

export interface ByteRangeHeadersOptions {
    readonly contentType?: string;
    readonly extraHeaders?: Readonly<Record<string, string>>;
}

const SINGLE_BYTE_RANGE_PATTERN = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i;

/**
 * 按 RFC 9110 §14.1.2 / §14.2 解析单段 `Range` 请求头：
 * - `none`：缺失或空白请求头（回 200 整文件）；
 * - `ignore`：非 `bytes` 单位、多段逗号列表、空破折号 `bytes=-`、倒置区间 `start > end` 或语法错误（忽略 Range 头并回 200）；
 * - `unsatisfiable`：文件为空、`start >= size`、`bytes=-0` 或整数超出安全范围（回 416）；
 * - `range`：合法可满足闭区间 `[start, end]`（回 206）。
 */
export function parseByteRange(header: string | null | undefined, size: number): ByteRangeResult {
    if (typeof header !== 'string' || header.trim() === '') {
        return { kind: 'none' };
    }
    if (header.includes(',')) {
        return { kind: 'ignore' };
    }
    const match = SINGLE_BYTE_RANGE_PATTERN.exec(header);
    if (!match) {
        return { kind: 'ignore' };
    }
    const rawStart = match[1];
    const rawEnd = match[2];
    if (!rawStart && !rawEnd) {
        return { kind: 'ignore' };
    }

    const validSize = Number.isSafeInteger(size) && size > 0;

    if (!rawStart) {
        const suffix = Number(rawEnd);
        if (!Number.isSafeInteger(suffix) || suffix <= 0 || !validSize) {
            return { kind: 'unsatisfiable' };
        }
        return { kind: 'range', start: Math.max(size - suffix, 0), end: size - 1 };
    }

    const start = Number(rawStart);
    const parsedEnd = rawEnd ? Number(rawEnd) : null;
    if (!Number.isSafeInteger(start) || (parsedEnd !== null && !Number.isSafeInteger(parsedEnd))) {
        return { kind: 'unsatisfiable' };
    }
    if (parsedEnd !== null && parsedEnd < start) {
        return { kind: 'ignore' };
    }
    if (!validSize || start >= size) {
        return { kind: 'unsatisfiable' };
    }

    const end = parsedEnd === null ? size - 1 : Math.min(parsedEnd, size - 1);
    return { kind: 'range', start, end };
}

/**
 * 构造 200（整文件）或 206（单段字节范围）响应头，统一设置 `Accept-Ranges`、`Content-Length` 与 `Content-Range`。
 */
export function buildByteRangeHeaders(
    range: { readonly start: number; readonly end: number } | null,
    size: number,
    options?: ByteRangeHeadersOptions,
): Record<string, string> {
    const safeSize = Number.isSafeInteger(size) && size >= 0 ? size : 0;
    const headers: Record<string, string> = {
        ...(options?.extraHeaders ?? {}),
        'Accept-Ranges': 'bytes',
    };
    if (options?.contentType) {
        headers['Content-Type'] = options.contentType;
    }
    if (range) {
        headers['Content-Length'] = String(range.end - range.start + 1);
        headers['Content-Range'] = `bytes ${range.start}-${range.end}/${safeSize}`;
    } else {
        headers['Content-Length'] = String(safeSize);
    }
    return headers;
}

/**
 * 构造 416 Range Not Satisfiable 响应头，统一携带 `Content-Range: bytes *\/<size>`。
 */
export function buildUnsatisfiableRangeHeaders(
    size: number,
    extraHeaders?: Readonly<Record<string, string>>,
): Record<string, string> {
    const safeSize = Number.isSafeInteger(size) && size >= 0 ? size : 0;
    return {
        ...(extraHeaders ?? {}),
        'Content-Range': `bytes */${safeSize}`,
    };
}
