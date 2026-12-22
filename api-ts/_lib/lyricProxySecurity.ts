// Shared per-hop redirect, header, and media-type guards for /api/lyric-proxy relays.

export const LYRIC_PROXY_IGNORED_FORWARD_HEADERS = new Set([
    'host',
    'connection',
    'content-length',
    'origin',
    'referer',
    'cookie',
    'authorization',
    'proxy-authorization',
    'x-vercel-protection-bypass',
]);

export const LYRIC_PROXY_ALLOWED_RESPONSE_HEADERS = ['content-type', 'retry-after', 'cache-control'] as const;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_LYRIC_MIME_TYPES = new Set([
    'application/json',
    'text/plain',
    'application/xml',
    'text/xml',
    'application/octet-stream',
]);
const RASTER_IMAGE_MIME = /^image\/(?:jpe?g|png|webp|gif|avif|bmp)$/i;

/** Validates a lyric-proxy target URL against scheme, credential, port, and host allowlist rules. */
export function isValidLyricProxyUrl(target: URL, isAllowedHost: (hostname: string) => boolean): boolean {
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
    if (target.username || target.password || target.port) return false;
    return isAllowedHost(target.hostname.toLowerCase());
}

/** Checks whether an upstream Content-Type is safe to relay for the target host. */
export function isSafeLyricProxyContentType(contentTypeHeader: string | null, hostname: string): boolean {
    const mediaType = (contentTypeHeader ?? '').split(';')[0].trim().toLowerCase();
    if (!mediaType) return true;
    if (ALLOWED_LYRIC_MIME_TYPES.has(mediaType)) return true;
    const lowerHost = hostname.toLowerCase();
    if (lowerHost === 'y.gtimg.cn' || lowerHost === 'kgimg.com' || lowerHost.endsWith('.kgimg.com')) {
        return RASTER_IMAGE_MIME.test(mediaType);
    }
    return false;
}

export type LyricProxyFetchResult =
    | { ok: true; response: Response; finalUrl: URL }
    | { ok: false; status: number; error: string };

export interface LyricProxyFetchOptions {
    initialUrl: URL;
    method: string;
    headers: Headers | Record<string, string>;
    body?: BodyInit | null;
    isAllowedHost: (hostname: string) => boolean;
    prepareHopHeaders?: (target: URL, headers: Headers | Record<string, string>) => Headers | Record<string, string>;
    signal?: AbortSignal;
    maxRedirects?: number;
}

/** Fetches a lyric-proxy target using manual redirects, validating every hop and response media type. */
export async function fetchLyricProxyWithRedirects(options: LyricProxyFetchOptions): Promise<LyricProxyFetchResult> {
    const maxRedirects = options.maxRedirects ?? 5;
    let target = options.initialUrl;
    let currentMethod = options.method;
    let currentBody = options.body;

    for (let hop = 0; hop <= maxRedirects; hop++) {
        if (!isValidLyricProxyUrl(target, options.isAllowedHost)) {
            return { ok: false, status: 403, error: 'Forbidden: Domain not allowed' };
        }

        const hopHeaders = options.prepareHopHeaders
            ? options.prepareHopHeaders(target, options.headers)
            : options.headers;

        const fetchInit: RequestInit = {
            method: currentMethod,
            headers: hopHeaders,
            credentials: 'omit',
            redirect: 'manual',
            ...(currentBody !== undefined ? { body: currentBody } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
        };

        const response = await fetch(target.toString(), fetchInit);

        if (REDIRECT_STATUSES.has(response.status)) {
            await response.body?.cancel();
            const location = response.headers.get('location');
            if (!location) {
                return { ok: false, status: 502, error: 'Invalid redirect response' };
            }
            target = new URL(location, target);
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && !['GET', 'HEAD'].includes(currentMethod.toUpperCase()))) {
                currentMethod = 'GET';
                currentBody = undefined;
            }
            continue;
        }

        if (!isSafeLyricProxyContentType(response.headers.get('content-type'), target.hostname)) {
            await response.body?.cancel();
            return { ok: false, status: 415, error: 'Unsupported upstream media type' };
        }

        return { ok: true, response, finalUrl: target };
    }

    return { ok: false, status: 502, error: 'Too many redirects' };
}
