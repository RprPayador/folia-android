import type { FoliumSourceSongAvailability } from '@folia/folium';
import { errorFields, withLoginRequestLimit } from '@folia/folium-source-kit';
import { isNeteaseDesktop, neteaseEnv, neteaseError, readNeteaseAnonymousCookie, readNeteaseCookie } from './neteaseEnv';

// sources/netease/core/netease.ts
// The transport: every request to the NetEase API (NeteaseCloudMusicApi Enhanced), and how its answers become this
// source's own song records. On the desktop the API runs in the main entry's worker (main/neteaseBackend.cjs): the
// client asks the main entry for its port (rpc `status`) and sends HTTP to 127.0.0.1:<port> itself, as the host's
// provider did over IPC. The web build sends to the address it is configured with (env.web.apiBase).

/** NetEase's playing rights of a song for this account (`privileges[]`). */
export interface NeteaseSongPrivilege {
    id?: number;
    fee?: number;
    payed?: number;
    st?: number;
    pl?: number;
    dl?: number;
    flag?: number;
    cs?: boolean;
}

/** NetEase's note on a song it no longer has the rights to, with another version where it knows one. */
export interface NeteaseNoCopyrightRecommendation {
    type?: number;
    typeDesc?: string;
    songId?: string | number;
    thirdPartySong?: unknown;
    expInfo?: unknown;
}

/** A song as this transport reads it: NetEase's own numbers. The source's song is made from it (neteaseProvider.ts). */
export interface NeteaseSong {
    id: number;
    name: string;
    artists: { id: number; name: string }[];
    album: { id: number; name: string; coverUrl?: string };
    durationMs: number;
    aliases: string[];
    translatedNames: string[];
    /** 1 or 2: a song of the account's cloud disk. */
    t: 0 | 1 | 2;
    sourceType: 'cloud' | 'netease';
    fee?: number;
    noCopyrightRcmd?: NeteaseNoCopyrightRecommendation | null;
    resourceState?: boolean;
    privilege?: NeteaseSongPrivilege;
}

/** The personal FM's mode and scene (recommendations@1.getPersonalFm's options). */
export interface NeteasePersonalFmOptions {
    mode?: string;
    submode?: string | null;
}

type UnavailableSongReplacement = {
    replacementSong: NeteaseSong;
    replacementSongId: number;
    typeDesc?: string;
};

let songCopyrightRecommendationApiSupported: boolean | null = null;

/** What the main entry answers to `status` and `restart`: the embedded API's state (main/neteaseBackend.cjs). */
/**
 * A JSON answer of the API: an object whose fields are whatever the route sends. Narrowed to
 * `Record<string, unknown>` so callers explicitly guard fields at runtime instead of propagating `any`.
 */
export type NeteaseAnswer = Record<string, unknown>;

export const asNeteaseRecord = (value: unknown): NeteaseAnswer | null => (
    value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as NeteaseAnswer
        : null
);

export const asNeteaseRecords = (value: unknown): NeteaseAnswer[] => (
    Array.isArray(value)
        ? value.map(asNeteaseRecord).filter((item): item is NeteaseAnswer => item !== null)
        : []
);

export const readNeteaseString = (value: unknown): string => (
    typeof value === 'string' ? value : ''
);

export const readNeteaseText = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
};

export const readNeteaseNumber = (value: unknown): number | undefined => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
};

const toThrownError = (error: unknown): Error => (
    error instanceof Error
        ? error
        : new Error(typeof error === 'string' ? error : 'Unknown NetEase error', { cause: error })
);

export interface NeteaseBackendStatus {
    status: 'idle' | 'starting' | 'running' | 'error' | (string & {});
    port: number | null;
    error: string | null;
    /** It did not start because the network is down: it starts again when a request next needs it. */
    offline?: boolean;
    updatedAt?: number;
}

const ANDROID_LOCAL_BRIDGE_PREFIX = '/__folia_source_api/';

interface AndroidNeteaseApiRequestOptions {
    route: string;
    query?: string;
    timeoutMs?: number;
}

interface AndroidNeteaseApiResponse {
    statusCode: number;
    bodyJson: string;
}

type AndroidNeteaseApiRequester = (options: AndroidNeteaseApiRequestOptions) => Promise<AndroidNeteaseApiResponse>;

const getAndroidNeteaseApiRequester = (): AndroidNeteaseApiRequester | null => {
    if (typeof window === 'undefined') return null;
    const cap = (window as unknown as {
        Capacitor?: {
            isNativePlatform?: () => boolean;
            getPlatform?: () => string;
            Plugins?: {
                FoliaAndroid?: {
                    neteaseApiRequest?: AndroidNeteaseApiRequester;
                };
            };
        };
    }).Capacitor;
    const plugin = cap?.Plugins?.FoliaAndroid;
    const fn = plugin?.neteaseApiRequest;
    if (typeof fn !== 'function') return null;
    if (typeof cap?.isNativePlatform === 'function' && !cap.isNativePlatform()) return null;
    if (typeof cap?.getPlatform === 'function' && cap.getPlatform() !== 'android') return null;
    return fn.bind(plugin);
};

const createAbortError = (reason: unknown): Error => (
    reason instanceof Error
        ? reason
        : Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
);

const callNativeNeteaseApi = (
    requester: AndroidNeteaseApiRequester,
    route: string,
    query: string,
    signal?: AbortSignal | null,
    timeoutMs?: number,
): Promise<{ status: number; ok: boolean; text: string }> => {
    if (signal?.aborted) {
        return Promise.reject(createAbortError(signal.reason));
    }
    const reqOptions: AndroidNeteaseApiRequestOptions = {
        route,
        ...(query ? { query } : {}),
        ...(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeoutMs } : {}),
    };
    const nativePromise = requester(reqOptions).then(res => {
        const status = typeof res.statusCode === 'number' && Number.isFinite(res.statusCode)
            ? res.statusCode
            : 502;
        const text = typeof res.bodyJson === 'string' ? res.bodyJson : '';
        return {
            status,
            ok: status >= 200 && status < 300,
            text,
        };
    });
    if (!signal) return nativePromise;
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            reject(createAbortError(signal.reason));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        nativePromise.then(
            value => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (err: unknown) => {
                signal.removeEventListener('abort', onAbort);
                reject(err instanceof Error ? err : new Error(String(err)));
            },
        );
    });
};

const getWebApiBase = (): string => (neteaseEnv().web?.apiBase ?? '').trim().replace(/\/$/, '');

const isNeteaseAndroidBridgeBase = (base: string): boolean => base.startsWith(ANDROID_LOCAL_BRIDGE_PREFIX);

/** Android 本地桥接模式（通过 WebView 同源拦截路径请求原生 NeteaseBridge）。 */
export const isNeteaseAndroidBridge = (): boolean => !isNeteaseDesktop() && isNeteaseAndroidBridgeBase(getWebApiBase());

/** 网页版配置的远端 API 地址（自检与诊断报告用）；桌面版走内嵌后端，返回 null。 */
export const getNeteaseRemoteApiBase = (): string | null => (isNeteaseDesktop() ? null : getWebApiBase() || null);

// Thrown (as the error's `code`, and at the start of its message) when the Electron backend is not
// listening, so it stays distinguishable from an ordinary request failure. The message carries the
// backend's own status and error, which is what the QR login timeline needs to say why.
export const NETEASE_API_UNAVAILABLE = 'NETEASE_API_UNAVAILABLE';

// Marks the error when the web build has no API base configured (VITE_NETEASE_API_BASE): NetEase cannot
// be used there at all, which no retry changes.
export const NETEASE_API_BASE_MISSING = 'NETEASE_API_BASE_MISSING';

/** The Electron backend is not listening (`getApiBase`). */
export const isNeteaseApiUnavailable = (error: unknown): boolean => (
    (error as { code?: unknown } | null)?.code === NETEASE_API_UNAVAILABLE
);

/** The request never reached the API: `fetchWithCreds` marks such an error; a bare fetch throws a TypeError. */
export const isNeteaseNetworkFailure = (error: unknown): boolean => (
    (error as { networkFailure?: unknown } | null)?.networkFailure === true
  || (error instanceof TypeError && /fetch/i.test(error.message))
);

// Thrown when the Electron backend could not start because the network is down (it had no stored key
// to start without). Read as "cannot reach NetEase", not as a stopped service: the backend starts
// again when a request next needs it, so restarting Folia is not the way out.
export const NETEASE_API_OFFLINE = 'NETEASE_API_OFFLINE';

// Thrown for a sign-in request the local backend answered with an HTTP error, so the sign-in stops at
// that step. The backend answers 502 when it cannot reach NetEase; `answer` holds NetEase's code and words.
export class NeteaseLoginHttpError extends Error {
    constructor(readonly httpStatus: number, readonly answer: unknown) {
        super(`The NetEase API answered the sign-in request with HTTP ${httpStatus}`);
        this.name = 'NeteaseLoginHttpError';
    }
}

// The HTTP status of each answer that came with an error status. The local backend answers 502 when it
// could not reach NetEase (util/request.js); NetEase's own code 502 comes with 200, so only the status
// tells the two apart. The answer itself is still what the caller reads.
const errorStatuses = new WeakMap<object, number>();
export const httpErrorStatusOf = (answer: unknown): number | undefined => (
    typeof answer === 'object' && answer !== null ? errorStatuses.get(answer) : undefined
);

// The limit of the requests for a song's address and a collection's tracks. The local backend gives its
// own calls to NetEase no time limit (util/request.js sets one only when a request asks for it), and a
// playlist page is two of them in a row (module/playlist_track_all.js: playlist/detail, then song/detail).
// There is no worst case of its own to stay above, so each of the two gets half a minute.
export const NETEASE_ONLINE_REQUEST_LIMIT_MS = 60_000;

/**
 * 给一个请求加上 `limitMs` 的时限（宿主 failure/onlineRequestLimit.ts 的同一个做法）。`run` 拿到的 signal 交给 fetch：
 * 到点时请求被中止，以 network 的错失败。在时限内有了结果的，成功和失败都原样交出去。
 */
const withOnlineRequestLimit = <T>(run: (signal: AbortSignal) => Promise<T>, limitMs: number): Promise<T> => {
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(neteaseError('network', `The request was not answered in ${limitMs / 1000} s`, { timedOut: true }));
            controller.abort();
        }, limitMs);
        new Promise<T>(settle => settle(run(controller.signal))).then(resolve, reject).finally(() => clearTimeout(timer));
    });
};

const NETEASE_PORT_POLL_INTERVAL_MS = 250;
// Backstop only. The main entry bounds every startup network call, so `starting` always resolves
// well inside this; the deadline exists so a wedged backend cannot hang a request forever.
const NETEASE_PORT_WAIT_TIMEOUT_MS = 45000;

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// The embedded backend's state as the main entry last told it (rpc `status`, and the pushes the client hands in through
// noteNeteaseBackendStatus): a running one's port is used without asking again. Dropped when the source is made again
// or stops (resetNeteaseTransport).
let knownStatus: NeteaseBackendStatus | null = null;

/** The main entry told of a change (rpc.on('status')): the next request reads the port from it. */
export const rememberNeteaseBackendStatus = (status: NeteaseBackendStatus | null): void => {
    knownStatus = status;
};

// Who else hears what a request learnt of the backend (neteaseLocalService.ts: the sign-in window, the failure notice).
let statusHeard: ((status: NeteaseBackendStatus | null) => void) | null = null;
export const hearNeteaseBackendStatus = (listener: ((status: NeteaseBackendStatus | null) => void) | null): void => {
    statusHeard = listener;
};

const askMain = async (name: 'status' | 'restart', ...args: unknown[]): Promise<NeteaseBackendStatus | null> => {
    const status = await neteaseEnv().call<NeteaseBackendStatus | null>(name, ...args);
    knownStatus = status;
    statusHeard?.(status);
    return status;
};

const askStatus = (): Promise<NeteaseBackendStatus | null> => askMain('status');

const runningPort = (status: NeteaseBackendStatus | null): number | null => (
    status?.status === 'running' && typeof status.port === 'number' && Number.isInteger(status.port) && status.port > 0 ? status.port : null
);

// The backend no longer blocks window creation, so the page can outrun it. Wait while it is still
// starting, but return null the moment it reports a failure — the login modal turns that into a
// restart button rather than another opaque request error. A failure the main entry marks as the
// network's (`offline`) is asked to start again, once per request: the network may be back by now.
// Whether a start is due is the main entry's to decide (startsAgainWhenNeeded in
// main/neteaseApiStartup.cjs); still down, the port is 'offline'. `status` is the backend's own state
// where it gave no port, for the error to say why. Each ask is one short rpc: `status` never waits for a start.
const waitForNeteasePort = async (): Promise<{ port: number | 'offline' | null; status: NeteaseBackendStatus | null }> => {
    const known = runningPort(knownStatus);
    if (known) return { port: known, status: knownStatus };
    const deadline = Date.now() + NETEASE_PORT_WAIT_TIMEOUT_MS;
    let askedAgain = false;

    for (;;) {
        let status = await askStatus();
        const port = runningPort(status);
        if (port) return { port, status };

        if (status?.status === 'error' && status.offline === true) {
            if (askedAgain) return { port: 'offline', status };
            askedAgain = true;
            status = await askMain('restart', 'needed');
            if (status?.status === 'error') return { port: status.offline === true ? 'offline' : null, status };
            // Running: the port is read again above. Starting (another start is under way): waited for.
            continue;
        }
        if ((status?.status !== 'starting' && status?.status !== 'idle') || Date.now() >= deadline) return { port: null, status };

        await delay(NETEASE_PORT_POLL_INTERVAL_MS);
    }
};

const getApiBase = async () => {
    // A running backend's port is kept until the main entry tells of a change (rememberNeteaseBackendStatus): the local
    // server can be restarted from the login modal on a fresh port, and the push says so. Not running, it is asked again
    // every time: caching a dead port used to keep every online feature failing long after the backend recovered.
    if (isNeteaseDesktop()) {
        const { port, status } = await waitForNeteasePort();
        if (port === 'offline') {
            throw new Error(NETEASE_API_OFFLINE);
        }
        if (port === null) {
            const state = status?.status ?? 'unknown';
            throw Object.assign(
                new Error(`${NETEASE_API_UNAVAILABLE}: local NetEase API is ${state}${status?.error ? ` (${status.error})` : ''}`),
                { code: NETEASE_API_UNAVAILABLE },
            );
        }
        // 必须是 127.0.0.1 而不是 localhost：本地 API 只监听 IPv4 回环（main/neteaseBackend.cjs 的 LISTEN_HOST），
        // 有公网 IPv6 的机器上 localhost 会先解析到 ::1。
        return `http://127.0.0.1:${port}`;
    }

    const configuredApiBase = getWebApiBase();
    if (configuredApiBase) return configuredApiBase;

    // code 标签让 provider 认出“未配置”（持久，不是暂时失败）；message 原文不变，诊断依赖它。
    throw Object.assign(
        new Error('Failed to access environment variables for API base. Please configure VITE_NETEASE_API_BASE.'),
        { code: NETEASE_API_BASE_MISSING },
    );
};

// A signal that aborts when either does: the caller's own (`options.signal`) and the time limit's.
const eitherSignal = (caller: AbortSignal | null | undefined, limit: AbortSignal): AbortSignal => {
    if (!caller) return limit;
    if (caller.aborted) return caller;
    const controller = new AbortController();
    const abort = (from: AbortSignal) => () => controller.abort(from.reason);
    caller.addEventListener('abort', abort(caller), { once: true });
    limit.addEventListener('abort', abort(limit), { once: true });
    return controller.signal;
};

export const setAnonymousCookie = (value: string | null): void => {
    neteaseEnv().pageStore('netease').set('anonymous_cookie', value);
};

// `limit`: the time limit the request gets, which starts when the request is sent: the wait for the
// local backend's port above is not counted. 'sign-in': one of the requests a sign-in waits for, with
// the sign-in's limit; an HTTP error answer to it throws NeteaseLoginHttpError instead of being read as
// an answer. 'online': a song's address or a collection's tracks, with the limit of online requests.
const fetchWithCreds = async (endpoint: string, options: RequestInit = {}, limit?: 'sign-in' | 'online') => {
    const base = await getApiBase();
    const url = `${base}${endpoint}`;
    // Ensure we send credentials to persist session (cookies)
    const defaultOptions: RequestInit = {
        ...options,
        mode: 'cors',
    };

    // Selective Timestamp: Dynamic user, login, subscribed album list, playlist detail, and signed
    // audio URL endpoints must bypass stale HTTP/proxy caches so expired URLs and mutations stay fresh.
    const needsTimestamp =
        endpoint.includes('/login') ||
        endpoint.includes('/user') ||
        endpoint.includes('/playlist/detail') ||
        endpoint.includes('/album/sublist') ||
        endpoint.includes('/song/url');

    let finalUrl = url;
    if (needsTimestamp) {
        const separator = finalUrl.includes('?') ? '&' : '?';
        finalUrl = `${finalUrl}${separator}timestamp=${Date.now()}`;
    }

    // Note: For Vercel hosted APIs, we rely on the `cookie` query param if cross-site cookies are blocked,
    // or `credentials: 'include'` if the server allows it.

    const storedCookie = readNeteaseCookie();
    const isLoginOrStatusEndpoint =
        endpoint.startsWith('/login') ||
        endpoint.startsWith('/user/account') ||
        endpoint.startsWith('/logout');
    const isAndroidLocalBridge = isNeteaseAndroidBridgeBase(base);
    const nativeNeteaseApi = isAndroidLocalBridge ? getAndroidNeteaseApiRequester() : null;
    const nativeTimeoutMs = limit === 'online' ? NETEASE_ONLINE_REQUEST_LIMIT_MS : undefined;

    let cookieToUse = storedCookie;

    if (!cookieToUse) {
        if (!isLoginOrStatusEndpoint) {
            let anonCookie = readNeteaseAnonymousCookie();
            if (!anonCookie && !endpoint.startsWith('/register/anonimous')) {
                try {
                    // The registration is part of the request it is made for: it gets the same limit.
                    const register = (signal?: AbortSignal): Promise<unknown> => {
                        const anonQuery = `timestamp=${Date.now()}`;
                        if (nativeNeteaseApi) {
                            return callNativeNeteaseApi(
                                nativeNeteaseApi,
                                '/register/anonimous',
                                anonQuery,
                                signal,
                                nativeTimeoutMs,
                            ).then((res): unknown => JSON.parse(res.text) as unknown);
                        }
                        return fetch(
                            `${base}/register/anonimous?${anonQuery}`,
                            {
                                ...(isAndroidLocalBridge ? { credentials: 'omit' as const } : {}),
                                ...(signal ? { signal } : {}),
                            },
                        ).then(r => r.json());
                    };
                    const anonRes = await (limit === 'online' ? withOnlineRequestLimit(register, NETEASE_ONLINE_REQUEST_LIMIT_MS) : register());
                    const anonRecord = asNeteaseRecord(anonRes);
                    if (typeof anonRecord?.cookie === 'string' && anonRecord.cookie) {
                        anonCookie = anonRecord.cookie;
                        setAnonymousCookie(anonCookie);
                    }
                } catch (e) {
                    console.warn('[Netease] Failed to fetch anonymous cookie', e);
                }
            }
            cookieToUse = anonCookie;
        }
    }

    if (cookieToUse) {
    // Append cookie to URL
        const sep = finalUrl.includes('?') ? '&' : '?';
        finalUrl = `${finalUrl}${sep}cookie=${encodeURIComponent(cookieToUse)}`;
    }

    // Logged-out status/logout probes on the Android local bridge must omit WebView cookies
    // so stale WebView session tokens cannot bleed into the intercepted request.
    const credentials: RequestCredentials = !storedCookie && isLoginOrStatusEndpoint && isAndroidLocalBridge
        ? 'omit'
        : 'include';

    const target = endpoint.split('?')[0];
    const send = async (signal?: AbortSignal) => {
        let status: number;
        let ok: boolean;
        let text: string;
        try {
            if (nativeNeteaseApi) {
                const relativePath = finalUrl.startsWith(base) ? finalUrl.slice(base.length) : finalUrl;
                const qIdx = relativePath.indexOf('?');
                const route = (qIdx >= 0 ? relativePath.slice(0, qIdx) : relativePath) || '/';
                const query = qIdx >= 0 ? relativePath.slice(qIdx + 1) : '';
                const effectiveSignal = signal ? eitherSignal(options.signal, signal) : options.signal;
                const nativeRes = await callNativeNeteaseApi(
                    nativeNeteaseApi,
                    route,
                    query,
                    effectiveSignal,
                    nativeTimeoutMs,
                );
                status = nativeRes.status;
                ok = nativeRes.ok;
                text = nativeRes.text;
            } else {
                const res = await fetch(finalUrl, { ...defaultOptions, credentials, ...(signal ? { signal: eitherSignal(options.signal, signal) } : {}) });
                status = res.status;
                ok = res.ok;
                text = await res.text();
            }
        } catch (error) {
            // The API itself could not be reached (the local backend has exited, a remote API is down): not a
            // failure of NetEase's. The error names the route, keeps the fetch's own error as its cause, and
            // is marked as the network's (`isNeteaseNetworkFailure`). A desktop backend that went away is asked
            // for again by the next request.
            if (isNeteaseDesktop()) knownStatus = null;
            throw Object.assign(
                new Error(`NetEase API request ${target} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }),
                { networkFailure: true },
            );
        }
        // An error comes as JSON with a code like any answer; a body that is not JSON is told of with its
        // HTTP status and how it starts, not as a SyntaxError that says nothing of where it came from.
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw Object.assign(
                new Error(`NetEase API ${target} returned HTTP ${status} without a JSON body: ${text.slice(0, 200) || '(empty)'}`),
                { httpStatus: status },
            );
        }
        if (limit === 'sign-in' && !ok) throw new NeteaseLoginHttpError(status, parsed);
        const body = asNeteaseRecord(parsed) ?? {};
        if (!ok) errorStatuses.set(body, status);
        return body;
    };
    const data = await (limit === 'sign-in' ? withLoginRequestLimit(send) : limit === 'online' ? withOnlineRequestLimit(send, NETEASE_ONLINE_REQUEST_LIMIT_MS) : send());

    const dataCode = readNeteaseNumber(data.code);
    if (!storedCookie && cookieToUse && (dataCode === 301 || dataCode === 401 || dataCode === 403)) {
        setAnonymousCookie(null);
    }

    return data;
};

/**
 * One request of the platform's raw endpoints (neteaseRaw.ts): `route` is the local backend's route
 * (`/user/record`), `query` the parameters already written as a query string. The session is added like
 * for every other request; it gets the limit of online requests, and `signal` aborts it as well.
 */
export const requestNeteaseRoute = (route: string, query: string, signal: AbortSignal) => (
    fetchWithCreds(query ? `${route}?${query}` : route, { signal }, 'online')
);

/** What the module keeps between requests: the backend's port and whether this API build has the replacement route. */
export const resetNeteaseTransport = (): void => {
    knownStatus = null;
    songCopyrightRecommendationApiSupported = null;
};

const toHttps = (url?: unknown) => {
    if (typeof url !== 'string' || !url) return '';
    return url.replace(/^http:/, 'https:');
};

const normalizeArtistName = (value: unknown): string => {
    if (typeof value === 'string') return value;
    const record = asNeteaseRecord(value);
    return typeof record?.name === 'string' ? record.name : '';
};

const normalizeArtists = (source: unknown): { id: number; name: string }[] => {
    if (!source) return [];
    if (Array.isArray(source)) {
        return source
            .map((artist) => {
                const record = asNeteaseRecord(artist);
                return {
                    id: readNeteaseNumber(record?.id) ?? 0,
                    name: normalizeArtistName(artist),
                };
            })
            .filter((artist) => artist.name);
    }

    if (typeof source === 'string') {
        return source
            .split(/[/,]/)
            .map((name) => name.trim())
            .filter(Boolean)
            .map((name) => ({ id: 0, name }));
    }

    return [];
};

const getCloudCoverFallback = (raw: NeteaseAnswer | null | undefined): unknown => {
    const simpleSong = asNeteaseRecord(raw?.simpleSong);
    const simpleAl = asNeteaseRecord(simpleSong?.al);
    const simpleAlbum = asNeteaseRecord(simpleSong?.album);
    const al = asNeteaseRecord(raw?.al);
    const album = asNeteaseRecord(raw?.album);
    return simpleAl?.picUrl
        || simpleAlbum?.coverUrl
        || simpleAlbum?.picUrl
        || al?.picUrl
        || album?.coverUrl
        || album?.picUrl
        || raw?.cover;
};

const normalizeSongPrivilege = (value: unknown): NeteaseSongPrivilege | undefined => {
    const raw = asNeteaseRecord(value);
    if (!raw) {
        return undefined;
    }

    return {
        id: readNeteaseNumber(raw.id),
        fee: readNeteaseNumber(raw.fee),
        payed: readNeteaseNumber(raw.payed),
        st: readNeteaseNumber(raw.st),
        pl: readNeteaseNumber(raw.pl),
        dl: readNeteaseNumber(raw.dl),
        flag: readNeteaseNumber(raw.flag),
        cs: typeof raw.cs === 'boolean' ? raw.cs : undefined,
    };
};

const normalizeNoCopyrightRecommendation = (value: unknown): NeteaseNoCopyrightRecommendation | null => {
    const raw = asNeteaseRecord(value);
    if (!raw) {
        return null;
    }

    return {
        type: typeof raw.type === 'number' ? raw.type : undefined,
        typeDesc: typeof raw.typeDesc === 'string' ? raw.typeDesc : undefined,
        songId: typeof raw.songId === 'string' || typeof raw.songId === 'number' ? raw.songId : undefined,
        thirdPartySong: raw.thirdPartySong ?? null,
        expInfo: raw.expInfo ?? null,
    };
};

const applyPrivilegeToSong = (song: NeteaseSong, privilege?: NeteaseSongPrivilege): NeteaseSong => {
    if (!privilege) {
        return song;
    }

    return {
        ...song,
        privilege,
    };
};

const mergeSongsWithPrivileges = (songs: unknown, privileges: unknown): NeteaseSong[] => {
    const normalizedSongs = Array.isArray(songs)
        ? songs.map((song) => normalizeSongResult(song))
        : [];

    if (!Array.isArray(privileges) || privileges.length === 0 || normalizedSongs.length === 0) {
        return normalizedSongs;
    }

    const normalizedPrivileges = privileges.map((privilege) => normalizeSongPrivilege(privilege));
    const privilegeById = new Map<number, NeteaseSongPrivilege>();

    normalizedPrivileges.forEach((privilege) => {
        if (typeof privilege?.id === 'number') {
            privilegeById.set(privilege.id, privilege);
        }
    });

    return normalizedSongs.map((song, index) => {
        const alignedPrivilege = normalizedPrivileges[index];
        const privilege = alignedPrivilege?.id === song.id
            ? alignedPrivilege
            : privilegeById.get(song.id) ?? alignedPrivilege;

        if (!privilege) {
            return song;
        }

        return {
            ...song,
            privilege,
        };
    });
};

const normalizeSongResult = (value: unknown): NeteaseSong => {
    const raw = asNeteaseRecord(value);
    const base = asNeteaseRecord(raw?.simpleSong) ?? raw;
    const rawT = readNeteaseNumber(base?.t ?? raw?.t) ?? 0;
    const tValue: 0 | 1 | 2 = rawT === 1 || rawT === 2 ? rawT : 0;
    const sourceType: NeteaseSong['sourceType'] = tValue === 1 || tValue === 2 ? 'cloud' : 'netease';

    const artists = normalizeArtists(
        base?.ar
        || base?.artists
    );

    const baseAl = asNeteaseRecord(base?.al);
    const baseAlbum = asNeteaseRecord(base?.album);
    const rawAl = asNeteaseRecord(raw?.al);
    const rawAlbum = asNeteaseRecord(raw?.album);

    const albumName =
        readNeteaseString(baseAl?.name)
        || readNeteaseString(baseAlbum?.name)
        || 'Unknown Album';

    const albumId = readNeteaseNumber(
        baseAl?.id
        ?? baseAlbum?.id
        ?? rawAl?.id
        ?? rawAlbum?.id
    ) ?? 0;

    const picUrl = toHttps(getCloudCoverFallback(raw));
    const duration = readNeteaseNumber(
        base?.durationMs
        ?? base?.dt
        ?? base?.duration
        ?? raw?.duration
        ?? raw?.songLength
    ) ?? 0;

    const feeValue = readNeteaseNumber(base?.fee ?? raw?.fee);
    const resourceStateRaw = base?.resourceState ?? raw?.resourceState;

    return {
        id: readNeteaseNumber(base?.id ?? raw?.id) ?? 0,
        name: readNeteaseString(base?.name) || readNeteaseString(raw?.songName) || readNeteaseString(raw?.fileName) || 'Unknown Song',
        artists,
        album: {
            id: albumId,
            name: albumName,
            coverUrl: picUrl || undefined,
        },
        durationMs: duration,
        aliases: Array.isArray(base?.alia) ? base.alia.filter((item): item is string => typeof item === 'string') : [],
        translatedNames: Array.isArray(base?.tns) ? base.tns.filter((item): item is string => typeof item === 'string') : [],
        t: tValue,
        sourceType,
        fee: feeValue,
        noCopyrightRcmd: normalizeNoCopyrightRecommendation(base?.noCopyrightRcmd ?? raw?.noCopyrightRcmd),
        resourceState: typeof resourceStateRaw === 'boolean' ? resourceStateRaw : undefined,
        privilege: normalizeSongPrivilege(base?.privilege ?? raw?.privilege),
    };
};

export const isSongMarkedUnavailable = (
    song?: Pick<NeteaseSong, 'privilege'> | null
): boolean => {
    if (!song) {
        return false;
    }

    return typeof song.privilege?.st === 'number' && song.privilege.st < 0;
};

// privilege.st -200 is NetEase's mark of a song taken down (community issue #899, and the replacement
// it offers); another negative st says only that the song is greyed out, for a reason not given.
const NETEASE_TAKEN_DOWN_ST = -200;

/**
 * Whether a NetEase song can be played, from its privilege alone: taken down only where st is -200,
 * no level plays (pl is 0 or less) and it is not in the cloud disk. Any other negative st is a
 * restriction the request for its address tells about. What a request answers never changes this.
 */
export const resolveNeteaseSongAvailability = (
    song: Pick<NeteaseSong, 'privilege' | 'noCopyrightRcmd'> | null | undefined,
): FoliumSourceSongAvailability => {
    const privilege = song?.privilege;
    const st = privilege?.st;
    if (typeof st !== 'number' || st >= 0) return { state: 'playable' };

    const hasPlayableLevel = typeof privilege?.pl === 'number' && privilege.pl > 0;
    if (st === NETEASE_TAKEN_DOWN_ST && !hasPlayableLevel && privilege?.cs !== true) {
        const typeDesc = song?.noCopyrightRcmd?.typeDesc;
        return {
            state: 'unavailable',
            reason: 'taken-down',
            ...(typeof typeDesc === 'string' ? { label: typeDesc } : {}),
        };
    }

    return { state: 'unknown', reason: 'restricted' };
};

export const getSongUnavailableTagText = (
    song: Pick<NeteaseSong, 'privilege' | 'noCopyrightRcmd'> | null | undefined,
    fallbackLabel: string
): string => {
    if (!isSongMarkedUnavailable(song)) {
        return fallbackLabel;
    }

    const typeDesc = song?.noCopyrightRcmd?.typeDesc;
    return typeof typeDesc === 'string' && typeDesc.trim()
        ? typeDesc.trim()
        : fallbackLabel;
};

export const getSongAlternativeVersionId = (
    song?: Pick<NeteaseSong, 'privilege' | 'noCopyrightRcmd'> | null
): number | null => {
    if (!song || !isSongMarkedUnavailable(song)) {
        return null;
    }

    const candidate = song.noCopyrightRcmd?.songId;
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
        return candidate;
    }

    if (typeof candidate === 'string' && candidate.trim()) {
        const parsed = Number(candidate);
        if (Number.isFinite(parsed) && parsed > 0) {
            return parsed;
        }
    }

    return null;
};

const getReplacementSongFromDetailResponse = (
    response: NeteaseAnswer | null | undefined,
    replacementSongId: number
): NeteaseSong | null => {
    const songs: NeteaseSong[] = Array.isArray(response?.songs) ? response.songs as NeteaseSong[] : [];
    if (songs.length === 0) {
        return null;
    }
    const replacementSong = songs.find(candidate => candidate.id === replacementSongId) ?? songs[0];

    if (isSongMarkedUnavailable(replacementSong)) {
        return null;
    }

    return replacementSong;
};

const normalizeUnavailableSongReplacement = (response: unknown): UnavailableSongReplacement | null => {
    const record = asNeteaseRecord(response);
    if (readNeteaseNumber(record?.code) !== 200) {
        return null;
    }

    const data = asNeteaseRecord(record?.data);
    const rawReplacementSong = asNeteaseRecord(data?.rcmd);
    if (!rawReplacementSong) {
        return null;
    }

    const replacementSong = applyPrivilegeToSong(
        normalizeSongResult(rawReplacementSong),
        normalizeSongPrivilege(data?.sp)
    );

    if (!replacementSong.id || isSongMarkedUnavailable(replacementSong)) {
        return null;
    }

    const originSong = asNeteaseRecord(data?.originSong);
    const originRcmd = asNeteaseRecord(originSong?.noCopyrightRcmd);
    const typeDesc = typeof originRcmd?.typeDesc === 'string'
        ? originRcmd.typeDesc
        : undefined;

    return {
        replacementSong,
        replacementSongId: replacementSong.id,
        typeDesc,
    };
};

const getSongDetail = async (ids: number[] | number): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
    const idParam = Array.isArray(ids) ? ids.join(',') : String(ids);
    const res = await fetchWithCreds(`/song/detail?ids=${idParam}`);
    const songs = mergeSongsWithPrivileges(res.songs, res.privileges);
    res.songs = songs;
    return Object.assign(res, { songs });
};

// The local backend's answer where one of its modules threw without a body (server.js): `{ code: 404,
// msg: 'Not Found', data: null }`. Not NetEase's word.
export const isNeteaseRouteMissingResponse = (raw: unknown): boolean => {
    const answer = asNeteaseRecord(raw);
    return readNeteaseNumber(answer?.code) === 404 && answer?.msg === 'Not Found' && answer.data === null;
};

// Only a missing route means this API build has no such lookup (`routeMissing`). It is missing in two
// ways: a deployment without the route answers Express's own HTML 404, which `fetchWithCreds` throws
// with the status on it, and the local backend answers its Not Found JSON. The local backend answering
// 502 could not reach NetEase: the lookup failed, it did not find that there is no other version.
const getSongCopyrightRecommendation = async (
    songId: number
): Promise<{ replacement: UnavailableSongReplacement | null; routeMissing: boolean }> => {
    let result: NeteaseAnswer;
    try {
        result = await fetchWithCreds(`/song/copyright/rcmd?songid=${songId}`);
    } catch (error) {
        if ((error as { httpStatus?: unknown } | null)?.httpStatus === 404) {
            return { replacement: null, routeMissing: true };
        }
        throw error;
    }
    if (isNeteaseRouteMissingResponse(result)) {
        return { replacement: null, routeMissing: true };
    }
    if (httpErrorStatusOf(result) === 502) {
        const said = readNeteaseText(result.msg) || readNeteaseText(result.message);
        throw neteaseError('network', 'The NetEase API could not reach NetEase for the replacement', {
            code: Number(result.code), ...(said ? { message: said } : {}), httpStatus: 502,
        });
    }

    return { replacement: normalizeUnavailableSongReplacement(result), routeMissing: false };
};

// Resolves an alternate playable song while keeping legacy APIs as the primary path.
const getUnavailableSongReplacement = async (
    song?: Pick<NeteaseSong, 'id' | 'privilege' | 'noCopyrightRcmd'> | null
): Promise<UnavailableSongReplacement | null> => {
    if (!song || !isSongMarkedUnavailable(song)) {
        return null;
    }

    const fallbackTypeDesc = typeof song.noCopyrightRcmd?.typeDesc === 'string'
        ? song.noCopyrightRcmd.typeDesc
        : undefined;
    const replacementSongId = getSongAlternativeVersionId(song);
    let detailError: unknown = null;

    if (replacementSongId) {
        try {
            const detailResponse = await getSongDetail(replacementSongId);
            const replacementSong = getReplacementSongFromDetailResponse(detailResponse, replacementSongId);
            if (replacementSong) {
                return {
                    replacementSong,
                    replacementSongId,
                    typeDesc: fallbackTypeDesc,
                };
            }
        } catch (error) {
            detailError = error;
        }
    }

    if (songCopyrightRecommendationApiSupported === false) {
        if (detailError) {
            throw toThrownError(detailError);
        }
        return null;
    }

    let recommendationError: unknown = null;
    try {
        const { replacement, routeMissing } = await getSongCopyrightRecommendation(song.id);
        if (replacement) {
            songCopyrightRecommendationApiSupported = true;
            return {
                ...replacement,
                typeDesc: replacement.typeDesc || fallbackTypeDesc,
            };
        }

        // 只有路由缺失才在本会话内关掉这个查询；一次网络失败或没有替代版本都不算接口不支持。
        if (routeMissing && !isNeteaseDesktop()) {
            songCopyrightRecommendationApiSupported = false;
        }
    } catch (error) {
        recommendationError = error;
    }

    if (detailError) {
        throw toThrownError(detailError);
    }

    if (recommendationError) {
        throw toThrownError(recommendationError);
    }

    return null;
};

export const isCloudSong = (song?: Pick<NeteaseSong, 't'> | null): boolean =>
    Boolean(song && (song.t === 1 || song.t === 2));

export const getOnlineSongCacheKey = (
    kind: 'audio' | 'lyric' | 'cover',
    song: Pick<NeteaseSong, 'id' | 't'>
) => {
    if (isCloudSong(song)) {
        return `${kind}_cloud_${song.id}`;
    }
    return `${kind}_${song.id}`;
};

const getProcessedLyricPayload = (response: unknown): NeteaseAnswer & { type: 'netease' } => {
    const raw = asNeteaseRecord(response);
    if (!raw) return { type: 'netease' as const };
    if (raw.lrc || raw.yrc || raw.tlyric || raw.ytlrc || raw.romalrc || raw.yromalrc) {
        return { ...raw, type: 'netease' as const };
    }
    const data = asNeteaseRecord(raw.data);
    if (data && (data.lrc || data.yrc || data.tlyric || data.ytlrc || data.romalrc || data.yromalrc)) {
        return { ...data, type: 'netease' as const };
    }

    const lyricText = raw.lyric || data?.lyric || data?.lrc || data?.lyrics;
    if (typeof lyricText === 'string') {
        return {
            type: 'netease' as const,
            lrc: { lyric: lyricText },
        };
    }

    return { ...raw, type: 'netease' as const };
};

export const neteaseApi = {
    // --- Login ---
    // The cookie is read here, before the first wait: the caller drops it as soon as this is called.
    logout: async () => {
        const cookie = readNeteaseCookie();
        return fetchWithCreds(cookie ? `/logout?cookie=${encodeURIComponent(cookie)}` : `/logout`);
    },

    getQrKey: async () => {
        return fetchWithCreds(`/login/qr/key`, {}, 'sign-in');
    },

    createQr: async (key: string) => {
        return fetchWithCreds(`/login/qr/create?key=${key}&qrimg=true`, {}, 'sign-in');
    },

    checkQr: async (key: string) => {
        return fetchWithCreds(`/login/qr/check?key=${key}`, {}, 'sign-in');
    },

    getLoginStatus: async () => {
        const res = await fetchWithCreds(`/login/status`);
        const profile = asNeteaseRecord(asNeteaseRecord(res.data)?.profile);
        if (profile) {
            profile.avatarUrl = toHttps(profile.avatarUrl);
            profile.backgroundUrl = toHttps(profile.backgroundUrl);
        }
        return res;
    },

    getUserAccount: async () => {
        const res = await fetchWithCreds(`/user/account`);
        const profile = asNeteaseRecord(res.profile);
        if (profile) {
            profile.avatarUrl = toHttps(profile.avatarUrl);
            profile.backgroundUrl = toHttps(profile.backgroundUrl);
        }
        return res;
    },

    // Verifies a candidate cookie string against NetEase without mutating stored credentials.
    verifyCookieAccount: async (candidateCookie: string) => {
        const encoded = encodeURIComponent(candidateCookie);
        const base = await getApiBase();
        const ts = Date.now();
        const fetchVerifyJson = async (route: string): Promise<NeteaseAnswer> => {
            let res: Response;
            try {
                res = await fetch(`${base}${route}?timestamp=${ts}&cookie=${encoded}`, { mode: 'cors', credentials: 'include' });
            } catch (error) {
                throw Object.assign(
                    new Error(`NetEase API request ${route} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }),
                    { networkFailure: true },
                );
            }
            const text = await res.text();
            let parsed: unknown;
            try {
                parsed = JSON.parse(text);
            } catch {
                throw Object.assign(
                    new Error(`NetEase API ${route} returned HTTP ${res.status} without a JSON body`),
                    { httpStatus: res.status },
                );
            }
            const body = asNeteaseRecord(parsed) ?? {};
            if (!res.ok) {
                errorStatuses.set(body, res.status);
            }
            return body;
        };
        const statusJson = await fetchVerifyJson('/login/status');
        const accountJson = await fetchVerifyJson('/user/account');
        return { status: statusJson, account: accountJson };
    },

    // --- User Data ---
    likeSong: async (id: number, like = true) => {
        return fetchWithCreds(`/like?id=${id}&like=${like}&timestamp=${Date.now()}`);
    },

    /**
   * 听歌打卡 (NCBL 加密日志版)。写用户账号，只应在真实播放之后调用一次。
   *
   * `sourceid` 是可选的，这里刻意不发：应用里没有"这条队列来自哪个歌单"的记录，凑一个来源等于
   * 上报假数据。`source` 同样留给服务端默认值。
   */
    scrobbleV1: async (params: {
        id: number;
        time: number;
        name?: string;
        artist?: string;
        level?: string;
        bitrate?: number;
        total?: number;
    }) => {
        const query = new URLSearchParams({ id: String(params.id), time: String(params.time) });
        if (params.name) query.set('name', params.name);
        if (params.artist) query.set('artist', params.artist);
        if (params.level) query.set('level', params.level);
        if (params.bitrate) query.set('bitrate', String(params.bitrate));
        if (params.total) query.set('total', String(params.total));
        return fetchWithCreds(`/scrobble/v1?${query.toString()}`);
    },

    // The timestamp is there because the API server answers a repeated address from its cache for
    // two minutes: without it a like made in NetEase's own app would not be in the answer for that long.
    getLikedSongs: async (uid: number) => {
        return fetchWithCreds(`/likelist?uid=${uid}&timestamp=${Date.now()}`);
    },

    getUserPlaylists: async (uid: number, limit = 50, offset = 0) => {
        const res = await fetchWithCreds(`/user/playlist?uid=${uid}&limit=${limit}&offset=${offset}`);
        for (const p of asNeteaseRecords(res.playlist)) {
            p.coverImgUrl = toHttps(p.coverImgUrl);
            const creator = asNeteaseRecord(p.creator);
            if (creator) creator.avatarUrl = toHttps(creator.avatarUrl);
        }
        return res;
    },

    // --- Playlist Data ---
    getPlaylistTracks: async (id: number, limit = 50, offset = 0) => {
        const res = await fetchWithCreds(`/playlist/track/all?id=${id}&limit=${limit}&offset=${offset}`, {}, 'online');
        res.songs = mergeSongsWithPrivileges(res.songs, res.privileges);
        return res;
    },

    getPlaylistDetail: async (id: number) => {
        const res = await fetchWithCreds(`/playlist/detail?id=${id}`);
        const playlist = asNeteaseRecord(res.playlist);
        if (playlist) {
            playlist.coverImgUrl = toHttps(playlist.coverImgUrl);
            const creator = asNeteaseRecord(playlist.creator);
            if (creator) creator.avatarUrl = toHttps(creator.avatarUrl);
            if (playlist.tracks) {
                playlist.tracks = mergeSongsWithPrivileges(playlist.tracks, res.privileges);
            }
        }
        return res;
    },

    updatePlaylistTracks: async (op: 'add' | 'del', pid: number, tracks: number[] | number) => {
        const trackParam = Array.isArray(tracks) ? tracks.join(',') : String(tracks);
        return fetchWithCreds(`/playlist/tracks?op=${op}&pid=${pid}&tracks=${trackParam}&timestamp=${Date.now()}`);
    },

    getAlbum: async (id: number) => {
        const res = await fetchWithCreds(`/album?id=${id}`, {}, 'online');
        const album = asNeteaseRecord(res.album);
        if (album) {
            album.picUrl = toHttps(album.picUrl);
        }
        if (res.songs) {
            res.songs = mergeSongsWithPrivileges(res.songs, res.privileges);
        }
        return res;
    },

    getSongDetail: async (ids: number[] | number) => {
        return getSongDetail(ids);
    },

    getFavoriteAlbums: async (limit = 25, offset = 0) => {
        const res = await fetchWithCreds(`/album/sublist?limit=${limit}&offset=${offset}`);
        for (const a of asNeteaseRecords(res.data)) {
            a.picUrl = toHttps(a.picUrl);
            // Map artist info if needed, ensuring picUrl is https
        }
        return res;
    },

    // --- Artist Data ---
    getArtistDetail: async (id: number) => {
        const res = await fetchWithCreds(`/artist/detail?id=${id}`);
        const artist = asNeteaseRecord(asNeteaseRecord(res.data)?.artist);
        if (artist) {
            artist.cover = toHttps(artist.cover);
            artist.avatar = toHttps(artist.avatar);
        }
        return res;
    },

    getArtistAlbums: async (id: number, limit = 30, offset = 0) => {
        const res = await fetchWithCreds(`/artist/album?id=${id}&limit=${limit}&offset=${offset}`);
        for (const a of asNeteaseRecords(res.hotAlbums)) {
            a.picUrl = toHttps(a.picUrl);
        }
        return res;
    },

    getAllArtistAlbums: async (id: number): Promise<NeteaseAnswer[]> => {
        const limit = 50;
        const albums: NeteaseAnswer[] = [];
        const seenIds = new Set<string>();

        // Follow the API's `more` flag while guarding against malformed repeated pages.
        for (let page = 0; page < 200; page++) {
            const res = await neteaseApi.getArtistAlbums(id, limit, page * limit);
            const pageAlbums = asNeteaseRecords(res.hotAlbums);
            let added = 0;
            for (const album of pageAlbums) {
                const key = readNeteaseText(album.id) || `${page}:${added}`;
                if (seenIds.has(key)) continue;
                seenIds.add(key);
                albums.push(album);
                added++;
            }
            if (!res.more || pageAlbums.length === 0 || added === 0) break;
        }

        return albums;
    },

    getArtistTopSongs: async (id: number) => {
        const res = await fetchWithCreds(`/artist/top/song?id=${id}`);
        res.songs = mergeSongsWithPrivileges(res.songs, res.privileges);
        return res;
    },

    getArtistSongs: async (id: number, limit = 50, offset = 0, order = 'hot') => {
        const res = await fetchWithCreds(`/artist/songs?id=${id}&limit=${limit}&offset=${offset}&order=${order}`);
        res.songs = mergeSongsWithPrivileges(res.songs, res.privileges);
        return res;
    },

    // --- Song Data ---
    getSongUrl: async (id: number, level: string = 'exhigh') => {
    // Use exhigh (320k) by default to ensure VIP songs have a valid signed URL.
    // 'standard' often returns null or invalid links for VIP content even if logged in.
    // randomCNIP=true added to improve success rate for some restricted tracks
    // https=true ensures URLs are returned with HTTPS protocol to avoid mixed content issues
        return fetchWithCreds(`/song/url/v1?id=${id}&level=${level}&randomCNIP=true&https=true`, {}, 'online');
    },

    getLyric: async (id: number) => {
        return fetchWithCreds(`/lyric/new?id=${id}`);
    },

    getChorus: async (id: number) => {
        return fetchWithCreds(`/song/chorus?id=${id}`);
    },

    getCloudLyric: async (uid: number, sid: number) => {
        return fetchWithCreds(`/cloud/lyric/get?uid=${uid}&sid=${sid}`);
    },

    // The account's listening ranking (`/user/record`): type 1 is the last week (`weekData`), 0 all
    // time (`allData`), each row `{ playCount, score, song }`. It comes whole, without pages.
    getUserRecord: async (uid: number, type: 0 | 1) => {
        return fetchWithCreds(`/user/record?uid=${uid}&type=${type}`);
    },

    getUserCloud: async (limit = 200, offset = 0): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
        const res = await fetchWithCreds(`/user/cloud?limit=${limit}&offset=${offset}`);
        const normalizedSongs = asNeteaseRecords(res.data).map((item) => {
            const simpleSong = asNeteaseRecord(item.simpleSong);
            return normalizeSongResult({
                ...item,
                t: item.t ?? 1,
                simpleSong: simpleSong
                    ? { ...simpleSong, t: simpleSong.t ?? item.t ?? 1 }
                    : item.simpleSong,
            });
        });
        return {
            ...res,
            songs: normalizedSongs,
        };
    },

    getUserCloudDetail: async (ids: number[] | number): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
        const idParam = Array.isArray(ids) ? ids.join(',') : String(ids);
        const res = await fetchWithCreds(`/user/cloud/detail?id=${idParam}`);
        return {
            ...res,
            songs: asNeteaseRecords(res.data).map((item) => {
                const simpleSong = asNeteaseRecord(item.simpleSong);
                return normalizeSongResult({
                    ...item,
                    t: item.t ?? 1,
                    simpleSong: simpleSong
                        ? { ...simpleSong, t: simpleSong.t ?? item.t ?? 1 }
                        : item.simpleSong,
                });
            }),
        };
    },

    normalizeSongResult,
    getProcessedLyricPayload,
    getUnavailableSongReplacement,

    // --- Search ---
    // `type`: 1 songs (the default, left out of the URL), 10 albums, 1000 playlists.
    cloudSearch: async (keywords: string, limit = 30, offset = 0, type: 1 | 10 | 1000 = 1) => {
        const typeParam = type === 1 ? '' : `&type=${type}`;
        const res = await fetchWithCreds(`/cloudsearch?keywords=${encodeURIComponent(keywords)}&limit=${limit}&offset=${offset}${typeParam}`);
        const result = asNeteaseRecord(res.result);
        if (result && type === 1) {
            result.songs = mergeSongsWithPrivileges(result.songs, result.privileges ?? res.privileges);
        }
        return res;
    },

    // --- Radio ---
    // `/personal/fm/mode` only exists on newer NeteaseCloudMusicApi builds, and this app talks to
    // whatever instance the user configured. The default mode keeps using the long-standing
    // `/personal_fm`, and an instance that cannot serve a mode falls back to it instead of leaving
    // the radio empty.
    //
    // Do not add `limit`: the module accepts one and forwards it, but the upstream radio ignores it
    // and returns 3 tracks either way (measured). The queue controller's near-end refill is what
    // keeps the stream going, exactly as it does for the plain FM endpoint.
    getPersonalFm: async (options?: NeteasePersonalFmOptions) => {
        const fetchDefaultFm = () => fetchWithCreds(`/personal_fm?timestamp=${Date.now()}`);
        const mode = options?.mode;
        if (!mode || mode === 'DEFAULT') {
            return fetchDefaultFm();
        }

        const params = new URLSearchParams({ mode });
        if (mode === 'SCENE_RCMD' && options.submode) {
            params.set('submode', options.submode);
        }

        try {
            const res = await fetchWithCreds(`/personal/fm/mode?${params.toString()}&timestamp=${Date.now()}`);
            if (Array.isArray(res.data) && res.data.length > 0) {
                return res;
            }
            console.warn('[Netease] personal fm mode unsupported, falling back', { mode, code: res.code });
        } catch (error) {
            console.warn('[Netease] personal fm mode request failed, falling back', { mode, ...errorFields(error) });
        }
        return fetchDefaultFm();
    },

    getDailyRecommendedSongs: async (afresh = false): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
        const res = await fetchWithCreds(`/recommend/songs?afresh=${afresh}&timestamp=${Date.now()}`);
        const data = asNeteaseRecord(res.data);
        const recommendData = asNeteaseRecord(res.recommendData);
        const rawSongs = data?.dailySongs || data?.songs || recommendData?.dailySongs || res.songs || [];
        return {
            ...res,
            songs: mergeSongsWithPrivileges(rawSongs, data?.privileges || res.privileges),
        };
    },

    dislikeDailyRecommendedSong: async (songId: number): Promise<NeteaseAnswer> => {
        const res = await fetchWithCreds(`/recommend/songs/dislike?id=${songId}&timestamp=${Date.now()}`);
        return {
            ...res,
            song: res.data ? normalizeSongResult(res.data) : null,
        };
    },

    getDailyRecommendationHistoryDates: async (): Promise<NeteaseAnswer> => {
        const res = await fetchWithCreds(`/history/recommend/songs?timestamp=${Date.now()}`);
        const data = asNeteaseRecord(res.data);
        const rawDates = data?.dates || res.dates || res.data || [];
        return {
            ...res,
            dates: Array.isArray(rawDates)
                ? rawDates
                    .map((item: unknown) => typeof item === 'string' ? item : asNeteaseRecord(item)?.date)
                    .filter((date: unknown): date is string => typeof date === 'string' && date.length > 0)
                : [],
        };
    },

    getDailyRecommendationHistoryDetail: async (date: string): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
        const res = await fetchWithCreds(`/history/recommend/songs/detail?date=${encodeURIComponent(date)}&timestamp=${Date.now()}`);
        const data = asNeteaseRecord(res.data);
        const recommendData = asNeteaseRecord(res.recommendData);
        const rawSongs = data?.dailySongs || data?.songs || recommendData?.dailySongs || res.songs || [];
        return {
            ...res,
            songs: mergeSongsWithPrivileges(rawSongs, data?.privileges || res.privileges),
        };
    },

    // Style recommendations (#938): another 30 daily songs, for the styles the account picked. The styles
    // come in groups (genre, mood, scene, language, theme) and a pick is some tags of one group; it is kept
    // on the account (a guest has one too), and the songs answer names the pick in `data.tags`.
    // (Measured 2026-11-01 as a guest: all three answer code 200, songs in the old format with their
    // privilege inside; a pick naming a tag of another group is answered saveSuccess as well.)
    getDailyStyleConfigs: async () => fetchWithCreds(`/recommend/category/configs?timestamp=${Date.now()}`),

    getDailyStyleSongs: async (): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
        const res = await fetchWithCreds(`/recommend/category/songs?timestamp=${Date.now()}`);
        const data = asNeteaseRecord(res.data);
        return {
            ...res,
            songs: mergeSongsWithPrivileges(data?.dailySongs || [], data?.privileges),
        };
    },

    setDailyStyle: async (categoryId: number, tagIds: number[]) => (
        fetchWithCreds(`/recommend/category/set?category=${categoryId}&tags=${tagIds.join(',')}&timestamp=${Date.now()}`)
    ),

    getPersonalizedPlaylists: async (limit = 35) => {
        return fetchWithCreds(`/personalized?limit=${limit}`);
    },

    // --- Explore ---
    // Whether requests carry an account's session rather than the guest one. The recommendation
    // endpoints answer a guest as well, with lists that are the same for everyone (measured
    // 2026-10-08: `/recommend/songs` 3 songs, `/recommend/resource` 6 playlists, both code 200).
    hasAccountSession: () => Boolean(readNeteaseCookie()),

    // The home page of NetEase's mobile client: blocks of playlists, songs and albums (a guest gets
    // three). The first page is asked with `refresh`, NetEase's own flag for another pick; the
    // timestamp is there because the API server answers a repeated address from its cache for two
    // minutes. `cursor` is the one a previous answer gave, for the blocks after its own.
    // (Measured 2026-10-09 as a guest, six answers in 12 seconds: no effect of `refresh` was seen.
    // As true, the string or the boolean, and as false alike, one block had other songs in every
    // answer, one the same entries in every answer, and one changed once, between two asks with true.)
    getHomeBlocks: async (cursor?: string) => {
        const params = new URLSearchParams({ refresh: String(!cursor), timestamp: String(Date.now()) });
        if (cursor) params.set('cursor', cursor);
        const res = await fetchWithCreds(`/homepage/block/page?${params.toString()}`);
        const data = asNeteaseRecord(res.data);
        for (const block of asNeteaseRecords(data?.blocks)) {
            for (const creative of asNeteaseRecords(block.creatives)) {
                for (const resource of asNeteaseRecords(creative.resources)) {
                    const image = asNeteaseRecord(asNeteaseRecord(resource.uiElement)?.image);
                    if (image) {
                        image.imageUrl = toHttps(image.imageUrl);
                    }
                }
            }
        }
        return res;
    },

    getDailyRecommendedPlaylists: async () => {
        const res = await fetchWithCreds(`/recommend/resource?timestamp=${Date.now()}`);
        for (const p of asNeteaseRecords(res.recommend)) {
            p.picUrl = toHttps(p.picUrl);
            const creator = asNeteaseRecord(p.creator);
            if (creator) creator.avatarUrl = toHttps(creator.avatarUrl);
        }
        return res;
    },

    getToplists: async () => {
        const res = await fetchWithCreds(`/toplist`);
        for (const p of asNeteaseRecords(res.list)) {
            p.coverImgUrl = toHttps(p.coverImgUrl);
        }
        return res;
    },

    // 新歌速递: 100 songs in one answer, each in the old song format with its privilege inside it.
    getNewSongs: async (areaId = 0): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
        const res = await fetchWithCreds(`/top/song?type=${areaId}`);
        return {
            ...res,
            songs: (Array.isArray(res.data) ? res.data : []).map((song) => normalizeSongResult(song)),
        };
    },

    getNewAlbums: async (limit = 30, offset = 0) => {
        const res = await fetchWithCreds(`/album/new?limit=${limit}&offset=${offset}`);
        for (const a of asNeteaseRecords(res.albums)) {
            a.picUrl = toHttps(a.picUrl);
        }
        return res;
    },

    getHotPlaylists: async (limit = 30, offset = 0) => {
        const res = await fetchWithCreds(`/top/playlist?order=hot&limit=${limit}&offset=${offset}`);
        for (const p of asNeteaseRecords(res.playlists)) {
            p.coverImgUrl = toHttps(p.coverImgUrl);
            const creator = asNeteaseRecord(p.creator);
            if (creator) creator.avatarUrl = toHttps(creator.avatarUrl);
        }
        return res;
    },

    // No `limit` and no `offset`: the answer is the same 5 songs whatever is asked for (measured as
    // a guest, 2026-10-08 with limit=50 and 2026-10-09 with offset=5).
    getSimilarSongs: async (id: number): Promise<NeteaseAnswer & { songs: NeteaseSong[] }> => {
        const res = await fetchWithCreds(`/simi/song?id=${id}`);
        return {
            ...res,
            songs: (Array.isArray(res.songs) ? res.songs : []).map((song) => normalizeSongResult(song)),
        };
    },

    fmTrash: async (songId: number) => {
        return fetchWithCreds(`/fm_trash?id=${songId}&timestamp=${Date.now()}`);
    },

    subscribePlaylist: async (id: number, subscribe = true) => {
        const t = subscribe ? 1 : 2;
        return fetchWithCreds(`/playlist/subscribe?t=${t}&id=${id}&timestamp=${Date.now()}`);
    },

    subscribeAlbum: async (id: number, subscribe = true) => {
        const t = subscribe ? 1 : 2;
        return fetchWithCreds(`/album/sub?t=${t}&id=${id}&timestamp=${Date.now()}`);
    },

    getPlaylistDetailDynamic: async (id: number) => {
        return fetchWithCreds(`/playlist/detail/dynamic?id=${id}`);
    },

    getAlbumDetailDynamic: async (id: number) => {
        return fetchWithCreds(`/album/detail/dynamic?id=${id}`);
    },
};
