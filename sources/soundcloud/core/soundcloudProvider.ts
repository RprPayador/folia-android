import type {
    FoliumSourceCollection,
    FoliumSourceDef,
    FoliumSourceExploreSection,
    FoliumSourceLoginCase,
    FoliumSourceLoginFailure,
    FoliumSourceLoginState,
    FoliumSourcePage,
    FoliumSourceSong,
    FoliumSourceSongAvailability,
    FoliumSourceUser,
} from '@folia/folium';
import {
    requestSoundCloudApi,
    resetSoundCloudClientIdCache,
    SOUNDCLOUD_API_ORIGIN,
} from './soundcloudClientId';
import { soundcloudCovers } from './soundcloudCovers';
import {
    soundcloudEnv,
    soundcloudError,
    soundcloudTextKey,
    soundcloudTranslate,
    type SoundCloudProxyResponse,
    type SoundCloudTransport,
    type SoundCloudWebLoginResult,
} from './soundcloudEnv';
import {
    curateSoundCloudSelectionSections,
    extractSoundCloudNumericId,
    extractSoundCloudSystemPlaylistUrn,
    parseSoundCloudCharts,
    parseSoundCloudJsonObject,
    parseSoundCloudLibrary,
    parseSoundCloudMediaUrlResponse,
    parseSoundCloudMixedSelections,
    parseSoundCloudPlaylist,
    parseSoundCloudSearchCollections,
    parseSoundCloudSearchTracks,
    parseSoundCloudStream,
    parseSoundCloudTrack,
    parseSoundCloudTrackLikes,
    parseSoundCloudUserObject,
    rankSoundCloudTranscodings,
    readStoredTranscodings,
    SOUNDCLOUD_LIKES_COLLECTION_ID,
    wrapSoundCloudTrackAsCollection,
    type SoundCloudAccountProfile,
    type SoundCloudParsedPlaylistDetail,
} from './soundcloudParsers';

// SoundCloud Folium 2 source definition: anonymous search/Discover/playback (progressive + HLS + Go+ preview)
// plus authenticated Likes, playlists, albums, and curated Mix / Albums / Discoveries / More recommendations.

const STREAM_TTL_MS = 15 * 60 * 1000;
const LIBRARY_CACHE_TTL_MS = 60 * 1000;
const PLAYLIST_CACHE_TTL_MS = 5 * 60 * 1000;
const TRACK_HYDRATE_BATCH_SIZE = 50;
const TRACK_HYDRATE_CONCURRENCY = 4;
const MAX_MIXED_SELECTION_PAGES = 3;
const MAX_SYSTEM_PLAYLIST_CACHE = 120;
const MAX_PLAYLIST_CACHE = 64;

const SENSITIVE_LOGIN_ERROR_PATTERN = /\b(oauth_token|access_token|refresh_token|set-cookie|authorization)\b|bearer\s+\S+|(?:^|[;\s])(?:cookie|identity|token)\s*=/i;

const sanitizeWebLoginErrorMessage = (raw: string | null | undefined): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const collapsed = raw.replace(/\s+/g, ' ').trim();
    if (!collapsed || SENSITIVE_LOGIN_ERROR_PATTERN.test(collapsed)) return undefined;
    return collapsed.length > 200 ? `${collapsed.slice(0, 197)}...` : collapsed;
};

const mapSoundCloudWebLoginCase = (
    result: SoundCloudWebLoginResult,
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
        case 'token_exchange_failed':
        case 'network':
        case 'network_error':
        case 'timeout':
        case 'unreachable':
            return 'unreachable';
        case 'not_configured':
        case 'not_authorized':
        case 'access_denied':
            return 'not-authorized';
        default:
            return 'unknown';
    }
};

const buildSoundCloudWebLoginFailure = (
    result: SoundCloudWebLoginResult,
): { message: string; failure: FoliumSourceLoginFailure } => {
    const code = typeof result.errorCode === 'string' && result.errorCode.trim()
        ? result.errorCode.trim()
        : undefined;
    const safeMessage = sanitizeWebLoginErrorMessage(result.errorMessage);
    const failure: FoliumSourceLoginFailure = {
        case: mapSoundCloudWebLoginCase(result, code),
        ...(code ? { code } : {}),
        ...(safeMessage ? { message: safeMessage } : {}),
    };
    return {
        message: safeMessage ?? 'SoundCloud web login did not complete',
        failure,
    };
};

interface LoginSessionRecord {
    state: FoliumSourceLoginState;
}

interface CachedLibrarySnapshot {
    userId: string;
    fetchedAt: number;
    playlists: FoliumSourceCollection[];
    albums: FoliumSourceCollection[];
}

interface CachedLikesSnapshot {
    userId: string;
    fetchedAt: number;
    tracks: FoliumSourceSong[];
    nextHref?: string;
}

interface CachedHydratedPlaylist {
    fetchedAt: number;
    collection: FoliumSourceCollection;
    tracks: FoliumSourceSong[];
}

let cachedProfile: SoundCloudAccountProfile | null = null;
let cachedLibrary: CachedLibrarySnapshot | null = null;
let cachedLikes: CachedLikesSnapshot | null = null;
const songCache = new Map<string, FoliumSourceSong>();
const systemPlaylistDetailCache = new Map<string, SoundCloudParsedPlaylistDetail>();
const inflightSystemPlaylists = new Map<string, Promise<{ collection: FoliumSourceCollection; tracks: FoliumSourceSong[] } | null>>();
let systemPlaylistCacheEpoch = 0;
const playlistDetailCache = new Map<string, CachedHydratedPlaylist>();
const inflightPlaylists = new Map<string, Promise<{ collection: FoliumSourceCollection; tracks: FoliumSourceSong[] } | null>>();
let playlistCacheEpoch = 0;
const exploreCursorUrls = new Map<string, string>();
let exploreCursorCounter = 0;
const loginSessions = new Map<string, LoginSessionRecord>();
let loginSessionCounter = 0;
interface SoundCloudAuthFingerprint {
    hasCookie: boolean;
    updatedAt: number | null;
}

let loginStatusAuthSnapshot: SoundCloudAuthFingerprint | null = null;
let observedAuthFingerprint: SoundCloudAuthFingerprint | null = null;
let observedAccountId: string | null = null;

const clearSystemPlaylistCache = (): void => {
    systemPlaylistCacheEpoch += 1;
    systemPlaylistDetailCache.clear();
    inflightSystemPlaylists.clear();
};

const clearPlaylistCache = (): void => {
    playlistCacheEpoch += 1;
    playlistDetailCache.clear();
    inflightPlaylists.clear();
};

/** Clears account-scoped SoundCloud runtime caches while keeping persisted client_id and login sessions. */
const clearSoundCloudAccountCaches = (options: { keepProfile?: boolean } = {}): void => {
    if (!options.keepProfile) {
        cachedProfile = null;
    }
    cachedLibrary = null;
    cachedLikes = null;
    exploreCursorUrls.clear();
    clearSystemPlaylistCache();
    clearPlaylistCache();
};

const isSameAuthFingerprint = (
    a: SoundCloudAuthFingerprint | null,
    b: SoundCloudAuthFingerprint,
): boolean => (
    a !== null
    && a.hasCookie === b.hasCookie
    && a.updatedAt === b.updatedAt
);

/** Resets all SoundCloud runtime caches (optionally preserving the persisted client_id TTL cache). */
export const resetSoundCloudRuntimeCache = (options: { keepPersistedClientId?: boolean } = {}): void => {
    clearSoundCloudAccountCaches();
    songCache.clear();
    loginSessions.clear();
    loginStatusAuthSnapshot = null;
    observedAuthFingerprint = null;
    observedAccountId = null;
    resetSoundCloudClientIdCache({ keepPersisted: options.keepPersistedClientId });
};

const requireTransport = (): SoundCloudTransport => {
    const transport = soundcloudEnv().transport;
    if (!transport) {
        throw soundcloudError('unavailable', 'SoundCloud transport is not configured in this runtime');
    }
    return transport;
};

const rememberSongs = (songs: readonly FoliumSourceSong[]): void => {
    for (const song of songs) {
        songCache.set(song.id, song);
    }
};

const rememberSystemPlaylistDetails = (details: readonly SoundCloudParsedPlaylistDetail[]): void => {
    for (const detail of details) {
        if (detail.collection.data?.isSystemPlaylist !== true) continue;
        const urn = (typeof detail.collection.data?.systemPlaylistUrn === 'string'
            ? detail.collection.data.systemPlaylistUrn.trim()
            : '')
            || extractSoundCloudSystemPlaylistUrn(detail.collection.id);
        if (!urn) continue;
        if (systemPlaylistDetailCache.has(urn)) {
            systemPlaylistDetailCache.delete(urn);
        }
        systemPlaylistDetailCache.set(urn, detail);
        if (systemPlaylistDetailCache.size > MAX_SYSTEM_PLAYLIST_CACHE) {
            const oldest = systemPlaylistDetailCache.keys().next().value;
            if (oldest !== undefined) systemPlaylistDetailCache.delete(oldest);
        }
    }
};

const resolveSystemPlaylistUrn = (id: string, collection?: FoliumSourceCollection): string => {
    const fromData = typeof collection?.data?.systemPlaylistUrn === 'string'
        ? collection.data.systemPlaylistUrn.trim()
        : '';
    if (fromData) return fromData;
    return extractSoundCloudSystemPlaylistUrn(id);
};

const registerExploreCursor = (prefix: 'charts' | 'stream', nextHref: string | undefined): string | undefined => {
    if (!nextHref || !nextHref.startsWith('https://')) return undefined;
    if (prefix === 'stream') {
        const url = URL.canParse(nextHref) ? new URL(nextHref) : null;
        if (url?.origin !== SOUNDCLOUD_API_ORIGIN || url.pathname !== '/stream' || url.username || url.password) return undefined;
    }
    const key = `${prefix}:${++exploreCursorCounter}`;
    exploreCursorUrls.set(key, nextHref);
    // Keep cursor table bounded.
    if (exploreCursorUrls.size > 40) {
        const oldest = exploreCursorUrls.keys().next().value;
        if (oldest !== undefined) exploreCursorUrls.delete(oldest);
    }
    return key;
};

const isHtmlContentType = (contentType: string | undefined): boolean => (
    typeof contentType === 'string' && /\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)
);

const isAuthRequiredError = (error: unknown): boolean => (
    typeof error === 'object'
    && error !== null
    && (error as { code?: unknown }).code === 'auth-required'
);

const fetchAccountProfile = async (
    prefetchedAuth?: { hasCookie: boolean; updatedAt?: number | null },
): Promise<SoundCloudAccountProfile | null> => {
    const transport = requireTransport();
    const auth = prefetchedAuth ?? await transport.getAuthStatus();
    if (!auth.hasCookie) {
        cachedProfile = null;
        return null;
    }
    let res: SoundCloudProxyResponse;
    try {
        res = await requestSoundCloudApi(transport, '/me', {
            includeAuth: true,
            throwOnClientIdRefreshError: true,
        });
    } catch (error) {
        throw soundcloudError(
            'network',
            error instanceof Error ? error.message : 'SoundCloud client_id discovery failed',
            { cause: error },
        );
    }
    if (!res.ok) {
        if (res.status === 401) {
            cachedProfile = null;
            return null;
        }
        if (res.status === 403 && !isHtmlContentType(res.contentType) && parseSoundCloudJsonObject(res.bodyText) !== null) {
            cachedProfile = null;
            return null;
        }
        throw soundcloudError('network', res.errorMessage || `SoundCloud account request failed (${res.status})`, {
            httpStatus: res.status || undefined,
        });
    }
    if (isHtmlContentType(res.contentType)) {
        throw soundcloudError('network', 'SoundCloud account response returned HTML instead of JSON', {
            httpStatus: res.status || undefined,
        });
    }
    const payload = parseSoundCloudJsonObject(res.bodyText);
    if (!payload) {
        throw soundcloudError('network', 'SoundCloud account response was not valid JSON', {
            httpStatus: res.status || undefined,
        });
    }
    const profile = parseSoundCloudUserObject(payload);
    cachedProfile = profile;
    return profile;
};

const fetchTracksBatch = async (numericIds: readonly string[], includeAuth: boolean): Promise<Map<string, FoliumSourceSong>> => {
    const result = new Map<string, FoliumSourceSong>();
    const unique = Array.from(new Set(numericIds.map(id => id.trim()).filter(id => /^\d+$/.test(id))));
    if (unique.length === 0) return result;

    const cachedByNumericId = new Map<string, FoliumSourceSong>();
    const missing: string[] = [];
    for (const nid of unique) {
        const cached = songCache.get(`sc:t:${nid}`);
        if (cached) {
            cachedByNumericId.set(nid, cached);
        } else {
            missing.push(nid);
        }
    }

    const fetchedByNumericId = new Map<string, FoliumSourceSong>();
    if (missing.length > 0) {
        const transport = requireTransport();
        const chunks: string[][] = [];
        for (let i = 0; i < missing.length; i += TRACK_HYDRATE_BATCH_SIZE) {
            chunks.push(missing.slice(i, i + TRACK_HYDRATE_BATCH_SIZE));
        }

        let nextChunkIndex = 0;
        const workerCount = Math.min(TRACK_HYDRATE_CONCURRENCY, chunks.length);
        const runWorker = async (): Promise<void> => {
            while (nextChunkIndex < chunks.length) {
                const chunk = chunks[nextChunkIndex];
                nextChunkIndex += 1;
                const res = await requestSoundCloudApi(
                    transport,
                    `/tracks?ids=${encodeURIComponent(chunk.join(','))}`,
                    { includeAuth, fallbackAnonymousOnAuthFailure: includeAuth },
                );
                if (!res.ok) continue;
                try {
                    const parsed = JSON.parse(res.bodyText) as unknown;
                    if (!Array.isArray(parsed)) continue;
                    for (const rawTrack of parsed) {
                        const song = parseSoundCloudTrack(rawTrack);
                        if (song) {
                            songCache.set(song.id, song);
                            const rawId = typeof song.data?.trackId === 'string' ? song.data.trackId : extractSoundCloudNumericId(song.id);
                            if (rawId) fetchedByNumericId.set(rawId, song);
                        }
                    }
                } catch {
                    // Ignore malformed batch response and continue with already-parsed tracks.
                }
            }
        };
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    }

    for (const nid of unique) {
        const song = cachedByNumericId.get(nid) ?? fetchedByNumericId.get(nid);
        if (song) result.set(nid, song);
    }
    return result;
};

const fetchSingleTrack = async (numericId: string, includeAuth: boolean): Promise<FoliumSourceSong | null> => {
    const transport = requireTransport();
    const res = await requestSoundCloudApi(transport, `/tracks/${encodeURIComponent(numericId)}`, {
        includeAuth,
        fallbackAnonymousOnAuthFailure: includeAuth,
    });
    if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
            throw soundcloudError('auth-required', `SoundCloud track request rejected (${res.status})`, { httpStatus: res.status });
        }
        return null;
    }
    try {
        const song = parseSoundCloudTrack(JSON.parse(res.bodyText));
        if (song) songCache.set(song.id, song);
        return song;
    } catch {
        return null;
    }
};

const fetchUserLibrarySnapshot = async (userId: string): Promise<CachedLibrarySnapshot> => {
    const now = Date.now();
    if (cachedLibrary && cachedLibrary.userId === userId && now - cachedLibrary.fetchedAt < LIBRARY_CACHE_TTL_MS) {
        return cachedLibrary;
    }
    const transport = requireTransport();
    const res = await requestSoundCloudApi(transport, '/me/library/all?limit=100&linked_partitioning=1', {
        includeAuth: true,
    });
    if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
            cachedProfile = null;
            throw soundcloudError('auth-required', 'SoundCloud sign-in expired', { httpStatus: res.status });
        }
        throw soundcloudError('network', res.errorMessage || `SoundCloud library request failed (${res.status})`, {
            httpStatus: res.status || undefined,
        });
    }
    if (isHtmlContentType(res.contentType) || !parseSoundCloudJsonObject(res.bodyText)) {
        throw soundcloudError('network', 'SoundCloud library response was not valid JSON', {
            httpStatus: res.status || undefined,
        });
    }
    const parsed = parseSoundCloudLibrary(res.bodyText);
    const snapshot: CachedLibrarySnapshot = {
        userId,
        fetchedAt: now,
        playlists: parsed.playlists,
        albums: parsed.albums,
    };
    cachedLibrary = snapshot;
    return snapshot;
};

const fetchUserLikesPage = async (userId: string, desiredCount: number): Promise<CachedLikesSnapshot> => {
    const now = Date.now();
    if (
        cachedLikes
        && cachedLikes.userId === userId
        && now - cachedLikes.fetchedAt < LIBRARY_CACHE_TTL_MS
        && (cachedLikes.tracks.length >= desiredCount || !cachedLikes.nextHref)
    ) {
        return cachedLikes;
    }

    const transport = requireTransport();
    let tracks: FoliumSourceSong[] = [];
    let nextHref: string | undefined;

    if (cachedLikes && cachedLikes.userId === userId && now - cachedLikes.fetchedAt < LIBRARY_CACHE_TTL_MS) {
        tracks = [...cachedLikes.tracks];
        nextHref = cachedLikes.nextHref;
    } else {
        const res = await requestSoundCloudApi(
            transport,
            `/users/${encodeURIComponent(userId)}/track_likes?limit=${Math.max(24, Math.min(100, desiredCount))}&linked_partitioning=1`,
            { includeAuth: true },
        );
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                cachedProfile = null;
                throw soundcloudError('auth-required', 'SoundCloud sign-in expired', { httpStatus: res.status });
            }
            throw soundcloudError('network', res.errorMessage || `SoundCloud likes request failed (${res.status})`, {
                httpStatus: res.status || undefined,
            });
        }
        if (isHtmlContentType(res.contentType) || !parseSoundCloudJsonObject(res.bodyText)) {
            throw soundcloudError('network', 'SoundCloud likes response was not valid JSON', {
                httpStatus: res.status || undefined,
            });
        }
        const page = parseSoundCloudTrackLikes(res.bodyText);
        rememberSongs(page.tracks);
        tracks = page.tracks;
        nextHref = page.nextHref;
    }

    let pagesLoaded = 0;
    while (tracks.length < desiredCount && nextHref && pagesLoaded < 4) {
        pagesLoaded += 1;
        const res = await requestSoundCloudApi(transport, nextHref, { includeAuth: true });
        if (!res.ok) {
            nextHref = undefined;
            break;
        }
        const page = parseSoundCloudTrackLikes(res.bodyText);
        rememberSongs(page.tracks);
        tracks.push(...page.tracks);
        nextHref = page.nextHref;
    }

    const snapshot: CachedLikesSnapshot = {
        userId,
        fetchedAt: now,
        tracks,
        nextHref,
    };
    cachedLikes = snapshot;
    return snapshot;
};

const buildLikesCollectionCard = (
    userId: string,
    likesSnapshot: CachedLikesSnapshot,
    profile: SoundCloudAccountProfile | null,
): FoliumSourceCollection => {
    const coverUrl = likesSnapshot.tracks.find(track => Boolean(track.coverUrl))?.coverUrl || profile?.avatarUrl;
    const count = Math.max(profile?.likesCount ?? 0, likesSnapshot.tracks.length);
    return {
        id: SOUNDCLOUD_LIKES_COLLECTION_ID,
        type: 'playlist',
        name: soundcloudTranslate('library.likes') || 'Liked Tracks',
        description: soundcloudTranslate('library.likesDesc') || 'Tracks you liked on SoundCloud',
        ...(coverUrl ? { coverUrl } : {}),
        trackCount: count,
        isOwned: true,
        isLiked: true,
        ...(profile ? { creator: { id: profile.id, nickname: profile.nickname } } : {}),
        data: {
            collectionKind: 'likes',
            userId,
        },
    };
};

const hydratePlaylistDetail = async (
    detail: SoundCloudParsedPlaylistDetail,
    includeAuth: boolean,
): Promise<{ collection: FoliumSourceCollection; tracks: FoliumSourceSong[] }> => {
    rememberSongs(detail.tracks);
    if (detail.missingTrackIds.length === 0) {
        return { collection: detail.collection, tracks: detail.tracks };
    }

    const byNumericId = new Map<string, FoliumSourceSong>();
    for (const track of detail.tracks) {
        const rawId = typeof track.data?.trackId === 'string' ? track.data.trackId : extractSoundCloudNumericId(track.id);
        if (rawId) byNumericId.set(rawId, track);
    }
    const hydrated = await fetchTracksBatch(detail.missingTrackIds, includeAuth);
    for (const [tid, song] of hydrated.entries()) {
        byNumericId.set(tid, song);
    }

    const orderedTracks = detail.orderedTrackIds
        .map(tid => byNumericId.get(tid))
        .filter((song): song is FoliumSourceSong => Boolean(song));

    return {
        collection: {
            ...detail.collection,
            ...(detail.collection.coverUrl || !orderedTracks[0]?.coverUrl ? {} : { coverUrl: orderedTracks[0].coverUrl }),
            trackCount: Math.max(detail.collection.trackCount ?? 0, orderedTracks.length),
        },
        tracks: orderedTracks,
    };
};

const cacheHydratedSystemPlaylist = (
    urn: string,
    hydrated: { collection: FoliumSourceCollection; tracks: FoliumSourceSong[] },
): void => {
    const orderedTrackIds = hydrated.tracks
        .map(track => (typeof track.data?.trackId === 'string' ? track.data.trackId : extractSoundCloudNumericId(track.id)))
        .filter(Boolean);
    rememberSystemPlaylistDetails([
        {
            collection: {
                ...hydrated.collection,
                data: {
                    ...(hydrated.collection.data ?? {}),
                    isSystemPlaylist: true,
                    systemPlaylistUrn: urn,
                },
            },
            tracks: hydrated.tracks,
            orderedTrackIds,
            missingTrackIds: [],
        },
    ]);
};

const fetchSystemPlaylistWithHydratedTracks = async (
    urn: string,
    includeAuth: boolean,
): Promise<{ collection: FoliumSourceCollection; tracks: FoliumSourceSong[] } | null> => {
    const inflightKey = `${includeAuth ? 'auth' : 'anon'}:${urn}`;
    const existing = inflightSystemPlaylists.get(inflightKey);
    if (existing) return await existing;

    const epoch = systemPlaylistCacheEpoch;
    const run = (async (): Promise<{ collection: FoliumSourceCollection; tracks: FoliumSourceSong[] } | null> => {
        const cached = systemPlaylistDetailCache.get(urn);
        if (cached && (cached.tracks.length > 0 || cached.orderedTrackIds.length > 0)) {
            const hydrated = await hydratePlaylistDetail(cached, includeAuth);
            if (hydrated.tracks.length > 0) {
                if (epoch === systemPlaylistCacheEpoch) {
                    cacheHydratedSystemPlaylist(urn, hydrated);
                }
                return hydrated;
            }
        }

        const transport = requireTransport();
        const encodedUrn = encodeURIComponent(urn);
        // Verified against SoundCloud API v2 web client: system-playlists resolve via /system-playlists/:urn.
        let res = await requestSoundCloudApi(
            transport,
            `/system-playlists/${encodedUrn}`,
            { includeAuth, fallbackAnonymousOnAuthFailure: includeAuth },
        );
        if (!res.ok && res.status !== 401 && res.status !== 403) {
            res = await requestSoundCloudApi(
                transport,
                `/playlists/${encodedUrn}?representation=full`,
                { includeAuth, fallbackAnonymousOnAuthFailure: includeAuth },
            );
        }
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                throw soundcloudError('auth-required', `SoundCloud system-playlist request rejected (${res.status})`, {
                    httpStatus: res.status,
                });
            }
            return null;
        }

        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(res.bodyText);
        } catch {
            return null;
        }
        const detail = parseSoundCloudPlaylist(parsedJson);
        if (!detail) return null;

        const hydrated = await hydratePlaylistDetail(detail, includeAuth);
        if (hydrated.tracks.length > 0 && epoch === systemPlaylistCacheEpoch) {
            cacheHydratedSystemPlaylist(urn, hydrated);
        }
        return hydrated;
    })();

    inflightSystemPlaylists.set(inflightKey, run);
    try {
        return await run;
    } finally {
        if (inflightSystemPlaylists.get(inflightKey) === run) {
            inflightSystemPlaylists.delete(inflightKey);
        }
    }
};

const cacheHydratedPlaylist = (
    cacheKey: string,
    hydrated: { collection: FoliumSourceCollection; tracks: FoliumSourceSong[] },
): void => {
    if (playlistDetailCache.has(cacheKey)) {
        playlistDetailCache.delete(cacheKey);
    }
    playlistDetailCache.set(cacheKey, {
        fetchedAt: Date.now(),
        collection: hydrated.collection,
        tracks: hydrated.tracks,
    });
    while (playlistDetailCache.size > MAX_PLAYLIST_CACHE) {
        const oldest = playlistDetailCache.keys().next().value;
        if (oldest === undefined) break;
        playlistDetailCache.delete(oldest);
    }
};

const fetchPlaylistWithHydratedTracks = async (
    numericId: string,
    includeAuth: boolean,
): Promise<{ collection: FoliumSourceCollection; tracks: FoliumSourceSong[] } | null> => {
    const cacheKey = `${includeAuth ? 'auth' : 'anon'}:${numericId}`;
    const cached = playlistDetailCache.get(cacheKey);
    if (cached) {
        if (Date.now() - cached.fetchedAt < PLAYLIST_CACHE_TTL_MS) {
            return { collection: cached.collection, tracks: cached.tracks };
        }
        playlistDetailCache.delete(cacheKey);
    }

    const existing = inflightPlaylists.get(cacheKey);
    if (existing) return await existing;

    const epoch = playlistCacheEpoch;
    const run = (async (): Promise<{ collection: FoliumSourceCollection; tracks: FoliumSourceSong[] } | null> => {
        const transport = requireTransport();
        const res = await requestSoundCloudApi(
            transport,
            `/playlists/${encodeURIComponent(numericId)}?representation=full`,
            { includeAuth, fallbackAnonymousOnAuthFailure: includeAuth },
        );
        if (!res.ok) {
            if (res.status === 401 || res.status === 403) {
                throw soundcloudError('auth-required', `SoundCloud playlist request rejected (${res.status})`, { httpStatus: res.status });
            }
            return null;
        }
        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(res.bodyText);
        } catch {
            return null;
        }
        const detail = parseSoundCloudPlaylist(parsedJson);
        if (!detail) return null;

        const hydrated = await hydratePlaylistDetail(detail, includeAuth);
        if (epoch === playlistCacheEpoch) {
            cacheHydratedPlaylist(cacheKey, hydrated);
        }
        return hydrated;
    })();

    inflightPlaylists.set(cacheKey, run);
    try {
        return await run;
    } finally {
        if (inflightPlaylists.get(cacheKey) === run) {
            inflightPlaylists.delete(cacheKey);
        }
    }
};

const fetchMixedSelectionSections = async (includeAuth: boolean): Promise<FoliumSourceExploreSection[]> => {
    const transport = requireTransport();
    const allSections: FoliumSourceExploreSection[] = [];
    const seenSectionIds = new Set<string>();
    const visitedUrls = new Set<string>();

    let nextTarget: string | undefined = '/mixed-selections?limit=20&linked_partitioning=1';
    for (let pageIndex = 0; pageIndex < MAX_MIXED_SELECTION_PAGES && nextTarget; pageIndex += 1) {
        if (visitedUrls.has(nextTarget)) break;
        visitedUrls.add(nextTarget);

        const res = await requestSoundCloudApi(transport, nextTarget, {
            includeAuth,
            fallbackAnonymousOnAuthFailure: false,
        });
        if (!res.ok) {
            if (includeAuth && (res.status === 401 || res.status === 403)) {
                cachedProfile = null;
                throw soundcloudError('auth-required', 'SoundCloud sign-in expired', { httpStatus: res.status });
            }
            break;
        }

        const parsed = parseSoundCloudMixedSelections(res.bodyText);
        rememberSongs(parsed.tracks);
        rememberSystemPlaylistDetails(parsed.playlistDetails);

        let addedInPage = 0;
        for (const section of parsed.sections) {
            if (seenSectionIds.has(section.id)) continue;
            seenSectionIds.add(section.id);
            allSections.push(section);
            addedInPage += 1;
        }

        const candidateNext = parsed.nextHref && parsed.nextHref.startsWith('https://')
            ? parsed.nextHref
            : undefined;
        if (!candidateNext || addedInPage === 0) break;
        nextTarget = candidateNext;
    }

    return allSections;
};

const fetchStreamFeedSection = async (cursorUrl?: string) => {
    const res = await requestSoundCloudApi(requireTransport(), cursorUrl ?? '/stream?limit=25&linked_partitioning=1', { includeAuth: true });
    if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
            cachedProfile = null;
            throw soundcloudError('auth-required', 'SoundCloud sign-in expired', { httpStatus: res.status });
        }
        throw soundcloudError('network', res.errorMessage || `SoundCloud Feed request failed (${res.status})`, {
            httpStatus: res.status || undefined,
        });
    }
    const parsed = parseSoundCloudStream(res.bodyText, {
        repost: user => soundcloudTranslate('explore.repost', { user }),
        posted: user => soundcloudTranslate('explore.posted', { user }),
    });
    rememberSongs(parsed.tracks);
    const nextCursor = registerExploreCursor('stream', parsed.nextHref);
    return {
        section: {
            id: 'soundcloud-feed',
            title: soundcloudTextKey('explore.streamFeed'),
            items: parsed.items,
            ...(nextCursor ? { moreCursor: nextCursor } : {}),
        },
        nextCursor,
    };
};

const fetchChartsDiscoverSection = async (cursorUrl?: string): Promise<{ section: FoliumSourceExploreSection; nextCursor?: string }> => {
    const transport = requireTransport();
    const target = cursorUrl || '/charts?kind=trending&genre=soundcloud%3Agenres%3Aall-music&limit=24&linked_partitioning=1';
    const res = await requestSoundCloudApi(transport, target, { includeAuth: false });
    if (!res.ok) {
        throw soundcloudError('network', res.errorMessage || `SoundCloud Discover request failed (${res.status})`, {
            httpStatus: res.status || undefined,
        });
    }
    const parsed = parseSoundCloudCharts(res.bodyText);
    rememberSongs(parsed.tracks);
    const nextCursor = registerExploreCursor('charts', parsed.nextHref);
    return {
        section: {
            id: 'soundcloud-discover',
            title: soundcloudTextKey('explore.discover'),
            items: parsed.items,
            ...(nextCursor ? { moreCursor: nextCursor } : {}),
        },
        nextCursor,
    };
};

const resolveSongAvailability = (song: FoliumSourceSong): FoliumSourceSongAvailability => {
    const policy = typeof song.data?.policy === 'string' ? song.data.policy.toUpperCase() : '';
    const previewOnly = song.data?.previewOnly === true || policy === 'SNIP';
    if (policy === 'BLOCK') {
        return { state: 'unknown', reason: 'restricted' };
    }
    if (previewOnly) {
        return {
            state: 'unknown',
            reason: 'restricted',
            label: soundcloudTextKey('previewTag'),
        };
    }
    return { state: 'playable' };
};

/** Builds the SoundCloud Folium 2 source definition. */
export const createSoundCloudSource = (): FoliumSourceDef => ({
    id: 'soundcloud',
    displayName: soundcloudTextKey('name'),
    shortName: soundcloudTextKey('shortName'),
    mark: { letter: 'S', color: '#ff5500' },

    getAvailability: () => (
        soundcloudEnv().transport
            ? { configured: true }
            : { configured: false, reason: 'runtime-unavailable' }
    ),

    capabilities: {
        'covers@1': soundcloudCovers,

        'search@1': {
            access: 'anonymous',

            async searchSongs(query, limit, offset): Promise<FoliumSourcePage<FoliumSourceSong>> {
                const cleanQuery = query.trim();
                if (!cleanQuery) return { items: [], hasMore: false, nextOffset: offset };
                const transport = requireTransport();
                const safeLimit = Math.max(1, Math.min(50, limit));
                const res = await requestSoundCloudApi(
                    transport,
                    `/search/tracks?q=${encodeURIComponent(cleanQuery)}&limit=${safeLimit}&offset=${Math.max(0, offset)}&linked_partitioning=1`,
                    { includeAuth: false },
                );
                if (!res.ok) {
                    throw soundcloudError('network', res.errorMessage || `SoundCloud track search failed (${res.status})`, {
                        httpStatus: res.status || undefined,
                    });
                }
                const parsed = parseSoundCloudSearchTracks(res.bodyText);
                rememberSongs(parsed.items);
                return {
                    items: parsed.items,
                    ...(parsed.total !== undefined ? { total: parsed.total } : {}),
                    hasMore: parsed.hasMore,
                    nextOffset: offset + parsed.items.length,
                };
            },

            async searchAlbums(query, limit, offset): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                const cleanQuery = query.trim();
                if (!cleanQuery) return { items: [], hasMore: false, nextOffset: offset };
                const transport = requireTransport();
                const safeLimit = Math.max(1, Math.min(50, limit));
                const res = await requestSoundCloudApi(
                    transport,
                    `/search/albums?q=${encodeURIComponent(cleanQuery)}&limit=${safeLimit}&offset=${Math.max(0, offset)}&linked_partitioning=1`,
                    { includeAuth: false },
                );
                if (!res.ok) {
                    throw soundcloudError('network', res.errorMessage || `SoundCloud album search failed (${res.status})`, {
                        httpStatus: res.status || undefined,
                    });
                }
                const parsed = parseSoundCloudSearchCollections(res.bodyText, 'album');
                return {
                    items: parsed.items,
                    ...(parsed.total !== undefined ? { total: parsed.total } : {}),
                    hasMore: parsed.hasMore,
                    nextOffset: offset + parsed.items.length,
                };
            },

            async searchPlaylists(query, limit, offset): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                const cleanQuery = query.trim();
                if (!cleanQuery) return { items: [], hasMore: false, nextOffset: offset };
                const transport = requireTransport();
                const safeLimit = Math.max(1, Math.min(50, limit));
                const res = await requestSoundCloudApi(
                    transport,
                    `/search/playlists_without_albums?q=${encodeURIComponent(cleanQuery)}&limit=${safeLimit}&offset=${Math.max(0, offset)}&linked_partitioning=1`,
                    { includeAuth: false },
                );
                if (!res.ok) {
                    throw soundcloudError('network', res.errorMessage || `SoundCloud playlist search failed (${res.status})`, {
                        httpStatus: res.status || undefined,
                    });
                }
                const parsed = parseSoundCloudSearchCollections(res.bodyText, 'playlist');
                return {
                    items: parsed.items,
                    ...(parsed.total !== undefined ? { total: parsed.total } : {}),
                    hasMore: parsed.hasMore,
                    nextOffset: offset + parsed.items.length,
                };
            },
        },

        'songs@1': {
            access: 'anonymous',
            songsPerRequest: TRACK_HYDRATE_BATCH_SIZE,

            async getSong(id): Promise<FoliumSourceSong | null> {
                const cached = songCache.get(id);
                if (cached) return cached;
                const numericId = extractSoundCloudNumericId(id);
                if (!numericId) return null;
                const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                return await fetchSingleTrack(numericId, auth.hasCookie);
            },

            async getSongs(ids): Promise<(FoliumSourceSong | null)[]> {
                const numericIds = ids.map(extractSoundCloudNumericId);
                const missing = numericIds.filter((nid, index) => nid && !songCache.has(ids[index]));
                if (missing.length > 0) {
                    const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                    await fetchTracksBatch(missing, auth.hasCookie);
                }
                return ids.map((id, index) => (
                    songCache.get(id) ?? (numericIds[index] ? songCache.get(`sc:t:${numericIds[index]}`) ?? null : null)
                ));
            },

            getAvailability: resolveSongAvailability,

            getPageUrl(song): string | null {
                return typeof song.data?.permalinkUrl === 'string' && song.data.permalinkUrl.startsWith('https://')
                    ? song.data.permalinkUrl
                    : null;
            },
        },

        'playback.audio@1': {
            audioQualityLevels: ['standard', 'high'],
            previewNotice: soundcloudTextKey('playback.previewNotice'),

            async getAudioSource(song, requestedQuality) {
                const transport = requireTransport();
                const numericId = (typeof song.data?.trackId === 'string' ? song.data.trackId : '')
                    || extractSoundCloudNumericId(song.id);
                const auth = await transport.getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                const preferredTier: 'standard' | 'high' = requestedQuality === 'high' ? 'high' : 'standard';

                // Always fetch fresh track metadata before resolving a signed CDN stream URL to avoid stale authorizations.
                let freshSong: FoliumSourceSong | null = null;
                if (numericId) {
                    freshSong = await fetchSingleTrack(numericId, auth.hasCookie).catch(() => null);
                }
                const effectiveSong = freshSong ?? songCache.get(song.id) ?? song;
                const policy = typeof effectiveSong.data?.policy === 'string' ? effectiveSong.data.policy : 'ALLOW';
                const transcodings = readStoredTranscodings(effectiveSong.data);
                const candidates = rankSoundCloudTranscodings(transcodings, policy, preferredTier);
                if (candidates.length === 0) {
                    throw soundcloudError(
                        policy.toUpperCase() === 'BLOCK' ? 'region-restricted' : 'not-playable',
                        'No streamable progressive or HLS transcoding was found for this SoundCloud track',
                    );
                }

                const trackAuth = typeof effectiveSong.data?.trackAuthorization === 'string'
                    ? effectiveSong.data.trackAuthorization
                    : '';

                let lastAuthFailureStatus: number | null = null;
                let lastNetworkStatus: number | undefined;
                let lastNetworkMessage = '';
                let usedAuthFallback = false;

                for (const candidate of candidates) {
                    const resolveUrl = new URL(candidate.transcoding.url);
                    if (trackAuth && !resolveUrl.searchParams.has('track_authorization')) {
                        resolveUrl.searchParams.set('track_authorization', trackAuth);
                    }

                    const useAuth = auth.hasCookie && resolveUrl.origin === SOUNDCLOUD_API_ORIGIN;
                    const mediaRes = await requestSoundCloudApi(transport, resolveUrl.toString(), {
                        includeAuth: useAuth,
                        fallbackAnonymousOnAuthFailure: useAuth,
                        onAnonymousFallback: useAuth ? () => {
                            usedAuthFallback = true;
                        } : undefined,
                    });
                    if (!mediaRes.ok) {
                        if (mediaRes.status === 401 || mediaRes.status === 403) {
                            lastAuthFailureStatus = mediaRes.status;
                        } else {
                            lastNetworkStatus = mediaRes.status || undefined;
                            lastNetworkMessage = mediaRes.errorMessage || `SoundCloud stream resolve failed (${mediaRes.status})`;
                        }
                        continue;
                    }

                    const rawMediaUrl = parseSoundCloudMediaUrlResponse(mediaRes.bodyText);
                    if (!rawMediaUrl) {
                        continue;
                    }

                    if (usedAuthFallback) {
                        await transport.getAuthStatus().catch(() => null);
                        cachedProfile = null;
                    }

                    // Append a non-transmitted URL fragment marker if an HLS endpoint omits `.m3u8` in its path
                    // so CDN query signatures remain intact while the playback layer activates hls.js cleanly.
                    const playbackUrl = candidate.transcoding.protocol === 'hls' && !/\.m3u8(?:$|[?#])/i.test(rawMediaUrl)
                        ? `${rawMediaUrl}#folia_hls=1`
                        : rawMediaUrl;

                    const isHighTierStream = preferredTier === 'high' && (
                        candidate.transcoding.mimeType.includes('mp4')
                        || candidate.transcoding.mimeType.includes('aac')
                        || /\/hq(?:\/|$)|aac_160k|aac_256k/i.test(candidate.transcoding.url)
                    );

                    return {
                        url: playbackUrl,
                        quality: isHighTierStream ? 'high' : 'standard',
                        preview: candidate.preview,
                        expiresAt: Date.now() + STREAM_TTL_MS,
                    };
                }

                if (lastAuthFailureStatus !== null) {
                    if (auth.hasCookie) {
                        await transport.getAuthStatus().catch(() => null);
                        cachedProfile = null;
                    }
                    throw soundcloudError('auth-required', `SoundCloud stream authorization failed (${lastAuthFailureStatus})`, {
                        httpStatus: lastAuthFailureStatus,
                    });
                }
                if (lastNetworkMessage) {
                    throw soundcloudError('network', lastNetworkMessage, {
                        httpStatus: lastNetworkStatus,
                    });
                }
                throw soundcloudError('invalid-response', 'SoundCloud stream resolver returned no playable URL');
            },
        },

        'lyrics@1': {
            access: 'anonymous',

            async getLyrics() {
                // SoundCloud tracks do not provide timed lyrics.
                return null;
            },
        },

        'auth@1': {
            async getLoginStatus(): Promise<FoliumSourceUser | null> {
                const transport = requireTransport();
                const auth = await transport.getAuthStatus();
                const nextFingerprint: SoundCloudAuthFingerprint = {
                    hasCookie: auth.hasCookie,
                    updatedAt: auth.updatedAt ?? null,
                };
                loginStatusAuthSnapshot = nextFingerprint;

                const fingerprintChanged = observedAuthFingerprint === null
                    ? nextFingerprint.hasCookie
                    : !isSameAuthFingerprint(observedAuthFingerprint, nextFingerprint);
                if (fingerprintChanged) {
                    clearSoundCloudAccountCaches();
                    observedAuthFingerprint = nextFingerprint;
                    observedAccountId = null;
                } else if (observedAuthFingerprint === null) {
                    observedAuthFingerprint = nextFingerprint;
                }

                const profile = await fetchAccountProfile(auth);
                if (!profile) {
                    if (observedAccountId !== null) {
                        clearSoundCloudAccountCaches();
                        observedAccountId = null;
                    }
                    return null;
                }
                if (observedAccountId !== null && observedAccountId !== profile.id) {
                    clearSoundCloudAccountCaches({ keepProfile: true });
                }
                observedAccountId = profile.id;
                return {
                    id: profile.id,
                    nickname: profile.nickname,
                    ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
                };
            },

            async logout(): Promise<void> {
                const transport = requireTransport();
                loginStatusAuthSnapshot = null;
                observedAuthFingerprint = null;
                observedAccountId = null;
                await transport.clearAuth();
                clearSoundCloudAccountCaches();
            },

            showsKeptAccountAtStart: true,

            async signInRanOut(): Promise<void> {
                clearSoundCloudAccountCaches();
                const snapshot = loginStatusAuthSnapshot;
                loginStatusAuthSnapshot = null;
                observedAccountId = null;
                const transport = soundcloudEnv().transport;
                if (!transport) return;
                try {
                    if (snapshot !== null) {
                        const current = await transport.getAuthStatus();
                        const currentUpdatedAt = current.updatedAt ?? null;
                        if (
                            current.hasCookie !== snapshot.hasCookie
                            || currentUpdatedAt !== snapshot.updatedAt
                        ) {
                            console.info('[SoundCloud] Auth credentials changed during login check; skipping clearAuth');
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
                    console.warn('[SoundCloud] Failed to clear persisted auth after sign-in expired', error);
                }
            },

            getLoginTexts: () => ({
                title: soundcloudTextKey('login.title'),
                note: soundcloudTextKey('login.note'),
            }),

            getLoginForm: () => ({
                fields: [
                    {
                        key: 'cookie',
                        type: 'password',
                        label: soundcloudTextKey('login.cookieLabel'),
                        placeholder: soundcloudTextKey('login.cookiePlaceholder'),
                        required: true,
                    },
                ],
                submitLabel: soundcloudTextKey('login.submit'),
                note: soundcloudTextKey('login.formNote'),
                errors: {
                    'auth-required': soundcloudTextKey('login.invalidCookie'),
                },
            }),

            async submitLoginForm(values): Promise<FoliumSourceUser> {
                const cookie = String(values.cookie ?? '').trim();
                if (!cookie) {
                    throw soundcloudError('auth-required', 'SoundCloud oauth_token cookie is required');
                }
                const transport = requireTransport();
                await transport.saveCookie(cookie);
                const auth = await transport.getAuthStatus();
                clearSoundCloudAccountCaches();
                let profile: SoundCloudAccountProfile | null;
                try {
                    profile = await fetchAccountProfile(auth);
                    if (!profile) {
                        throw soundcloudError('auth-required', 'SoundCloud oauth_token cookie could not be verified');
                    }
                } catch (error) {
                    clearSoundCloudAccountCaches();
                    observedAuthFingerprint = null;
                    observedAccountId = null;
                    try {
                        await transport.clearAuth();
                    } catch (clearError) {
                        console.warn('[SoundCloud] Failed to roll back unverified cookie after login check failed', clearError);
                    }
                    throw error;
                }
                observedAuthFingerprint = {
                    hasCookie: auth.hasCookie,
                    updatedAt: auth.updatedAt ?? null,
                };
                observedAccountId = profile.id;
                return {
                    id: profile.id,
                    nickname: profile.nickname,
                    ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
                };
            },

            async startLogin(): Promise<string> {
                const key = `sc_login_${++loginSessionCounter}`;
                loginSessions.set(key, { state: { state: 'waiting' } });
                return key;
            },

            opensLoginPageItself: () => true,

            async openLoginPage(key): Promise<void> {
                const transport = requireTransport();
                const result = await transport.openWebLogin();
                if (result.status === 'authenticated' && result.hasCookie) {
                    clearSoundCloudAccountCaches();
                    observedAuthFingerprint = null;
                    observedAccountId = null;
                    loginSessions.set(key, { state: { state: 'confirmed' } });
                } else if (result.status === 'cancelled') {
                    loginSessions.set(key, { state: { state: 'expired', failure: { case: 'browser-closed-early' } } });
                } else {
                    const { message, failure } = buildSoundCloudWebLoginFailure(result);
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
            async getUserPlaylists(userId, limit, offset): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                const profile = cachedProfile ?? await fetchAccountProfile().catch(() => null);
                const uid = String(userId || profile?.id || '').trim();
                if (!uid) return { items: [], hasMore: false, nextOffset: offset };

                const [library, likesSnapshot] = await Promise.all([
                    fetchUserLibrarySnapshot(uid),
                    fetchUserLikesPage(uid, 24).catch((error: unknown): CachedLikesSnapshot => {
                        if (isAuthRequiredError(error)) {
                            cachedProfile = null;
                            throw error;
                        }
                        return {
                            userId: uid,
                            fetchedAt: Date.now(),
                            tracks: [],
                        };
                    }),
                ]);

                const likesCard = buildLikesCollectionCard(uid, likesSnapshot, profile);
                const combined = [likesCard, ...library.playlists];
                const sliced = combined.slice(offset, offset + limit);
                return {
                    items: sliced,
                    total: combined.length,
                    hasMore: offset + sliced.length < combined.length,
                    nextOffset: offset + sliced.length,
                };
            },

            async getUserAlbums(userId, limit, offset): Promise<FoliumSourcePage<FoliumSourceCollection>> {
                const profile = cachedProfile ?? await fetchAccountProfile().catch(() => null);
                const uid = String(userId || profile?.id || '').trim();
                if (!uid) return { items: [], hasMore: false, nextOffset: offset };

                const library = await fetchUserLibrarySnapshot(uid);
                const sliced = library.albums.slice(offset, offset + limit);
                return {
                    items: sliced,
                    total: library.albums.length,
                    hasMore: offset + sliced.length < library.albums.length,
                    nextOffset: offset + sliced.length,
                };
            },
        },

        'catalog@1': {
            async getPlaylistTracks(id, limit = 100, offset = 0, collection): Promise<FoliumSourcePage<FoliumSourceSong>> {
                if (id === SOUNDCLOUD_LIKES_COLLECTION_ID || collection?.data?.collectionKind === 'likes') {
                    const profile = cachedProfile ?? await fetchAccountProfile().catch(() => null);
                    const uid = String(collection?.data?.userId || profile?.id || '').trim();
                    if (!uid) return { items: [], hasMore: false, nextOffset: offset };
                    const desired = offset + limit;
                    const likes = await fetchUserLikesPage(uid, desired);
                    const sliced = likes.tracks.slice(offset, offset + limit);
                    return {
                        items: sliced,
                        hasMore: offset + sliced.length < likes.tracks.length || Boolean(likes.nextHref),
                        nextOffset: offset + sliced.length,
                    };
                }

                const systemUrn = resolveSystemPlaylistUrn(id, collection);
                if (systemUrn) {
                    const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                    const detail = await fetchSystemPlaylistWithHydratedTracks(systemUrn, auth.hasCookie);
                    if (!detail) return { items: [], hasMore: false, nextOffset: offset };
                    const sliced = detail.tracks.slice(offset, offset + limit);
                    return {
                        items: sliced,
                        total: detail.tracks.length,
                        hasMore: offset + sliced.length < detail.tracks.length,
                        nextOffset: offset + sliced.length,
                    };
                }

                const numericId = (typeof collection?.data?.playlistId === 'string' ? collection.data.playlistId : '')
                    || extractSoundCloudNumericId(id);
                if (!numericId) return { items: [], hasMore: false, nextOffset: offset };
                const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                const detail = await fetchPlaylistWithHydratedTracks(numericId, auth.hasCookie);
                if (!detail) return { items: [], hasMore: false, nextOffset: offset };
                const sliced = detail.tracks.slice(offset, offset + limit);
                return {
                    items: sliced,
                    total: detail.tracks.length,
                    hasMore: offset + sliced.length < detail.tracks.length,
                    nextOffset: offset + sliced.length,
                };
            },

            async getPlaylistDetail(id, collection): Promise<FoliumSourceCollection | null> {
                if (id === SOUNDCLOUD_LIKES_COLLECTION_ID || collection?.data?.collectionKind === 'likes') {
                    return collection ?? null;
                }
                const systemUrn = resolveSystemPlaylistUrn(id, collection);
                if (systemUrn) {
                    const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                    const detail = await fetchSystemPlaylistWithHydratedTracks(systemUrn, auth.hasCookie);
                    return detail?.collection ?? collection ?? null;
                }
                const numericId = (typeof collection?.data?.playlistId === 'string' ? collection.data.playlistId : '')
                    || extractSoundCloudNumericId(id);
                if (!numericId) return collection ?? null;
                const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                const detail = await fetchPlaylistWithHydratedTracks(numericId, auth.hasCookie);
                return detail?.collection ?? collection ?? null;
            },

            async getAlbumTracks(id, limit = 100, offset = 0, collection): Promise<FoliumSourcePage<FoliumSourceSong>> {
                // Single-track cards surfaced in Stream / Discover open cleanly in the split detail pane.
                if (collection?.data?.itemType === 'track' || id.startsWith('sc:t:')) {
                    const cached = songCache.get(id);
                    const numericId = (typeof collection?.data?.trackId === 'string' ? collection.data.trackId : '')
                        || extractSoundCloudNumericId(id);
                    const song = cached ?? (numericId ? await fetchSingleTrack(numericId, false).catch(() => null) : null);
                    const items = song && offset === 0 ? [song] : [];
                    return {
                        items,
                        total: song ? 1 : 0,
                        hasMore: false,
                        nextOffset: offset + items.length,
                    };
                }

                const systemUrn = resolveSystemPlaylistUrn(id, collection);
                if (systemUrn) {
                    const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                    const detail = await fetchSystemPlaylistWithHydratedTracks(systemUrn, auth.hasCookie);
                    if (!detail) return { items: [], hasMore: false, nextOffset: offset };
                    const sliced = detail.tracks.slice(offset, offset + limit);
                    return {
                        items: sliced,
                        total: detail.tracks.length,
                        hasMore: offset + sliced.length < detail.tracks.length,
                        nextOffset: offset + sliced.length,
                    };
                }

                const numericId = (typeof collection?.data?.playlistId === 'string' ? collection.data.playlistId : '')
                    || extractSoundCloudNumericId(id);
                if (!numericId) return { items: [], hasMore: false, nextOffset: offset };
                const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                const detail = await fetchPlaylistWithHydratedTracks(numericId, auth.hasCookie);
                if (!detail) return { items: [], hasMore: false, nextOffset: offset };
                const sliced = detail.tracks.slice(offset, offset + limit);
                return {
                    items: sliced,
                    total: detail.tracks.length,
                    hasMore: offset + sliced.length < detail.tracks.length,
                    nextOffset: offset + sliced.length,
                };
            },

            async getAlbumDetail(id, collection): Promise<FoliumSourceCollection | null> {
                if (collection?.data?.itemType === 'track' || id.startsWith('sc:t:')) {
                    const cached = songCache.get(id);
                    return cached ? wrapSoundCloudTrackAsCollection(cached) : (collection ?? null);
                }
                const systemUrn = resolveSystemPlaylistUrn(id, collection);
                if (systemUrn) {
                    const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                    const detail = await fetchSystemPlaylistWithHydratedTracks(systemUrn, auth.hasCookie);
                    return detail?.collection ?? collection ?? null;
                }
                const numericId = (typeof collection?.data?.playlistId === 'string' ? collection.data.playlistId : '')
                    || extractSoundCloudNumericId(id);
                if (!numericId) return collection ?? null;
                const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                const detail = await fetchPlaylistWithHydratedTracks(numericId, auth.hasCookie);
                return detail?.collection ?? collection ?? null;
            },
        },

        'explore@1': {
            async getFeed(cursor) {
                if (cursor) {
                    const targetUrl = exploreCursorUrls.get(cursor);
                    if (targetUrl) {
                        const fetchPage = cursor.startsWith('stream:') ? fetchStreamFeedSection : fetchChartsDiscoverSection;
                        const { section, nextCursor } = await fetchPage(targetUrl);
                        return { sections: [section], ...(nextCursor ? { nextCursor } : {}), refreshReadsAnew: true };
                    }
                }

                const auth = await requireTransport().getAuthStatus().catch(() => ({ hasCookie: false, updatedAt: null }));
                if (!auth.hasCookie) {
                    cachedProfile = null;
                }
                const profile = cachedProfile ?? (auth.hasCookie ? await fetchAccountProfile(auth).catch(() => null) : null);
                if (profile) {
                    let authFailure: unknown = null;
                    const [selections, stream] = await Promise.all([
                        fetchMixedSelectionSections(true).catch((error: unknown) => {
                            if (isAuthRequiredError(error)) authFailure = error;
                            return [] as FoliumSourceExploreSection[];
                        }),
                        fetchStreamFeedSection().catch((error: unknown) => {
                            if (isAuthRequiredError(error)) authFailure = error;
                            return null;
                        }),
                    ]);
                    if (authFailure) {
                        cachedProfile = null;
                        const rechecked = await fetchAccountProfile().catch(() => undefined);
                        if (rechecked === null) {
                            throw authFailure;
                        }
                    }
                    const curated = curateSoundCloudSelectionSections(selections);
                    if (stream) curated.push(stream.section);
                    if (curated.length > 0) {
                        return {
                            sections: curated,
                            refreshReadsAnew: true,
                        };
                    }
                }

                // Anonymous discovery (or authenticated fallback when curated selections are empty).
                const [selections, chartsResult] = await Promise.all([
                    fetchMixedSelectionSections(false).catch(() => []),
                    fetchChartsDiscoverSection().catch(() => null),
                ]);

                const publicSections: FoliumSourceExploreSection[] = [];
                if (chartsResult && chartsResult.section.items.length > 0) {
                    publicSections.push(chartsResult.section);
                }
                const curatedPublic = curateSoundCloudSelectionSections(selections);
                if (curatedPublic.length > 0) {
                    publicSections.push(...curatedPublic);
                }
                if (publicSections.length === 0) {
                    // Propagate a clear network failure if both discovery endpoints failed.
                    const fallback = await fetchChartsDiscoverSection();
                    return {
                        sections: [fallback.section],
                        ...(fallback.nextCursor ? { nextCursor: fallback.nextCursor } : {}),
                        refreshReadsAnew: true,
                    };
                }
                return {
                    sections: publicSections,
                    ...(chartsResult?.nextCursor ? { nextCursor: chartsResult.nextCursor } : {}),
                    refreshReadsAnew: true,
                };
            },

            async getSectionItems(cursor) {
                const targetUrl = exploreCursorUrls.get(cursor);
                if (!targetUrl) return { items: [] };
                const fetchPage = cursor.startsWith('stream:') ? fetchStreamFeedSection : fetchChartsDiscoverSection;
                const { section, nextCursor } = await fetchPage(targetUrl);
                return { items: section.items, ...(nextCursor ? { moreCursor: nextCursor } : {}) };
            },
        },
    },
});
