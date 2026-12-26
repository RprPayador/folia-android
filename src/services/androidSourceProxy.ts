import { normalizeAndroidBridgeError } from '../utils/androidBridgeError';
import {
    getAndroidNativePlugin,
    isCapacitorNativeAndroid,
    type AndroidSourceAuthStatus,
    type AndroidSourceProxyRequest,
    type AndroidSourceProxyResponse,
    type AndroidSourceWebLoginResult,
} from '../utils/androidRuntime';

// Client facade for the generic Android native streaming-source HTTP proxy and WebView login.
// On native Android APKs, requests and session cookies stay inside native OkHttp + Android Keystore.
// In browser/Playwright previews, falls back cleanly to same-origin `/__folia_source_proxy/<sourceId>`
// and in-memory session state without ever persisting raw credentials into localStorage.

export type SourceProxyRequestInput = Omit<AndroidSourceProxyRequest, 'sourceId'>;

export interface SourceWebLoginOptions {
    preferEmbeddedWebView?: boolean;
}

export interface SourceProxyClient {
    request(input: SourceProxyRequestInput): Promise<AndroidSourceProxyResponse>;
    getAuthStatus(): Promise<AndroidSourceAuthStatus>;
    saveCookie(cookie: string): Promise<AndroidSourceAuthStatus>;
    clearAuth(): Promise<AndroidSourceAuthStatus>;
    openWebLogin(initialUrl?: string, options?: SourceWebLoginOptions): Promise<AndroidSourceWebLoginResult>;
}

const PREVIEW_SESSION_COOKIE_KEY = 'folia_preview_source_auth';
const memoryPreviewCookies = new Map<string, { cookie: string; updatedAt: number }>();

const normalizeCookie = (raw: string): string => (
    raw
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .replace(/^cookie:\s*/i, '')
        .trim()
);

const readPreviewMap = (): Record<string, { cookie: string; updatedAt: number }> => {
    if (typeof window === 'undefined') return {};
    try {
        const raw = window.sessionStorage?.getItem(PREVIEW_SESSION_COOKIE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as unknown;
        return parsed && typeof parsed === 'object'
            ? parsed as Record<string, { cookie: string; updatedAt: number }>
            : {};
    } catch {
        return {};
    }
};

const writePreviewMap = (map: Record<string, { cookie: string; updatedAt: number }>): void => {
    if (typeof window === 'undefined') return;
    try {
        const keys = Object.keys(map);
        if (keys.length === 0) {
            window.sessionStorage?.removeItem(PREVIEW_SESSION_COOKIE_KEY);
        } else {
            window.sessionStorage?.setItem(PREVIEW_SESSION_COOKIE_KEY, JSON.stringify(map));
        }
    } catch {
        // Best-effort session-only persistence.
    }
};

const readPreviewCookieEntry = (sourceId: string): { cookie: string; updatedAt: number } | null => {
    const inMem = memoryPreviewCookies.get(sourceId);
    if (inMem) return inMem;
    const entry = readPreviewMap()[sourceId];
    if (entry && typeof entry.cookie === 'string' && entry.cookie.trim()) {
        const normalized = {
            cookie: entry.cookie.trim(),
            updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
        };
        memoryPreviewCookies.set(sourceId, normalized);
        return normalized;
    }
    return null;
};

const writePreviewCookieEntry = (sourceId: string, cookie: string): AndroidSourceAuthStatus => {
    const normalized = normalizeCookie(cookie);
    if (!normalized) {
        return clearPreviewCookieEntry(sourceId);
    }
    const updatedAt = Date.now();
    memoryPreviewCookies.set(sourceId, { cookie: normalized, updatedAt });
    const next = readPreviewMap();
    next[sourceId] = { cookie: normalized, updatedAt };
    writePreviewMap(next);
    return { sourceId, hasCookie: true, updatedAt };
};

const clearPreviewCookieEntry = (sourceId: string): AndroidSourceAuthStatus => {
    memoryPreviewCookies.delete(sourceId);
    const next = readPreviewMap();
    if (Object.prototype.hasOwnProperty.call(next, sourceId)) {
        delete next[sourceId];
        writePreviewMap(next);
    }
    return { sourceId, hasCookie: false, updatedAt: null };
};

/** Resets in-memory browser preview source auth cache (used in tests). */
export const resetPreviewSourceProxyAuth = (sourceId?: string): void => {
    if (sourceId) {
        clearPreviewCookieEntry(sourceId);
        return;
    }
    for (const key of Array.from(memoryPreviewCookies.keys())) {
        clearPreviewCookieEntry(key);
    }
};

/** Executes a streaming-source HTTP request via native OkHttp on Android or `/__folia_source_proxy/<id>` in preview. */
export const requestAndroidSourceProxy = async (
    request: AndroidSourceProxyRequest,
): Promise<AndroidSourceProxyResponse> => {
    const plugin = getAndroidNativePlugin();
    if (isCapacitorNativeAndroid() && plugin?.sourceHttpRequest) {
        const startedAt = Date.now();
        try {
            return await plugin.sourceHttpRequest(request);
        } catch (error) {
            const { message } = normalizeAndroidBridgeError(error, 'Source proxy request failed');
            return {
                ok: false,
                status: 0,
                statusText: '',
                bodyText: '',
                durationMs: Date.now() - startedAt,
                errorCode: 'native_bridge_error',
                errorMessage: message,
            };
        }
    }

    const startedAt = Date.now();
    const method = (request.method ?? 'GET').toUpperCase();
    const previewAuth = request.includeAuth !== false ? readPreviewCookieEntry(request.sourceId) : null;
    try {
        const endpoint = `/__folia_source_proxy/${encodeURIComponent(request.sourceId)}`;
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                method,
                url: request.url,
                headers: request.headers ?? {},
                body: request.body ?? null,
                includeAuth: request.includeAuth !== false,
                hasPreviewAuth: Boolean(previewAuth),
            }),
        });
        const bodyText = await response.text();
        return {
            ok: response.ok,
            status: response.status,
            statusText: response.statusText,
            bodyText,
            contentType: response.headers.get('content-type') ?? '',
            finalUrl: request.url,
            durationMs: Date.now() - startedAt,
            ...(response.ok ? {} : { errorCode: `http-${response.status}`, errorMessage: response.statusText || `HTTP ${response.status}` }),
        };
    } catch (error) {
        return {
            ok: false,
            status: 0,
            statusText: '',
            bodyText: '',
            durationMs: Date.now() - startedAt,
            errorCode: 'network',
            errorMessage: error instanceof Error ? error.message : 'Source proxy request failed',
        };
    }
};

/** Builds a source-scoped client used by web/Android streaming source adapters. */
export const createAndroidSourceProxyClient = (sourceId: string): SourceProxyClient => ({
    request: input => requestAndroidSourceProxy({ ...input, sourceId }),

    getAuthStatus: async () => {
        const plugin = getAndroidNativePlugin();
        if (isCapacitorNativeAndroid() && plugin?.getSourceAuthStatus) {
            return await plugin.getSourceAuthStatus({ sourceId });
        }
        const preview = readPreviewCookieEntry(sourceId);
        return {
            sourceId,
            hasCookie: Boolean(preview),
            updatedAt: preview?.updatedAt ?? null,
        };
    },

    saveCookie: async (cookie: string) => {
        const plugin = getAndroidNativePlugin();
        if (isCapacitorNativeAndroid() && plugin?.saveSourceCookie) {
            return await plugin.saveSourceCookie({ sourceId, cookie });
        }
        return writePreviewCookieEntry(sourceId, cookie);
    },

    clearAuth: async () => {
        const plugin = getAndroidNativePlugin();
        if (isCapacitorNativeAndroid() && plugin?.clearSourceAuth) {
            return await plugin.clearSourceAuth({ sourceId });
        }
        return clearPreviewCookieEntry(sourceId);
    },

    openWebLogin: async (initialUrl?: string, options?: SourceWebLoginOptions) => {
        const plugin = getAndroidNativePlugin();
        if (isCapacitorNativeAndroid() && plugin?.openSourceWebLogin) {
            try {
                return await plugin.openSourceWebLogin({
                    sourceId,
                    ...(initialUrl ? { initialUrl } : {}),
                    ...(options?.preferEmbeddedWebView ? { preferEmbeddedWebView: true } : {}),
                });
            } catch (error) {
                const { message } = normalizeAndroidBridgeError(error, 'Source web login failed');
                return {
                    sourceId,
                    status: 'failed',
                    hasCookie: false,
                    updatedAt: null,
                    errorCode: 'native_bridge_error',
                    errorMessage: message,
                };
            }
        }
        return {
            sourceId,
            status: 'cancelled',
            hasCookie: Boolean(readPreviewCookieEntry(sourceId)),
            updatedAt: readPreviewCookieEntry(sourceId)?.updatedAt ?? null,
        };
    },
});
