import type { SongResult, UnifiedSong } from '../../types';
import type { NavidromeSong } from '../../types/navidrome';
import { omni } from '../../services/onlineMusic/omni';
import { getNavidromeConfig, navidromeApi } from '../../services/navidromeService';
import { getFromCache, getLocalSongResult } from '../../services/db';
import { getLocalLibraryCatalogSnapshot } from '../../services/localLibraryEntityRepository';
import { buildLocalQueue } from '../../services/playbackAdapters';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl, getSongDurationMs } from '../../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import {
    ANDROID_LOCAL_MEDIA_PROXY_PATH,
    type AndroidMediaQueueItemPayload,
    type AndroidMediaRepeatMode,
    type AndroidMediaShuffleMode,
} from '../../platform/runtime';
import { warnAndroidBridge } from './bridgeLogging';

// Pure media ID resolution, MediaSession queue payload building, local cover inline encoding, and notification dismissal state machine.

export const ANDROID_CLOSING_FALLBACK_TIMEOUT_MS = 2000;
const MAX_ANDROID_MEDIA_QUEUE_ITEMS = 20;
export const ANDROID_QUEUE_INLINE_COVER_RADIUS = 3;
export const ANDROID_QUEUE_INLINE_COVER_MAX_ITEMS = 6;
export const ANDROID_QUEUE_INLINE_COVER_CONCURRENCY = 2;
export const ANDROID_INLINE_COVER_CACHE_MAX_ENTRIES = 24;
export const ANDROID_INLINE_COVER_FETCH_TIMEOUT_MS = 8000;
export const MAX_INLINE_COVER_DATA_URL_LENGTH = 192 * 1024;
const MAX_INLINE_COVER_RAW_BYTES = 144 * 1024;
const INLINE_COVER_TARGET_PX = 256;
const INLINE_COVER_JPEG_QUALITY = 0.82;
export const SUPPORTED_INLINE_COVER_PREFIX = /^data:image\/(?:jpeg|jpg|png|webp);base64,/i;
const SUBSONIC_SENSITIVE_QUERY_PARAMS = new Set(['u', 't', 's', 'p']);
const SUBSONIC_CACHE_IGNORED_QUERY_PARAMS = new Set(['u', 't', 's', 'p', 'size']);

export const normalizeAndroidRepeatMode = (value: unknown): AndroidMediaRepeatMode => {
    if (value === 'one') return 'one';
    if (value === 'all') return 'all';
    return 'off';
};

export const normalizeAndroidShuffleMode = (value: unknown): AndroidMediaShuffleMode => (
    value === 'all' ? 'all' : 'none'
);

const NATIVE_LOCAL_COVER_PATH_PREFIX = '/__folia_cover/';
const NATIVE_LOCAL_COVER_ASSET_ID_REGEX = /^sha256:[0-9a-f]{64}$/;

/**
 * Validates and normalizes a content-addressed `/__folia_cover/sha256:<64-hex>` path
 * (accepting optional `%3A` encoding and query parameters such as `?size=512`) into a
 * query-free canonical relative path readable directly by native `AndroidLocalCoverStore`.
 */
export const normalizeAndroidNativeLocalCoverUrl = (rawUrl: string): string | null => {
    const trimmed = rawUrl.trim();
    if (!trimmed.startsWith(NATIVE_LOCAL_COVER_PATH_PREFIX)) return null;
    const queryIndex = trimmed.indexOf('?');
    const hashIndex = trimmed.indexOf('#');
    let pathEnd = trimmed.length;
    if (queryIndex >= 0 && queryIndex < pathEnd) pathEnd = queryIndex;
    if (hashIndex >= 0 && hashIndex < pathEnd) pathEnd = hashIndex;
    const rawSegment = trimmed.slice(NATIVE_LOCAL_COVER_PATH_PREFIX.length, pathEnd);
    if (!rawSegment || rawSegment.includes('/') || rawSegment.includes('\\') || rawSegment.includes('..')) {
        return null;
    }
    let decodedSegment = rawSegment;
    if (rawSegment.includes('%')) {
        try {
            decodedSegment = decodeURIComponent(rawSegment);
        } catch {
            return null;
        }
    }
    if (decodedSegment.includes('/') || decodedSegment.includes('\\') || decodedSegment.includes('..')) {
        return null;
    }
    if (!NATIVE_LOCAL_COVER_ASSET_ID_REGEX.test(decodedSegment)) {
        return null;
    }
    return `${NATIVE_LOCAL_COVER_PATH_PREFIX}${decodedSegment}`;
};

export const isNativeReadableAndroidLocalCoverUrl = (rawUrl: string): boolean => (
    normalizeAndroidNativeLocalCoverUrl(rawUrl) !== null
);

export const isLocalAndroidCoverUrl = (rawUrl: string): boolean => (
    rawUrl.startsWith('/__folia_local_media')
    || rawUrl.startsWith('blob:')
    || (rawUrl.startsWith(NATIVE_LOCAL_COVER_PATH_PREFIX) && !isNativeReadableAndroidLocalCoverUrl(rawUrl))
);

export const isValidInlineAndroidCoverDataUrl = (value: string): boolean => (
    SUPPORTED_INLINE_COVER_PREFIX.test(value) && value.length <= MAX_INLINE_COVER_DATA_URL_LENGTH
);

export const isNavidromeSong = (song: SongResult | null | undefined): boolean => {
    if (!song) return false;
    const unified = song as Partial<UnifiedSong>;
    if (unified.sourceRef?.kind === 'navidrome') return true;
    const navidrome = song as Partial<NavidromeSong>;
    if (navidrome.isNavidrome === true) return true;
    return Boolean(navidrome.navidromeData?.id.trim());
};

const parseHttpOrHttpsUrl = (rawUrl: string): URL | null => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    if (!/^https?:\/\//i.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
    } catch {
        return null;
    }
};

export const isConfiguredNavidromeCoverUrl = (
    rawUrl: string,
    configuredServerUrl?: string | null,
): boolean => {
    const parsedCover = parseHttpOrHttpsUrl(rawUrl);
    if (!parsedCover) return false;
    const serverUrl = configuredServerUrl !== undefined
        ? configuredServerUrl
        : getNavidromeConfig()?.serverUrl;
    if (!serverUrl?.trim()) return false;
    const parsedServer = parseHttpOrHttpsUrl(serverUrl);
    if (!parsedServer || parsedCover.origin !== parsedServer.origin) return false;
    const basePath = parsedServer.pathname.replace(/\/+$/, '');
    if (!basePath) return true;
    return parsedCover.pathname === basePath || parsedCover.pathname.startsWith(`${basePath}/`);
};

export const isSubsonicCoverArtUrl = (rawUrl: string): boolean => {
    const parsed = parseHttpOrHttpsUrl(rawUrl);
    if (!parsed) return false;
    const lowerPath = parsed.pathname.toLowerCase();
    if (lowerPath.includes('/rest/getcoverart')) return true;
    return lowerPath.includes('getcoverart')
        && parsed.searchParams.has('u')
        && parsed.searchParams.has('t')
        && parsed.searchParams.has('s');
};

/**
 * Determines whether a cover URL must be fetched and transcoded into a bounded inline JPEG Data URL
 * on the WebView side instead of being dropped (`http://`) or passed directly to native `MediaArtworkLoader`.
 */
export const shouldInlineAndroidCoverUrl = (
    rawCover: string,
    song?: SongResult | null,
    configuredServerUrl?: string | null,
): boolean => {
    const trimmed = rawCover.trim();
    if (!trimmed || SUPPORTED_INLINE_COVER_PREFIX.test(trimmed)) return false;
    if (isNativeReadableAndroidLocalCoverUrl(trimmed)) return false;
    if (isLocalAndroidCoverUrl(trimmed)) return true;
    const parsed = parseHttpOrHttpsUrl(trimmed);
    if (!parsed) return false;
    if (isNavidromeSong(song)) return true;
    if (isConfiguredNavidromeCoverUrl(trimmed, configuredServerUrl)) return true;
    return isSubsonicCoverArtUrl(trimmed);
};

/**
 * Builds a credential-free canonical cache key for inline cover deduplication so tracks sharing
 * the same Navidrome album artwork or rotated Subsonic salts reuse a single transcoded entry.
 */
export const getAndroidInlineCoverCacheKey = (rawCover: string): string => {
    const trimmed = rawCover.trim();
    if (!trimmed) return '';
    const parsed = parseHttpOrHttpsUrl(trimmed);
    if (!parsed) return trimmed;
    const keptEntries: Array<[string, string]> = [];
    parsed.searchParams.forEach((value, key) => {
        if (!SUBSONIC_CACHE_IGNORED_QUERY_PARAMS.has(key.toLowerCase())) {
            keptEntries.push([key, value]);
        }
    });
    keptEntries.sort(([aKey, aVal], [bKey, bVal]) => (
        aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)
    ));
    const canonicalParams = new URLSearchParams();
    for (const [key, value] of keptEntries) {
        canonicalParams.append(key, value);
    }
    const query = canonicalParams.toString();
    return `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ''}`;
};

/** Strips Subsonic auth query parameters before writing cover URLs into diagnostic warnings. */
export const sanitizeAndroidCoverUrlForLog = (rawCover: string): string => {
    const trimmed = rawCover.trim();
    const parsed = parseHttpOrHttpsUrl(trimmed);
    if (!parsed) return trimmed;
    let mutated = false;
    for (const key of [...parsed.searchParams.keys()]) {
        if (SUBSONIC_SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
            parsed.searchParams.delete(key);
            mutated = true;
        }
    }
    return mutated ? parsed.toString() : trimmed;
};

/** Compact cover fingerprint for structural equality checks without retaining duplicate Base64 strings. */
export const fingerprintAndroidCoverValue = (coverUrl: string): string => {
    if (!coverUrl || !SUPPORTED_INLINE_COVER_PREFIX.test(coverUrl)) {
        return coverUrl;
    }
    let hash = 2166136261;
    for (let index = 0; index < coverUrl.length; index += 1) {
        hash ^= coverUrl.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return `inline:${coverUrl.length}:${(hash >>> 0).toString(16)}`;
};

export interface BoundedInlineCoverCache {
    get: (key: string) => string | undefined;
    has: (key: string) => boolean;
    set: (key: string, value: string) => void;
    clear: () => void;
    size: () => number;
    toReadonlyMap: () => ReadonlyMap<string, string>;
}

/** Bounded LRU cache storing resolved inline cover Data URLs (or empty negative markers) by canonical key. */
export const createBoundedInlineCoverCache = (
    maxEntries: number = ANDROID_INLINE_COVER_CACHE_MAX_ENTRIES,
): BoundedInlineCoverCache => {
    const limit = Math.max(1, Math.floor(maxEntries));
    const entries = new Map<string, string>();

    return {
        get: key => {
            const value = entries.get(key);
            if (value === undefined) return undefined;
            entries.delete(key);
            entries.set(key, value);
            return value;
        },
        has: key => entries.has(key),
        set: (key, value) => {
            if (!key) return;
            if (entries.has(key)) {
                entries.delete(key);
            } else if (entries.size >= limit) {
                const oldestKey = entries.keys().next().value;
                if (oldestKey !== undefined) {
                    entries.delete(oldestKey);
                }
            }
            entries.set(key, value);
        },
        clear: () => {
            entries.clear();
        },
        size: () => entries.size,
        toReadonlyMap: () => entries,
    };
};

export interface AndroidAdjacentInlineCoverTarget {
    cacheKey: string;
    rawCover: string;
    mediaId: string;
}

export interface SelectAdjacentInlineCoverTargetsOptions {
    radius?: number;
    maxItems?: number;
    navidromeServerUrl?: string | null;
    excludeCacheKey?: string;
}

/**
 * Selects unique adjacent queue tracks around `currentSong` whose artwork requires WebView-side
 * inline transcoding, ordered outward (`+1, -1, +2, -2, ...`) within a bounded radius and item cap.
 */
export const selectAdjacentInlineCoverTargets = (
    playQueue: SongResult[],
    currentSong: SongResult | null,
    options?: SelectAdjacentInlineCoverTargetsOptions,
): AndroidAdjacentInlineCoverTarget[] => {
    if (!Array.isArray(playQueue) || playQueue.length === 0) return [];
    const radius = Math.max(0, Math.floor(options?.radius ?? ANDROID_QUEUE_INLINE_COVER_RADIUS));
    const maxItems = Math.max(0, Math.floor(options?.maxItems ?? ANDROID_QUEUE_INLINE_COVER_MAX_ITEMS));
    if (radius === 0 || maxItems === 0) return [];

    const currentMediaId = resolveSongMediaId(currentSong);
    const matchedIndex = currentMediaId
        ? playQueue.findIndex(song => resolveSongMediaId(song) === currentMediaId)
        : -1;
    const centerIndex = matchedIndex >= 0 ? matchedIndex : 0;
    const start = Math.max(0, centerIndex - radius);
    const end = Math.min(playQueue.length - 1, centerIndex + radius);

    const orderedIndices: number[] = [];
    for (let offset = 1; offset <= radius; offset += 1) {
        const forward = centerIndex + offset;
        if (forward <= end) orderedIndices.push(forward);
        const backward = centerIndex - offset;
        if (backward >= start) orderedIndices.push(backward);
    }
    if (matchedIndex < 0 && centerIndex < playQueue.length) {
        orderedIndices.unshift(centerIndex);
    }

    const excludeKey = options?.excludeCacheKey?.trim() || '';
    const seenKeys = new Set<string>(excludeKey ? [excludeKey] : []);
    const targets: AndroidAdjacentInlineCoverTarget[] = [];

    for (const index of orderedIndices) {
        if (targets.length >= maxItems) break;
        const song = playQueue[index];
        const rawCover = (getSongCoverUrl(song) || '').trim();
        if (!rawCover || !shouldInlineAndroidCoverUrl(rawCover, song, options?.navidromeServerUrl)) {
            continue;
        }
        const cacheKey = getAndroidInlineCoverCacheKey(rawCover);
        if (!cacheKey || seenKeys.has(cacheKey)) continue;
        seenKeys.add(cacheKey);
        targets.push({
            cacheKey,
            rawCover,
            mediaId: resolveSongMediaId(song),
        });
    }

    return targets;
};

/**
 * Determines whether playback of `song` at `audioSrc` requires network connectivity.
 * Local SAF proxy paths (`/__folia_local_media`), `blob:` / `file:` / `content:` / `data:` URLs,
 * and local library tracks return `false` so Android skips acquiring a WifiLock offline.
 */
export const resolveTrackRequiresNetwork = (
    song: SongResult | null | undefined,
    audioSrc?: string | null,
): boolean => {
    const unified = song as Partial<UnifiedSong> | null | undefined;
    if (unified?.isLocal === true || unified?.sourceRef?.kind === 'local') {
        return false;
    }
    const trimmedSrc = typeof audioSrc === 'string' ? audioSrc.trim() : '';
    if (trimmedSrc) {
        const lower = trimmedSrc.toLowerCase();
        if (
            trimmedSrc.includes(ANDROID_LOCAL_MEDIA_PROXY_PATH)
            || lower.startsWith('blob:')
            || lower.startsWith('file:')
            || lower.startsWith('content:')
            || lower.startsWith('data:')
        ) {
            return false;
        }
    }
    return true;
};

/** Builds a stable media identifier for native recent-playback persistence and MediaBrowser browsing. */
export const resolveSongMediaId = (song: SongResult | null | undefined): string => {
    if (!song) return '';
    const unified = song as Partial<UnifiedSong>;
    const ref = unified.sourceRef;
    if (ref?.kind === 'online' && ref.providerId && ref.mediaId) {
        return `${ref.providerId}:${ref.mediaId}`;
    }
    if (ref?.kind === 'local' && ref.mediaId) {
        return `local:${ref.mediaId}`;
    }
    if (ref?.kind === 'navidrome' && ref.mediaId) {
        return `navidrome:${ref.mediaId}`;
    }
    const navidromeId = (song as Partial<NavidromeSong>).navidromeData?.id.trim();
    if (navidromeId) {
        return `navidrome:${navidromeId}`;
    }
    if (typeof song.id === 'string' || typeof song.id === 'number') {
        const raw = String(song.id).trim();
        if (raw) return raw;
    }
    return song.name.trim();
};

export interface BuildAndroidMediaQueueOptions {
    inlineCoverByKey?: ReadonlyMap<string, string>;
    navidromeServerUrl?: string | null;
    inlineWindowRadius?: number;
}

/** Summarizes the active playback queue around the current song for native MediaSession queue sync. */
export const buildAndroidMediaQueuePayload = (
    playQueue: SongResult[],
    currentSong: SongResult | null,
    unknownArtistLabel: string,
    maxItems: number = MAX_ANDROID_MEDIA_QUEUE_ITEMS,
    options?: BuildAndroidMediaQueueOptions,
): AndroidMediaQueueItemPayload[] => {
    if (!Array.isArray(playQueue) || playQueue.length === 0 || maxItems <= 0) {
        return [];
    }
    const currentMediaId = resolveSongMediaId(currentSong);
    const currentIndex = currentMediaId
        ? playQueue.findIndex(song => resolveSongMediaId(song) === currentMediaId)
        : -1;
    let startIndex = 0;
    if (playQueue.length > maxItems && currentIndex >= 0) {
        startIndex = Math.max(0, Math.min(currentIndex - 4, playQueue.length - maxItems));
    }
    const inlineAnchorIndex = currentIndex >= 0 ? currentIndex : 0;
    const inlineWindowRadius = Math.max(0, Math.floor(options?.inlineWindowRadius ?? ANDROID_QUEUE_INLINE_COVER_RADIUS));
    const windowSongs = playQueue.slice(startIndex, startIndex + maxItems);
    const seen = new Set<string>();
    const items: AndroidMediaQueueItemPayload[] = [];
    for (let offset = 0; offset < windowSongs.length; offset += 1) {
        const song = windowSongs[offset];
        const mediaId = resolveSongMediaId(song);
        if (!mediaId || seen.has(mediaId)) continue;
        seen.add(mediaId);
        const rawCover = (getSongCoverUrl(song) || '').trim();
        const nativeLocalCoverPath = normalizeAndroidNativeLocalCoverUrl(rawCover);
        const queueIndex = startIndex + offset;
        const isWithinInlineWindow = Math.abs(queueIndex - inlineAnchorIndex) <= inlineWindowRadius;
        let coverUrl = '';
        if (nativeLocalCoverPath) {
            coverUrl = nativeLocalCoverPath;
        } else if (isValidInlineAndroidCoverDataUrl(rawCover)) {
            if (isWithinInlineWindow) {
                coverUrl = rawCover;
            }
        } else if (shouldInlineAndroidCoverUrl(rawCover, song, options?.navidromeServerUrl)) {
            if (isWithinInlineWindow && options?.inlineCoverByKey) {
                const cacheKey = getAndroidInlineCoverCacheKey(rawCover);
                const cachedInline = cacheKey ? options.inlineCoverByKey.get(cacheKey) : undefined;
                if (cachedInline && isValidInlineAndroidCoverDataUrl(cachedInline)) {
                    coverUrl = cachedInline;
                }
            }
        } else if (rawCover.startsWith('https://')) {
            // Share the 600px bucket with currentSong metadata so queue artwork reuses the native disk cache.
            coverUrl = getSizedCoverUrl(rawCover, 600);
        }
        const providerDurMs = getSongDurationMs(song);
        const fallbackDurMs = providerDurMs > 0
            ? providerDurMs
            : (typeof song.durationMs === 'number' && Number.isFinite(song.durationMs) ? song.durationMs : 0);
        items.push({
            mediaId,
            title: song.name || 'Folia',
            artist: getSongArtistLabel(song) || unknownArtistLabel,
            album: getSongAlbumLabel(song) || '',
            coverUrl,
            durationMs: Math.max(0, Math.round(fallbackDurMs)),
            requiresNetwork: resolveTrackRequiresNetwork(song),
        });
    }
    return items;
};

/** Resolves a MediaBrowser/MediaSession `mediaId` back to a playable SongResult across active queue, cache, local library, or provider detail. */
export const resolveSongByMediaId = async (
    rawMediaId: string,
    options: {
        currentSong: SongResult | null;
        playQueue: SongResult[];
    },
): Promise<SongResult | null> => {
    const targetId = rawMediaId.trim();
    if (!targetId) return null;

    if (options.currentSong && resolveSongMediaId(options.currentSong) === targetId) {
        return options.currentSong;
    }

    const fromQueue = options.playQueue.find(song => resolveSongMediaId(song) === targetId);
    if (fromQueue) return fromQueue;

    try {
        const cachedQueue = await getFromCache<SongResult[]>('last_queue');
        if (Array.isArray(cachedQueue)) {
            const fromCachedQueue = cachedQueue.find(song => resolveSongMediaId(song) === targetId);
            if (fromCachedQueue) return fromCachedQueue;
        }
    } catch (error: unknown) {
        warnAndroidBridge('resolveSongByMediaId.cachedQueue', error, { mediaId: targetId });
    }

    if (targetId.startsWith('local:')) {
        const localId = targetId.slice('local:'.length).trim();
        if (localId) {
            try {
                const result = await getLocalSongResult(localId);
                if (!result.ok) {
                    warnAndroidBridge('resolveSongByMediaId.localLibrary', result.error, { mediaId: targetId });
                    return null;
                }
                if (result.song) {
                    const catalog = await getLocalLibraryCatalogSnapshot();
                    return buildLocalQueue([result.song], undefined, catalog)[0] ?? null;
                }
            } catch (error: unknown) {
                warnAndroidBridge('resolveSongByMediaId.localLibrary', error, { mediaId: targetId });
            }
        }
        return null;
    }

    if (targetId.startsWith('navidrome:')) {
        const navidromeId = targetId.slice('navidrome:'.length).trim();
        if (navidromeId) {
            try {
                const config = getNavidromeConfig();
                if (config?.serverUrl.trim() && config.username.trim()) {
                    const subsonicSong = await navidromeApi.getSong(config, navidromeId);
                    if (subsonicSong) {
                        return navidromeApi.toNavidromeSong(config, subsonicSong);
                    }
                }
            } catch (error: unknown) {
                warnAndroidBridge('resolveSongByMediaId.navidrome', error, { mediaId: targetId });
            }
        }
        return null;
    }

    const separatorIndex = targetId.indexOf(':');
    if (separatorIndex > 0 && separatorIndex < targetId.length - 1) {
        const providerId = targetId.slice(0, separatorIndex).trim();
        const trackId = targetId.slice(separatorIndex + 1).trim();
        if (providerId && trackId) {
            try {
                const detail = await omni.getSongDetail(providerId, trackId);
                if (detail) return detail;
            } catch (error: unknown) {
                warnAndroidBridge('resolveSongByMediaId.providerDetail', error, { mediaId: targetId, providerId });
            }
        }
    }

    return null;
};

const encodeBytesToBase64 = (bytes: Uint8Array): string => {
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
};

const readBlobAsDataUrl = async (blob: Blob): Promise<string> => {
    const mime = blob.type.toLowerCase();
    const normalizedMime = mime === 'image/jpg' ? 'image/jpeg' : mime;
    if (
        normalizedMime !== 'image/jpeg'
        && normalizedMime !== 'image/png'
        && normalizedMime !== 'image/webp'
    ) {
        return '';
    }
    if (typeof blob.arrayBuffer === 'function' && typeof btoa === 'function') {
        try {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            if (bytes.length === 0) return '';
            return `data:${normalizedMime};base64,${encodeBytesToBase64(bytes)}`;
        } catch (error: unknown) {
            warnAndroidBridge('readBlobAsDataUrl.arrayBuffer', error, { mime: normalizedMime, size: blob.size });
        }
    }
    return await new Promise<string>(resolve => {
        if (typeof FileReader === 'undefined') {
            resolve('');
            return;
        }
        try {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => resolve('');
            reader.readAsDataURL(blob);
        } catch (error: unknown) {
            warnAndroidBridge('readBlobAsDataUrl.fileReader', error, { mime: normalizedMime, size: blob.size });
            resolve('');
        }
    });
};

const encodeBlobAsInlineCoverDataUrl = async (blob: Blob): Promise<string> => {
    if (blob.size <= 0) return '';
    if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
        try {
            const bitmap = await createImageBitmap(blob);
            try {
                const maxDim = Math.max(bitmap.width, bitmap.height);
                if (maxDim > 0) {
                    const scale = Math.min(1, INLINE_COVER_TARGET_PX / maxDim);
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
                    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                        const dataUrl = canvas.toDataURL('image/jpeg', INLINE_COVER_JPEG_QUALITY);
                        if (SUPPORTED_INLINE_COVER_PREFIX.test(dataUrl) && dataUrl.length <= MAX_INLINE_COVER_DATA_URL_LENGTH) {
                            return dataUrl;
                        }
                    }
                }
            } finally {
                if (typeof bitmap.close === 'function') {
                    bitmap.close();
                }
            }
        } catch (error: unknown) {
            warnAndroidBridge('encodeBlobAsInlineCoverDataUrl.bitmapCanvas', error, { size: blob.size });
        }
    }
    if (blob.size <= MAX_INLINE_COVER_RAW_BYTES) {
        const rawDataUrl = await readBlobAsDataUrl(blob);
        if (SUPPORTED_INLINE_COVER_PREFIX.test(rawDataUrl) && rawDataUrl.length <= MAX_INLINE_COVER_DATA_URL_LENGTH) {
            return rawDataUrl;
        }
    }
    return '';
};

export interface ResolveAndroidInlineCoverOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
}

export const resolveAndroidLocalCoverDataUrl = async (
    rawCover: string,
    options?: ResolveAndroidInlineCoverOptions,
): Promise<string> => {
    if (typeof fetch !== 'function') return '';
    if (options?.signal?.aborted) return '';
    const timeoutMs = options?.timeoutMs ?? ANDROID_INLINE_COVER_FETCH_TIMEOUT_MS;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const externalSignal = options?.signal;
    const handleExternalAbort = () => {
        controller?.abort();
    };
    if (controller && externalSignal) {
        if (externalSignal.aborted) return '';
        externalSignal.addEventListener('abort', handleExternalAbort, { once: true });
    }
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    if (controller && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timeoutId = setTimeout(() => {
            controller.abort();
        }, timeoutMs);
    }
    try {
        const fetchUrl = getSizedCoverUrl(rawCover, 512) || rawCover;
        const response = controller
            ? await fetch(fetchUrl, { signal: controller.signal })
            : await fetch(fetchUrl);
        if (externalSignal?.aborted || !response.ok) return '';
        const blob = await response.blob();
        if (externalSignal?.aborted) return '';
        if (blob.size <= 0 || (blob.type && !blob.type.toLowerCase().startsWith('image/'))) {
            return '';
        }
        return await encodeBlobAsInlineCoverDataUrl(blob);
    } catch (error: unknown) {
        if (externalSignal?.aborted) return '';
        warnAndroidBridge('resolveAndroidLocalCoverDataUrl.fetch', error, {
            rawCover: sanitizeAndroidCoverUrlForLog(rawCover),
        });
        return '';
    } finally {
        if (timeoutId !== null) {
            clearTimeout(timeoutId);
        }
        if (controller && externalSignal) {
            externalSignal.removeEventListener('abort', handleExternalAbort);
        }
    }
};

export type AndroidDismissalState = 'none' | 'closing' | 'dismissed';

export interface AndroidDismissalSyncResult {
    allowSync: boolean;
    state: AndroidDismissalState;
}

export interface AndroidDismissalTimeoutResult {
    recoveredToActive: boolean;
    state: AndroidDismissalState;
}

export interface AndroidDismissalController {
    getState: () => AndroidDismissalState;
    onClose: (effectiveIsPlaying: boolean, onTimeout: () => void) => AndroidDismissalState;
    onClosingTimeout: (effectiveIsPlaying: boolean) => AndroidDismissalTimeoutResult;
    onExplicitResume: () => boolean;
    syncWithPlayback: (input: { hasSong: boolean; effectiveIsPlaying: boolean }) => AndroidDismissalSyncResult;
    dispose: () => void;
}

/**
 * Deterministic state machine for Android media notification dismissal (`none` / `closing` / `dismissed`).
 * Guards against lost pause callbacks/events during `closing` via a bounded timeout fallback and
 * generation-checked idempotent state resets.
 */
export const createAndroidDismissalController = (
    closingTimeoutMs: number = ANDROID_CLOSING_FALLBACK_TIMEOUT_MS,
): AndroidDismissalController => {
    let state: AndroidDismissalState = 'none';
    let closingGeneration = 0;
    let closingTimer: ReturnType<typeof setTimeout> | null = null;

    const clearClosingTimer = () => {
        if (closingTimer !== null) {
            clearTimeout(closingTimer);
            closingTimer = null;
        }
    };

    const bumpGenerationAndClearTimer = () => {
        closingGeneration += 1;
        clearClosingTimer();
    };

    return {
        getState: () => state,

        onClose: (effectiveIsPlaying, onTimeout) => {
            bumpGenerationAndClearTimer();
            if (!effectiveIsPlaying) {
                state = 'dismissed';
                return state;
            }
            state = 'closing';
            const token = closingGeneration;
            closingTimer = setTimeout(() => {
                if (token !== closingGeneration || state !== 'closing') return;
                closingTimer = null;
                onTimeout();
            }, closingTimeoutMs);
            return state;
        },

        onClosingTimeout: effectiveIsPlaying => {
            if (state !== 'closing') {
                return { recoveredToActive: false, state };
            }
            bumpGenerationAndClearTimer();
            if (!effectiveIsPlaying) {
                state = 'dismissed';
                return { recoveredToActive: false, state };
            }
            state = 'none';
            return { recoveredToActive: true, state };
        },

        onExplicitResume: () => {
            if (state !== 'closing') return false;
            bumpGenerationAndClearTimer();
            state = 'none';
            return true;
        },

        syncWithPlayback: ({ hasSong, effectiveIsPlaying }) => {
            if (!hasSong) {
                bumpGenerationAndClearTimer();
                state = 'none';
                return { allowSync: false, state };
            }

            if (state === 'closing') {
                if (!effectiveIsPlaying) {
                    bumpGenerationAndClearTimer();
                    state = 'dismissed';
                }
                return { allowSync: false, state };
            }

            if (state === 'dismissed') {
                if (!effectiveIsPlaying) {
                    return { allowSync: false, state };
                }
                bumpGenerationAndClearTimer();
                state = 'none';
            }

            return { allowSync: true, state };
        },

        dispose: () => {
            bumpGenerationAndClearTimer();
        },
    };
};
