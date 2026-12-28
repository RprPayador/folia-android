import type {
    FoliumJsonValue,
    FoliumSourceCollection,
    FoliumSourceNamedRef,
    FoliumSourceSong,
} from '@folia/folium';
import { bandcampArtUrl, bandcampPhotoUrl } from './bandcampCovers';

// Pure HTML and JSON parsers for Bandcamp search, album/track pages, collection, wishlist, Music Feed, and Discover.

export interface BandcampParsedTralbum {
    id: string;
    itemType: 'album' | 'track';
    title: string;
    artist: string;
    artistId: string;
    artistUrl: string;
    url: string;
    /** Canonical parent album URL when parsing a track page that belongs to a larger Bandcamp album. */
    parentAlbumUrl?: string;
    /** Numeric parent album id (`current.album_id`) when parsing a track page belonging to an album. */
    parentAlbumId?: string;
    coverUrl?: string;
    about?: string;
    publishedAt?: number;
    tracks: FoliumSourceSong[];
    streamUrlByTrackId: Record<string, string>;
    lyricsByTrackId: Record<string, string>;
}

export interface BandcampSearchResult {
    songs: FoliumSourceSong[];
    albums: FoliumSourceCollection[];
    artists: FoliumSourceCollection[];
    hasMore: boolean;
}

export interface BandcampCollectionSummary {
    fanId: string;
    username: string;
    name: string;
    profileUrl?: string;
    avatarUrl?: string;
    itemCount: number;
    collectionCount?: number;
    wishlistCount?: number;
}

export interface BandcampFanItemsPage {
    items: FoliumSourceCollection[];
    hasMore: boolean;
    lastToken?: string;
    total?: number;
}

export interface BandcampFeedStoryItem {
    featuredSong?: FoliumSourceSong;
    collection: FoliumSourceCollection;
    subtitle: string;
    storyType: 'nr' | 'np' | 'fp' | string;
    storyDate: number;
    fanName?: string;
    fanUsername?: string;
    comment?: string;
}

export interface BandcampMusicFeedPage {
    items: BandcampFeedStoryItem[];
    oldestStoryDate?: number;
    hasMore: boolean;
    crumb?: string;
    fanId?: string;
}

export interface BandcampDiscoverPage {
    items: Array<{ collection: FoliumSourceCollection; subtitle: string }>;
    nextCursor?: string;
    hasMore: boolean;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
    '&quot;': '"',
    '&apos;': "'",
    '&#39;': "'",
    '&#x27;': "'",
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&nbsp;': ' ',
};

export const decodeHtmlEntities = (raw: string): string => (
    raw
        .replace(/&(?:quot|apos|amp|lt|gt|nbsp|#39|#x27);/gi, match => NAMED_ENTITIES[match.toLowerCase()] ?? match)
        .replace(/&#(\d+);/g, (_m, code) => {
            const num = Number(code);
            return Number.isFinite(num) ? String.fromCodePoint(num) : '';
        })
        .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
            const num = Number.parseInt(hex, 16);
            return Number.isFinite(num) ? String.fromCodePoint(num) : '';
        })
);

export const stripHtmlTags = (raw: string): string => (
    decodeHtmlEntities(raw.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
);

/** Extracts and JSON-parses an HTML attribute such as `data-tralbum="..."` or `data-blob="..."`. */
export const extractHtmlDataJson = <T = Record<string, unknown>>(html: string, attributeName: string): T | null => {
    const escaped = attributeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const doubleQuoted = new RegExp(`${escaped}\\s*=\\s*"([^"]*)"`, 'i').exec(html);
    const singleQuoted = !doubleQuoted ? new RegExp(`${escaped}\\s*=\\s*'([^']*)'`, 'i').exec(html) : null;
    const rawValue = doubleQuoted?.[1] ?? singleQuoted?.[1];
    if (!rawValue) return null;
    try {
        return JSON.parse(decodeHtmlEntities(rawValue)) as T;
    } catch {
        return null;
    }
};

export const normalizeBandcampUrl = (rawUrl: string | null | undefined, baseUrl = 'https://bandcamp.com'): string => {
    let trimmed = String(rawUrl ?? '').trim();
    if (!trimmed) return '';
    // Bandcamp fuzzysearch occasionally duplicates the origin prefix (`https://a.bandcamp.comhttps://a.bandcamp.com/album/...`).
    const repeatedSchemeIdx = trimmed.lastIndexOf('https://');
    if (repeatedSchemeIdx > 0) {
        trimmed = trimmed.slice(repeatedSchemeIdx);
    }
    try {
        const resolved = new URL(trimmed, baseUrl);
        if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return '';
        resolved.protocol = 'https:';
        resolved.hash = '';
        // Drop Bandcamp tracking query params while preserving canonical paths.
        resolved.searchParams.delete('from');
        resolved.searchParams.delete('search_item_id');
        resolved.searchParams.delete('search_item_type');
        resolved.searchParams.delete('search_match_part');
        resolved.searchParams.delete('search_page_id');
        resolved.searchParams.delete('search_page_no');
        resolved.searchParams.delete('search_rank');
        return resolved.toString();
    } catch {
        return '';
    }
};

const safeRecord = (value: unknown): Record<string, unknown> => (
    value && typeof value === 'object' ? value as Record<string, unknown> : {}
);

const safeString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const safeNumber = (value: unknown): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
};

const parseBandcampDateMs = (value: unknown): number | undefined => {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value > 1e12 ? value : value * 1000;
    }
    if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
};

const extractBandOrigin = (url: string): string => {
    try {
        return new URL(url).origin;
    } catch {
        return 'https://bandcamp.com';
    }
};

const extractBandSlug = (url: string): string => {
    try {
        const host = new URL(url).hostname.toLowerCase();
        if (host.endsWith('.bandcamp.com')) {
            return host.slice(0, -'.bandcamp.com'.length);
        }
        return host;
    } catch {
        return '';
    }
};

const makeArtistRef = (name: string, id: string): FoliumSourceNamedRef => ({
    id,
    name: name || 'Unknown Artist',
    ref: Boolean(id),
});

export const buildBandcampSongId = (trackId: string | number | undefined, pageUrl: string): string => {
    const cleanTrackId = String(trackId ?? '').trim();
    if (cleanTrackId && /^\d+$/.test(cleanTrackId)) {
        return `bc:t:${cleanTrackId}`;
    }
    return `bc:url:${encodeURIComponent(pageUrl)}`;
};

export const buildBandcampCollectionId = (
    itemType: 'album' | 'track',
    itemId: string | number | undefined,
    itemUrl: string,
): string => {
    const cleanId = String(itemId ?? '').trim();
    const prefix = itemType === 'track' ? 't' : 'a';
    if (cleanId && /^\d+$/.test(cleanId)) {
        return `bc:${prefix}:${cleanId}`;
    }
    return `bc:${prefix}:url:${encodeURIComponent(itemUrl)}`;
};

/** Parses Bandcamp `data-tralbum` object (from an album or track page) into normalized tracks, streams, and lyrics. */
export const parseTralbumData = (
    raw: Record<string, unknown>,
    pageUrl: string,
    extraLyrics?: string,
): BandcampParsedTralbum | null => {
    const current = safeRecord(raw.current);
    const rawItemType = safeString(raw.item_type || current.type).toLowerCase();
    const itemType: 'album' | 'track' = rawItemType === 'track' ? 'track' : 'album';
    const canonicalUrl = normalizeBandcampUrl(safeString(raw.url) || pageUrl) || normalizeBandcampUrl(pageUrl);
    const bandOrigin = extractBandOrigin(canonicalUrl || 'https://bandcamp.com');
    const artist = safeString(raw.artist) || safeString(current.artist) || extractBandSlug(canonicalUrl) || 'Bandcamp Artist';
    const bandId = safeString(raw.band_id ?? current.band_id) || extractBandSlug(canonicalUrl);
    const albumIdNum = safeNumber(raw.id ?? current.id);
    const title = safeString(current.title) || safeString(raw.album_title) || 'Untitled';
    const coverUrl = bandcampArtUrl(raw.art_id as string | number | undefined, 10)
        ?? bandcampArtUrl(current.art_id as string | number | undefined, 10);
    const about = safeString(current.about) || undefined;
    const publishedAt = parseBandcampDateMs(current.release_date ?? raw.album_release_date);
    const rawParentAlbumUrl = safeString(raw.album_url || current.album_url);
    const parentAlbumUrl = rawParentAlbumUrl ? normalizeBandcampUrl(rawParentAlbumUrl, bandOrigin) : '';
    const parentAlbumIdNum = safeNumber(current.album_id ?? raw.album_id);

    const collectionId = buildBandcampCollectionId(itemType, albumIdNum, canonicalUrl);
    const artistRef = makeArtistRef(artist, bandId ? `bc:b:${bandId}` : '');
    const albumRef = {
        id: collectionId,
        name: title,
        ...(coverUrl ? { coverUrl } : {}),
        ref: true,
    };

    const rawTracks = Array.isArray(raw.trackinfo) ? raw.trackinfo : [];
    const tracks: FoliumSourceSong[] = [];
    const streamUrlByTrackId: Record<string, string> = {};
    const lyricsByTrackId: Record<string, string> = {};

    for (let idx = 0; idx < rawTracks.length; idx += 1) {
        const item = safeRecord(rawTracks[idx]);
        const trackNumId = safeNumber(item.track_id ?? item.id);
        const rawTitleLink = safeString(item.title_link);
        const trackPageUrl = rawTitleLink
            ? normalizeBandcampUrl(rawTitleLink, bandOrigin)
            : canonicalUrl;
        const songId = buildBandcampSongId(trackNumId, trackPageUrl || `${canonicalUrl}#${idx + 1}`);
        const trackTitle = safeString(item.title) || `${title} #${idx + 1}`;
        const trackArtist = safeString(item.artist) || artist;
        const durationSec = safeNumber(item.duration);
        const durationMs = durationSec !== undefined && durationSec > 0 ? Math.round(durationSec * 1000) : undefined;
        const fileMap = safeRecord(item.file);
        const mp3Url = safeString(fileMap['mp3-128']);
        const trackLyrics = safeString(item.lyrics) || (rawTracks.length === 1 ? safeString(extraLyrics) : '');

        if (mp3Url) {
            streamUrlByTrackId[songId] = mp3Url;
            if (trackNumId !== undefined) {
                streamUrlByTrackId[String(trackNumId)] = mp3Url;
            }
        }
        if (trackLyrics) {
            lyricsByTrackId[songId] = trackLyrics;
        }

        const songData: Record<string, FoliumJsonValue> = {
            pageUrl: trackPageUrl || canonicalUrl,
            albumUrl: canonicalUrl,
            streamable: Boolean(mp3Url),
            bandUrl: bandOrigin,
            itemType,
            ...(trackNumId !== undefined ? { trackId: String(trackNumId) } : {}),
            ...(albumIdNum !== undefined ? { albumId: String(albumIdNum) } : {}),
            ...(bandId ? { bandId: String(bandId) } : {}),
            ...(trackLyrics ? { hasLyrics: true } : {}),
        };

        tracks.push({
            id: songId,
            title: trackTitle,
            artists: [makeArtistRef(trackArtist, artistRef.id)],
            album: albumRef,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(coverUrl ? { coverUrl } : {}),
            data: songData,
        });
    }

    return {
        id: collectionId,
        itemType,
        title,
        artist,
        artistId: artistRef.id,
        artistUrl: bandOrigin,
        url: canonicalUrl,
        ...(parentAlbumUrl && parentAlbumUrl !== canonicalUrl ? { parentAlbumUrl } : {}),
        ...(parentAlbumIdNum !== undefined ? { parentAlbumId: String(parentAlbumIdNum) } : {}),
        ...(coverUrl ? { coverUrl } : {}),
        ...(about ? { about } : {}),
        ...(publishedAt !== undefined ? { publishedAt } : {}),
        tracks,
        streamUrlByTrackId,
        lyricsByTrackId,
    };
};

/** Parses a Bandcamp album or track HTML page by extracting `data-tralbum` and optional static lyrics. */
export const parseTralbumHtml = (html: string, pageUrl: string): BandcampParsedTralbum | null => {
    const tralbum = extractHtmlDataJson<Record<string, unknown>>(html, 'data-tralbum');
    if (!tralbum) return null;
    const lyricsMatch = /<div[^>]*class="[^"]*\blyricsText\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
    const extractedLyrics = lyricsMatch ? stripHtmlTags(lyricsMatch[1].replace(/<br\s*\/?>/gi, '\n')) : undefined;
    return parseTralbumData(tralbum, pageUrl, extractedLyrics);
};

/** Parses Bandcamp HTML search results (`https://bandcamp.com/search?q=...`) into songs, albums, and artists. */
export const parseBandcampSearchHtml = (html: string): BandcampSearchResult => {
    const songs: FoliumSourceSong[] = [];
    const albums: FoliumSourceCollection[] = [];
    const artists: FoliumSourceCollection[] = [];

    const itemRegex = /<li[^>]*class="[^"]*\bsearchresult\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let match: RegExpExecArray | null = null;

    while ((match = itemRegex.exec(html)) !== null) {
        const block = match[1];
        const typeMatch = /<div[^>]*class="[^"]*\bitemtype\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const rawType = typeMatch ? stripHtmlTags(typeMatch[1]).toLowerCase() : '';

        const headingMatch = /<div[^>]*class="[^"]*\bheading\b[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
        if (!headingMatch) continue;
        const itemUrl = normalizeBandcampUrl(decodeHtmlEntities(headingMatch[1]));
        const title = stripHtmlTags(headingMatch[2]);
        if (!itemUrl || !title) continue;

        const subheadMatch = /<div[^>]*class="[^"]*\bsubhead\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const subheadText = subheadMatch ? stripHtmlTags(subheadMatch[1]) : '';

        const imgMatch = /<div[^>]*class="[^"]*\bart\b[^"]*"[^>]*>[\s\S]*?<img[^>]*src="([^"]+)"/i.exec(block);
        const coverUrl = imgMatch ? normalizeBandcampUrl(decodeHtmlEntities(imgMatch[1])) : undefined;

        const lengthMatch = /<div[^>]*class="[^"]*\blength\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const lengthText = lengthMatch ? stripHtmlTags(lengthMatch[1]) : '';
        const tracksNumMatch = /(\d+)\s+tracks?/i.exec(lengthText);
        const trackCount = tracksNumMatch ? Number(tracksNumMatch[1]) : undefined;

        const releasedMatch = /<div[^>]*class="[^"]*\breleased\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
        const releasedText = releasedMatch ? stripHtmlTags(releasedMatch[1]).replace(/^released\s+/i, '') : '';
        const publishedAt = parseBandcampDateMs(releasedText);

        const searchItemIdMatch = /[?&]search_item_id=(\d+)/i.exec(decodeHtmlEntities(headingMatch[1]));
        const searchItemId = searchItemIdMatch?.[1];
        const bandOrigin = extractBandOrigin(itemUrl);
        const bandSlug = extractBandSlug(itemUrl);

        if (rawType === 'track') {
            let albumName = '';
            let artistName = '';
            const fromByMatch = /^from\s+(.+?)\s+by\s+(.+)$/i.exec(subheadText);
            if (fromByMatch) {
                albumName = fromByMatch[1].trim();
                artistName = fromByMatch[2].trim();
            } else {
                artistName = subheadText.replace(/^by\s+/i, '').trim() || bandSlug;
            }
            const songId = buildBandcampSongId(searchItemId, itemUrl);
            songs.push({
                id: songId,
                title,
                artists: [makeArtistRef(artistName, bandSlug ? `bc:b:${bandSlug}` : '')],
                ...(albumName ? { album: { id: buildBandcampCollectionId('album', undefined, itemUrl), name: albumName, ...(coverUrl ? { coverUrl } : {}), ref: false } } : {}),
                ...(coverUrl ? { coverUrl } : {}),
                data: {
                    pageUrl: itemUrl,
                    albumUrl: itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'track',
                    ...(searchItemId ? { trackId: searchItemId } : {}),
                },
            });
        } else if (rawType === 'album') {
            const artistName = subheadText.replace(/^by\s+/i, '').trim() || bandSlug;
            const collectionId = buildBandcampCollectionId('album', searchItemId, itemUrl);
            albums.push({
                id: collectionId,
                type: 'album',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                artists: [makeArtistRef(artistName, bandSlug ? `bc:b:${bandSlug}` : '')],
                ...(trackCount !== undefined ? { trackCount } : {}),
                ...(publishedAt !== undefined ? { publishedAt } : {}),
                data: {
                    itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'album',
                    ...(searchItemId ? { itemId: searchItemId } : {}),
                },
            });
        } else if (rawType === 'artist' || rawType === 'label') {
            artists.push({
                id: `bc:b:${searchItemId || bandSlug || encodeURIComponent(itemUrl)}`,
                type: 'artist',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                ...(subheadText ? { description: subheadText } : {}),
                data: {
                    itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'band',
                },
            });
        }
    }

    const hasMore = /class="[^"]*\bnextprev\b[^"]*\bnext\b[^"]*"/i.test(html) || /<a[^>]*class="[^"]*\bnextprev\b[^"]*"[^>]*>\s*next/i.test(html);
    return { songs, albums, artists, hasMore };
};

const normalizeBandcampArtFallbackUrl = (
    rawImg: string | null | undefined,
    itemType: string,
): string | undefined => {
    const normalized = normalizeBandcampUrl(rawImg);
    if (!normalized) return undefined;
    // Bandcamp fuzzysearch occasionally omits the `a` prefix on track/album `img` URLs
    // (e.g. `https://f4.bcbits.com/img/1951090519_3.jpg` -> 404, whereas `a1951090519_10.jpg` -> 200).
    // Preserve `00...` band/artist avatar IDs untouched.
    if (itemType === 't' || itemType === 'a') {
        const missingPrefix = /^(https:\/\/[^/]+\.bcbits\.com\/img\/)([1-9]\d+)_\d+\.(jpe?g|png|webp)$/i.exec(normalized);
        if (missingPrefix) {
            return `${missingPrefix[1]}a${missingPrefix[2]}_10.${missingPrefix[3]}`;
        }
    }
    return normalized;
};

/** Parses Bandcamp public JSON autocomplete search (`/api/fuzzysearch/2/app_autocomplete`) as a structured fallback. */
export const parseBandcampFuzzySearchJson = (jsonText: string): BandcampSearchResult => {
    let parsed: Record<string, unknown>;
    try {
        parsed = safeRecord(JSON.parse(jsonText));
    } catch {
        return { songs: [], albums: [], artists: [], hasMore: false };
    }
    const rawResults = Array.isArray(parsed.results) ? parsed.results : [];
    const songs: FoliumSourceSong[] = [];
    const albums: FoliumSourceCollection[] = [];
    const artists: FoliumSourceCollection[] = [];

    for (const raw of rawResults) {
        const entry = safeRecord(raw);
        const type = safeString(entry.type).toLowerCase();
        const title = safeString(entry.name);
        const itemUrl = normalizeBandcampUrl(safeString(entry.url));
        if (!title || !itemUrl) continue;

        const itemId = safeNumber(entry.id);
        const bandId = safeNumber(entry.band_id);
        const bandOrigin = extractBandOrigin(itemUrl);
        const bandSlug = extractBandSlug(itemUrl);
        const artistName = safeString(entry.band_name) || bandSlug || 'Bandcamp Artist';
        const coverUrl = bandcampArtUrl(entry.art_id as string | number | undefined, 10)
            ?? normalizeBandcampArtFallbackUrl(safeString(entry.img), type);

        if (type === 't') {
            const albumName = safeString(entry.album_name);
            const albumId = safeNumber(entry.album_id);
            const songId = buildBandcampSongId(itemId, itemUrl);
            songs.push({
                id: songId,
                title,
                artists: [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : (bandSlug ? `bc:b:${bandSlug}` : ''))],
                ...(albumName
                    ? {
                        album: {
                            id: buildBandcampCollectionId('album', albumId, itemUrl),
                            name: albumName,
                            ...(coverUrl ? { coverUrl } : {}),
                            ref: false,
                        },
                    }
                    : {}),
                ...(coverUrl ? { coverUrl } : {}),
                data: {
                    pageUrl: itemUrl,
                    albumUrl: itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'track',
                    ...(itemId !== undefined ? { trackId: String(itemId) } : {}),
                    ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                },
            });
        } else if (type === 'a') {
            const collectionId = buildBandcampCollectionId('album', itemId, itemUrl);
            albums.push({
                id: collectionId,
                type: 'album',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                artists: [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : (bandSlug ? `bc:b:${bandSlug}` : ''))],
                data: {
                    itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'album',
                    ...(itemId !== undefined ? { itemId: String(itemId) } : {}),
                    ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                },
            });
        } else if (type === 'b') {
            artists.push({
                id: `bc:b:${itemId !== undefined ? String(itemId) : (bandSlug || encodeURIComponent(itemUrl))}`,
                type: 'artist',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                ...(safeString(entry.location) ? { description: safeString(entry.location) } : {}),
                data: {
                    itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'band',
                },
            });
        }
    }

    return { songs, albums, artists, hasMore: false };
};

const resolveBandcampElasticUrl = (root: string, itemPath: string): string => {
    const cleanPath = safeString(itemPath);
    if (cleanPath.startsWith('https://') || cleanPath.startsWith('http://')) {
        return normalizeBandcampUrl(cleanPath);
    }
    const cleanRoot = safeString(root).replace(/\/+$/, '');
    if (cleanRoot && cleanPath) {
        const joinedPath = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
        return normalizeBandcampUrl(`${cleanRoot}${joinedPath}`);
    }
    return normalizeBandcampUrl(cleanRoot || cleanPath);
};

/**
 * Parses Bandcamp's public Elastic search JSON (`POST /api/bcsearch_public_api/1/autocomplete_elastic`).
 * Unlike `/api/fuzzysearch/2/app_autocomplete` (which returns bands and albums only), this endpoint
 * returns real `type: "t"` tracks with playable URLs alongside albums and artists.
 */
export const parseBandcampElasticSearchJson = (jsonText: string): BandcampSearchResult => {
    let parsed: Record<string, unknown>;
    try {
        parsed = safeRecord(JSON.parse(jsonText));
    } catch {
        return { songs: [], albums: [], artists: [], hasMore: false };
    }
    const auto = safeRecord(parsed.auto);
    const rawResults = Array.isArray(auto.results)
        ? auto.results
        : (Array.isArray(parsed.results) ? parsed.results : []);
    const songs: FoliumSourceSong[] = [];
    const albums: FoliumSourceCollection[] = [];
    const artists: FoliumSourceCollection[] = [];

    for (const raw of rawResults) {
        const entry = safeRecord(raw);
        const type = safeString(entry.type).toLowerCase();
        const title = safeString(entry.name);
        const itemUrl = resolveBandcampElasticUrl(
            safeString(entry.item_url_root),
            safeString(entry.item_url_path || entry.url),
        );
        if (!title || !itemUrl) continue;

        const itemId = safeNumber(entry.id);
        const bandId = safeNumber(entry.band_id);
        const bandOrigin = extractBandOrigin(itemUrl);
        const bandSlug = extractBandSlug(itemUrl);
        const artistName = safeString(entry.band_name) || bandSlug || 'Bandcamp Artist';
        const coverUrl = bandcampArtUrl((entry.art_id ?? entry.img_id) as string | number | undefined, 10)
            ?? normalizeBandcampArtFallbackUrl(safeString(entry.img), type);

        if (type === 't') {
            const albumName = safeString(entry.album_name);
            const albumId = safeNumber(entry.album_id);
            const songId = buildBandcampSongId(itemId, itemUrl);
            songs.push({
                id: songId,
                title,
                artists: [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : (bandSlug ? `bc:b:${bandSlug}` : ''))],
                ...(albumName
                    ? {
                        album: {
                            id: buildBandcampCollectionId('album', albumId, itemUrl),
                            name: albumName,
                            ...(coverUrl ? { coverUrl } : {}),
                            ref: false,
                        },
                    }
                    : {}),
                ...(coverUrl ? { coverUrl } : {}),
                data: {
                    pageUrl: itemUrl,
                    albumUrl: itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'track',
                    ...(itemId !== undefined ? { trackId: String(itemId) } : {}),
                    ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                },
            });
        } else if (type === 'a') {
            const collectionId = buildBandcampCollectionId('album', itemId, itemUrl);
            albums.push({
                id: collectionId,
                type: 'album',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                artists: [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : (bandSlug ? `bc:b:${bandSlug}` : ''))],
                data: {
                    itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'album',
                    ...(itemId !== undefined ? { itemId: String(itemId) } : {}),
                    ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                },
            });
        } else if (type === 'b') {
            artists.push({
                id: `bc:b:${itemId !== undefined ? String(itemId) : (bandSlug || encodeURIComponent(itemUrl))}`,
                type: 'artist',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                ...(safeString(entry.location) ? { description: safeString(entry.location) } : {}),
                data: {
                    itemUrl,
                    bandUrl: bandOrigin,
                    itemType: 'band',
                },
            });
        }
    }

    return { songs, albums, artists, hasMore: false };
};

/** Parses a JSON string into a plain object record, returning null for non-JSON or non-object payloads. */
export const parseBandcampJsonObject = (jsonText: string): Record<string, unknown> | null => {
    if (!jsonText || !jsonText.trim()) return null;
    try {
        const parsed: unknown = JSON.parse(jsonText);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : null;
    } catch {
        return null;
    }
};

/** Parses an already-decoded `/api/fan/2/collection_summary` JSON object into a logged-in fan profile summary. */
export const parseCollectionSummaryObject = (parsed: Record<string, unknown>): BandcampCollectionSummary | null => {
    if (parsed.error === true) return null;
    const summary = safeRecord(parsed.collection_summary ?? parsed);
    const fanId = safeNumber(summary.fan_id ?? parsed.fan_id);
    const profileMatch = /^https:\/\/bandcamp\.com\/([a-z\d_-]+)\/?$/i.exec(safeString(summary.url || parsed.url));
    const username = safeString(summary.username || parsed.username) || profileMatch?.[1];
    if (!fanId || !username) return null;
    const name = safeString(summary.name) || username;
    const tralbumLookup = safeRecord(summary.tralbum_lookup);
    const photoId = safeNumber(summary.photo_id);
    const lookupCount = Object.keys(tralbumLookup).length;
    const rawCollectionCount = safeNumber(summary.collection_count ?? parsed.collection_count);
    const rawWishlistCount = safeNumber(summary.wishlist_count ?? parsed.wishlist_count);
    const collectionCount = rawCollectionCount !== undefined && rawCollectionCount >= 0 ? rawCollectionCount : undefined;
    const wishlistCount = rawWishlistCount !== undefined && rawWishlistCount >= 0 ? rawWishlistCount : undefined;
    return {
        fanId: String(fanId),
        username,
        ...(profileMatch ? { profileUrl: `https://bandcamp.com/${profileMatch[1]}` } : {}),
        name,
        ...(photoId ? { avatarUrl: bandcampPhotoUrl(photoId, 41) } : {}),
        itemCount: lookupCount,
        ...(collectionCount !== undefined ? { collectionCount } : {}),
        ...(wishlistCount !== undefined ? { wishlistCount } : {}),
    };
};

/** Parses `/api/fan/2/collection_summary` JSON response into a logged-in fan profile summary. */
export const parseCollectionSummary = (jsonText: string): BandcampCollectionSummary | null => {
    const parsed = parseBandcampJsonObject(jsonText);
    if (!parsed) return null;
    return parseCollectionSummaryObject(parsed);
};

/** Extracts the fan profile avatar (`00`-prefixed `_41.jpg`) from `https://bandcamp.com/{username}` HTML `data-blob`. */
export const parseFanProfileAvatar = (html: string): string | undefined => {
    const blob = extractHtmlDataJson<Record<string, unknown>>(html, 'data-blob');
    if (blob) {
        const fanData = safeRecord(blob.fan_data);
        const photo = safeRecord(fanData.photo);
        const photoId = safeNumber(photo.image_id ?? photo.imageId ?? fanData.photo_id ?? fanData.photoId);
        if (photoId) {
            return bandcampPhotoUrl(photoId, 41);
        }
    }
    const imgMatch = /<img[^>]+class="[^"]*\b(?:popupImage|fan-photo)\b[^"]*"[^>]+src="(https:\/\/[^"]+\.bcbits\.com\/img\/00\d+_\d+\.(?:jpe?g|png|webp))"/i.exec(html);
    if (imgMatch?.[1]) {
        return normalizeBandcampUrl(decodeHtmlEntities(imgMatch[1])) || undefined;
    }
    return undefined;
};

/** Parses `/api/fancollection/1/collection_items` or `/wishlist_items` JSON into collections tagged by group. */
export const parseFanCollectionItems = (
    jsonText: string,
    group: 'collection' | 'wishlist',
): BandcampFanItemsPage => {
    let parsed: Record<string, unknown>;
    try {
        parsed = safeRecord(JSON.parse(jsonText));
    } catch {
        return { items: [], hasMore: false };
    }
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const items: FoliumSourceCollection[] = [];

    for (const rawEntry of rawItems) {
        const entry = safeRecord(rawEntry);
        const itemUrl = normalizeBandcampUrl(safeString(entry.item_url));
        const title = safeString(entry.item_title) || safeString(entry.album_title);
        if (!itemUrl || !title) continue;

        const rawType = safeString(entry.tralbum_type || entry.item_type).toLowerCase();
        const itemType: 'album' | 'track' = rawType === 't' || rawType === 'track' ? 'track' : 'album';
        const tralbumId = safeNumber(entry.tralbum_id ?? entry.item_id);
        const bandId = safeNumber(entry.band_id);
        const artistName = safeString(entry.band_name) || extractBandSlug(itemUrl) || 'Bandcamp Artist';
        const coverUrl = bandcampArtUrl(entry.item_art_id as string | number | undefined, 10)
            ?? normalizeBandcampUrl(safeString(entry.item_art_url))
            ?? undefined;
        const numTracks = safeNumber(entry.num_streamable_tracks ?? entry.num_tracks);
        const publishedAt = parseBandcampDateMs(entry.purchased ?? entry.added);
        const why = safeString(entry.why);

        const collectionId = buildBandcampCollectionId(itemType, tralbumId, itemUrl);
        items.push({
            id: collectionId,
            type: 'album',
            name: title,
            ...(coverUrl ? { coverUrl } : {}),
            artists: [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : '')],
            ...(numTracks !== undefined && numTracks > 0 ? { trackCount: numTracks } : {}),
            ...(publishedAt !== undefined ? { publishedAt } : {}),
            ...(why ? { description: why } : {}),
            isOwned: group === 'collection',
            data: {
                collectionGroup: group,
                itemUrl,
                itemType,
                ...(tralbumId !== undefined ? { tralbumId: String(tralbumId) } : {}),
                ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                ...(why ? { why } : {}),
            },
        });
    }

    const moreAvailable = parsed.more_available === true || parsed.more_available === 1;
    const lastToken = safeString(parsed.last_token) || undefined;
    const explicitTotal = group === 'wishlist'
        ? safeNumber(parsed.wishlist_count ?? parsed.total_count ?? parsed.total)
        : safeNumber(parsed.collection_count ?? parsed.total_count ?? parsed.total);
    return {
        items,
        hasMore: moreAvailable && Boolean(lastToken),
        ...(lastToken ? { lastToken } : {}),
        ...(explicitTotal !== undefined && explicitTotal >= 0 ? { total: explicitTotal } : {}),
    };
};

export interface BandcampFeedSubtitleBuilder {
    newRelease(artist: string): string;
    fanPurchase(fan: string, comment?: string): string;
    featured(artist: string): string;
}

/** Indexes the album metadata carried alongside the activity records on both feed endpoints. */
const feedTralbums = (sources: unknown[]): Map<string, Record<string, unknown>> => {
    const lookup = new Map<string, Record<string, unknown>>();
    for (const source of sources) {
        for (const [key, raw] of Object.entries(safeRecord(source))) {
            const album = safeRecord(raw);
            if (!Array.isArray(source)) lookup.set(key, album);
            const id = safeNumber(album.tralbum_id ?? album.item_id ?? album.id);
            if (id !== undefined) {
                const type = safeString(album.tralbum_type || album.item_type).toLowerCase();
                if (type) lookup.set(`${type[0]}${id}`, album);
                lookup.set(String(id), album);
            }
        }
    }
    return lookup;
};

const normalizeFeedStories = (
    feed: Record<string, unknown>,
    root: Record<string, unknown>,
    subtitles: BandcampFeedSubtitleBuilder,
): BandcampFeedStoryItem[] => {
    const stories = safeRecord(feed.stories ?? root.stories);
    const lists = [stories.entries, stories.story_list, feed.story_list, root.story_list];
    const entries = lists.find(list => Array.isArray(list) && list.length);
    if (!Array.isArray(entries)) return [];
    const lookup = feedTralbums([root.tralbum_lookup, feed.tralbum_lookup, stories.tralbum_lookup, stories.tralbums]);
    const items: BandcampFeedStoryItem[] = [];
    for (const raw of entries) {
        const story = safeRecord(raw);
        const rawKey = story.tralbum_id ?? story.item_id;
        const key = typeof rawKey === 'number' || typeof rawKey === 'string' ? String(rawKey) : '';
        const type = safeString(story.tralbum_type || story.item_type).toLowerCase();
        const metadata = lookup.get(safeString(story.tralbum_key)) ?? lookup.get(`${type.charAt(0) || 'a'}${key}`) ?? lookup.get(key);
        const entry: Record<string, unknown> = { ...metadata, ...Object.fromEntries(Object.entries(story).filter(([, value]) => value != null && value !== '')) };
        const hints = safeRecord(entry.url_hints);
        const rawType = safeString(entry.tralbum_type || entry.item_type || hints.item_type).toLowerCase();
        const itemType = rawType === 't' || rawType === 'track' ? 'track' : 'album';
        const subdomain = safeString(hints.subdomain);
        const slug = safeString(hints.slug);
        const hintedUrl = /^[a-z0-9-]+$/i.test(subdomain) && slug ? `https://${subdomain}.bandcamp.com/${itemType}/${encodeURIComponent(slug)}` : '';
        const itemUrl = normalizeBandcampUrl(safeString(entry.item_url || entry.tralbum_url || entry.album_url || entry.url) || hintedUrl);
        const title = safeString(entry.item_title || entry.album_title || entry.track_title || entry.title);
        if (!itemUrl || !title) continue;
        const tralbumId = safeNumber(entry.tralbum_id ?? entry.item_id ?? entry.id);
        const bandId = safeNumber(entry.band_id);
        const artistName = safeString(entry.band_name || entry.artist_name || entry.artist) || extractBandSlug(itemUrl) || 'Bandcamp Artist';
        const coverUrl = bandcampArtUrl((entry.item_art_id ?? entry.art_id) as string | number | undefined, 10)
            ?? normalizeBandcampUrl(safeString(entry.item_art_url));
        const numTracks = safeNumber(entry.num_streamable_tracks ?? entry.num_tracks);
        const storyType = safeString(entry.story_type).toLowerCase() || 'nr';
        const storyDate = safeNumber(entry.story_date) ?? 0;
        const fanName = safeString(entry.fan_name || entry.fan_username) || undefined;
        const fanUsername = safeString(entry.fan_username) || undefined;
        const comment = safeString(entry.why) || undefined;

        let subtitle: string;
        if (storyType === 'np' && fanName) {
            subtitle = subtitles.fanPurchase(fanName, comment);
        } else if (storyType === 'nr') {
            subtitle = subtitles.newRelease(artistName);
        } else {
            subtitle = comment || subtitles.featured(artistName);
        }

        const collectionId = buildBandcampCollectionId(itemType, tralbumId, itemUrl);
        const track = safeRecord(entry.featured_track);
        const trackId = safeNumber(entry.featured_track_id ?? track.track_id ?? track.id ?? (itemType === 'track' ? tralbumId : undefined));
        const trackTitle = safeString(entry.featured_track_title || track.track_title || track.title) || (itemType === 'track' ? title : '');
        const trackUrl = normalizeBandcampUrl(safeString(entry.featured_track_url || track.title_link || track.track_url || track.url), itemUrl);
        const songId = trackId || trackUrl ? buildBandcampSongId(trackId, trackUrl) : '';
        const pageUrl = trackUrl || itemUrl;
        const seconds = safeNumber(entry.featured_track_duration ?? track.duration);
        const durationMs = seconds !== undefined && seconds > 0 ? Math.round(seconds * 1000) : undefined;
        const number = safeNumber(entry.featured_track_number ?? track.track_number ?? track.track_num);
        const encodingsId = entry.featured_track_encodings_id ?? track.encodings_id;
        const streamValue = entry.streaming_url || track.streaming_url;
        const stream = safeString(streamValue) || safeString(safeRecord(streamValue)['mp3-128'] || safeRecord(track.file)['mp3-128']);
        const streamUrl = /^https:\/\/(?:[\w-]+\.)*bcbits\.com\//i.test(stream) ? stream : '';
        const artists = [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : '')];
        const featuredTrack: Record<string, FoliumJsonValue> | undefined = songId ? {
            id: songId, title: trackTitle, pageUrl, albumId: collectionId, albumName: title, artistName,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(number ? { trackNumber: number } : {}),
            ...(typeof encodingsId === 'string' || typeof encodingsId === 'number' ? { encodingsId: String(encodingsId) } : {}),
            ...(coverUrl ? { coverUrl } : {}),
        } : undefined;
        const featuredSong = featuredTrack && trackTitle ? {
            id: songId, title: trackTitle, artists, album: { id: collectionId, name: title, ref: true },
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(coverUrl ? { coverUrl } : {}),
            data: { pageUrl, albumUrl: itemUrl, ...(trackId ? { trackId: String(trackId) } : {}), ...(streamUrl ? { streamUrl } : {}) },
        } : undefined;
        items.push({
            ...(featuredSong ? { featuredSong } : {}),
            storyType,
            storyDate,
            ...(fanName ? { fanName } : {}),
            ...(fanUsername ? { fanUsername } : {}),
            ...(comment ? { comment } : {}),
            subtitle,
            collection: {
                id: collectionId,
                type: 'album',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                artists,
                description: subtitle,
                ...(numTracks !== undefined && numTracks > 0 ? { trackCount: numTracks } : {}),
                ...(storyDate > 0 ? { publishedAt: storyDate * 1000 } : {}),
                data: {
                    feedKind: 'music_feed',
                    ...(featuredTrack ? { featuredTrack } : {}),
                    storyType,
                    storyDate,
                    itemUrl,
                    itemType,
                    ...(tralbumId !== undefined ? { tralbumId: String(tralbumId) } : {}),
                    ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                    ...(fanName ? { fanName } : {}),
                    ...(comment ? { why: comment } : {}),
                },
            },
        });
    }
    return items;
};

/** Detects Fastly JS client-challenge HTML returned in place of Bandcamp HTML/JSON responses. */
export const isBandcampFastlyChallengeHtml = (bodyText: string): boolean => {
    if (!bodyText) return false;
    const trimmed = bodyText.trim();
    if (!trimmed.startsWith('<')) return false;
    if (trimmed.includes('/_fs-ch-') || trimmed.includes('client-challenge')) return true;
    return trimmed.length < 10_000
        && trimmed.includes('Content-Security-Policy')
        && !trimmed.includes('data-blob')
        && !trimmed.includes('data-tralbum')
        && !trimmed.includes('searchresult');
};

/** Parses initial Music Feed HTML (`https://bandcamp.com/<username>/feed`) including `data-blob` and pagination `crumb`. */
export const parseMusicFeedHtml = (html: string, subtitles: BandcampFeedSubtitleBuilder): BandcampMusicFeedPage => {
    const blob = extractHtmlDataJson<Record<string, unknown>>(html, 'data-blob');
    const crumbs = extractHtmlDataJson<Record<string, unknown>>(html, 'data-crumbs');
    const crumb = safeString(crumbs?.['fan_dash_feed_updates']) || undefined;
    if (!blob) {
        return { items: [], hasMore: false, ...(crumb ? { crumb } : {}) };
    }
    const feedData = safeRecord(blob.feed_data);
    const stories = safeRecord(feedData.stories ?? blob.stories);
    const fanData = safeRecord(blob.fan_data);
    const items = normalizeFeedStories(feedData, blob, subtitles);
    const oldestStoryDate = safeNumber(stories.oldest_story_date);
    const queryTimes = safeRecord(stories.query_times);
    const fanId = safeNumber(fanData.fan_id);
    const hasMore = Boolean(oldestStoryDate && oldestStoryDate > 0 && (items.length > 0 || Object.keys(queryTimes).length > 0));
    return {
        items,
        ...(oldestStoryDate !== undefined ? { oldestStoryDate } : {}),
        hasMore,
        ...(crumb ? { crumb } : {}),
        ...(fanId !== undefined ? { fanId: String(fanId) } : {}),
    };
};

/** Parses paginated Music Feed JSON (`POST /fan_dash_feed_updates`). */
export const parseMusicFeedUpdates = (jsonText: string, subtitles: BandcampFeedSubtitleBuilder): BandcampMusicFeedPage => {
    let parsed: Record<string, unknown>;
    try {
        parsed = safeRecord(JSON.parse(jsonText));
    } catch {
        throw new Error('Invalid Bandcamp Music Feed update');
    }
    if (parsed.error || parsed.ok === false) throw new Error('Bandcamp Music Feed update failed');
    const feedData = safeRecord(parsed.feed_data ?? parsed);
    const stories = safeRecord(feedData.stories ?? parsed.stories);
    const items = normalizeFeedStories(feedData, parsed, subtitles);
    const oldestStoryDate = safeNumber(stories.oldest_story_date);
    return {
        items,
        ...(oldestStoryDate !== undefined ? { oldestStoryDate } : {}),
        hasMore: Boolean(oldestStoryDate && oldestStoryDate > 0 && items.length > 0),
    };
};

/** Parses Bandcamp Discover API JSON (`POST /api/discover/1/discover_web`). */
export const parseDiscoverResponse = (jsonText: string): BandcampDiscoverPage => {
    let parsed: Record<string, unknown>;
    try {
        parsed = safeRecord(JSON.parse(jsonText));
    } catch {
        return { items: [], hasMore: false };
    }
    const results = Array.isArray(parsed.results) ? parsed.results : [];
    const items: Array<{ collection: FoliumSourceCollection; subtitle: string }> = [];

    for (const raw of results) {
        const entry = safeRecord(raw);
        const itemUrl = normalizeBandcampUrl(safeString(entry.item_url || entry.itemUrl || entry.url));
        const title = safeString(entry.title);
        if (!itemUrl || !title) continue;

        const rawType = safeString(entry.result_type || entry.resultType || entry.item_type || entry.itemType).toLowerCase();
        const itemType: 'album' | 'track' = rawType === 't' || rawType === 'track' ? 'track' : 'album';
        const itemId = safeNumber(entry.id ?? entry.itemId);
        const bandId = safeNumber(entry.band_id ?? entry.bandId);
        const artistName = safeString(entry.album_artist || entry.albumArtist || entry.band_name || entry.bandName)
            || extractBandSlug(itemUrl)
            || 'Bandcamp Artist';
        const primaryImage = safeRecord(entry.primary_image ?? entry.primaryImage);
        const coverUrl = bandcampArtUrl(
            (primaryImage.image_id ?? primaryImage.imageId ?? entry.art_id ?? entry.artId) as string | number | undefined,
            10,
        )
            ?? (normalizeBandcampUrl(safeString(entry.art_url || entry.artUrl)) || undefined);
        const genre = safeString(entry.band_genre_name || entry.bandGenreName || entry.genre_name || entry.genreName);
        const location = safeString(entry.band_location || entry.bandLocation);
        const trackCount = safeNumber(entry.track_count ?? entry.trackCount);
        const publishedAt = parseBandcampDateMs(entry.release_date ?? entry.releaseDate ?? entry.publish_date ?? entry.publishDate);
        const subtitleParts = [artistName, genre, location].filter(Boolean);
        const subtitle = subtitleParts.join(' · ');

        const collectionId = buildBandcampCollectionId(itemType, itemId, itemUrl);
        items.push({
            subtitle,
            collection: {
                id: collectionId,
                type: 'album',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                artists: [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : '')],
                description: subtitle,
                ...(trackCount !== undefined && trackCount > 0 ? { trackCount } : {}),
                ...(publishedAt !== undefined ? { publishedAt } : {}),
                data: {
                    feedKind: 'discover',
                    itemUrl,
                    itemType,
                    ...(itemId !== undefined ? { tralbumId: String(itemId) } : {}),
                    ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                    ...(genre ? { genre } : {}),
                },
            },
        });
    }

    const nextCursor = safeString(parsed.cursor) || undefined;
    const resultCount = safeNumber(parsed.result_count ?? parsed.resultCount);
    const hasMore = Boolean(nextCursor && items.length > 0 && (resultCount === undefined || items.length < resultCount));
    return {
        items,
        ...(nextCursor ? { nextCursor } : {}),
        hasMore,
    };
};

/** Parses Bandcamp Discover v3 fallback JSON (`GET /api/discover/3/get_web`). */
export const parseDiscoverV3Response = (jsonText: string, page = 0): BandcampDiscoverPage => {
    let parsed: Record<string, unknown>;
    try {
        parsed = safeRecord(JSON.parse(jsonText));
    } catch {
        return { items: [], hasMore: false };
    }
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const items: Array<{ collection: FoliumSourceCollection; subtitle: string }> = [];

    for (const raw of rawItems) {
        const entry = safeRecord(raw);
        const hints = safeRecord(entry.url_hints);
        const slug = safeString(hints.slug);
        const subdomain = safeString(hints.subdomain);
        const customDomain = hints.custom_domain_verified === true ? safeString(hints.custom_domain) : '';
        const rawType = safeString(hints.item_type || entry.type).toLowerCase();
        const itemType: 'album' | 'track' = rawType === 't' || rawType === 'track' ? 'track' : 'album';
        const directUrl = normalizeBandcampUrl(safeString(entry.item_url || entry.url));
        const host = customDomain || (subdomain ? `${subdomain}.bandcamp.com` : '');
        const itemUrl = directUrl || (host && slug ? normalizeBandcampUrl(`https://${host}/${itemType}/${slug}`) : '');
        const title = safeString(entry.primary_text || entry.title);
        if (!itemUrl || !title) continue;

        const itemId = safeNumber(entry.id);
        const bandId = safeNumber(entry.band_id);
        const artistName = safeString(entry.secondary_text || entry.band_name)
            || extractBandSlug(itemUrl)
            || 'Bandcamp Artist';
        const featuredTrack = safeRecord(entry.featured_track);
        const coverUrl = bandcampArtUrl(
            (entry.art_id ?? featuredTrack.art_id) as string | number | undefined,
            10,
        ) ?? undefined;
        const genre = safeString(entry.genre_text);
        const location = safeString(entry.location_text);
        const publishedAt = parseBandcampDateMs(entry.publish_date);
        const subtitleParts = [artistName, genre, location].filter(Boolean);
        const subtitle = subtitleParts.join(' · ');

        const collectionId = buildBandcampCollectionId(itemType, itemId, itemUrl);
        items.push({
            subtitle,
            collection: {
                id: collectionId,
                type: 'album',
                name: title,
                ...(coverUrl ? { coverUrl } : {}),
                artists: [makeArtistRef(artistName, bandId !== undefined ? `bc:b:${bandId}` : '')],
                description: subtitle,
                ...(publishedAt !== undefined ? { publishedAt } : {}),
                data: {
                    feedKind: 'discover',
                    itemUrl,
                    itemType,
                    ...(itemId !== undefined ? { tralbumId: String(itemId) } : {}),
                    ...(bandId !== undefined ? { bandId: String(bandId) } : {}),
                    ...(genre ? { genre } : {}),
                },
            },
        });
    }

    const safePage = Number.isFinite(page) && page >= 0 ? Math.floor(page) : 0;
    const hasMore = items.length > 0;
    return {
        items,
        ...(hasMore ? { nextCursor: String(safePage + 1) } : {}),
        hasMore,
    };
};

/** Formats static plain-text Bandcamp lyrics into an unsynced LRC-compatible block if present. */
export const formatBandcampPlainLyrics = (rawLyrics: string | null | undefined): string | null => {
    const clean = String(rawLyrics ?? '').replace(/\r\n/g, '\n').trim();
    if (!clean) return null;
    return clean;
};
