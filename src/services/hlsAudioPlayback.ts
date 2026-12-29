import Hls, { type ErrorData, type HlsConfig } from 'hls.js';
import { isAndroidRuntime, isCapacitorNativeAndroid } from '../platform/runtime';

// Clean hls.js audio playback adapter with strict per-deck lifecycle cleanup and Android native proxy fallback.

export const HLS_DECK_SRC_ATTR = 'data-folia-hls-src';
export const PROXY_DECK_SRC_ATTR = 'data-folia-proxy-src';
export const ANDROID_SOURCE_MEDIA_PROXY_PATH = '/__folia_source_media';

const HLS_PROXY_HOST_SUFFIXES = ['.sndcdn.com', '.soundcloud.com', '.soundcloud.cloud', '.bcbits.com', '.bandcamp.com'];
const HLS_PROXY_EXACT_HOSTS = new Set(['soundcloud.com', 'bandcamp.com']);

export interface HlsFatalErrorDetail {
    type: string;
    details: string;
    fatal: boolean;
    resumeTimeSec?: number;
    httpStatus?: number;
}

export interface HlsPlaybackCallbacks {
    onManifestParsed?: () => void;
    onFatalError?: (detail: HlsFatalErrorDetail) => void;
}

export interface HlsAdapterInstance {
    attachMedia(media: HTMLMediaElement): void;
    detachMedia(): void;
    loadSource(url: string): void;
    stopLoad(): void;
    recoverMediaError(): void;
    destroy(): void;
    on(event: string, listener: (...args: any[]) => void): void;
    off?(event: string, listener: (...args: any[]) => void): void;
}

export interface HlsAdapterConstructor {
    isSupported(): boolean;
    Events: {
        MEDIA_ATTACHED: string;
        MANIFEST_PARSED: string;
        ERROR: string;
    };
    ErrorTypes: {
        NETWORK_ERROR: string;
        MEDIA_ERROR: string;
    };
    new (config?: Partial<HlsConfig>): HlsAdapterInstance;
}

export interface SyncHlsDeckOptions {
    HlsClass?: HlsAdapterConstructor;
    preferProxy?: boolean;
    allowProxyFallback?: boolean;
    forceReload?: boolean;
}

export interface SyncHlsDeckResult {
    active: boolean;
    mode: 'native' | 'hls-mse' | 'hls-native';
    proxied: boolean;
}

interface ActiveHlsBinding {
    sourceUrl: string;
    cleanUrl: string;
    mode: 'hls-mse' | 'hls-native';
    proxied: boolean;
    mediaRecoveryAttempted: boolean;
    proxyFallbackAttempted: boolean;
    hls: HlsAdapterInstance | null;
    callbacks: HlsPlaybackCallbacks;
    disposed: boolean;
}

const activeBindings = new WeakMap<HTMLAudioElement, ActiveHlsBinding>();

/** Returns true when `url` should be routed through the HLS audio pipeline (`.m3u8` or explicit `#folia_hls=1`). */
export const isHlsAudioUrl = (url: string | null | undefined): boolean => {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (!trimmed) return false;
    if (/^(blob|data|file):/i.test(trimmed)) return false;

    if (/(?:^|[#&?])folia_hls=1(?:$|&)/i.test(trimmed)) {
        return true;
    }

    try {
        const parsed = new URL(trimmed, 'https://localhost');
        if (/\.m3u8$/i.test(parsed.pathname)) return true;
        if (parsed.searchParams.get('format')?.toLowerCase() === 'hls') return true;
        if (parsed.hash.includes('folia_hls=1')) return true;
        return false;
    } catch {
        return /\.m3u8(?:$|[?#])/i.test(trimmed);
    }
};

/** Removes internal `#folia_hls=1` fragment markers without altering signed query strings. */
export const stripHlsMarkerFragment = (url: string): string => {
    const hashIdx = url.indexOf('#');
    if (hashIdx < 0) return url;
    const hash = url.slice(hashIdx + 1);
    if (hash === 'folia_hls=1') {
        return url.slice(0, hashIdx);
    }
    return url;
};

/** Returns true when `url` is an HTTPS streaming CDN URL allowed through Android's same-origin media proxy. */
export const shouldProxyAndroidMediaUrl = (rawUrl: string): boolean => {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.toLowerCase();
        return HLS_PROXY_EXACT_HOSTS.has(host) || HLS_PROXY_HOST_SUFFIXES.some(suffix => host.endsWith(suffix));
    } catch {
        return false;
    }
};

/** Alias preserved for HLS callers checking whether a manifest/segment URL can route through Android's media proxy. */
export const shouldProxyHlsMediaUrl = shouldProxyAndroidMediaUrl;

/** Rewrites an HTTPS streaming manifest, segment, or progressive audio URL onto Android's same-origin CORS-safe media proxy. */
export const buildAndroidSourceMediaProxyUrl = (rawUrl: string): string => (
    `${ANDROID_SOURCE_MEDIA_PROXY_PATH}?url=${encodeURIComponent(rawUrl)}`
);

/**
 * Rewrites progressive (non-HLS) whitelisted streaming audio URLs (such as Bandcamp t4.bcbits.com MP3
 * and SoundCloud progressive MP3) through Android's same-origin streaming media proxy on native APK
 * so `<audio crossOrigin="anonymous">` never fails CORS / Range / redirect checks.
 */
export const resolveAndroidProgressiveAudioSrc = (
    rawUrl: string,
    nativeAndroid: boolean = isCapacitorNativeAndroid(),
): string => {
    if (!nativeAndroid || !rawUrl) return rawUrl;
    if (rawUrl.startsWith(ANDROID_SOURCE_MEDIA_PROXY_PATH) || isHlsAudioUrl(rawUrl)) return rawUrl;
    return shouldProxyAndroidMediaUrl(rawUrl) ? buildAndroidSourceMediaProxyUrl(rawUrl) : rawUrl;
};

/** Returns the logical source URL bound to a deck element (HLS/proxied logical URL if active, else native src). */
export const getEffectiveDeckSource = (
    element: { getAttribute?: (name: string) => string | null; currentSrc?: string | null } | null | undefined,
): string | null => {
    if (!element) return null;
    if (typeof element.getAttribute === 'function') {
        const hlsSrc = element.getAttribute(HLS_DECK_SRC_ATTR);
        if (hlsSrc && hlsSrc.trim().length > 0) return hlsSrc;
        const proxySrc = element.getAttribute(PROXY_DECK_SRC_ATTR);
        if (proxySrc && proxySrc.trim().length > 0) return proxySrc;
        const attrSrc = element.getAttribute('src');
        if (attrSrc && attrSrc.trim().length > 0) return attrSrc;
    }
    return typeof element.currentSrc === 'string' && element.currentSrc.trim().length > 0 ? element.currentSrc : null;
};

/** Compares an `<audio>` deck against the expected logical `audioSrc`, supporting MSE `blob:` HLS and Android proxy bindings. */
export const deckMatchesAudioSrc = (
    element: { getAttribute?: (name: string) => string | null; currentSrc?: string | null } | null | undefined,
    expectedSrc: string | null | undefined,
): boolean => {
    if (!element || !expectedSrc) return false;
    if (typeof element.getAttribute === 'function') {
        const hlsSrc = element.getAttribute(HLS_DECK_SRC_ATTR);
        if (hlsSrc) return hlsSrc === expectedSrc;
        const proxySrc = element.getAttribute(PROXY_DECK_SRC_ATTR);
        if (proxySrc) return proxySrc === expectedSrc;
        const attrSrc = element.getAttribute('src');
        if (attrSrc === expectedSrc) return true;
        if (attrSrc && shouldProxyAndroidMediaUrl(expectedSrc) && attrSrc === buildAndroidSourceMediaProxyUrl(expectedSrc)) {
            return true;
        }
    }
    return element.currentSrc === expectedSrc;
};

/** Returns true if `element` currently has an active HLS controller binding. */
export const hasActiveHlsBinding = (element: HTMLAudioElement | null | undefined): boolean => (
    Boolean(element && activeBindings.has(element))
);

/** Immediately destroys any attached `hls.js` instance on `element` and clears stale MediaSource state. */
export const destroyHlsDeckElement = (element: HTMLAudioElement | null | undefined): void => {
    if (!element) return;
    const existing = activeBindings.get(element);
    if (!existing) {
        if (typeof element.removeAttribute === 'function' && element.getAttribute?.(HLS_DECK_SRC_ATTR)) {
            element.removeAttribute(HLS_DECK_SRC_ATTR);
        }
        return;
    }

    existing.disposed = true;
    activeBindings.delete(element);

    const hls = existing.hls;
    existing.hls = null;
    if (hls) {
        try {
            hls.stopLoad();
        } catch {
            // Best-effort abort of in-flight segment fetches.
        }
        try {
            hls.detachMedia();
        } catch {
            // Best-effort MediaSource detachment.
        }
        try {
            hls.destroy();
        } catch (error) {
            console.warn('[HLS] Failed while destroying hls.js instance', error);
        }
    }

    if (typeof element.removeAttribute === 'function') {
        element.removeAttribute(HLS_DECK_SRC_ATTR);
    }

    // Clear MediaSource blob URL or native HLS URL left behind before switching to another track or stopping.
    const currentAttr = element.getAttribute?.('src');
    if (existing.mode === 'hls-native' || (currentAttr && currentAttr.startsWith('blob:'))) {
        try {
            element.pause();
        } catch {
            // Ignore pause errors on detached elements.
        }
        element.removeAttribute?.('src');
    }
};

const attachMseHlsInstance = (
    element: HTMLAudioElement,
    binding: ActiveHlsBinding,
    HlsClass: HlsAdapterConstructor,
    useProxy: boolean,
    allowProxyFallback: boolean,
): void => {
    binding.proxied = useProxy;
    const hls = new HlsClass({
        // Keep demuxing on the main thread on Android WebView to avoid blob-worker CSP/sandbox issues;
        // audio-only TS/MP3/AAC segments use negligible CPU.
        enableWorker: !isAndroidRuntime(),
        lowLatencyMode: false,
        backBufferLength: 60,
        maxBufferLength: 30,
        xhrSetup: (xhr: XMLHttpRequest, requestUrl: string) => {
            if (useProxy && shouldProxyHlsMediaUrl(requestUrl)) {
                xhr.open('GET', buildAndroidSourceMediaProxyUrl(requestUrl), true);
            }
        },
    });
    binding.hls = hls;

    hls.on(HlsClass.Events.MEDIA_ATTACHED, () => {
        if (binding.disposed || activeBindings.get(element) !== binding) return;
        hls.loadSource(binding.cleanUrl);
    });

    hls.on(HlsClass.Events.MANIFEST_PARSED, () => {
        if (binding.disposed || activeBindings.get(element) !== binding) return;
        binding.callbacks.onManifestParsed?.();
    });

    hls.on(HlsClass.Events.ERROR, (_event: string, data: ErrorData) => {
        if (binding.disposed || activeBindings.get(element) !== binding) return;
        if (!data?.fatal) return;

        // If a direct fetch hit CORS/network error on a proxy-eligible streaming CDN, transparently retry once via native proxy.
        if (
            data.type === HlsClass.ErrorTypes.NETWORK_ERROR
            && !useProxy
            && allowProxyFallback
            && !binding.proxyFallbackAttempted
            && shouldProxyHlsMediaUrl(binding.cleanUrl)
        ) {
            binding.proxyFallbackAttempted = true;
            console.warn('[HLS] Direct network load failed, retrying stream through native media proxy', {
                details: data.details,
            });
            try {
                hls.stopLoad();
                hls.detachMedia();
                hls.destroy();
            } catch {
                // Ignore teardown error before proxy fallback retry.
            }
            binding.hls = null;
            if (!binding.disposed && activeBindings.get(element) === binding) {
                attachMseHlsInstance(element, binding, HlsClass, true, false);
            }
            return;
        }

        if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR && !binding.mediaRecoveryAttempted) {
            binding.mediaRecoveryAttempted = true;
            console.warn('[HLS] Fatal media error, attempting single hls.js recovery', { details: data.details });
            try {
                hls.recoverMediaError();
                return;
            } catch {
                // Fall through to fatal teardown below.
            }
        }

        const rawCurrentTime = element.currentTime;
        const resumeTimeSec = typeof rawCurrentTime === 'number' && Number.isFinite(rawCurrentTime) && rawCurrentTime > 0
            ? rawCurrentTime
            : undefined;
        const rawHttpStatus = data.response?.code;
        const httpStatus = typeof rawHttpStatus === 'number' && Number.isInteger(rawHttpStatus) && rawHttpStatus > 0
            ? rawHttpStatus
            : undefined;

        console.warn('[HLS] Fatal HLS playback error, tearing down instance', {
            type: data.type,
            details: data.details,
            httpStatus,
            resumeTimeSec,
        });
        const onFatal = binding.callbacks.onFatalError;
        destroyHlsDeckElement(element);
        onFatal?.({
            type: String(data.type ?? 'unknown'),
            details: String(data.details ?? 'unknown'),
            fatal: true,
            ...(resumeTimeSec !== undefined ? { resumeTimeSec } : {}),
            ...(httpStatus !== undefined ? { httpStatus } : {}),
        });
    });

    hls.attachMedia(element);
};

/**
 * Synchronizes an `<audio>` deck element with `url`:
 * - Non-HLS or null URLs immediately destroy any prior HLS instance and leave `<audio>` on its native zero-overhead path.
 * - HLS URLs attach `hls.js` (MSE) or native WebKit HLS cleanly with strict single-instance lifecycle management.
 */
export const syncHlsDeckElement = (
    element: HTMLAudioElement | null | undefined,
    url: string | null | undefined,
    callbacks: HlsPlaybackCallbacks = {},
    options: SyncHlsDeckOptions = {},
): SyncHlsDeckResult => {
    if (!element) {
        return { active: false, mode: 'native', proxied: false };
    }

    if (!url || !isHlsAudioUrl(url)) {
        destroyHlsDeckElement(element);
        return { active: false, mode: 'native', proxied: false };
    }

    const existing = activeBindings.get(element);
    if (!options.forceReload && existing && !existing.disposed && existing.sourceUrl === url) {
        existing.callbacks = callbacks;
        return { active: true, mode: existing.mode, proxied: existing.proxied };
    }

    destroyHlsDeckElement(element);

    const HlsClass = options.HlsClass ?? (Hls as unknown as HlsAdapterConstructor);
    const cleanUrl = stripHlsMarkerFragment(url);
    const preferProxy = options.preferProxy ?? isCapacitorNativeAndroid();
    const allowProxyFallback = options.allowProxyFallback ?? isAndroidRuntime();

    element.setAttribute?.(HLS_DECK_SRC_ATTR, url);

    if (HlsClass.isSupported()) {
        const binding: ActiveHlsBinding = {
            sourceUrl: url,
            cleanUrl,
            mode: 'hls-mse',
            proxied: preferProxy && shouldProxyHlsMediaUrl(cleanUrl),
            mediaRecoveryAttempted: false,
            proxyFallbackAttempted: false,
            hls: null,
            callbacks,
            disposed: false,
        };
        activeBindings.set(element, binding);
        attachMseHlsInstance(
            element,
            binding,
            HlsClass,
            preferProxy && shouldProxyHlsMediaUrl(cleanUrl),
            allowProxyFallback,
        );
        return { active: true, mode: 'hls-mse', proxied: binding.proxied };
    }

    if (typeof element.canPlayType === 'function' && element.canPlayType('application/vnd.apple.mpegurl')) {
        const useProxy = preferProxy && shouldProxyHlsMediaUrl(cleanUrl);
        const binding: ActiveHlsBinding = {
            sourceUrl: url,
            cleanUrl,
            mode: 'hls-native',
            proxied: useProxy,
            mediaRecoveryAttempted: false,
            proxyFallbackAttempted: false,
            hls: null,
            callbacks,
            disposed: false,
        };
        activeBindings.set(element, binding);
        element.src = useProxy ? buildAndroidSourceMediaProxyUrl(cleanUrl) : cleanUrl;
        return { active: true, mode: 'hls-native', proxied: useProxy };
    }

    element.removeAttribute?.(HLS_DECK_SRC_ATTR);
    callbacks.onFatalError?.({
        type: 'unsupported',
        details: 'hls-mse-unsupported',
        fatal: true,
    });
    return { active: false, mode: 'native', proxied: false };
};
