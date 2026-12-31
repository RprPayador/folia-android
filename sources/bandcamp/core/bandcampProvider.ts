import type {
    FoliumSourceCollection,
    FoliumSourceDef,
    FoliumSourceExploreItem,
    FoliumSourceExploreSection,
    FoliumSourceLoginCase,
    FoliumSourceLoginFailure,
    FoliumSourceLoginState,
    FoliumSourcePage,
    FoliumSourceSong,
    FoliumSourceUser,
} from '@folia/folium';
import { bandcampCovers } from './bandcampCovers';
import {
    bandcampEnv,
    bandcampError,
    bandcampTextKey,
    bandcampTranslate,
    type BandcampTransport,
    type BandcampWebLoginResult,
} from './bandcampEnv';
import {
    formatBandcampPlainLyrics,
    isBandcampFastlyChallengeHtml,
    normalizeBandcampUrl,
    parseBandcampElasticSearchJson,
    parseBandcampFuzzySearchJson,
    parseBandcampJsonObject,
    parseBandcampSearchHtml,
    parseCollectionSummaryObject,
    parseDiscoverResponse,
    parseDiscoverV3Response,
    parseFanCollectionItems,
    parseFanProfileAvatar,
    parseMusicFeedHtml,
    parseMusicFeedUpdates,
    parseTralbumHtml,
    type BandcampCollectionSummary,
    type BandcampFeedSubtitleBuilder,
    type BandcampMusicFeedPage,
    type BandcampParsedTralbum,
} from './bandcampParsers';

// Bandcamp Folium 2 source definition: anonymous search/Discover/playback plus authenticated Collection, Wishlist, and Music Feed.

const BANDCAMP_ORIGIN = 'https://bandcamp.com';
const BANDCAMP_DESKTOP_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const STREAM_TTL_MS = 25 * 60 * 1000;
const TRALBUM_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_TRALBUM_CACHE = 64;
const COLLECTION_CACHE_TTL_MS = 5 * 60 * 1000;
const BANDCAMP_FAN_ITEMS_PAGE_SIZE = 100;
const BANDCAMP_FAN_ITEMS_MAX_PAGES = 20;

const SENSITIVE_LOGIN_ERROR_PATTERN = /\b(oauth_token|access_token|refresh_token|set-cookie|authorization)\b|bearer\s+\S+|(?:^|[;\s])(?:cookie|identity|token)\s*=/i;

const sanitizeWebLoginErrorMessage = (raw: string | null | undefined): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const collapsed = raw.replace(/\s+/g, ' ').trim();
    if (!collapsed || SENSITIVE_LOGIN_ERROR_PATTERN.test(collapsed)) return undefined;
    return collapsed.length > 200 ? `${collapsed.slice(0, 197)}...` : collapsed;
};

const mapBandcampWebLoginCase = (
    result: BandcampWebLoginResult,
    code: string | undefined,
): FoliumSourceLoginCase => {
    if (result.status === 'authenticated' && !result.hasCookie) {
        return 'browser-unread';
    }
    if (!code) return 'unknown';
    switch (code) {
        case 'no_browser_available':
            return 'no-browser';
        case 'browser_not_opened':
            return 'browser-not-opened';
        case 'network':
        case 'network_error':
        case 'timeout':
        case 'unreachable':
            return 'unreachable';
        case 'not_authorized':
        case 'access_denied':
            return 'not-authorized';
        default:
            return 'unknown';
    }
};

const buildBandcampWebLoginFailure = (
    result: BandcampWebLoginResult,
): { message: string; failure: FoliumSourceLoginFailure } => {
    const code = typeof result.errorCode === 'string' && result.errorCode.trim()
        ? result.errorCode.trim()
        : undefined;
    const safeMessage = sanitizeWebLoginErrorMessage(result.errorMessage);
    const failure: FoliumSourceLoginFailure = {
        case: mapBandcampWebLoginCase(result, code),
        ...(code ? { code } : {}),
        ...(safeMessage ? { message: safeMessage } : {}),
    };
    return {
        message: safeMessage ?? 'Bandcamp web login did not complete',
        failure,
    };
};

interface LoginSessionRecord {
    state: FoliumSourceLoginState;
}

interface CachedTralbumPage {
    fetchedAt: number;
    parsed: BandcampParsedTralbum;
}

let cachedSummary: BandcampCollectionSummary | null = null;
let cachedFeedCrumb: { fanId: string; value: string } | null = null;
let cachedAlbumSession: BandcampUserAlbumsSession | null = null;
const collectionUrlIndex = new Map<string, string>();
const fanAvatarCache = new Map<string, string | null>();
const songCache = new Map<string, FoliumSourceSong>();
const lyricsCache = new Map<string, string | null>();
const tralbumPageCache = new Map<string, CachedTralbumPage>();
const inflightTralbumPages = new Map<string, Promise<BandcampParsedTralbum | null>>();
let tralbumCacheEpoch = 0;
const loginSessions = new Map<string, LoginSessionRecord>();
let loginSessionCounter = 0;

const clearTralbumPageCache = (): void => {
    tralbumCacheEpoch += 1;
    tralbumPageCache.clear();
    inflightTralbumPages.clear();
};

const cacheTralbumPage = (urlKey: string, parsed: BandcampParsedTralbum, fetchedAt: number): void => {
    if (!urlKey) return;
    if (tralbumPageCache.has(urlKey)) {
        tralbumPageCache.delete(urlKey);
    }
    tralbumPageCache.set(urlKey, { fetchedAt, parsed });
    while (tralbumPageCache.size > MAX_TRALBUM_CACHE) {
        const oldest = tralbumPageCache.keys().next().value;
        if (oldest === undefined) break;
        tralbumPageCache.delete(oldest);
    }
};

const clearUserAlbumsCache = (): void => {
    cachedAlbumSession = null;
};

interface BandcampAuthFingerprint {
    hasCookie: boolean;
    updatedAt: number | null;
}

let loginStatusAuthSnapshot: BandcampAuthFingerprint | null = null;
let observedAuthFingerprint: BandcampAuthFingerprint | null = null;
let observedAccountId: string | null = null;

/** Clears account-scoped Bandcamp runtime caches while keeping non-account indexes and login sessions. */
const clearBandcampAccountCaches = (options: { keepSummary?: boolean } = {}): void => {
    if (!options.keepSummary) {
        cachedSummary = null;
    }
    cachedFeedCrumb = null;
    clearUserAlbumsCache();
    fanAvatarCache.clear();
    clearTralbumPageCache();
};

const isSameAuthFingerprint = (
    a: BandcampAuthFingerprint | null,
    b: BandcampAuthFingerprint,
): boolean => (
    a !== null
    && a.hasCookie === b.hasCookie
    && a.updatedAt === b.updatedAt
);

export const resetBandcampRuntimeCache = (): void => {
    clearBandcampAccountCaches();
    collectionUrlIndex.clear();
    songCache.clear();
    lyricsCache.clear();
    loginSessions.clear();
    loginStatusAuthSnapshot = null;
    observedAuthFingerprint = null;
    observedAccountId = null;
};

const requireTransport = (): BandcampTransport => {
    const transport = bandcampEnv().transport;
    if (!transport) {
        throw bandcampError('unavailable', 'Bandcamp transport is not configured in this runtime');
    }
    return transport;
};

const feedSubtitles = (): BandcampFeedSubtitleBuilder => ({
    newRelease: (artist) => `${bandcampTranslate('explore.newRelease') || 'New release'} · ${artist}`,
    fanPurchase: (fan, comment) => (
        comment
            ? (bandcampTranslate('explore.fanPurchaseWithComment', { fan, comment }) || `${fan}: "${comment}"`)
            : (bandcampTranslate('explore.fanPurchase', { fan }) || `Supported by ${fan}`)
    ),
    featured: (artist) => `${bandcampTranslate('explore.featured') || 'Featured'} · ${artist}`,
});

const rememberCollections = (collections: readonly FoliumSourceCollection[]): void => {
    for (const collection of collections) {
        const itemUrl = typeof collection.data?.itemUrl === 'string' ? collection.data.itemUrl : '';
        if (itemUrl) {
            collectionUrlIndex.set(collection.id, itemUrl);
        }
    }
};

const rememberSongs = (songs: readonly FoliumSourceSong[]): void => {
    for (const song of songs) {
        songCache.set(song.id, song);
        const albumId = song.album?.id;
        if (albumId && !collectionUrlIndex.has(albumId)) {
            const pageUrl = resolveSongPageUrl(song);
            if (pageUrl) {
                collectionUrlIndex.set(albumId, pageUrl);
            }
        }
    }
};

const rememberParsedTralbum = (parsed: BandcampParsedTralbum): void => {
    if (parsed.url) {
        collectionUrlIndex.set(parsed.id, parsed.url);
    }
    if (parsed.parentAlbumUrl && parsed.parentAlbumId) {
        collectionUrlIndex.set(`bc:a:${parsed.parentAlbumId}`, parsed.parentAlbumUrl);
    }
    for (const track of parsed.tracks) {
        if (Object.prototype.hasOwnProperty.call(parsed.lyricsByTrackId, track.id)) {
            lyricsCache.set(track.id, parsed.lyricsByTrackId[track.id] || null);
        }
    }
    rememberSongs(parsed.tracks);
};

const fetchTralbumPage = async (rawUrl: string): Promise<BandcampParsedTralbum | null> => {
    const url = normalizeBandcampUrl(rawUrl);
    if (!url) return null;

    const cached = tralbumPageCache.get(url);
    if (cached) {
        if (Date.now() - cached.fetchedAt < TRALBUM_CACHE_TTL_MS) {
            return cached.parsed;
        }
        tralbumPageCache.delete(url);
    }

    const existing = inflightTralbumPages.get(url);
    if (existing) return await existing;

    const epoch = tralbumCacheEpoch;
    const run = (async (): Promise<BandcampParsedTralbum | null> => {
        const transport = requireTransport();
        const res = await transport.request({
            method: 'GET',
            url,
            headers: {
                Accept: 'text/html,application/xhtml+xml',
                Referer: `${BANDCAMP_ORIGIN}/`,
            },
            includeAuth: true,
        });
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                throw bandcampError('auth-required', `Bandcamp rejected request (${res.status})`, { httpStatus: res.status });
            }
            throw bandcampError('network', res.errorMessage || `Bandcamp page request failed (${res.status})`, { httpStatus: res.status || undefined });
        }
        const parsed = parseTralbumHtml(res.bodyText, res.finalUrl || url);
        if (parsed && epoch === tralbumCacheEpoch) {
            rememberParsedTralbum(parsed);
            const fetchedAt = Date.now();
            cacheTralbumPage(url, parsed, fetchedAt);
            const finalUrl = res.finalUrl ? normalizeBandcampUrl(res.finalUrl) : '';
            if (finalUrl && finalUrl !== url) {
                cacheTralbumPage(finalUrl, parsed, fetchedAt);
            }
        }
        return parsed;
    })();

    inflightTralbumPages.set(url, run);
    try {
        return await run;
    } finally {
        if (inflightTralbumPages.get(url) === run) {
            inflightTralbumPages.delete(url);
        }
    }
};

const resolveCollectionUrl = (id: string, collection?: FoliumSourceCollection): string => {
    const fromData = typeof collection?.data?.itemUrl === 'string' ? collection.data.itemUrl : '';
    if (fromData) return normalizeBandcampUrl(fromData);
    const fromIndex = collectionUrlIndex.get(id);
    if (fromIndex) return fromIndex;
    const urlPrefix = /^bc:[at]:url:(.+)$/.exec(id);
    if (urlPrefix) {
        try {
            return normalizeBandcampUrl(decodeURIComponent(urlPrefix[1]));
        } catch {
            return '';
        }
    }
    for (const cachedSong of songCache.values()) {
        if (cachedSong.album?.id === id) {
            const songPageUrl = resolveSongPageUrl(cachedSong);
            if (songPageUrl) {
                collectionUrlIndex.set(id, songPageUrl);
                return songPageUrl;
            }
        }
    }
    return '';
};

/**
 * Resolves an album drawer target by collection id. When an album ref originated from a Bandcamp
 * single-track search row (`bc:a:<albumId>` indexed to the track page URL), fetches the track page
 * and upgrades to `parentAlbumUrl` (`album_url`) to return the complete album tracklist; standalone
 * singles without a separate album page fall back cleanly to their own playable track release.
 */
const resolveAlbumTralbum = async (
    id: string,
    collection?: FoliumSourceCollection,
): Promise<BandcampParsedTralbum | null> => {
    const pageUrl = resolveCollectionUrl(id, collection);
    if (!pageUrl) return null;
    const parsed = await fetchTralbumPage(pageUrl);
    if (!parsed) return null;
    if (parsed.itemType === 'track' && parsed.parentAlbumUrl && parsed.parentAlbumUrl !== parsed.url) {
        try {
            const parentParsed = await fetchTralbumPage(parsed.parentAlbumUrl);
            if (parentParsed && parentParsed.tracks.length > 0) {
                collectionUrlIndex.set(id, parentParsed.url);
                return parentParsed;
            }
        } catch {
            // Fall back cleanly to the single track page so the drawer never renders empty.
        }
    }
    return parsed;
};

const resolveSongPageUrl = (song: FoliumSourceSong): string => {
    const pageUrl = typeof song.data?.pageUrl === 'string' ? song.data.pageUrl : '';
    if (pageUrl) return normalizeBandcampUrl(pageUrl);
    const albumUrl = typeof song.data?.albumUrl === 'string' ? song.data.albumUrl : '';
    if (albumUrl) return normalizeBandcampUrl(albumUrl);
    const cached = songCache.get(song.id);
    if (cached && typeof cached.data?.pageUrl === 'string') {
        return normalizeBandcampUrl(cached.data.pageUrl);
    }
    const urlPrefix = /^bc:url:(.+)$/.exec(song.id);
    if (urlPrefix) {
        try {
            return normalizeBandcampUrl(decodeURIComponent(urlPrefix[1]));
        } catch {
            return '';
        }
    }
    return '';
};

const fetchFanProfileAvatar = async (username: string): Promise<string | undefined> => {
    const cleanUsername = username.trim();
    if (!cleanUsername) return undefined;
    const cacheKey = cleanUsername.toLowerCase();
    if (fanAvatarCache.has(cacheKey)) {
        return fanAvatarCache.get(cacheKey) ?? undefined;
    }
    try {
        const transport = requireTransport();
        const res = await transport.request({
            method: 'GET',
            url: `${BANDCAMP_ORIGIN}/${encodeURIComponent(cleanUsername)}`,
            headers: {
                Accept: 'text/html,application/xhtml+xml',
                Referer: `${BANDCAMP_ORIGIN}/`,
                'User-Agent': BANDCAMP_DESKTOP_USER_AGENT,
            },
            includeAuth: true,
        });
        if (!res.ok || isBandcampFastlyChallengeHtml(res.bodyText)) {
            return undefined;
        }
        const avatarUrl = parseFanProfileAvatar(res.bodyText);
        if (avatarUrl || res.bodyText.includes('data-blob')) {
            fanAvatarCache.set(cacheKey, avatarUrl ?? null);
        }
        return avatarUrl;
    } catch {
        return undefined;
    }
};

const fetchCollectionSummary = async (
    prefetchedAuth?: { hasCookie: boolean; updatedAt?: number | null },
): Promise<BandcampCollectionSummary | null> => {
    const transport = requireTransport();
    const auth = prefetchedAuth ?? await transport.getAuthStatus();
    if (!auth.hasCookie) {
        cachedSummary = null;
        return null;
    }
    const res = await transport.request({
        method: 'GET',
        url: `${BANDCAMP_ORIGIN}/api/fan/2/collection_summary`,
        headers: {
            Accept: 'application/json',
            Referer: `${BANDCAMP_ORIGIN}/`,
        },
        includeAuth: true,
    });
    if (isBandcampFastlyChallengeHtml(res.bodyText)) {
        throw bandcampError('network', 'Bandcamp account request blocked by Fastly challenge', {
            httpStatus: res.status || undefined,
        });
    }
    if (!res.ok) {
        if (res.status === 401) {
            cachedSummary = null;
            return null;
        }
        if (res.status === 403 && parseBandcampJsonObject(res.bodyText) !== null) {
            cachedSummary = null;
            return null;
        }
        throw bandcampError('network', res.errorMessage || `Bandcamp account request failed (${res.status})`, { httpStatus: res.status || undefined });
    }
    const payload = parseBandcampJsonObject(res.bodyText);
    if (!payload) {
        throw bandcampError('network', 'Bandcamp account response was not valid JSON', {
            httpStatus: res.status || undefined,
        });
    }
    const summary = parseCollectionSummaryObject(payload);
    if (summary && !summary.avatarUrl && summary.username) {
        const avatarUrl = await fetchFanProfileAvatar(summary.username);
        if (avatarUrl) {
            summary.avatarUrl = avatarUrl;
        }
    }
    cachedSummary = summary;
    return summary;
};

interface BandcampFanStreamState {
    endpoint: 'collection_items' | 'wishlist_items';
    group: 'collection' | 'wishlist';
    items: FoliumSourceCollection[];
    seenItemKeys: Set<string>;
    olderThanToken: string;
    seenTokens: Set<string>;
    hasMore: boolean;
    pagesFetched: number;
    reportedTotal: number | undefined;
}

interface BandcampUserAlbumsSession {
    userId: string;
    fetchedAt: number;
    initialized: boolean;
    collection: BandcampFanStreamState;
    wishlist: BandcampFanStreamState;
    inflightAdvance: Promise<void> | null;
}

const bandcampItemDedupKey = (item: FoliumSourceCollection): string => {
    const itemUrl = typeof item.data?.itemUrl === 'string' ? item.data.itemUrl : '';
    return item.id || itemUrl || `${item.type}:${item.name}`;
};

const interleaveCollections = (
    primary: readonly FoliumSourceCollection[],
    secondary: readonly FoliumSourceCollection[],
): FoliumSourceCollection[] => {
    const merged: FoliumSourceCollection[] = [];
    const maxLen = Math.max(primary.length, secondary.length);
    for (let i = 0; i < maxLen; i += 1) {
        if (i < primary.length) merged.push(primary[i]);
        if (i < secondary.length) merged.push(secondary[i]);
    }
    return merged;
};

const createFanStreamState = (
    endpoint: 'collection_items' | 'wishlist_items',
    group: 'collection' | 'wishlist',
    now: number,
): BandcampFanStreamState => {
    const initialToken = `${Math.floor(now / 1000) + 86_400}:9999999999:a::`;
    return {
        endpoint,
        group,
        items: [],
        seenItemKeys: new Set<string>(),
        olderThanToken: initialToken,
        seenTokens: new Set<string>([initialToken]),
        hasMore: true,
        pagesFetched: 0,
        reportedTotal: undefined,
    };
};

const createUserAlbumsSession = (userId: string, now: number): BandcampUserAlbumsSession => ({
    userId,
    fetchedAt: now,
    initialized: false,
    collection: createFanStreamState('collection_items', 'collection', now),
    wishlist: createFanStreamState('wishlist_items', 'wishlist', now),
    inflightAdvance: null,
});

const getStreamTotal = (fanId: string, stream: BandcampFanStreamState): number => {
    const summaryHint = cachedSummary && cachedSummary.fanId === fanId
        ? (stream.group === 'collection' ? (cachedSummary.collectionCount ?? cachedSummary.itemCount) : cachedSummary.wishlistCount)
        : undefined;
    return Math.max(stream.items.length, stream.reportedTotal ?? 0, summaryHint ?? 0);
};

const annotateStreamItems = (
    fanId: string,
    stream: BandcampFanStreamState,
): { items: FoliumSourceCollection[]; total: number } => {
    const total = getStreamTotal(fanId, stream);
    const annotated = stream.items.map(item => ({
        ...item,
        data: {
            ...(item.data ?? {}),
            collectionGroup: stream.group,
            collectionGroupTotal: total,
        },
    }));
    return { items: annotated, total };
};

/**
 * Computes how many leading items of the deterministic interleave order are finalized and will not
 * shift when additional upstream pages are fetched from either stream.
 */
const getStableInterleavedCount = (
    collection: BandcampFanStreamState,
    wishlist: BandcampFanStreamState,
): number => {
    if (collection.hasMore && wishlist.hasMore) {
        return Math.min(collection.items.length, wishlist.items.length) * 2;
    }
    if (collection.hasMore) {
        return collection.items.length >= wishlist.items.length
            ? collection.items.length + wishlist.items.length
            : collection.items.length * 2;
    }
    if (wishlist.hasMore) {
        return wishlist.items.length >= collection.items.length
            ? collection.items.length + wishlist.items.length
            : wishlist.items.length * 2;
    }
    return collection.items.length + wishlist.items.length;
};

/**
 * Fetches a single page from `/api/fancollection/1/{collection_items|wishlist_items}` and advances
 * the stream cursor state with deduplication and max-page / duplicate-token guards.
 */
const fetchNextFanItemsPage = async (
    fanId: string,
    stream: BandcampFanStreamState,
    pageSize = BANDCAMP_FAN_ITEMS_PAGE_SIZE,
): Promise<void> => {
    if (!stream.hasMore || stream.pagesFetched >= BANDCAMP_FAN_ITEMS_MAX_PAGES) {
        stream.hasMore = false;
        return;
    }
    const transport = requireTransport();
    const clampedPageSize = Math.max(20, Math.min(BANDCAMP_FAN_ITEMS_PAGE_SIZE, pageSize));
    const res = await transport.request({
        method: 'POST',
        url: `${BANDCAMP_ORIGIN}/api/fancollection/1/${stream.endpoint}`,
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Referer: `${BANDCAMP_ORIGIN}/`,
        },
        body: JSON.stringify({
            fan_id: Number(fanId),
            older_than_token: stream.olderThanToken,
            count: clampedPageSize,
        }),
        includeAuth: true,
    });
    if (isBandcampFastlyChallengeHtml(res.bodyText)) {
        throw bandcampError('network', `Bandcamp ${stream.group} request blocked by Fastly challenge`, {
            httpStatus: res.status || undefined,
        });
    }
    if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
            throw bandcampError('auth-required', 'Bandcamp sign-in expired', { httpStatus: res.status });
        }
        throw bandcampError('network', res.errorMessage || `Bandcamp ${stream.group} request failed (${res.status})`, {
            httpStatus: res.status || undefined,
        });
    }
    if (!parseBandcampJsonObject(res.bodyText)) {
        throw bandcampError('network', `Bandcamp ${stream.group} response was not valid JSON`, {
            httpStatus: res.status || undefined,
        });
    }

    stream.pagesFetched += 1;
    const page = parseFanCollectionItems(res.bodyText, stream.group);
    rememberCollections(page.items);
    if (page.total !== undefined && page.total >= 0) {
        stream.reportedTotal = stream.reportedTotal !== undefined
            ? Math.max(stream.reportedTotal, page.total)
            : page.total;
    }

    let addedThisPage = 0;
    for (const item of page.items) {
        const key = bandcampItemDedupKey(item);
        if (stream.seenItemKeys.has(key)) continue;
        stream.seenItemKeys.add(key);
        stream.items.push(item);
        addedThisPage += 1;
    }

    if (
        !page.hasMore
        || !page.lastToken
        || stream.seenTokens.has(page.lastToken)
        || addedThisPage === 0
        || stream.pagesFetched >= BANDCAMP_FAN_ITEMS_MAX_PAGES
    ) {
        stream.hasMore = false;
        return;
    }
    stream.seenTokens.add(page.lastToken);
    stream.olderThanToken = page.lastToken;
};

/**
 * Advances a fan's dual-stream pagination session on demand until enough finalized interleaved items
 * exist to satisfy `targetCount`, serializing concurrent advances so the same cursor is never fetched twice.
 */
const ensureAlbumSessionTarget = async (
    session: BandcampUserAlbumsSession,
    targetCount: number,
): Promise<void> => {
    while (true) {
        if (session.inflightAdvance) {
            await session.inflightAdvance;
            continue;
        }
        const { collection, wishlist } = session;
        if (
            getStableInterleavedCount(collection, wishlist) >= targetCount
            || (!collection.hasMore && !wishlist.hasMore)
        ) {
            return;
        }

        const step = (async (): Promise<void> => {
            while (
                getStableInterleavedCount(collection, wishlist) < targetCount
                && (collection.hasMore || wishlist.hasMore)
            ) {
                const tasks: Promise<void>[] = [];
                if (collection.hasMore && wishlist.hasMore) {
                    if (collection.items.length === wishlist.items.length) {
                        tasks.push(
                            fetchNextFanItemsPage(session.userId, collection, BANDCAMP_FAN_ITEMS_PAGE_SIZE),
                            fetchNextFanItemsPage(session.userId, wishlist, BANDCAMP_FAN_ITEMS_PAGE_SIZE),
                        );
                    } else if (collection.items.length < wishlist.items.length) {
                        tasks.push(fetchNextFanItemsPage(session.userId, collection, BANDCAMP_FAN_ITEMS_PAGE_SIZE));
                    } else {
                        tasks.push(fetchNextFanItemsPage(session.userId, wishlist, BANDCAMP_FAN_ITEMS_PAGE_SIZE));
                    }
                } else if (collection.hasMore) {
                    tasks.push(fetchNextFanItemsPage(session.userId, collection, BANDCAMP_FAN_ITEMS_PAGE_SIZE));
                } else {
                    tasks.push(fetchNextFanItemsPage(session.userId, wishlist, BANDCAMP_FAN_ITEMS_PAGE_SIZE));
                }
                await Promise.all(tasks);
            }
        })();

        session.inflightAdvance = step;
        try {
            await step;
        } catch (error) {
            if (cachedAlbumSession === session && (!session.initialized || (error as { code?: string } | null)?.code === 'auth-required')) {
                cachedAlbumSession = null;
            }
            throw error;
        } finally {
            if (session.inflightAdvance === step) {
                session.inflightAdvance = null;
            }
        }
    }
};

const fetchDiscoverV3Section = async (
    page = 0,
    sort: 'top' | 'new' = 'top',
): Promise<{ section: FoliumSourceExploreSection; nextCursor?: string }> => {
    const transport = requireTransport();
    const requestSlice = async (slice: 'top' | 'new') => {
        const res = await transport.request({
            method: 'GET',
            url: `${BANDCAMP_ORIGIN}/api/discover/3/get_web?g=all&s=${slice}&p=${page}&gn=0&f=all&w=0`,
            headers: {
                Accept: 'application/json',
            },
            includeAuth: false,
        });
        if (!res.ok || isBandcampFastlyChallengeHtml(res.bodyText)) {
            return null;
        }
        return parseDiscoverV3Response(res.bodyText, page);
    };

    let activeSort = sort;
    let parsed = await requestSlice(activeSort);
    if ((!parsed || parsed.items.length === 0) && page === 0 && activeSort === 'top') {
        activeSort = 'new';
        parsed = await requestSlice(activeSort);
    }
    if (!parsed) {
        throw bandcampError('network', 'Bandcamp Discover v3 request failed');
    }

    rememberCollections(parsed.items.map(entry => entry.collection));
    const items: FoliumSourceExploreItem[] = parsed.items.map(entry => ({
        kind: 'collection',
        collection: entry.collection,
        subtitle: entry.subtitle,
    }));
    const nextCursor = parsed.hasMore && parsed.nextCursor ? `disc3:${activeSort}:${parsed.nextCursor}` : undefined;
    return {
        section: {
            id: 'bandcamp-discover',
            title: bandcampTextKey('explore.discover'),
            items,
            ...(nextCursor ? { moreCursor: nextCursor } : {}),
        },
        nextCursor,
    };
};

const fetchDiscoverSection = async (cursor?: string): Promise<{ section: FoliumSourceExploreSection; nextCursor?: string }> => {
    if (cursor?.startsWith('disc3:')) {
        const [, rawSort = 'top', rawPage = '0'] = cursor.split(':');
        const sort: 'top' | 'new' = rawSort === 'new' ? 'new' : 'top';
        const page = Number.parseInt(rawPage, 10);
        return fetchDiscoverV3Section(Number.isFinite(page) && page >= 0 ? page : 0, sort);
    }
    const transport = requireTransport();
    const res = await transport.request({
        method: 'POST',
        url: `${BANDCAMP_ORIGIN}/api/discover/1/discover_web`,
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            category_id: 0,
            tag_norm_names: [],
            geoname_id: 0,
            slice: 'top',
            time_facet_id: null,
            cursor: cursor || '*',
            size: 24,
            include_result_types: ['a', 's'],
        }),
        includeAuth: false,
    });
    const parsed = (res.ok && !isBandcampFastlyChallengeHtml(res.bodyText))
        ? parseDiscoverResponse(res.bodyText)
        : null;
    if (!parsed || (parsed.items.length === 0 && !cursor)) {
        try {
            const fallback = await fetchDiscoverV3Section(0, 'top');
            if (fallback.section.items.length > 0 || res.ok) {
                return fallback;
            }
        } catch {
            // Fall through to surface the original error when both v1 and v3 fail.
        }
        if (!res.ok) {
            throw bandcampError('network', res.errorMessage || `Bandcamp Discover request failed (${res.status})`, { httpStatus: res.status || undefined });
        }
        return {
            section: {
                id: 'bandcamp-discover',
                title: bandcampTextKey('explore.discover'),
                items: [],
            },
        };
    }
    rememberCollections(parsed.items.map(entry => entry.collection));
    const items: FoliumSourceExploreItem[] = parsed.items.map(entry => ({
        kind: 'collection',
        collection: entry.collection,
        subtitle: entry.subtitle,
    }));
    return {
        section: {
            id: 'bandcamp-discover',
            title: bandcampTextKey('explore.discover'),
            items,
            ...(parsed.hasMore && parsed.nextCursor ? { moreCursor: `disc:${parsed.nextCursor}` } : {}),
        },
        nextCursor: parsed.hasMore && parsed.nextCursor ? `disc:${parsed.nextCursor}` : undefined,
    };
};

const fetchBandcampFuzzyFallback = async (query: string) => {
    const transport = requireTransport();
    const res = await transport.request({
        method: 'GET',
        url: `${BANDCAMP_ORIGIN}/api/fuzzysearch/2/app_autocomplete?q=${encodeURIComponent(query)}&param_with_locations=true`,
        headers: {
            Accept: 'application/json',
        },
        includeAuth: true,
    });
    if (!res.ok || !res.bodyText.trim().startsWith('{')) {
        return { songs: [], albums: [], artists: [], hasMore: false };
    }
    return parseBandcampFuzzySearchJson(res.bodyText);
};

const fetchBandcampElasticFallback = async (query: string, filter: 't' | 'a') => {
    const transport = requireTransport();
    for (const fullPage of [false, true]) {
        const res = await transport.request({
            method: 'POST',
            url: `${BANDCAMP_ORIGIN}/api/bcsearch_public_api/1/autocomplete_elastic`,
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                Origin: BANDCAMP_ORIGIN,
                Referer: `${BANDCAMP_ORIGIN}/`,
            },
            body: JSON.stringify({
                search_text: query,
                search_filter: filter,
                full_page: fullPage,
                fan_id: null,
            }),
            includeAuth: true,
        });
        if (!res.ok || isBandcampFastlyChallengeHtml(res.bodyText) || !res.bodyText.trim().startsWith('{')) {
            continue;
        }
        const parsed = parseBandcampElasticSearchJson(res.bodyText);
        if ((filter === 't' && parsed.songs.length > 0) || (filter === 'a' && parsed.albums.length > 0)) {
            return parsed;
        }
    }
    return { songs: [], albums: [], artists: [], hasMore: false };
};

const hydrateTracksFromMatchedAlbums = async (
    albums: readonly FoliumSourceCollection[],
    limit: number,
    maxAlbums = 3,
): Promise<FoliumSourceSong[]> => {
    const targets = albums
        .map(album => (typeof album.data?.itemUrl === 'string' ? album.data.itemUrl : ''))
        .filter(Boolean)
        .slice(0, maxAlbums);
    if (targets.length === 0) return [];
    const settled = await Promise.allSettled(targets.map(url => fetchTralbumPage(url)));
    const seen = new Set<string>();
    const tracks: FoliumSourceSong[] = [];
    for (const entry of settled) {
        if (entry.status !== 'fulfilled' || !entry.value) continue;
        for (const track of entry.value.tracks) {
            if (seen.has(track.id)) continue;
            seen.add(track.id);
            tracks.push(track);
            if (tracks.length >= limit) return tracks;
        }
    }
    return tracks;
};

const fetchMusicFeedSection = async (
    summary: BandcampCollectionSummary,
    olderThan?: string,
): Promise<{ section: FoliumSourceExploreSection; nextCursor?: string }> => {
    const transport = requireTransport();
    const profileUrl = summary.profileUrl ?? `${BANDCAMP_ORIGIN}/${encodeURIComponent(summary.username)}`;
    const feedUrl = `${profileUrl}/feed`;
    const headers = {
        Accept: 'text/html,application/xhtml+xml',
        Referer: `${BANDCAMP_ORIGIN}/`,
        'User-Agent': BANDCAMP_DESKTOP_USER_AGENT,
    };
    let parsed: BandcampMusicFeedPage = { items: [], hasMore: false };
    let updatesBefore = olderThan;
    let crumb = cachedFeedCrumb?.fanId === summary.fanId ? cachedFeedCrumb.value : undefined;
    if (!olderThan) {
        crumb = undefined;
        const res = await transport.request({ method: 'GET', url: feedUrl, headers, includeAuth: true });
        if (isBandcampFastlyChallengeHtml(res.bodyText)) {
            console.warn('[Bandcamp] Music Feed requires browser verification', { status: res.status });
            // The HTML page was stopped by Fastly's check; the JSON endpoint may still answer, so ask it once
            // from "now" instead of giving up on the whole feed.
            updatesBefore = String(Math.floor(Date.now() / 1000) + 1);
        } else if (!res.ok) {
            throw bandcampError(res.status === 401 || res.status === 403 ? 'auth-required' : 'network',
                `Bandcamp Music Feed failed (${res.status})`, { httpStatus: res.status || undefined });
        } else {
            parsed = parseMusicFeedHtml(res.bodyText, feedSubtitles());
            if (parsed.fanId && parsed.fanId !== summary.fanId) {
                throw bandcampError('auth-required', 'Bandcamp Music Feed account changed');
            }
            if (!parsed.crumb && !parsed.items.length) {
                const profile = await transport.request({ method: 'GET', url: profileUrl, headers, includeAuth: true }).catch(() => null);
                if (profile?.ok && !isBandcampFastlyChallengeHtml(profile.bodyText)) {
                    parsed.crumb = parseMusicFeedHtml(profile.bodyText, feedSubtitles()).crumb;
                }
            }
            crumb = parsed.crumb;
            if (!parsed.items.length) updatesBefore = String(Math.floor(Date.now() / 1000) + 1);
        }
    }
    if (updatesBefore) {
        const params = new URLSearchParams({ fan_id: summary.fanId, older_than: updatesBefore });
        if (cachedSummary?.fanId !== summary.fanId) throw bandcampError('auth-required', 'Bandcamp Music Feed account changed');
        if (crumb) params.set('crumb', crumb);
        const res = await transport.request({
            method: 'POST', url: `${BANDCAMP_ORIGIN}/fan_dash_feed_updates`, includeAuth: true,
            headers: {
                ...headers, Accept: 'application/json', Referer: feedUrl,
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'X-Requested-With': 'XMLHttpRequest',
            },
            body: params.toString(),
        });
        if (res.ok && !isBandcampFastlyChallengeHtml(res.bodyText)) {
            parsed = parseMusicFeedUpdates(res.bodyText, feedSubtitles());
        } else {
            throw bandcampError('network', `Bandcamp Music Feed page failed (${res.status})`, { httpStatus: res.status || undefined });
        }
    }
    if (cachedSummary?.fanId !== summary.fanId) throw bandcampError('auth-required', 'Bandcamp Music Feed account changed');
    if (!olderThan) cachedFeedCrumb = crumb ? { fanId: summary.fanId, value: crumb } : null;
    rememberCollections(parsed.items.map(entry => entry.collection));
    for (const { featuredSong } of parsed.items) {
        if (featuredSong) {
            rememberSongs([{ ...featuredSong, data: { ...featuredSong.data, feedFetchedAt: Date.now() } }]);
        }
    }
    const items: FoliumSourceExploreItem[] = parsed.items.map(entry => ({
        kind: 'collection',
        collection: entry.collection,
        subtitle: entry.subtitle,
    }));
    const nextCursor = parsed.hasMore && parsed.oldestStoryDate ? `mf:${parsed.oldestStoryDate}` : undefined;
    return {
        section: {
            id: 'bandcamp-music-feed',
            title: bandcampTextKey('explore.musicFeed'),
            items,
            ...(nextCursor ? { moreCursor: nextCursor } : {}),
        },
        nextCursor,
    };
};

/** Builds the Bandcamp Folium 2 source definition. */
export const createBandcampSource = (): FoliumSourceDef => ({
    id: 'bandcamp',
    displayName: bandcampTextKey('name'),
    shortName: bandcampTextKey('shortName'),
    mark: { letter: 'B', color: '#1da0c3' },

    getAvailability: () => (
        bandcampEnv().transport
            ? { configured: true }
            : { configured: false, reason: 'runtime-unavailable' }
    ),

    capabilities: {
        'covers@1': bandcampCovers,

        'search@1': {
            access: 'anonymous',

            async searchSongs(query, limit, offset): Promise<FoliumSourcePage<FoliumSourceSong>> {
                const cleanQuery = query.trim();
                if (!cleanQuery) return { items: [], hasMore: false, nextOffset: offset };
                const pageSize = Math.max(1, limit);
                const pageNo = Math.floor(Math.max(0, offset) / pageSize) + 1;
                const transport = requireTransport();
                const res = await transport.request({
                    method: 'GET',
                    url: `${BANDCAMP_ORIGIN}/search?q=${encodeURIComponent(cleanQuery)}&item_type=t&page=${pageNo}`,
                    headers: {
                        Accept: 'text/html,application/xhtml+xml',
                        Referer: `${BANDCAMP_ORIGIN}/`,
                    },
                    includeAuth: true,
                });
                let parsed = (res.ok && !isBandcampFastlyChallengeHtml(res.bodyText))
                    ? parseBandcampSearchHtml(res.bodyText)
                    : { songs: [], albums: [], artists: [], hasMore: false };
                if (parsed.songs.length === 0 && pageNo === 1) {
                    // 1. Public Elastic track search returns real playable `type: "t"` tracks even anonymously.
                    const elastic = await fetchBandcampElasticFallback(cleanQuery, 't').catch(() => ({ songs: [], albums: [], artists: [], hasMore: false }));
                    if (elastic.songs.length > 0) {
                        parsed = elastic;
                    } else {
                        // 2. Fuzzy autocomplete (bands/albums + rare tracks); if only albums return, hydrate tracks
                        // from the top matched album subdomains (which bypass bandcamp.com apex Fastly challenges).
                        const fallback = await fetchBandcampFuzzyFallback(cleanQuery).catch(() => ({ songs: [], albums: [], artists: [], hasMore: false }));
                        if (fallback.songs.length > 0) {
                            parsed = fallback;
                        } else if (fallback.albums.length > 0) {
                            const hydratedSongs = await hydrateTracksFromMatchedAlbums(fallback.albums, limit);
                            if (hydratedSongs.length > 0) {
                                parsed = { songs: hydratedSongs, albums: fallback.albums, artists: fallback.artists, hasMore: false };
                            }
                        }
                        if (parsed.songs.length === 0 && !res.ok) {
                            throw bandcampError('network', res.errorMessage || `Bandcamp search failed (${res.status})`, { httpStatus: res.status || undefined });
                        }
                    }
                } else if (!res.ok) {
                    throw bandcampError('network', res.errorMessage || `Bandcamp search failed (${res.status})`, { httpStatus: res.status || undefined });
                }
                rememberSongs(parsed.songs);
                const sliced = parsed.songs.slice(0, Math.max(0, limit));
                return {
                    items: sliced,
                    hasMore: parsed.hasMore && sliced.length > 0,
                    nextOffset: sliced.length > 0 ? pageNo * pageSize : offset,
                };
            },

            async searchAlbums(query, limit, offset): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                const cleanQuery = query.trim();
                if (!cleanQuery) return { items: [], hasMore: false, nextOffset: offset };
                const pageSize = Math.max(1, limit);
                const pageNo = Math.floor(Math.max(0, offset) / pageSize) + 1;
                const transport = requireTransport();
                const res = await transport.request({
                    method: 'GET',
                    url: `${BANDCAMP_ORIGIN}/search?q=${encodeURIComponent(cleanQuery)}&item_type=a&page=${pageNo}`,
                    headers: {
                        Accept: 'text/html,application/xhtml+xml',
                        Referer: `${BANDCAMP_ORIGIN}/`,
                    },
                    includeAuth: true,
                });
                let parsed = (res.ok && !isBandcampFastlyChallengeHtml(res.bodyText))
                    ? parseBandcampSearchHtml(res.bodyText)
                    : { songs: [], albums: [], artists: [], hasMore: false };
                if (parsed.albums.length === 0 && pageNo === 1) {
                    const fallback = await fetchBandcampFuzzyFallback(cleanQuery).catch(() => ({ songs: [], albums: [], artists: [], hasMore: false }));
                    if (fallback.albums.length > 0) {
                        parsed = fallback;
                    } else {
                        const elastic = await fetchBandcampElasticFallback(cleanQuery, 'a').catch(() => ({ songs: [], albums: [], artists: [], hasMore: false }));
                        if (elastic.albums.length > 0) {
                            parsed = elastic;
                        } else if (!res.ok) {
                            throw bandcampError('network', res.errorMessage || `Bandcamp album search failed (${res.status})`, { httpStatus: res.status || undefined });
                        }
                    }
                } else if (!res.ok) {
                    throw bandcampError('network', res.errorMessage || `Bandcamp album search failed (${res.status})`, { httpStatus: res.status || undefined });
                }
                rememberCollections(parsed.albums);
                const sliced = parsed.albums.slice(0, Math.max(0, limit));
                return {
                    items: sliced,
                    hasMore: parsed.hasMore && sliced.length > 0,
                    nextOffset: sliced.length > 0 ? pageNo * pageSize : offset,
                };
            },
        },

        'songs@1': {
            access: 'anonymous',

            async getSong(id): Promise<FoliumSourceSong | null> {
                const cached = songCache.get(id);
                if (cached) return cached;
                const urlPrefix = /^bc:url:(.+)$/.exec(id);
                if (!urlPrefix) return null;
                const pageUrl = decodeURIComponent(urlPrefix[1]);
                const parsed = await fetchTralbumPage(pageUrl);
                return parsed?.tracks[0] ?? null;
            },

            getPageUrl(song): string | null {
                return resolveSongPageUrl(song) || null;
            },
        },

        'playback.audio@1': {
            audioQualityLevels: ['standard'],

            async getAudioSource(song) {
                const cached = songCache.get(song.id)?.data;
                if (typeof cached?.streamUrl === 'string' && typeof cached.feedFetchedAt === 'number') {
                    const expiresAt = cached.feedFetchedAt + 60_000;
                    if (expiresAt > Date.now()) return { url: cached.streamUrl, quality: 'standard', expiresAt };
                }
                const pageUrl = resolveSongPageUrl(song);
                if (!pageUrl) {
                    throw bandcampError('not-playable', 'Bandcamp track page URL is missing');
                }
                // Refresh signed audio from the release page when the feed supplied no recent stream.
                const parsed = await fetchTralbumPage(pageUrl);
                if (!parsed) {
                    throw bandcampError('invalid-response', 'Could not parse Bandcamp track metadata');
                }
                const trackId = typeof song.data?.trackId === 'string' ? song.data.trackId : '';
                const matchedUrl = parsed.streamUrlByTrackId[song.id]
                    || (trackId ? parsed.streamUrlByTrackId[trackId] : '')
                    || (parsed.tracks.length === 1 ? Object.values(parsed.streamUrlByTrackId)[0] : '')
                    || parsed.tracks.find(candidate => candidate.title.toLowerCase() === song.title.toLowerCase())
                        && parsed.streamUrlByTrackId[parsed.tracks.find(candidate => candidate.title.toLowerCase() === song.title.toLowerCase())!.id];
                if (!matchedUrl) {
                    throw bandcampError('not-playable', 'No streamable mp3-128 audio URL was found for this Bandcamp track');
                }
                return {
                    url: matchedUrl,
                    quality: 'standard',
                    expiresAt: Date.now() + STREAM_TTL_MS,
                };
            },
        },

        'lyrics@1': {
            access: 'anonymous',

            async getLyrics(song) {
                const cached = lyricsCache.get(song.id);
                if (cached !== undefined) {
                    const formatted = formatBandcampPlainLyrics(cached);
                    return formatted ? { main: { format: 'lrc', text: formatted }, isPureMusic: false } : null;
                }
                const pageUrl = resolveSongPageUrl(song);
                if (!pageUrl) return null;
                try {
                    const parsed = await fetchTralbumPage(pageUrl);
                    const rawLyrics = parsed?.lyricsByTrackId[song.id] ?? null;
                    lyricsCache.set(song.id, rawLyrics);
                    const formatted = formatBandcampPlainLyrics(rawLyrics);
                    return formatted ? { main: { format: 'lrc', text: formatted }, isPureMusic: false } : null;
                } catch {
                    return null;
                }
            },
        },

        'auth@1': {
            async getLoginStatus(): Promise<FoliumSourceUser | null> {
                const transport = requireTransport();
                const auth = await transport.getAuthStatus();
                const nextFingerprint: BandcampAuthFingerprint = {
                    hasCookie: auth.hasCookie,
                    updatedAt: auth.updatedAt ?? null,
                };
                loginStatusAuthSnapshot = nextFingerprint;

                const fingerprintChanged = observedAuthFingerprint === null
                    ? nextFingerprint.hasCookie
                    : !isSameAuthFingerprint(observedAuthFingerprint, nextFingerprint);
                if (fingerprintChanged) {
                    clearBandcampAccountCaches();
                    observedAuthFingerprint = nextFingerprint;
                    observedAccountId = null;
                } else if (observedAuthFingerprint === null) {
                    observedAuthFingerprint = nextFingerprint;
                }

                const summary = await fetchCollectionSummary(auth);
                if (!summary) {
                    if (observedAccountId !== null) {
                        clearBandcampAccountCaches();
                        observedAccountId = null;
                    }
                    return null;
                }
                if (observedAccountId !== null && observedAccountId !== summary.fanId) {
                    clearBandcampAccountCaches({ keepSummary: true });
                }
                observedAccountId = summary.fanId;
                return {
                    id: summary.fanId,
                    nickname: summary.name || summary.username,
                    ...(summary.avatarUrl ? { avatarUrl: summary.avatarUrl } : {}),
                };
            },

            async logout(): Promise<void> {
                const transport = requireTransport();
                loginStatusAuthSnapshot = null;
                observedAuthFingerprint = null;
                observedAccountId = null;
                await transport.clearAuth();
                clearBandcampAccountCaches();
            },

            showsKeptAccountAtStart: true,

            async signInRanOut(): Promise<void> {
                clearBandcampAccountCaches();
                const snapshot = loginStatusAuthSnapshot;
                loginStatusAuthSnapshot = null;
                observedAccountId = null;
                const transport = bandcampEnv().transport;
                if (!transport) return;
                try {
                    if (snapshot !== null) {
                        const current = await transport.getAuthStatus();
                        const currentUpdatedAt = current.updatedAt ?? null;
                        if (
                            current.hasCookie !== snapshot.hasCookie
                            || currentUpdatedAt !== snapshot.updatedAt
                        ) {
                            console.info('[Bandcamp] Auth credentials changed during login check; skipping clearAuth');
                            return;
                        }
                        if (!current.hasCookie) {
                            observedAuthFingerprint = { hasCookie: false, updatedAt: currentUpdatedAt };
                            return;
                        }
                    }
                    await transport.clearAuth();
                    observedAuthFingerprint = { hasCookie: false, updatedAt: null };
                } catch (error) {
                    console.warn('[Bandcamp] Failed to clear persisted auth after sign-in expired', error);
                }
            },

            getLoginTexts: () => ({
                title: bandcampTextKey('login.title'),
                note: bandcampTextKey('login.note'),
            }),

            getLoginForm: () => ({
                fields: [
                    {
                        key: 'cookie',
                        type: 'password',
                        label: bandcampTextKey('login.cookieLabel'),
                        placeholder: bandcampTextKey('login.cookiePlaceholder'),
                        required: true,
                    },
                ],
                submitLabel: bandcampTextKey('login.submit'),
                note: bandcampTextKey('login.formNote'),
                errors: {
                    'auth-required': bandcampTextKey('login.invalidCookie'),
                },
            }),

            async submitLoginForm(values): Promise<FoliumSourceUser> {
                const cookie = String(values.cookie ?? '').trim();
                if (!cookie) {
                    throw bandcampError('auth-required', 'Bandcamp cookie is required');
                }
                const transport = requireTransport();
                await transport.saveCookie(cookie);
                const auth = await transport.getAuthStatus();
                clearBandcampAccountCaches();
                let summary: BandcampCollectionSummary | null;
                try {
                    summary = await fetchCollectionSummary(auth);
                    if (!summary) {
                        throw bandcampError('auth-required', 'Bandcamp cookie could not be verified');
                    }
                } catch (error) {
                    clearBandcampAccountCaches();
                    observedAuthFingerprint = null;
                    observedAccountId = null;
                    try {
                        await transport.clearAuth();
                    } catch (clearError) {
                        console.warn('[Bandcamp] Failed to roll back unverified cookie after login check failed', clearError);
                    }
                    throw error;
                }
                observedAuthFingerprint = {
                    hasCookie: auth.hasCookie,
                    updatedAt: auth.updatedAt ?? null,
                };
                observedAccountId = summary.fanId;
                return {
                    id: summary.fanId,
                    nickname: summary.name || summary.username,
                    ...(summary.avatarUrl ? { avatarUrl: summary.avatarUrl } : {}),
                };
            },

            async startLogin(): Promise<string> {
                const key = `bc_login_${++loginSessionCounter}`;
                loginSessions.set(key, { state: { state: 'waiting' } });
                return key;
            },

            opensLoginPageItself: () => true,

            async openLoginPage(key): Promise<void> {
                const transport = requireTransport();
                const result = await transport.openWebLogin();
                if (result.status === 'authenticated' && result.hasCookie) {
                    clearBandcampAccountCaches();
                    observedAuthFingerprint = null;
                    observedAccountId = null;
                    loginSessions.set(key, { state: { state: 'confirmed' } });
                } else if (result.status === 'cancelled') {
                    loginSessions.set(key, { state: { state: 'expired', failure: { case: 'browser-closed-early' } } });
                } else {
                    const { message, failure } = buildBandcampWebLoginFailure(result);
                    loginSessions.set(key, { state: { state: 'error', message, failure } });
                }
            },

            async checkLogin(key): Promise<FoliumSourceLoginState> {
                return loginSessions.get(key)?.state ?? { state: 'expired' };
            },

            async cancelLogin(key): Promise<void> {
                loginSessions.delete(key);
            },
        },

        'library@1': {
            async getUserPlaylists(): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                // Bandcamp does not have user playlists; return an empty list while omitting catalog.getPlaylistTracks.
                return { items: [], hasMore: false, nextOffset: 0 };
            },

            async getUserAlbums(userId, limit, offset): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                const fanId = String(userId || cachedSummary?.fanId || '').trim();
                if (!fanId) return { items: [], hasMore: false, nextOffset: offset };

                const now = Date.now();
                let session = cachedAlbumSession;
                const isFreshSession = Boolean(
                    session
                    && session.userId === fanId
                    && now - session.fetchedAt < COLLECTION_CACHE_TTL_MS,
                );
                if (!isFreshSession || !session) {
                    session = createUserAlbumsSession(fanId, now);
                    cachedAlbumSession = session;
                }

                const safeOffset = Math.max(0, offset);
                const safeLimit = Math.max(0, limit);
                const targetCount = safeOffset + safeLimit;
                const hadFetchedBefore = session.collection.pagesFetched > 0 || session.wishlist.pagesFetched > 0;
                await ensureAlbumSessionTarget(session, targetCount);
                session.initialized = true;

                const purchased = annotateStreamItems(fanId, session.collection);
                const wishlist = annotateStreamItems(fanId, session.wishlist);
                if (!hadFetchedBefore && (session.collection.pagesFetched > 0 || session.wishlist.pagesFetched > 0)) {
                    console.log('[Bandcamp] Fan library loaded', {
                        collectionCount: purchased.items.length,
                        collectionTotal: purchased.total,
                        wishlistCount: wishlist.items.length,
                        wishlistTotal: wishlist.total,
                    });
                }

                // Interleave purchased and wishlist entries deterministically so first-page callers
                // always see both groups immediately even when Collection exceeds 100 releases.
                const combined = interleaveCollections(purchased.items, wishlist.items);
                const sliced = combined.slice(safeOffset, safeOffset + safeLimit);
                const hasMoreUpstream = session.collection.hasMore || session.wishlist.hasMore;
                const total = hasMoreUpstream
                    ? Math.max(combined.length, purchased.total + wishlist.total)
                    : combined.length;
                return {
                    items: sliced,
                    total,
                    hasMore: safeOffset + sliced.length < combined.length || hasMoreUpstream,
                    nextOffset: safeOffset + sliced.length,
                };
            },
        },

        'catalog@1': {
            async getAlbumTracks(id, limit = 100, offset = 0, collection): Promise<FoliumSourcePage<FoliumSourceSong>> {
                const parsed = await resolveAlbumTralbum(id, collection);
                if (!parsed) {
                    return { items: [], hasMore: false, nextOffset: offset };
                }
                const sliced = parsed.tracks.slice(offset, offset + limit);
                return {
                    items: sliced,
                    total: parsed.tracks.length,
                    hasMore: offset + sliced.length < parsed.tracks.length,
                    nextOffset: offset + sliced.length,
                };
            },

            async getAlbumDetail(id, collection): Promise<FoliumSourceCollection | null> {
                const parsed = await resolveAlbumTralbum(id, collection);
                if (!parsed) return collection ?? null;
                const hint = collection?.data?.featuredTrack;
                const preferredId = hint && typeof hint === 'object' && !Array.isArray(hint) ? hint.id : undefined;
                const playable = parsed.tracks.filter(track => parsed.streamUrlByTrackId[track.id]);
                const featured = playable.find(track => track.id === preferredId) ?? playable.at(0);
                return {
                    ...(collection ?? {}),
                    id: collection?.id || parsed.id,
                    type: 'album',
                    name: parsed.title,
                    ...(parsed.coverUrl ? { coverUrl: parsed.coverUrl } : {}),
                    artists: [{ id: parsed.artistId, name: parsed.artist, ref: Boolean(parsed.artistId) }],
                    ...(parsed.about ? { description: parsed.about } : {}),
                    trackCount: parsed.tracks.length,
                    ...(parsed.publishedAt !== undefined ? { publishedAt: parsed.publishedAt } : {}),
                    data: {
                        ...(collection?.data ?? {}),
                        itemUrl: parsed.url,
                        itemType: parsed.itemType,
                        ...(featured ? { featuredTrack: {
                            id: featured.id, title: featured.title, pageUrl: resolveSongPageUrl(featured),
                            albumId: id, albumName: parsed.title, artistName: featured.artists[0]?.name ?? parsed.artist,
                            ...(featured.durationMs !== undefined ? { durationMs: featured.durationMs } : {}),
                            ...(featured.coverUrl ? { coverUrl: featured.coverUrl } : {}),
                            trackNumber: parsed.tracks.indexOf(featured) + 1,
                        } } : { featuredTrack: null }),
                    },
                };
            },
        },

        'explore@1': {
            async getFeed(cursor) {
                if (cursor?.startsWith('disc3:')) {
                    const { section, nextCursor } = await fetchDiscoverSection(cursor);
                    return { sections: [section], ...(nextCursor ? { nextCursor } : {}), refreshReadsAnew: true };
                }
                if (cursor?.startsWith('disc:')) {
                    const { section, nextCursor } = await fetchDiscoverSection(cursor.slice(5));
                    return { sections: [section], ...(nextCursor ? { nextCursor } : {}), refreshReadsAnew: true };
                }
                if (cursor?.startsWith('mf:')) {
                    const summary = cachedSummary ?? await fetchCollectionSummary();
                    if (summary) {
                        const { section, nextCursor } = await fetchMusicFeedSection(summary, cursor.slice(3));
                        return { sections: [section], ...(nextCursor ? { nextCursor } : {}), refreshReadsAnew: true };
                    }
                }

                const summary = cachedSummary ?? await fetchCollectionSummary().catch(() => null);
                if (summary) {
                    const [music, discover] = await Promise.allSettled([
                        fetchMusicFeedSection(summary), fetchDiscoverSection(),
                    ]);
                    const pages = [music, discover].flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
                    if (!pages.length && discover.status === 'rejected') throw discover.reason;
                    const nextCursor = pages.find(page => page.nextCursor)?.nextCursor;
                    return { sections: pages.map(page => page.section), ...(nextCursor ? { nextCursor } : {}), refreshReadsAnew: true };
                }

                const { section, nextCursor } = await fetchDiscoverSection();
                return {
                    sections: [section],
                    ...(nextCursor ? { nextCursor } : {}),
                    refreshReadsAnew: true,
                };
            },

            async getSectionItems(cursor) {
                if (cursor.startsWith('mf:')) {
                    const summary = cachedSummary ?? await fetchCollectionSummary();
                    if (!summary) throw bandcampError('auth-required', 'Bandcamp Music Feed requires sign-in');
                    const { section, nextCursor } = await fetchMusicFeedSection(summary, cursor.slice(3));
                    return { items: section.items, ...(nextCursor ? { moreCursor: nextCursor } : {}) };
                }
                if (cursor.startsWith('disc3:')) {
                    const { section, nextCursor } = await fetchDiscoverSection(cursor);
                    return { items: section.items, ...(nextCursor ? { moreCursor: nextCursor } : {}) };
                }
                const discoverCursor = cursor.startsWith('disc:') ? cursor.slice(5) : cursor;
                const { section, nextCursor } = await fetchDiscoverSection(discoverCursor);
                return { items: section.items, ...(nextCursor ? { moreCursor: nextCursor } : {}) };
            },
        },
    },
});
