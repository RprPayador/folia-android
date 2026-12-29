import {
    soundcloudEnv,
    type SoundCloudProxyRequest,
    type SoundCloudProxyResponse,
    type SoundCloudTransport,
} from './soundcloudEnv';

// Runtime SoundCloud client_id discovery, in-memory + pageStore TTL caching, and one-shot 401/403 refresh retry.
// No client_id or oauth_token is ever hardcoded in the repository.

export const SOUNDCLOUD_ORIGIN = 'https://soundcloud.com';
export const SOUNDCLOUD_API_ORIGIN = 'https://api-v2.soundcloud.com';

const CLIENT_ID_TTL_MS = 6 * 60 * 60 * 1000;
const CLIENT_ID_CACHE_KEY = 'client_id_cache';
const MAX_BUNDLE_SCAN_COUNT = 10;
const BUNDLE_PROBE_CONCURRENCY = 3;
const DISCOVERY_REQUEST_TIMEOUT_MS = 8_000;
// SoundCloud redirects mobile User-Agents to m.soundcloud.com (Next.js bundles);
// requesting desktop HTML yields a-v2.sndcdn.com/assets/*.js where client_id lives.
const DESKTOP_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SCRIPT_SRC_REGEX = /<script\b[^>]*\bsrc=["'](https:\/\/[^"'\s]+\.sndcdn\.com\/(?:assets\/|_next\/static\/chunks\/)[^"'\s]+\.js(?:\?[^"'\s]*)?)["'][^>]*>/gi;
const CLIENT_ID_PATTERNS: readonly RegExp[] = [
    /\bclient_id\s*:\s*["']([a-zA-Z0-9]{20,40})["']/,
    /["']client_id["']\s*:\s*["']([a-zA-Z0-9]{20,40})["']/,
    /[?&]client_id=([a-zA-Z0-9]{20,40})(?:[&"'\s)]|$)/,
    /client_id\s*=\s*["']([a-zA-Z0-9]{20,40})["']/,
];

interface CachedClientId {
    value: string;
    fetchedAt: number;
}

let cachedClientId: CachedClientId | null = null;
let inflightResolve: Promise<string> | null = null;

const readPersistedClientId = (now: number): CachedClientId | null => {
    try {
        const raw = soundcloudEnv().pageStore('soundcloud').get(CLIENT_ID_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<CachedClientId>;
        if (
            typeof parsed.value !== 'string'
            || parsed.value.length < 20
            || parsed.value.length > 40
            || typeof parsed.fetchedAt !== 'number'
            || !Number.isFinite(parsed.fetchedAt)
        ) {
            return null;
        }
        if (now - parsed.fetchedAt >= CLIENT_ID_TTL_MS) {
            soundcloudEnv().pageStore('soundcloud').set(CLIENT_ID_CACHE_KEY, null);
            return null;
        }
        return { value: parsed.value, fetchedAt: parsed.fetchedAt };
    } catch {
        return null;
    }
};

const writePersistedClientId = (entry: CachedClientId | null): void => {
    try {
        soundcloudEnv().pageStore('soundcloud').set(
            CLIENT_ID_CACHE_KEY,
            entry ? JSON.stringify(entry) : null,
        );
    } catch {
        // Ignore when source env is uninitialized (e.g. standalone helper unit tests).
    }
};

const storeClientId = (value: string, now = Date.now()): string => {
    const entry: CachedClientId = { value, fetchedAt: now };
    cachedClientId = entry;
    writePersistedClientId(entry);
    return value;
};

/** Resets cached SoundCloud client_id (used on source teardown, 401/403 refresh, and unit tests). */
export const resetSoundCloudClientIdCache = (options: { keepPersisted?: boolean } = {}): void => {
    cachedClientId = null;
    inflightResolve = null;
    if (!options.keepPersisted) {
        writePersistedClientId(null);
    }
};

/** Returns the currently cached client_id (from memory or persistent pageStore) if fresh, or null. */
export const peekCachedSoundCloudClientId = (now = Date.now()): string | null => {
    if (cachedClientId) {
        if (now - cachedClientId.fetchedAt < CLIENT_ID_TTL_MS) {
            return cachedClientId.value;
        }
        cachedClientId = null;
        writePersistedClientId(null);
    }
    const persisted = readPersistedClientId(now);
    if (!persisted) return null;
    cachedClientId = persisted;
    return persisted.value;
};

/** Extracts public SoundCloud JS bundle URLs from homepage HTML, newest/last bundles first. */
export const extractSoundCloudBundleUrls = (html: string): string[] => {
    if (!html) return [];
    const seen = new Set<string>();
    const found: string[] = [];
    SCRIPT_SRC_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SCRIPT_SRC_REGEX.exec(html)) !== null) {
        const url = match[1]?.trim();
        if (url && !seen.has(url)) {
            seen.add(url);
            found.push(url);
        }
    }
    // SoundCloud places the main runtime bundle containing client_id near the end of the page.
    return found.reverse();
};

/** Extracts a SoundCloud public client_id token from a JS bundle string. */
export const extractSoundCloudClientIdFromJs = (bundleText: string): string | null => {
    if (!bundleText) return null;
    for (const pattern of CLIENT_ID_PATTERNS) {
        const match = pattern.exec(bundleText);
        const candidate = match?.[1]?.trim();
        if (candidate && candidate.length >= 20 && candidate.length <= 40) {
            return candidate;
        }
    }
    return null;
};

/** Appends or replaces the `client_id` query parameter on an HTTPS SoundCloud API URL. */
export const withSoundCloudClientId = (rawUrl: string, clientId: string): string => {
    const parsed = new URL(rawUrl);
    parsed.searchParams.set('client_id', clientId);
    return parsed.toString();
};

const requestWithTimeout = (
    transport: SoundCloudTransport,
    input: SoundCloudProxyRequest,
    timeoutMs: number,
): Promise<SoundCloudProxyResponse> => new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error(`SoundCloud discovery request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    transport.request({ ...input, timeoutMs }).then(
        (res) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(res);
        },
        (err: unknown) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err)));
        },
    );
});

const probeSingleBundle = async (
    transport: SoundCloudTransport,
    bundleUrl: string,
    timeoutMs: number,
): Promise<string | null> => {
    const bundleRes = await requestWithTimeout(transport, {
        method: 'GET',
        url: bundleUrl,
        headers: {
            Accept: 'application/javascript,text/javascript,*/*',
            Referer: `${SOUNDCLOUD_ORIGIN}/`,
            'User-Agent': DESKTOP_USER_AGENT,
        },
        includeAuth: false,
    }, timeoutMs);
    if (!bundleRes.ok || !bundleRes.bodyText) return null;
    return extractSoundCloudClientIdFromJs(bundleRes.bodyText);
};

/**
 * Probes candidate SoundCloud JS bundles with bounded concurrency, resolving on the first valid
 * client_id and preventing unstarted trailing bundles from being requested.
 */
const probeBundlesForClientId = (
    transport: SoundCloudTransport,
    bundleUrls: readonly string[],
    concurrency = BUNDLE_PROBE_CONCURRENCY,
    timeoutMs = DISCOVERY_REQUEST_TIMEOUT_MS,
): Promise<string> => new Promise((resolve, reject) => {
    if (bundleUrls.length === 0) {
        reject(new Error('Could not discover SoundCloud client_id from public assets'));
        return;
    }

    let nextIndex = 0;
    let activeWorkers = 0;
    let settled = false;

    const finishSuccess = (clientId: string): void => {
        if (settled) return;
        settled = true;
        resolve(clientId);
    };

    const maybeFinishFailure = (): void => {
        if (settled) return;
        if (activeWorkers === 0 && nextIndex >= bundleUrls.length) {
            settled = true;
            reject(new Error('Could not discover SoundCloud client_id from public assets'));
        }
    };

    const launchNext = (): void => {
        while (!settled && activeWorkers < concurrency && nextIndex < bundleUrls.length) {
            const bundleUrl = bundleUrls[nextIndex++];
            activeWorkers += 1;
            void probeSingleBundle(transport, bundleUrl, timeoutMs)
                .then((found) => {
                    if (found) {
                        finishSuccess(found);
                    }
                })
                .catch(() => {
                    // Ignore individual bundle errors/timeouts so remaining workers continue probing.
                })
                .finally(() => {
                    activeWorkers -= 1;
                    if (!settled) {
                        launchNext();
                        maybeFinishFailure();
                    }
                });
        }
    };

    launchNext();
});

const fetchFreshClientId = async (transport: SoundCloudTransport): Promise<string> => {
    const homeRes = await requestWithTimeout(transport, {
        method: 'GET',
        url: `${SOUNDCLOUD_ORIGIN}/`,
        headers: {
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent': DESKTOP_USER_AGENT,
        },
        includeAuth: false,
    }, DISCOVERY_REQUEST_TIMEOUT_MS);
    if (!homeRes.ok || !homeRes.bodyText) {
        throw new Error(homeRes.errorMessage || `Failed to load SoundCloud homepage (${homeRes.status})`);
    }

    // Some deployments inline client_id directly in hydrated HTML; check before fetching bundles.
    const inlineId = extractSoundCloudClientIdFromJs(homeRes.bodyText);
    if (inlineId) {
        return storeClientId(inlineId);
    }

    const bundleUrls = extractSoundCloudBundleUrls(homeRes.bodyText).slice(0, MAX_BUNDLE_SCAN_COUNT);
    const found = await probeBundlesForClientId(
        transport,
        bundleUrls,
        BUNDLE_PROBE_CONCURRENCY,
        DISCOVERY_REQUEST_TIMEOUT_MS,
    );
    return storeClientId(found);
};

/** Resolves and caches a runtime SoundCloud client_id, coalescing concurrent lookups and 401/403 refreshes. */
export const resolveSoundCloudClientId = async (
    transport: SoundCloudTransport,
    options: { forceRefresh?: boolean; staleClientId?: string } = {},
): Promise<string> => {
    if (options.staleClientId !== undefined) {
        const cached = peekCachedSoundCloudClientId();
        if (cached && cached !== options.staleClientId) {
            return cached;
        }
        if (cachedClientId?.value === options.staleClientId) {
            cachedClientId = null;
            writePersistedClientId(null);
        }
    } else if (!options.forceRefresh) {
        const cached = peekCachedSoundCloudClientId();
        if (cached) return cached;
    } else {
        cachedClientId = null;
        writePersistedClientId(null);
    }

    if (!inflightResolve) {
        const run = fetchFreshClientId(transport).finally(() => {
            if (inflightResolve === run) {
                inflightResolve = null;
            }
        });
        inflightResolve = run;
    }
    return await inflightResolve;
};

export interface SoundCloudApiRequestOptions {
    method?: 'GET' | 'POST';
    includeAuth?: boolean;
    /** When true and an authenticated request returns 401/403 (e.g. expired oauth_token), retry anonymously with client_id only. */
    fallbackAnonymousOnAuthFailure?: boolean;
    /** Optional hook invoked when an authenticated request falls back to anonymous due to 401/403. */
    onAnonymousFallback?: () => void;
    /** When true, propagate client_id refresh failures instead of returning the initial ambiguous 401/403 response. */
    throwOnClientIdRefreshError?: boolean;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
}

/**
 * Executes a SoundCloud api-v2 request with runtime `client_id` injection.
 * Automatically falls back to anonymous client_id when allowed on expired-auth 401/403,
 * and invalidates/refreshes `client_id` once on HTTP 401/403 (max 1 refresh retry).
 */
export const requestSoundCloudApi = async (
    transport: SoundCloudTransport,
    pathOrUrl: string,
    options: SoundCloudApiRequestOptions = {},
): Promise<SoundCloudProxyResponse> => {
    const fullBaseUrl = pathOrUrl.startsWith('https://')
        ? pathOrUrl
        : `${SOUNDCLOUD_API_ORIGIN}${pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`}`;

    const executeWithClientId = async (clientId: string, includeAuth: boolean): Promise<SoundCloudProxyResponse> => (
        transport.request({
            method: options.method ?? 'GET',
            url: withSoundCloudClientId(fullBaseUrl, clientId),
            headers: {
                Accept: 'application/json, text/javascript, */*; q=0.1',
                Origin: SOUNDCLOUD_ORIGIN,
                Referer: `${SOUNDCLOUD_ORIGIN}/`,
                ...(options.headers ?? {}),
            },
            ...(options.body !== undefined ? { body: options.body } : {}),
            includeAuth,
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        })
    );

    const initialIncludeAuth = options.includeAuth ?? false;
    const firstClientId = await resolveSoundCloudClientId(transport);
    const firstResponse = await executeWithClientId(firstClientId, initialIncludeAuth);

    if (firstResponse.status !== 401 && firstResponse.status !== 403) {
        return firstResponse;
    }

    // If an expired oauth_token caused 401/403 on an anonymous-capable endpoint (e.g. public track playback),
    // immediately retry anonymously before throwing away a healthy client_id.
    let retryIncludeAuth = initialIncludeAuth;
    if (initialIncludeAuth && options.fallbackAnonymousOnAuthFailure) {
        options.onAnonymousFallback?.();
        const anonResponse = await executeWithClientId(firstClientId, false);
        if (anonResponse.status !== 401 && anonResponse.status !== 403) {
            return anonResponse;
        }
        retryIncludeAuth = false;
    }

    // One-shot single-flight refresh: share any in-flight refresh or already-refreshed token instead of wiping inflightResolve.
    let refreshedClientId: string;
    try {
        refreshedClientId = await resolveSoundCloudClientId(transport, {
            forceRefresh: true,
            staleClientId: firstClientId,
        });
    } catch (error) {
        if (options.throwOnClientIdRefreshError) {
            throw error;
        }
        return firstResponse;
    }

    return await executeWithClientId(refreshedClientId, retryIncludeAuth);
};
