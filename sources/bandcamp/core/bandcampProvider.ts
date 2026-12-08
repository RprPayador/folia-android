import type {
    FoliumSourceCollection,
    FoliumSourceDef,
    FoliumSourceExploreItem,
    FoliumSourceExploreSection,
    FoliumSourceLoginState,
    FoliumSourcePage,
    FoliumSourceSong,
    FoliumSourceUser,
} from '@folia/folium';
import { bandcampCovers } from './bandcampCovers';
import { bandcampEnv, bandcampError, bandcampTextKey, bandcampTranslate, type BandcampTransport } from './bandcampEnv';
import {
    formatBandcampPlainLyrics,
    normalizeBandcampUrl,
    parseBandcampFuzzySearchJson,
    parseBandcampSearchHtml,
    parseCollectionSummary,
    parseDiscoverResponse,
    parseFanCollectionItems,
    parseMusicFeedHtml,
    parseMusicFeedUpdates,
    parseTralbumHtml,
    type BandcampCollectionSummary,
    type BandcampFeedSubtitleBuilder,
    type BandcampParsedTralbum,
} from './bandcampParsers';

// Bandcamp Folium 2 source definition: anonymous search/Discover/playback plus authenticated Collection, Wishlist, and Music Feed.

const BANDCAMP_ORIGIN = 'https://bandcamp.com';
const STREAM_TTL_MS = 25 * 60 * 1000;
const COLLECTION_CACHE_TTL_MS = 60 * 1000;

interface LoginSessionRecord {
    state: FoliumSourceLoginState;
}

let cachedSummary: BandcampCollectionSummary | null = null;
let cachedFeedCrumb: string | null = null;
let cachedUserAlbums: { userId: string; fetchedAt: number; items: FoliumSourceCollection[] } | null = null;
const collectionUrlIndex = new Map<string, string>();
const songCache = new Map<string, FoliumSourceSong>();
const lyricsCache = new Map<string, string | null>();
const loginSessions = new Map<string, LoginSessionRecord>();
let loginSessionCounter = 0;

export const resetBandcampRuntimeCache = (): void => {
    cachedSummary = null;
    cachedFeedCrumb = null;
    cachedUserAlbums = null;
    collectionUrlIndex.clear();
    songCache.clear();
    lyricsCache.clear();
    loginSessions.clear();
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

const rememberParsedTralbum = (parsed: BandcampParsedTralbum): void => {
    if (parsed.url) {
        collectionUrlIndex.set(parsed.id, parsed.url);
    }
    for (const track of parsed.tracks) {
        songCache.set(track.id, track);
        if (Object.prototype.hasOwnProperty.call(parsed.lyricsByTrackId, track.id)) {
            lyricsCache.set(track.id, parsed.lyricsByTrackId[track.id] || null);
        }
    }
};

const fetchTralbumPage = async (rawUrl: string): Promise<BandcampParsedTralbum | null> => {
    const url = normalizeBandcampUrl(rawUrl);
    if (!url) return null;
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
    if (parsed) {
        rememberParsedTralbum(parsed);
    }
    return parsed;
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
    return '';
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

const fetchCollectionSummary = async (): Promise<BandcampCollectionSummary | null> => {
    const transport = requireTransport();
    const auth = await transport.getAuthStatus();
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
    if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
            cachedSummary = null;
            return null;
        }
        throw bandcampError('network', res.errorMessage || `Bandcamp account request failed (${res.status})`, { httpStatus: res.status || undefined });
    }
    const summary = parseCollectionSummary(res.bodyText);
    cachedSummary = summary;
    return summary;
};

const fetchFanItems = async (
    fanId: string,
    endpoint: 'collection_items' | 'wishlist_items',
    group: 'collection' | 'wishlist',
    count: number,
): Promise<FoliumSourceCollection[]> => {
    const transport = requireTransport();
    const olderThanToken = `${Math.floor(Date.now() / 1000) + 86_400}:9999999999:a::`;
    const res = await transport.request({
        method: 'POST',
        url: `${BANDCAMP_ORIGIN}/api/fancollection/1/${endpoint}`,
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Referer: `${BANDCAMP_ORIGIN}/`,
        },
        body: JSON.stringify({
            fan_id: Number(fanId),
            older_than_token: olderThanToken,
            count: Math.max(20, Math.min(100, count)),
        }),
        includeAuth: true,
    });
    if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
            throw bandcampError('auth-required', 'Bandcamp sign-in expired', { httpStatus: res.status });
        }
        return [];
    }
    const page = parseFanCollectionItems(res.bodyText, group);
    rememberCollections(page.items);
    return page.items;
};

const fetchDiscoverSection = async (cursor?: string): Promise<{ section: FoliumSourceExploreSection; nextCursor?: string }> => {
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
    if (!res.ok) {
        throw bandcampError('network', res.errorMessage || `Bandcamp Discover request failed (${res.status})`, { httpStatus: res.status || undefined });
    }
    const parsed = parseDiscoverResponse(res.bodyText);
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

const fetchMusicFeedSection = async (
    summary: BandcampCollectionSummary,
    olderThan?: string,
): Promise<{ section: FoliumSourceExploreSection; nextCursor?: string }> => {
    const transport = requireTransport();
    const subtitles = feedSubtitles();
    if (!olderThan) {
        const res = await transport.request({
            method: 'GET',
            url: `${BANDCAMP_ORIGIN}/${encodeURIComponent(summary.username)}/feed`,
            headers: {
                Accept: 'text/html,application/xhtml+xml',
                Referer: `${BANDCAMP_ORIGIN}/`,
            },
            includeAuth: true,
        });
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                throw bandcampError('auth-required', 'Bandcamp Music Feed requires sign-in', { httpStatus: res.status });
            }
            throw bandcampError('network', res.errorMessage || `Bandcamp Music Feed failed (${res.status})`, { httpStatus: res.status || undefined });
        }
        const parsed = parseMusicFeedHtml(res.bodyText, subtitles);
        if (parsed.crumb) cachedFeedCrumb = parsed.crumb;
        rememberCollections(parsed.items.map(entry => entry.collection));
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
    }

    const params = new URLSearchParams({
        fan_id: summary.fanId,
        older_than: olderThan,
        ...(cachedFeedCrumb ? { crumb: cachedFeedCrumb } : {}),
    });
    const res = await transport.request({
        method: 'POST',
        url: `${BANDCAMP_ORIGIN}/fan_dash_feed_updates`,
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Referer: `${BANDCAMP_ORIGIN}/${encodeURIComponent(summary.username)}/feed`,
            'X-Requested-With': 'XMLHttpRequest',
        },
        body: params.toString(),
        includeAuth: true,
    });
    if (!res.ok) {
        throw bandcampError('network', res.errorMessage || `Bandcamp Music Feed page failed (${res.status})`, { httpStatus: res.status || undefined });
    }
    const parsed = parseMusicFeedUpdates(res.bodyText, subtitles);
    rememberCollections(parsed.items.map(entry => entry.collection));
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
                const pageNo = Math.floor(Math.max(0, offset) / Math.max(1, limit)) + 1;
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
                let parsed = res.ok ? parseBandcampSearchHtml(res.bodyText) : { songs: [], albums: [], artists: [], hasMore: false };
                if (parsed.songs.length === 0 && pageNo === 1) {
                    const fallback = await fetchBandcampFuzzyFallback(cleanQuery).catch(() => ({ songs: [], albums: [], artists: [], hasMore: false }));
                    if (fallback.songs.length > 0) {
                        parsed = fallback;
                    } else if (!res.ok) {
                        throw bandcampError('network', res.errorMessage || `Bandcamp search failed (${res.status})`, { httpStatus: res.status || undefined });
                    }
                } else if (!res.ok) {
                    throw bandcampError('network', res.errorMessage || `Bandcamp search failed (${res.status})`, { httpStatus: res.status || undefined });
                }
                for (const song of parsed.songs) {
                    songCache.set(song.id, song);
                }
                const sliced = parsed.songs.slice(0, limit);
                return {
                    items: sliced,
                    hasMore: parsed.hasMore,
                    nextOffset: offset + sliced.length,
                };
            },

            async searchAlbums(query, limit, offset): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                const cleanQuery = query.trim();
                if (!cleanQuery) return { items: [], hasMore: false, nextOffset: offset };
                const pageNo = Math.floor(Math.max(0, offset) / Math.max(1, limit)) + 1;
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
                let parsed = res.ok ? parseBandcampSearchHtml(res.bodyText) : { songs: [], albums: [], artists: [], hasMore: false };
                if (parsed.albums.length === 0 && pageNo === 1) {
                    const fallback = await fetchBandcampFuzzyFallback(cleanQuery).catch(() => ({ songs: [], albums: [], artists: [], hasMore: false }));
                    if (fallback.albums.length > 0) {
                        parsed = fallback;
                    } else if (!res.ok) {
                        throw bandcampError('network', res.errorMessage || `Bandcamp album search failed (${res.status})`, { httpStatus: res.status || undefined });
                    }
                } else if (!res.ok) {
                    throw bandcampError('network', res.errorMessage || `Bandcamp album search failed (${res.status})`, { httpStatus: res.status || undefined });
                }
                rememberCollections(parsed.albums);
                const sliced = parsed.albums.slice(0, limit);
                return {
                    items: sliced,
                    hasMore: parsed.hasMore,
                    nextOffset: offset + sliced.length,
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
                const pageUrl = resolveSongPageUrl(song);
                if (!pageUrl) {
                    throw bandcampError('not-playable', 'Bandcamp track page URL is missing');
                }
                // Always resolve a fresh signed mp3-128 URL right before playback so expired CDN URLs never fail.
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
                const summary = await fetchCollectionSummary();
                if (!summary) return null;
                return {
                    id: summary.fanId,
                    nickname: summary.name || summary.username,
                    ...(summary.avatarUrl ? { avatarUrl: summary.avatarUrl } : {}),
                };
            },

            async logout(): Promise<void> {
                const transport = requireTransport();
                await transport.clearAuth();
                cachedSummary = null;
                cachedFeedCrumb = null;
                cachedUserAlbums = null;
            },

            signInRanOut(): void {
                cachedSummary = null;
                cachedFeedCrumb = null;
                cachedUserAlbums = null;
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
                const summary = await fetchCollectionSummary();
                if (!summary) {
                    await transport.clearAuth();
                    throw bandcampError('auth-required', 'Bandcamp cookie could not be verified');
                }
                cachedUserAlbums = null;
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
                    cachedUserAlbums = null;
                    loginSessions.set(key, { state: { state: 'confirmed' } });
                } else if (result.status === 'cancelled') {
                    loginSessions.set(key, { state: { state: 'expired', failure: { case: 'browser-closed-early' } } });
                } else {
                    loginSessions.set(key, { state: { state: 'error', message: 'Bandcamp web login did not complete' } });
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
                let combined: FoliumSourceCollection[];
                if (
                    cachedUserAlbums
                    && cachedUserAlbums.userId === fanId
                    && now - cachedUserAlbums.fetchedAt < COLLECTION_CACHE_TTL_MS
                    && offset > 0
                ) {
                    combined = cachedUserAlbums.items;
                } else {
                    const [purchased, wishlist] = await Promise.all([
                        fetchFanItems(fanId, 'collection_items', 'collection', Math.max(limit, 60)),
                        fetchFanItems(fanId, 'wishlist_items', 'wishlist', Math.max(limit, 60)),
                    ]);
                    combined = [...purchased, ...wishlist];
                    cachedUserAlbums = { userId: fanId, fetchedAt: now, items: combined };
                }

                const sliced = combined.slice(offset, offset + limit);
                return {
                    items: sliced,
                    total: combined.length,
                    hasMore: offset + sliced.length < combined.length,
                    nextOffset: offset + sliced.length,
                };
            },
        },

        'catalog@1': {
            async getAlbumTracks(id, limit = 100, offset = 0, collection): Promise<FoliumSourcePage<FoliumSourceSong>> {
                const pageUrl = resolveCollectionUrl(id, collection);
                if (!pageUrl) {
                    return { items: [], hasMore: false, nextOffset: offset };
                }
                const parsed = await fetchTralbumPage(pageUrl);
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
                const pageUrl = resolveCollectionUrl(id, collection);
                if (!pageUrl) return collection ?? null;
                const parsed = await fetchTralbumPage(pageUrl);
                if (!parsed) return collection ?? null;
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
                    },
                };
            },
        },

        'explore@1': {
            async getFeed(cursor) {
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
                    try {
                        const { section, nextCursor } = await fetchMusicFeedSection(summary);
                        if (section.items.length > 0) {
                            return {
                                sections: [section],
                                ...(nextCursor ? { nextCursor } : {}),
                                refreshReadsAnew: true,
                            };
                        }
                        // Brand-new account with empty Music Feed: surface Discover right beneath it.
                        const discover = await fetchDiscoverSection();
                        return {
                            sections: [section, discover.section],
                            ...(discover.nextCursor ? { nextCursor: discover.nextCursor } : {}),
                            refreshReadsAnew: true,
                        };
                    } catch {
                        // Fall back cleanly to public Discover if Music Feed HTML fails.
                    }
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
                    if (!summary) return { items: [] };
                    const { section, nextCursor } = await fetchMusicFeedSection(summary, cursor.slice(3));
                    return { items: section.items, ...(nextCursor ? { moreCursor: nextCursor } : {}) };
                }
                const discoverCursor = cursor.startsWith('disc:') ? cursor.slice(5) : cursor;
                const { section, nextCursor } = await fetchDiscoverSection(discoverCursor);
                return { items: section.items, ...(nextCursor ? { moreCursor: nextCursor } : {}) };
            },
        },
    },
});
