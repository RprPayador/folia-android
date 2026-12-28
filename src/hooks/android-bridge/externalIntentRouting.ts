import type { LocalSong, SongResult } from '../../types';
import { omni } from '../../services/onlineMusic/omni';
import { getSongAlbumLabel, getSongArtistLabel } from '../../services/onlineMusic/songMetadata';
import {
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    type AndroidExternalAudioItem,
    type AndroidExternalIntentEvent,
} from '../../utils/android/nativePlugin';
import { buildImportedMetadataSnapshot } from '../../utils/localSongMetadata';
import { warnAndroidBridge } from './bridgeLogging';
import { resolveSongByMediaId, resolveSongMediaId } from './mediaResolution';

// Pure voice-search, folia:// deep-link, external audio import, and playback-hydration classification helpers.

const MAX_VOICE_SEARCH_QUERY_LENGTH = 512;

export interface AndroidVoiceSearchInput {
    query?: string | null;
    mediaFocus?: string | null;
    title?: string | null;
    artist?: string | null;
    album?: string | null;
}

export type AndroidVoiceSearchResolution =
    | { kind: 'empty' }
    | { kind: 'matched'; song: SongResult; query: string }
    | { kind: 'no_results'; query: string };

const sanitizeVoiceSearchField = (raw: string | null | undefined): string => {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    return trimmed.length > MAX_VOICE_SEARCH_QUERY_LENGTH
        ? trimmed.slice(0, MAX_VOICE_SEARCH_QUERY_LENGTH)
        : trimmed;
};

/**
 * Resolves an Android Auto / Google Assistant voice search request against the active playback queue first,
 * then searches online via `omni.searchSongs` and returns the first playable match.
 */
export const resolveSongByVoiceSearch = async (
    input: AndroidVoiceSearchInput,
    options: {
        currentSong: SongResult | null;
        playQueue: SongResult[];
    },
): Promise<AndroidVoiceSearchResolution> => {
    const rawQuery = sanitizeVoiceSearchField(input.query);
    const titleHint = sanitizeVoiceSearchField(input.title);
    const artistHint = sanitizeVoiceSearchField(input.artist);
    const albumHint = sanitizeVoiceSearchField(input.album);
    const structuredFallback = [titleHint, artistHint, albumHint].filter(Boolean).join(' ');
    const effectiveQuery = sanitizeVoiceSearchField(rawQuery || structuredFallback);
    if (!effectiveQuery) {
        return { kind: 'empty' };
    }

    const candidates: SongResult[] = [];
    const seenIds = new Set<string>();
    const addCandidate = (song: SongResult | null | undefined) => {
        if (!song) return;
        const id = resolveSongMediaId(song);
        if (id && seenIds.has(id)) return;
        if (id) seenIds.add(id);
        candidates.push(song);
    };
    addCandidate(options.currentSong);
    for (const song of options.playQueue) {
        addCandidate(song);
    }

    const normalizedQuery = effectiveQuery.toLowerCase();
    const normalizedTitle = titleHint.toLowerCase();
    const normalizedArtist = artistHint.toLowerCase();
    const normalizedAlbum = albumHint.toLowerCase();

    const findLocalMatch = (): SongResult | null => {
        if (normalizedTitle && normalizedArtist) {
            const hit = candidates.find(song => (
                (song.name || '').trim().toLowerCase().includes(normalizedTitle)
                && (getSongArtistLabel(song) || '').trim().toLowerCase().includes(normalizedArtist)
            ));
            if (hit) return hit;
        }
        if (normalizedTitle) {
            const exact = candidates.find(song => (song.name || '').trim().toLowerCase() === normalizedTitle);
            if (exact) return exact;
        }
        const exactQueryTitle = candidates.find(song => (song.name || '').trim().toLowerCase() === normalizedQuery);
        if (exactQueryTitle) return exactQueryTitle;

        if (normalizedTitle) {
            const containsTitle = candidates.find(song => (song.name || '').trim().toLowerCase().includes(normalizedTitle));
            if (containsTitle) return containsTitle;
        }
        if (normalizedArtist) {
            const containsArtist = candidates.find(song => (getSongArtistLabel(song) || '').trim().toLowerCase().includes(normalizedArtist));
            if (containsArtist) return containsArtist;
        }
        if (normalizedAlbum) {
            const containsAlbum = candidates.find(song => (getSongAlbumLabel(song) || '').trim().toLowerCase().includes(normalizedAlbum));
            if (containsAlbum) return containsAlbum;
        }
        return candidates.find(song => {
            const title = (song.name || '').trim().toLowerCase();
            const artist = (getSongArtistLabel(song) || '').trim().toLowerCase();
            const album = (getSongAlbumLabel(song) || '').trim().toLowerCase();
            const combined = `${title} ${artist} ${album}`;
            return title.includes(normalizedQuery)
                || artist.includes(normalizedQuery)
                || album.includes(normalizedQuery)
                || combined.includes(normalizedQuery);
        }) ?? null;
    };

    const localMatch = findLocalMatch();
    if (localMatch) {
        return { kind: 'matched', song: localMatch, query: effectiveQuery };
    }

    try {
        const page = await omni.searchSongs(effectiveQuery, { limit: 10, offset: 0 });
        const firstValid = Array.isArray(page.items)
            ? page.items.find(item => Boolean(item.id || item.name))
            : undefined;
        if (firstValid) {
            return { kind: 'matched', song: firstValid, query: effectiveQuery };
        }
    } catch (error) {
        console.warn('[AndroidBridge] Voice search failed', error);
    }

    return { kind: 'no_results', query: effectiveQuery };
};

export interface ExternalPlaySongRef {
    sourceId: string;
    trackId: string;
}

export type PlayDeepLinkResolution =
    | { kind: 'bare' }
    | { kind: 'matched'; song: SongResult; query: string }
    | { kind: 'fallback_search'; query: string }
    | { kind: 'not_found'; query: string; openSearch: boolean };

const PLAY_DEEPLINK_SOURCE_ALIASES: Readonly<Record<string, string>> = {
    wy: 'netease',
    cloudmusic: 'netease',
    netease: 'netease',
    tx: 'qq',
    qqmusic: 'qq',
    qq: 'qq',
    kg: 'kugou',
    kugou: 'kugou',
    sc: 'soundcloud',
    soundcloud: 'soundcloud',
    bc: 'bandcamp',
    bandcamp: 'bandcamp',
    applemusic: 'appleMusic',
    apple_music: 'appleMusic',
    'apple-music': 'appleMusic',
};

const SOUNDCLOUD_RESERVED_ROOTS = new Set([
    'discover', 'stream', 'search', 'sets', 'stations', 'charts',
    'you', 'people', 'tags', 'pages', 'terms-of-use', 'signin',
    'login', 'upload', 'messages', 'notifications', 'settings', 'pro', 'go',
]);

const SOUNDCLOUD_RESERVED_SUBPATHS = new Set([
    'sets', 'tracks', 'albums', 'reposts', 'likes',
    'followers', 'following', 'popular-tracks', 'comments',
]);

const BUILTIN_PLAY_DEEPLINK_PREFIXES = new Set(['local', 'navidrome']);

const normalizePlayDeepLinkSourceId = (rawSourceId: string | null | undefined): string => {
    if (typeof rawSourceId !== 'string') return '';
    const trimmed = rawSourceId.trim();
    if (!trimmed) return '';
    const lowered = trimmed.toLowerCase();
    if (BUILTIN_PLAY_DEEPLINK_PREFIXES.has(lowered)) {
        return lowered;
    }
    return PLAY_DEEPLINK_SOURCE_ALIASES[lowered] ?? trimmed;
};

const getRegisteredOmniProviderIds = (): string[] => {
    const ids = new Set<string>();
    if (typeof omni.getProviderSummaries === 'function') {
        for (const summary of omni.getProviderSummaries()) {
            if (summary.providerId) ids.add(summary.providerId);
        }
    }
    if (typeof omni.getMatchingProviderSummaries === 'function') {
        for (const summary of omni.getMatchingProviderSummaries()) {
            if (summary.providerId) ids.add(summary.providerId);
        }
    }
    if (typeof omni.getSourcesNotShown === 'function') {
        for (const id of omni.getSourcesNotShown()) {
            if (id) ids.add(id);
        }
    }
    return [...ids];
};

const resolveKnownPlayDeepLinkPrefix = (rawPrefix: string): string | null => {
    const trimmed = rawPrefix.trim();
    if (!trimmed) return null;
    const lowered = trimmed.toLowerCase();
    if (BUILTIN_PLAY_DEEPLINK_PREFIXES.has(lowered)) {
        return lowered;
    }
    if (Object.prototype.hasOwnProperty.call(PLAY_DEEPLINK_SOURCE_ALIASES, lowered)) {
        return PLAY_DEEPLINK_SOURCE_ALIASES[lowered];
    }
    for (const registeredId of getRegisteredOmniProviderIds()) {
        if (registeredId === trimmed || registeredId.toLowerCase() === lowered) {
            return registeredId;
        }
    }
    return null;
};

/**
 * Extracts a valid external `http://` or `https://` URL from a `folia://play` payload,
 * filtering out native-backfilled `folia://` URIs and non-HTTP schemes.
 */
export const extractExternalPlayUrl = (rawUrl: string | null | undefined): string => {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return '';
        }
        if (!parsed.hostname) {
            return '';
        }
        return trimmed;
    } catch (error: unknown) {
        warnAndroidBridge('extractExternalPlayUrl.parse', error);
        return '';
    }
};

/**
 * Parses supported external music platform track URLs into a canonical `{ sourceId, trackId }`
 * reference suitable for `resolveSongByMediaId`.
 */
export const parseSongRefFromExternalUrl = (rawUrl: string | null | undefined): ExternalPlaySongRef | null => {
    const externalUrl = extractExternalPlayUrl(rawUrl);
    if (!externalUrl) return null;

    let parsed: URL;
    try {
        parsed = new URL(externalUrl);
    } catch (error: unknown) {
        warnAndroidBridge('parseSongRefFromExternalUrl.parse', error);
        return null;
    }

    const host = parsed.hostname.toLowerCase();

    // NetEase Cloud Music: music.163.com/#/song?id=123, music.163.com/song?id=123, y.music.163.com/m/song?id=123
    if (host === 'music.163.com' || host.endsWith('.music.163.com')) {
        const candidates: { pathname: string; searchParams: URLSearchParams }[] = [
            { pathname: parsed.pathname, searchParams: parsed.searchParams },
        ];
        if (parsed.hash.startsWith('#')) {
            const hashBody = parsed.hash.slice(1);
            const normalizedHash = hashBody.startsWith('/') ? hashBody : `/${hashBody}`;
            try {
                const hashUrl = new URL(`https://music.163.com${normalizedHash}`);
                candidates.push({ pathname: hashUrl.pathname, searchParams: hashUrl.searchParams });
            } catch (error: unknown) {
                warnAndroidBridge('parseSongRefFromExternalUrl.hashRoute', error);
            }
        }
        for (const candidate of candidates) {
            const songRouteMatch = candidate.pathname.match(/(?:^|\/)song(?:\/(\d+))?(?:\/|$)/i);
            if (!songRouteMatch) continue;
            const id = (songRouteMatch[1] || candidate.searchParams.get('id') || '').trim();
            if (/^\d+$/.test(id)) {
                return { sourceId: 'netease', trackId: id };
            }
        }
        return null;
    }

    // QQ Music: y.qq.com/n/ryqq/songDetail/<mid>, y.qq.com/n/yqq/song/<mid>.html, i.y.qq.com/v8/playsong.html?songmid=<mid>
    if (host === 'y.qq.com' || host.endsWith('.y.qq.com')) {
        const detailMatch = parsed.pathname.match(/\/songDetail\/([a-zA-Z0-9]+)/i);
        if (detailMatch?.[1]) {
            return { sourceId: 'qq', trackId: detailMatch[1] };
        }
        const htmlMatch = parsed.pathname.match(/\/song\/([a-zA-Z0-9]+)\.html/i);
        if (htmlMatch?.[1]) {
            return { sourceId: 'qq', trackId: htmlMatch[1] };
        }
        const paramMid = (parsed.searchParams.get('songmid') || parsed.searchParams.get('songid') || '').trim();
        if (/^[a-zA-Z0-9]+$/.test(paramMid)) {
            return { sourceId: 'qq', trackId: paramMid };
        }
        return null;
    }

    // KuGou: www.kugou.com/song/#hash=<hash>, m.kugou.com/share/song.html?hash=<hash>
    if (host === 'kugou.com' || host.endsWith('.kugou.com')) {
        const queryHash = (parsed.searchParams.get('hash') || '').trim();
        if (/^[a-zA-Z0-9]{16,64}$/.test(queryHash)) {
            return { sourceId: 'kugou', trackId: queryHash };
        }
        const hashMatch = parsed.hash.match(/(?:^|[#&?])hash=([a-zA-Z0-9]{16,64})(?:&|$)/i);
        if (hashMatch?.[1]) {
            return { sourceId: 'kugou', trackId: hashMatch[1] };
        }
        return null;
    }

    // SoundCloud: soundcloud.com/<artist>/<track-slug>
    if (host === 'soundcloud.com' || host === 'www.soundcloud.com' || host === 'm.soundcloud.com') {
        const segments = parsed.pathname.split('/').filter(Boolean);
        if (segments.length === 2) {
            const [artist, slug] = segments;
            if (
                !SOUNDCLOUD_RESERVED_ROOTS.has(artist.toLowerCase())
                && !SOUNDCLOUD_RESERVED_SUBPATHS.has(slug.toLowerCase())
            ) {
                return { sourceId: 'soundcloud', trackId: `https://soundcloud.com/${artist}/${slug}` };
            }
        }
        return null;
    }

    // Bandcamp: <artist>.bandcamp.com/track/<slug>
    if (host.endsWith('.bandcamp.com') && host !== 'www.bandcamp.com') {
        const trackMatch = parsed.pathname.match(/^\/track\/([^/?#]+)\/?$/i);
        if (trackMatch?.[1]) {
            const cleanPath = parsed.pathname.replace(/\/+$/, '');
            return { sourceId: 'bandcamp', trackId: `${parsed.origin}${cleanPath}` };
        }
        return null;
    }

    return null;
};

/**
 * Resolves a `folia://play` deep link using a 4-tier priority order:
 * 1. Exact `sourceId` + `trackId` (or `<providerId>:<id>`) via `resolveSongByMediaId`
 * 2. External `http(s)://` `url` mapped to `{ sourceId, trackId }` via `resolveSongByMediaId` (or fallback to search)
 * 3. `query` (or bare `trackId`) via `omni.searchProviderSongs` (if `sourceId` given) or `resolveSongByVoiceSearch`
 * 4. Bare `folia://play` with no parameters -> resume current track
 */
export const resolvePlayDeepLinkSong = async (
    payload: AndroidExternalIntentEvent,
    options: {
        currentSong: SongResult | null;
        playQueue: SongResult[];
    },
): Promise<PlayDeepLinkResolution> => {
    const normalizedSourceId = normalizePlayDeepLinkSourceId(payload.sourceId);
    const rawTrackId = payload.trackId?.trim() || '';
    const externalUrl = extractExternalPlayUrl(payload.url);
    const rawQuery = payload.query?.trim() || '';

    const trackExternalUrl = !normalizedSourceId && /^https?:\/\//i.test(rawTrackId)
        ? extractExternalPlayUrl(rawTrackId)
        : '';
    const effectiveExternalUrl = externalUrl || trackExternalUrl;

    const colonIndex = rawTrackId.indexOf(':');
    const rawPrefix = colonIndex > 0 ? rawTrackId.slice(0, colonIndex).trim() : '';
    const rawRemainder = colonIndex > 0 ? rawTrackId.slice(colonIndex + 1).trim() : '';
    const knownTrackPrefix = !normalizedSourceId && !trackExternalUrl && rawPrefix && rawRemainder
        ? resolveKnownPlayDeepLinkPrefix(rawPrefix)
        : null;
    const hasPrefixedTrackId = Boolean(knownTrackPrefix);

    // Priority 1: Exact explicit sourceId + trackId, or trackId carrying a whitelisted `<providerId>:<id>` prefix.
    if (rawTrackId && (normalizedSourceId || hasPrefixedTrackId)) {
        let mediaId: string;
        if (normalizedSourceId) {
            const matchesExplicitPrefix = Boolean(
                rawPrefix
                && rawRemainder
                && normalizePlayDeepLinkSourceId(rawPrefix) === normalizedSourceId,
            );
            mediaId = matchesExplicitPrefix
                ? `${normalizedSourceId}:${rawRemainder}`
                : `${normalizedSourceId}:${rawTrackId}`;
        } else {
            mediaId = `${knownTrackPrefix}:${rawRemainder}`;
        }
        const matched = await resolveSongByMediaId(mediaId, options);
        if (matched) {
            return { kind: 'matched', song: matched, query: mediaId };
        }
        return { kind: 'not_found', query: mediaId, openSearch: false };
    }

    // Priority 2: External HTTP(S) track URL (native-backfilled `folia://` URIs are already filtered out).
    if (effectiveExternalUrl) {
        const parsedRef = parseSongRefFromExternalUrl(effectiveExternalUrl);
        if (parsedRef) {
            const mediaId = `${parsedRef.sourceId}:${parsedRef.trackId}`;
            const matched = await resolveSongByMediaId(mediaId, options);
            if (matched) {
                return { kind: 'matched', song: matched, query: effectiveExternalUrl };
            }
        }
        return { kind: 'fallback_search', query: effectiveExternalUrl };
    }

    // Priority 3: Search query playback (or bare trackId without sourceId).
    const searchQuery = rawQuery || rawTrackId;
    if (searchQuery) {
        if (normalizedSourceId) {
            try {
                const page = await omni.searchProviderSongs(normalizedSourceId, searchQuery, { limit: 10, offset: 0 });
                const firstValid = Array.isArray(page.items)
                    ? page.items.find(item => Boolean(item.id || item.name))
                    : undefined;
                if (firstValid) {
                    return { kind: 'matched', song: firstValid, query: searchQuery };
                }
            } catch (error) {
                console.warn('[AndroidBridge] Deep link provider search failed', error);
            }
            return { kind: 'not_found', query: searchQuery, openSearch: true };
        }

        const voiceResult = await resolveSongByVoiceSearch({ query: searchQuery }, options);
        if (voiceResult.kind === 'matched') {
            return { kind: 'matched', song: voiceResult.song, query: voiceResult.query };
        }
        return { kind: 'not_found', query: searchQuery, openSearch: true };
    }

    // Priority 4: Bare `folia://play` (only when all parameters including sourceId are absent).
    if (normalizedSourceId) {
        return { kind: 'not_found', query: normalizedSourceId, openSearch: false };
    }
    return { kind: 'bare' };
};

export const EXTERNAL_AUDIO_FAILURE_REASONS = new Set([
    'invalid_audio_uri',
    'file_too_large',
    'quota_exceeded',
    'unsupported_audio_format',
    'unreadable_audio',
    'audio_authorization_failed',
]);

const stripAudioExtension = (rawName: string): string => (
    rawName.replace(/\.(?:mp3|flac|wav|ogg|opus|m4a|aac|webm|wma|aiff|alac)$/i, '').trim()
);

export const normalizePositiveInt = (value: number | null | undefined): number => (
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
);

export const buildExternalAudioLocalSong = (
    payload: Pick<
        AndroidExternalAudioItem,
        | 'audioUri'
        | 'mimeType'
        | 'displayName'
        | 'durationMs'
        | 'fileSize'
        | 'title'
        | 'artist'
        | 'album'
        | 'hasEmbeddedCover'
    >,
): LocalSong => {
    const audioUri = payload.audioUri.trim();
    const rawDisplayName = payload.displayName?.trim() || 'External Audio';
    const fallbackTitle = stripAudioExtension(rawDisplayName) || rawDisplayName;
    const importedMetadata = buildImportedMetadataSnapshot({
        fileName: rawDisplayName,
        embeddedTitle: payload.title ?? undefined,
        fallbackTitle,
        embeddedArtist: payload.artist ?? undefined,
        embeddedAlbum: payload.album ?? undefined,
    });
    const mimeType = payload.mimeType?.trim() || 'audio/*';
    return {
        id: `android-external-audio:${audioUri}`,
        fileName: rawDisplayName,
        filePath: audioUri,
        androidTreeUri: ANDROID_EXTERNAL_AUDIO_TREE_URI,
        androidDocumentUri: audioUri,
        androidHasEmbeddedCover: typeof payload.hasEmbeddedCover === 'boolean' ? payload.hasEmbeddedCover : true,
        duration: normalizePositiveInt(payload.durationMs),
        fileSize: normalizePositiveInt(payload.fileSize),
        mimeType,
        addedAt: Date.now(),
        title: importedMetadata.title,
        titleOrigin: 'import',
        importedMetadata,
        noAutoMatch: true,
    };
};

export const buildExternalAudioLocalSongs = (payload: AndroidExternalIntentEvent): LocalSong[] => {
    const items = Array.isArray(payload.audioItems)
        ? payload.audioItems.filter(item => Boolean(item.audioUri.trim()))
        : [];
    if (items.length > 0) {
        return items.map(item => buildExternalAudioLocalSong(item));
    }
    const audioUri = payload.audioUri?.trim() || '';
    if (!audioUri) return [];
    return [buildExternalAudioLocalSong({
        audioUri,
        mimeType: payload.mimeType,
        displayName: payload.displayName,
        durationMs: payload.durationMs,
        fileSize: payload.fileSize,
        title: payload.title,
        artist: payload.artist,
        album: payload.album,
        hasEmbeddedCover: payload.hasEmbeddedCover,
    })];
};

/**
 * Classifies whether an Android external intent depends on restored playback session state
 * (`currentSong` / `playQueue`) from IndexedDB hydration before it can be safely executed.
 */
export const requiresPlaybackHydration = (
    payload: AndroidExternalIntentEvent | null | undefined,
): boolean => {
    if (!payload) return false;
    if (payload.kind === 'voice_search') return true;
    if (payload.kind === 'deeplink') {
        const route = payload.route?.trim().toLowerCase() || '';
        if (route === 'play') {
            const hasSourceId = Boolean(payload.sourceId?.trim());
            const hasTrackId = Boolean(payload.trackId?.trim());
            const hasExternalUrl = Boolean(extractExternalPlayUrl(payload.url));
            const hasQuery = Boolean(payload.query?.trim());
            return !hasSourceId && !hasTrackId && !hasExternalUrl && !hasQuery;
        }
        if (route === 'open') {
            const target = payload.target?.trim().toLowerCase() || '';
            return target === 'player';
        }
    }
    return false;
};
