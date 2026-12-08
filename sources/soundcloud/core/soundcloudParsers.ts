import type {
    FoliumJsonValue,
    FoliumSourceCollection,
    FoliumSourceExploreItem,
    FoliumSourceExploreSection,
    FoliumSourceSong,
    FoliumSourceUser,
} from '@folia/folium';
import { normalizeSoundCloudCoverUrl } from './soundcloudCovers';

// Pure JSON parsers and transcoding selectors for SoundCloud API v2 responses.

export interface SoundCloudTranscodingSummary {
    url: string;
    protocol: 'progressive' | 'hls' | 'other';
    mimeType: string;
    snipped: boolean;
}

export interface SoundCloudSelectedTranscoding {
    transcoding: SoundCloudTranscodingSummary;
    preview: boolean;
}

export interface SoundCloudAccountProfile extends FoliumSourceUser {
    username: string;
    likesCount: number;
    playlistCount: number;
}

export interface SoundCloudParsedPlaylistDetail {
    collection: FoliumSourceCollection;
    tracks: FoliumSourceSong[];
    orderedTrackIds: string[];
    missingTrackIds: string[];
}

export interface SoundCloudStreamSubtitleBuilder {
    repost(user: string): string;
    posted(user: string): string;
}

export interface SoundCloudStreamPage {
    items: FoliumSourceExploreItem[];
    tracks: FoliumSourceSong[];
    nextHref?: string;
}

const asRecord = (value: unknown): Record<string, unknown> | null => (
    value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
);

const asString = (value: unknown): string => (
    typeof value === 'string' ? value.trim() : ''
);

const asPositiveNumber = (value: unknown): number | undefined => {
    const num = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(num) && num > 0 ? num : undefined;
};

const safeParseJson = (raw: string): Record<string, unknown> | null => {
    if (!raw) return null;
    try {
        return asRecord(JSON.parse(raw));
    } catch {
        return null;
    }
};

export const buildSoundCloudTrackId = (numericId: string | number): string => `sc:t:${String(numericId).trim()}`;
export const buildSoundCloudPlaylistId = (numericId: string | number): string => `sc:p:${String(numericId).trim()}`;
export const buildSoundCloudAlbumId = (numericId: string | number): string => `sc:a:${String(numericId).trim()}`;
export const SOUNDCLOUD_LIKES_COLLECTION_ID = 'sc:likes';

/** Extracts the raw numeric SoundCloud id from prefixed ids (`sc:t:123`, `sc:p:456`, `sc:a:789`) or plain digits. */
export const extractSoundCloudNumericId = (id: string): string => {
    const clean = id.trim();
    const prefixed = /^sc:[tpa]:(\d+)$/.exec(clean);
    if (prefixed) return prefixed[1];
    if (/^\d+$/.test(clean)) return clean;
    return '';
};

const parseTranscodings = (rawTrack: Record<string, unknown>): SoundCloudTranscodingSummary[] => {
    const media = asRecord(rawTrack.media);
    const list = Array.isArray(media?.transcodings) ? media.transcodings : [];
    const results: SoundCloudTranscodingSummary[] = [];
    for (const item of list) {
        const rec = asRecord(item);
        if (!rec) continue;
        const url = asString(rec.url);
        if (!url.startsWith('https://')) continue;
        const format = asRecord(rec.format);
        const rawProtocol = asString(format?.protocol).toLowerCase();
        const protocol: SoundCloudTranscodingSummary['protocol'] = rawProtocol === 'progressive'
            ? 'progressive'
            : rawProtocol === 'hls'
                ? 'hls'
                : 'other';
        const mimeType = asString(format?.mime_type).toLowerCase();
        const snipped = rec.snipped === true || url.includes('/preview/');
        results.push({ url, protocol, mimeType, snipped });
    }
    return results;
};

const isHighQualitySoundCloudStream = (entry: SoundCloudTranscodingSummary): boolean => (
    entry.mimeType.includes('mp4')
    || entry.mimeType.includes('aac')
    || /\/hq(?:\/|$)/i.test(entry.url)
    || /aac_160k|aac_256k/i.test(entry.url)
);

const transcodingRank = (
    entry: SoundCloudTranscodingSummary,
    quality: 'standard' | 'high' = 'standard',
): number => {
    // Match audio/mpeg strictly so audio/mpegurl (adaptive abr_sq manifest that often 404s) is not misranked as MP3.
    const isMp3 = entry.mimeType === 'audio/mpeg' || entry.mimeType.startsWith('audio/mpeg;');
    const isAacOrMp4 = entry.mimeType.includes('mp4') || entry.mimeType.includes('aac');
    const isOpusOrOgg = entry.mimeType.includes('opus') || entry.mimeType.includes('ogg');
    const isGenericMpegUrl = entry.mimeType.includes('mpegurl');
    const snippetPenalty = entry.snipped ? 100 : 0;

    if (quality === 'high') {
        if (isHighQualitySoundCloudStream(entry)) {
            return snippetPenalty + (entry.protocol === 'hls' ? 1 : 2);
        }
        if (entry.protocol === 'progressive') {
            return snippetPenalty + (isMp3 ? 5 : 6);
        }
        if (entry.protocol === 'hls') {
            if (isMp3) return snippetPenalty + 10;
            if (isOpusOrOgg) return snippetPenalty + 15;
            if (isGenericMpegUrl) return snippetPenalty + 25;
            return snippetPenalty + 18;
        }
        return snippetPenalty + 50;
    }

    if (entry.protocol === 'progressive') {
        if (isMp3) return snippetPenalty + 1;
        return snippetPenalty + 2;
    }
    if (entry.protocol === 'hls') {
        if (isMp3) return snippetPenalty + 10;
        if (isAacOrMp4) return snippetPenalty + 11;
        if (isOpusOrOgg) return snippetPenalty + 15;
        if (isGenericMpegUrl) return snippetPenalty + 25;
        return snippetPenalty + 18;
    }
    return snippetPenalty + 50;
};

/**
 * Returns all playable SoundCloud transcodings ordered from best to fallback:
 * - `standard` (default): prefers zero-overhead progressive MP3, then HLS MP3 / AAC / Opus / mpegurl.
 * - `high`: prefers higher-bitrate AAC/MP4/HQ streams first, falling back to progressive/HLS MP3.
 */
export const rankSoundCloudTranscodings = (
    transcodings: readonly SoundCloudTranscodingSummary[],
    policy?: string,
    quality: 'standard' | 'high' = 'standard',
): SoundCloudSelectedTranscoding[] => {
    const normalizedPolicy = (policy ?? '').trim().toUpperCase();
    if (normalizedPolicy === 'BLOCK') return [];

    const playable = transcodings.filter(item => item.protocol === 'progressive' || item.protocol === 'hls');
    if (playable.length === 0) return [];

    const sorted = [...playable].sort((a, b) => transcodingRank(a, quality) - transcodingRank(b, quality));
    return sorted.map(chosen => ({
        transcoding: chosen,
        preview: normalizedPolicy === 'SNIP' || chosen.snipped || chosen.url.includes('/preview/'),
    }));
};

/** Selects the single best playable SoundCloud transcoding, or null when blocked/unavailable. */
export const selectSoundCloudTranscoding = (
    transcodings: readonly SoundCloudTranscodingSummary[],
    policy?: string,
    quality: 'standard' | 'high' = 'standard',
): SoundCloudSelectedTranscoding | null => rankSoundCloudTranscodings(transcodings, policy, quality)[0] ?? null;

/** Extracts compact transcodings stored inside `FoliumSourceSong.data`. */
export const readStoredTranscodings = (data: Record<string, FoliumJsonValue> | undefined): SoundCloudTranscodingSummary[] => {
    const raw = data?.transcodings;
    if (!Array.isArray(raw)) return [];
    const results: SoundCloudTranscodingSummary[] = [];
    for (const item of raw) {
        const rec = asRecord(item);
        if (!rec) continue;
        const url = asString(rec.url);
        const rawProtocol = asString(rec.protocol);
        const protocol = rawProtocol === 'progressive' || rawProtocol === 'hls' ? rawProtocol : 'other';
        if (!url.startsWith('https://')) continue;
        results.push({
            url,
            protocol,
            mimeType: asString(rec.mimeType),
            snipped: rec.snipped === true,
        });
    }
    return results;
};

/** Parses a SoundCloud API v2 track object into a FoliumSourceSong. Returns null for stub objects lacking title. */
export const parseSoundCloudTrack = (raw: unknown): FoliumSourceSong | null => {
    const rec = asRecord(raw);
    if (!rec) return null;
    const numericId = asPositiveNumber(rec.id);
    const title = asString(rec.title);
    if (!numericId || !title) return null;

    const user = asRecord(rec.user);
    const artistName = asString(user?.username) || asString(user?.full_name) || 'SoundCloud';
    const artistId = user?.id !== undefined && user?.id !== null ? String(user.id) : '';
    const coverUrl = normalizeSoundCloudCoverUrl(asString(rec.artwork_url) || asString(user?.avatar_url));
    const fullDuration = asPositiveNumber(rec.full_duration);
    const clipDuration = asPositiveNumber(rec.duration);
    const policy = asString(rec.policy).toUpperCase() || 'ALLOW';
    const transcodings = parseTranscodings(rec);
    const selection = selectSoundCloudTranscoding(transcodings, policy);
    const previewOnly = policy === 'SNIP'
        || (transcodings.length > 0 && transcodings.every(item => item.snipped))
        || Boolean(selection?.preview);
    const durationMs = fullDuration ?? clipDuration;
    const permalinkUrl = asString(rec.permalink_url);
    const trackAuthorization = asString(rec.track_authorization);
    const publisherMeta = asRecord(rec.publisher_metadata);
    const albumName = asString(publisherMeta?.album_title);

    const compactTranscodings: FoliumJsonValue = transcodings.slice(0, 6).map(item => ({
        url: item.url,
        protocol: item.protocol,
        mimeType: item.mimeType,
        snipped: item.snipped,
    }));

    return {
        id: buildSoundCloudTrackId(numericId),
        title,
        artists: [{ id: artistId, name: artistName, ref: false }],
        ...(albumName ? { album: { id: '', name: albumName, ref: false, ...(coverUrl ? { coverUrl } : {}) } } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        data: {
            trackId: String(numericId),
            ...(permalinkUrl ? { permalinkUrl } : {}),
            policy,
            previewOnly,
            ...(trackAuthorization ? { trackAuthorization } : {}),
            ...(transcodings.length > 0 ? { transcodings: compactTranscodings } : {}),
        },
    };
};

/** Wraps a single SoundCloud track as a clickable collection card for Stream / Discover grids. */
export const wrapSoundCloudTrackAsCollection = (song: FoliumSourceSong): FoliumSourceCollection => ({
    id: song.id,
    type: 'album',
    name: song.title,
    ...(song.coverUrl ? { coverUrl: song.coverUrl } : {}),
    artists: song.artists,
    trackCount: 1,
    data: {
        itemType: 'track',
        trackId: typeof song.data?.trackId === 'string' ? song.data.trackId : extractSoundCloudNumericId(song.id),
        ...(typeof song.data?.permalinkUrl === 'string' ? { permalinkUrl: song.data.permalinkUrl } : {}),
    },
});

/** Parses a SoundCloud API v2 playlist or album object (distinguished by `is_album`). */
export const parseSoundCloudPlaylist = (raw: unknown): SoundCloudParsedPlaylistDetail | null => {
    const rec = asRecord(raw);
    if (!rec) return null;
    const numericId = asPositiveNumber(rec.id);
    const title = asString(rec.title);
    if (!numericId || !title) return null;

    const isAlbum = rec.is_album === true || asString(rec.set_type).toLowerCase() === 'album';
    const user = asRecord(rec.user);
    const creatorName = asString(user?.username) || asString(user?.full_name) || 'SoundCloud';
    const creatorId = user?.id !== undefined && user?.id !== null ? String(user.id) : '';
    const rawTracks = Array.isArray(rec.tracks) ? rec.tracks : [];

    const tracks: FoliumSourceSong[] = [];
    const orderedTrackIds: string[] = [];
    const missingTrackIds: string[] = [];
    let firstTrackCover: string | undefined;

    for (const entry of rawTracks) {
        const trackRec = asRecord(entry);
        if (!trackRec) continue;
        const tid = asPositiveNumber(trackRec.id);
        if (!tid) continue;
        const strTid = String(tid);
        orderedTrackIds.push(strTid);
        const parsed = parseSoundCloudTrack(trackRec);
        if (parsed) {
            tracks.push(parsed);
            if (!firstTrackCover && parsed.coverUrl) {
                firstTrackCover = parsed.coverUrl;
            }
        } else {
            missingTrackIds.push(strTid);
        }
    }

    const coverUrl = normalizeSoundCloudCoverUrl(asString(rec.artwork_url))
        || firstTrackCover
        || normalizeSoundCloudCoverUrl(asString(user?.avatar_url));
    const description = asString(rec.description);
    const trackCount = asPositiveNumber(rec.track_count) ?? orderedTrackIds.length;
    const publishedAt = (() => {
        const rawDate = asString(rec.published_at) || asString(rec.release_date) || asString(rec.created_at);
        if (!rawDate) return undefined;
        const ts = Date.parse(rawDate);
        return Number.isFinite(ts) ? ts : undefined;
    })();
    const permalinkUrl = asString(rec.permalink_url);
    const id = isAlbum ? buildSoundCloudAlbumId(numericId) : buildSoundCloudPlaylistId(numericId);

    const collection: FoliumSourceCollection = {
        id,
        type: isAlbum ? 'album' : 'playlist',
        name: title,
        ...(coverUrl ? { coverUrl } : {}),
        ...(description ? { description } : {}),
        trackCount,
        ...(isAlbum
            ? { artists: [{ id: creatorId, name: creatorName, ref: false }] }
            : { creator: { id: creatorId, nickname: creatorName } }),
        ...(publishedAt !== undefined ? { publishedAt } : {}),
        data: {
            playlistId: String(numericId),
            isAlbum,
            ...(permalinkUrl ? { permalinkUrl } : {}),
        },
    };

    return {
        collection,
        tracks,
        orderedTrackIds,
        missingTrackIds,
    };
};

/** Parses `/me` authenticated user payload. */
export const parseSoundCloudUser = (rawJson: string): SoundCloudAccountProfile | null => {
    const data = safeParseJson(rawJson);
    if (!data) return null;
    const numericId = asPositiveNumber(data.id);
    const username = asString(data.username);
    const fullName = asString(data.full_name);
    if (!numericId || (!username && !fullName)) return null;
    const avatarUrl = normalizeSoundCloudCoverUrl(asString(data.avatar_url));
    return {
        id: String(numericId),
        username: username || fullName,
        nickname: fullName || username,
        ...(avatarUrl ? { avatarUrl } : {}),
        likesCount: asPositiveNumber(data.likes_count) ?? 0,
        playlistCount: asPositiveNumber(data.playlist_count) ?? 0,
    };
};

/** Parses `/search/tracks` response. */
export const parseSoundCloudSearchTracks = (rawJson: string): {
    items: FoliumSourceSong[];
    total?: number;
    hasMore: boolean;
} => {
    const data = safeParseJson(rawJson);
    if (!data) return { items: [], hasMore: false };
    const list = Array.isArray(data.collection) ? data.collection : [];
    const items = list.map(parseSoundCloudTrack).filter((song): song is FoliumSourceSong => song !== null);
    const total = asPositiveNumber(data.total_results);
    const nextHref = asString(data.next_href);
    return {
        items,
        ...(total !== undefined ? { total } : {}),
        hasMore: Boolean(nextHref),
    };
};

/** Parses `/search/albums` or `/search/playlists_without_albums` response. */
export const parseSoundCloudSearchCollections = (
    rawJson: string,
    forcedKind: 'album' | 'playlist',
): {
    items: FoliumSourceCollection[];
    total?: number;
    hasMore: boolean;
} => {
    const data = safeParseJson(rawJson);
    if (!data) return { items: [], hasMore: false };
    const list = Array.isArray(data.collection) ? data.collection : [];
    const items: FoliumSourceCollection[] = [];
    for (const rawItem of list) {
        const parsed = parseSoundCloudPlaylist(rawItem);
        if (!parsed) continue;
        const normalized: FoliumSourceCollection = forcedKind === 'album'
            ? {
                ...parsed.collection,
                type: 'album',
                artists: parsed.collection.artists ?? (parsed.collection.creator ? [{ id: parsed.collection.creator.id, name: parsed.collection.creator.nickname, ref: false }] : []),
            }
            : {
                ...parsed.collection,
                type: 'playlist',
            };
        items.push(normalized);
    }
    const total = asPositiveNumber(data.total_results);
    const nextHref = asString(data.next_href);
    return {
        items,
        ...(total !== undefined ? { total } : {}),
        hasMore: Boolean(nextHref),
    };
};

/** Parses `/me/library/all` into deduplicated user playlists and saved albums (`is_album: true`). */
export const parseSoundCloudLibrary = (rawJson: string): {
    playlists: FoliumSourceCollection[];
    albums: FoliumSourceCollection[];
} => {
    const data = safeParseJson(rawJson);
    if (!data) return { playlists: [], albums: [] };
    const list = Array.isArray(data.collection) ? data.collection : [];
    const playlists: FoliumSourceCollection[] = [];
    const albums: FoliumSourceCollection[] = [];
    const seen = new Set<string>();

    for (const entry of list) {
        const rec = asRecord(entry);
        if (!rec) continue;
        const rawPlaylist = asRecord(rec.playlist) ?? rec;
        const parsed = parseSoundCloudPlaylist(rawPlaylist);
        if (!parsed) continue;
        if (seen.has(parsed.collection.id)) continue;
        seen.add(parsed.collection.id);
        if (parsed.collection.type === 'album') {
            albums.push(parsed.collection);
        } else {
            playlists.push(parsed.collection);
        }
    }

    return { playlists, albums };
};

/** Parses `/users/:id/track_likes` or `/me/track_likes` into liked FoliumSourceSongs. */
export const parseSoundCloudTrackLikes = (rawJson: string): {
    tracks: FoliumSourceSong[];
    nextHref?: string;
} => {
    const data = safeParseJson(rawJson);
    if (!data) return { tracks: [] };
    const list = Array.isArray(data.collection) ? data.collection : [];
    const tracks: FoliumSourceSong[] = [];
    for (const entry of list) {
        const rec = asRecord(entry);
        const candidate = rec && asRecord(rec.track) ? rec.track : entry;
        const parsed = parseSoundCloudTrack(candidate);
        if (parsed) tracks.push(parsed);
    }
    const nextHref = asString(data.next_href);
    return {
        tracks,
        ...(nextHref ? { nextHref } : {}),
    };
};

/** Parses `/stream` authenticated activity feed (posted & reposted tracks and playlists/albums). */
export const parseSoundCloudStream = (
    rawJson: string,
    subtitles: SoundCloudStreamSubtitleBuilder,
): SoundCloudStreamPage => {
    const data = safeParseJson(rawJson);
    if (!data) return { items: [], tracks: [] };
    const list = Array.isArray(data.collection) ? data.collection : [];
    const items: FoliumSourceExploreItem[] = [];
    const tracks: FoliumSourceSong[] = [];
    const seen = new Set<string>();

    for (const entry of list) {
        const rec = asRecord(entry);
        if (!rec) continue;
        const kind = asString(rec.type).toLowerCase();
        const actor = asRecord(rec.user);
        const actorName = asString(actor?.username) || asString(actor?.full_name);

        if (rec.track) {
            const song = parseSoundCloudTrack(rec.track);
            if (!song || seen.has(song.id)) continue;
            seen.add(song.id);
            tracks.push(song);
            const artistName = song.artists[0]?.name || actorName;
            const subtitle = kind.includes('repost') && actorName
                ? subtitles.repost(actorName)
                : (artistName ? subtitles.posted(artistName) : '');
            items.push({
                kind: 'collection',
                collection: wrapSoundCloudTrackAsCollection(song),
                ...(subtitle ? { subtitle } : {}),
            });
            continue;
        }

        if (rec.playlist) {
            const parsed = parseSoundCloudPlaylist(rec.playlist);
            if (!parsed || seen.has(parsed.collection.id)) continue;
            seen.add(parsed.collection.id);
            tracks.push(...parsed.tracks);
            const ownerName = parsed.collection.artists?.[0]?.name || parsed.collection.creator?.nickname || actorName;
            const subtitle = kind.includes('repost') && actorName
                ? subtitles.repost(actorName)
                : (ownerName ? subtitles.posted(ownerName) : '');
            items.push({
                kind: 'collection',
                collection: parsed.collection,
                ...(subtitle ? { subtitle } : {}),
            });
        }
    }

    const nextHref = asString(data.next_href);
    return {
        items,
        tracks,
        ...(nextHref ? { nextHref } : {}),
    };
};

/** Parses `/mixed-selections` into explore sections of curated playlists/mixes. */
export const parseSoundCloudMixedSelections = (rawJson: string): FoliumSourceExploreSection[] => {
    const data = safeParseJson(rawJson);
    if (!data) return [];
    const selections = Array.isArray(data.collection) ? data.collection : [];
    const sections: FoliumSourceExploreSection[] = [];

    for (const selection of selections) {
        const rec = asRecord(selection);
        if (!rec) continue;
        const sectionId = asString(rec.id) || asString(rec.urn) || `selection-${sections.length}`;
        const title = asString(rec.title);
        const itemsWrapper = asRecord(rec.items);
        const rawList = Array.isArray(itemsWrapper?.collection) ? itemsWrapper.collection : [];
        const items: FoliumSourceExploreItem[] = [];
        for (const item of rawList) {
            const parsed = parseSoundCloudPlaylist(item);
            if (!parsed) continue;
            const creator = parsed.collection.creator?.nickname || parsed.collection.artists?.[0]?.name || '';
            items.push({
                kind: 'collection',
                collection: parsed.collection,
                ...(creator ? { subtitle: creator } : {}),
            });
        }
        if (items.length > 0) {
            sections.push({
                id: `sc-sel-${sectionId}`,
                title: title || 'Selections',
                items,
            });
        }
    }

    return sections;
};

/** Parses `/charts` public discovery feed as clickable single-track cards. */
export const parseSoundCloudCharts = (rawJson: string): {
    items: FoliumSourceExploreItem[];
    tracks: FoliumSourceSong[];
    nextHref?: string;
} => {
    const data = safeParseJson(rawJson);
    if (!data) return { items: [], tracks: [] };
    const list = Array.isArray(data.collection) ? data.collection : [];
    const items: FoliumSourceExploreItem[] = [];
    const tracks: FoliumSourceSong[] = [];
    const seen = new Set<string>();

    for (const entry of list) {
        const rec = asRecord(entry);
        const candidate = rec && asRecord(rec.track) ? rec.track : entry;
        const song = parseSoundCloudTrack(candidate);
        if (!song || seen.has(song.id)) continue;
        seen.add(song.id);
        tracks.push(song);
        const artistName = song.artists[0]?.name || '';
        items.push({
            kind: 'collection',
            collection: wrapSoundCloudTrackAsCollection(song),
            ...(artistName ? { subtitle: artistName } : {}),
        });
    }

    const nextHref = asString(data.next_href);
    return {
        items,
        tracks,
        ...(nextHref ? { nextHref } : {}),
    };
};

/** Parses a SoundCloud transcoding media resolver response (`{ "url": "https://..." }`). */
export const parseSoundCloudMediaUrlResponse = (rawJson: string): string | null => {
    const data = safeParseJson(rawJson);
    const url = asString(data?.url);
    return url.startsWith('https://') ? url : null;
};
