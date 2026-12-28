import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import { PlayerState, type LocalSong, type SongResult, type StageLoopMode, type UnifiedSong } from '../types';
import type { NavidromeSong } from '../types/navidrome';
import type { AutomixDeckId } from '../services/automix/automixSession';
import { omni } from '../services/onlineMusic/omni';
import { getNavidromeConfig, navidromeApi } from '../services/navidromeService';
import { getFromCache, getLocalSongs } from '../services/db';
import { getLocalLibraryCatalogSnapshot } from '../services/localLibraryEntityRepository';
import { buildLocalQueue } from '../services/playbackAdapters';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl, getSongDurationMs } from '../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../utils/coverUrl';
import {
    ANDROID_AUDIO_INTERRUPTION_EVENT,
    ANDROID_BACK_EVENT,
    ANDROID_BACKGROUND_EVENT,
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    ANDROID_EXTERNAL_INTENT_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    ANDROID_LOCAL_MEDIA_PROXY_PATH,
    ANDROID_MEDIA_ACTION_EVENT,
    ANDROID_NETWORK_CHANGED_EVENT,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    ANDROID_PENDING_SHARED_CONTENT_GLOBAL,
    ANDROID_SHARED_CONTENT_EVENT,
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    getAndroidBackHandlerCount,
    getAndroidNativePlugin,
    isAndroidApp,
    runAndroidBackHandlers,
    subscribeAndroidBackHandlerCount,
    type AndroidAudioInterruptionEvent,
    type AndroidExternalAudioItem,
    type AndroidExternalIntentEvent,
    type AndroidMediaActionEvent,
    type AndroidMediaQueueItemPayload,
    type AndroidMediaRepeatMode,
    type AndroidMediaShuffleMode,
    type AndroidMediaStatePayload,
    type AndroidNetworkStateEvent,
    type AndroidPluginListenerHandle,
    type AndroidSharedContentEvent,
    type AndroidSourceAuthChangedEvent,
    type AndroidSystemBarsState,
} from '../utils/androidRuntime';
import {
    consumeTransientInterruptionResume,
    recordAndroidAudioInterruption,
} from '../services/androidAudioInterruption';
import { getLastExplicitPauseIntentAt } from '../services/playbackFade';
import { recordAndroidNetworkState } from '../services/androidNetworkState';
import {
    OUTSIDE_LINK_FAILURE_EVENT,
    type OutsideLinkFailureDetail,
} from '../utils/system/outsideLink';
import i18n from '../i18n/config';
import { isAccountReadVerified } from '../components/android/androidSourceAuthHelpers';
import { useAndroidUiStore } from '../components/android/androidUiStore';
import { useAndroidVersionStore } from '../components/android/androidVersionStore';
import { useLoginWindowStore } from '../components/login/loginWindowStore';
import { useAudioSettingsStore } from '../stores/useAudioSettingsStore';
import { useCollectionNavigationStore } from '../stores/useCollectionNavigationStore';
import { useDisplaySleepStore } from '../stores/useDisplaySleepStore';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSearchNavigationStore } from '../stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../stores/useSettingsModalStore';
import { setStatusMessage } from '../stores/useStatusMessageStore';
import { logPlaybackFailure } from '../utils/playbackFailure';
import { shownLoopMode } from '../utils/loopMode';
import { buildImportedMetadataSnapshot } from '../utils/localSongMetadata';
import { getContrastRatio } from '../utils/themeColorMath';
import { useAndroidGestureExclusion } from './useAndroidGestureExclusion';

// Bridges Folia playback, safe areas, background lifecycle, and hardware back presses with native Android.

export interface UseAndroidNativeBridgeOptions {
    currentSong: SongResult | null;
    cachedCoverUrl: string | null;
    playerState: PlayerState;
    duration: number;
    currentTime: MotionValue<number>;
    audioRef?: RefObject<HTMLAudioElement | null>;
    getDisplayAudioElement?: () => HTMLAudioElement | null;
    activeDeck?: AutomixDeckId;
    isShowingTail?: boolean;
    /** True once initial persisted playback state hydration has settled (defaults to true for direct test mounts). */
    isPlaybackHydrated?: boolean;
    unknownArtistLabel: string;
    currentView: 'home' | 'player' | 'lattice';
    isDaylight: boolean;
    backgroundColor?: string;
    onNavigateHome: () => void;
    onNavigateToPlayer?: () => void;
    onNavigateBackFromLattice?: () => void;
    onPlayExternalAudio?: (song: LocalSong, queue?: LocalSong[]) => Promise<void> | void;
    onPlaySong?: (song: SongResult) => Promise<void> | void;
    onCloseOverlay: () => boolean;
    onPlay: () => Promise<void> | void;
    onPause: (options?: { immediate?: boolean }) => void;
    onPrev: () => void;
    onNext: () => Promise<void> | void;
    onSeek: (timeSec: number) => void;
    loopMode?: StageLoopMode;
    isFmMode?: boolean;
    canShuffleQueue?: boolean;
    onSetLoopMode?: (mode: StageLoopMode) => void;
    onShuffleQueue?: () => void;
}

const normalizeAndroidRepeatMode = (value: unknown): AndroidMediaRepeatMode => {
    if (value === 'one') return 'one';
    if (value === 'all') return 'all';
    return 'off';
};

const normalizeAndroidShuffleMode = (value: unknown): AndroidMediaShuffleMode => (
    value === 'all' ? 'all' : 'none'
);

const POSITION_SYNC_INTERVAL_MS = 10000;
export const ANDROID_CLOSING_FALLBACK_TIMEOUT_MS = 2000;
const MAX_TRACKED_MEDIA_ACTION_SEQS = 64;
const MAX_ANDROID_MEDIA_QUEUE_ITEMS = 20;
const MAX_INLINE_COVER_DATA_URL_LENGTH = 192 * 1024;
const MAX_INLINE_COVER_RAW_BYTES = 144 * 1024;
const INLINE_COVER_TARGET_PX = 256;
const INLINE_COVER_JPEG_QUALITY = 0.82;
const SUPPORTED_INLINE_COVER_PREFIX = /^data:image\/(?:jpeg|jpg|png|webp);base64,/i;

const isLocalAndroidCoverUrl = (rawUrl: string): boolean => (
    rawUrl.startsWith('/__folia_cover/')
    || rawUrl.startsWith('/__folia_local_media')
    || rawUrl.startsWith('blob:')
);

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
    const navidromeId = (song as Partial<NavidromeSong>).navidromeData?.id?.trim();
    if (navidromeId) {
        return `navidrome:${navidromeId}`;
    }
    if (typeof song.id === 'string' || typeof song.id === 'number') {
        const raw = String(song.id).trim();
        if (raw) return raw;
    }
    return song.name.trim();
};

/** Summarizes the active playback queue around the current song for native MediaSession queue sync. */
export const buildAndroidMediaQueuePayload = (
    playQueue: SongResult[],
    currentSong: SongResult | null,
    unknownArtistLabel: string,
    maxItems: number = MAX_ANDROID_MEDIA_QUEUE_ITEMS,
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
    const windowSongs = playQueue.slice(startIndex, startIndex + maxItems);
    const seen = new Set<string>();
    const items: AndroidMediaQueueItemPayload[] = [];
    for (const song of windowSongs) {
        const mediaId = resolveSongMediaId(song);
        if (!mediaId || seen.has(mediaId)) continue;
        seen.add(mediaId);
        const rawCover = getSongCoverUrl(song) || '';
        let coverUrl = '';
        if (rawCover.startsWith('https://')) {
            // Share the 600px bucket with currentSong metadata so queue artwork reuses the native disk cache.
            coverUrl = getSizedCoverUrl(rawCover, 600);
        } else if (SUPPORTED_INLINE_COVER_PREFIX.test(rawCover) && rawCover.length <= MAX_INLINE_COVER_DATA_URL_LENGTH) {
            coverUrl = rawCover;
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
    } catch {
        // Ignore IndexedDB lookup failure and continue fallback resolution.
    }

    if (targetId.startsWith('local:')) {
        const localId = targetId.slice('local:'.length).trim();
        if (localId) {
            try {
                const [localSongs, catalog] = await Promise.all([
                    getLocalSongs(),
                    getLocalLibraryCatalogSnapshot(),
                ]);
                const matchedLocal = localSongs.find(song => song.id === localId);
                if (matchedLocal) {
                    return buildLocalQueue([matchedLocal], undefined, catalog)[0] ?? null;
                }
            } catch {
                // Ignore local library lookup failure.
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
            } catch {
                // Navidrome unavailable or track not found; caller will fall back safely.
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
            } catch {
                // Provider unavailable or track not found; caller will fall back to current song.
            }
        }
    }

    return null;
};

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
    'discover',
    'stream',
    'search',
    'sets',
    'stations',
    'charts',
    'you',
    'people',
    'tags',
    'pages',
    'terms-of-use',
    'signin',
    'login',
    'upload',
    'messages',
    'notifications',
    'settings',
    'pro',
    'go',
]);

const SOUNDCLOUD_RESERVED_SUBPATHS = new Set([
    'sets',
    'tracks',
    'albums',
    'reposts',
    'likes',
    'followers',
    'following',
    'popular-tracks',
    'comments',
]);

const normalizePlayDeepLinkSourceId = (rawSourceId: string | null | undefined): string => {
    if (typeof rawSourceId !== 'string') return '';
    const trimmed = rawSourceId.trim();
    if (!trimmed) return '';
    const lowered = trimmed.toLowerCase();
    return PLAY_DEEPLINK_SOURCE_ALIASES[lowered] ?? trimmed;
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
    } catch {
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
    } catch {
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
            } catch {
                // Ignore malformed hash route.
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

    const colonIndex = rawTrackId.indexOf(':');
    const hasPrefixedTrackId = colonIndex > 0 && colonIndex < rawTrackId.length - 1;

    // Priority 1: Exact sourceId + trackId, or trackId already carrying `<providerId>:<id>`.
    if (rawTrackId && (normalizedSourceId || hasPrefixedTrackId)) {
        const mediaId = hasPrefixedTrackId
            ? `${normalizePlayDeepLinkSourceId(rawTrackId.slice(0, colonIndex))}:${rawTrackId.slice(colonIndex + 1).trim()}`
            : `${normalizedSourceId}:${rawTrackId}`;
        const matched = await resolveSongByMediaId(mediaId, options);
        if (matched) {
            return { kind: 'matched', song: matched, query: mediaId };
        }
        return { kind: 'not_found', query: mediaId, openSearch: false };
    }

    // Priority 2: External HTTP(S) track URL (native-backfilled `folia://` URIs are already filtered out).
    if (externalUrl) {
        const parsedRef = parseSongRefFromExternalUrl(externalUrl);
        if (parsedRef) {
            const mediaId = `${parsedRef.sourceId}:${parsedRef.trackId}`;
            const matched = await resolveSongByMediaId(mediaId, options);
            if (matched) {
                return { kind: 'matched', song: matched, query: externalUrl };
            }
        }
        return { kind: 'fallback_search', query: externalUrl };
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
        } catch {
            // Fall through to FileReader fallback.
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
        } catch {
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
        } catch {
            // Fall back to direct data URL encoding for small blobs when ImageBitmap/Canvas is unavailable.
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

const resolveAndroidLocalCoverDataUrl = async (rawCover: string): Promise<string> => {
    if (typeof fetch !== 'function') return '';
    try {
        const fetchUrl = getSizedCoverUrl(rawCover, 512) || rawCover;
        const response = await fetch(fetchUrl);
        if (!response.ok) return '';
        const blob = await response.blob();
        if (blob.size <= 0 || (blob.type && !blob.type.toLowerCase().startsWith('image/'))) {
            return '';
        }
        return await encodeBlobAsInlineCoverDataUrl(blob);
    } catch {
        return '';
    }
};

export const shouldUseDarkAndroidBarIcons = ({
    currentView, backgroundColor, isDaylight, isOverlayOpen = false,
}: Pick<UseAndroidNativeBridgeOptions, 'currentView' | 'backgroundColor' | 'isDaylight'> & {
    isOverlayOpen?: boolean;
}): boolean => {
    if (currentView === 'player') {
        return isOverlayOpen ? isDaylight : false;
    }
    return backgroundColor
        ? getContrastRatio('#000', backgroundColor) >= getContrastRatio('#fff', backgroundColor)
        : isDaylight;
};

const EXTERNAL_AUDIO_FAILURE_REASONS = new Set([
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

const normalizePositiveInt = (value: number | null | undefined): number => (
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
 * Mirrors a native system-bar snapshot onto the document root: the four `--android-safe-*` insets and
 * `data-android-immersive`. The native shell runs the same writes from its own WebView script, so every
 * write here is guarded by a comparison: an equal value never touches the style, and the page never
 * reflows twice for the same snapshot. Fields the snapshot does not carry (`getImmersiveMode` answers
 * without insets) are left alone rather than zeroed.
 */
const applySystemBarsState = (state: Partial<AndroidSystemBarsState> | null | undefined): void => {
    if (typeof document === 'undefined' || !state) return;
    const root = document.documentElement;
    const inset = (name: string, value: unknown) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return;
        const next = `${Math.max(0, value)}px`;
        if (root.style.getPropertyValue(name) !== next) {
            root.style.setProperty(name, next);
        }
    };
    inset('--android-safe-top', state.top);
    inset('--android-safe-right', state.right);
    inset('--android-safe-bottom', state.bottom);
    inset('--android-safe-left', state.left);
    if (typeof state.immersive === 'boolean') {
        const next = state.immersive ? 'true' : 'false';
        if (root.getAttribute('data-android-immersive') !== next) {
            root.setAttribute('data-android-immersive', next);
        }
    }
    if (typeof state.isInMultiWindowMode === 'boolean') {
        const next = state.isInMultiWindowMode ? 'true' : 'false';
        if (root.getAttribute('data-android-multi-window') !== next) {
            root.setAttribute('data-android-multi-window', next);
        }
    }
};

/**
 * Determines whether Android should hide system status and navigation bars.
 * Unified across Player (split & fullscreen), Lattice poster wall, and Bravais library poster wall;
 * restores system bars on Touch Home Library or whenever an overlay/dialog/sheet is open on top.
 */
export const resolveAndroidShouldImmerse = ({
    currentView,
    useClassicGrid,
    isOverlayOpen,
    isSearchOpen = false,
}: {
    currentView: 'home' | 'player' | 'lattice';
    useClassicGrid: boolean;
    isOverlayOpen: boolean;
    isSearchOpen?: boolean;
}): boolean => {
    if (isOverlayOpen || isSearchOpen) return false;
    return currentView === 'player'
        || currentView === 'lattice'
        || (currentView === 'home' && useClassicGrid);
};

/**
 * Determines whether native Android should intercept Back gestures (`OnBackPressedCallback.isEnabled`).
 * Returns `false` only on the root home screen with no registered back handlers, overlays, or home sub-views,
 * allowing Android 13–16 to display the native predictive back-to-home preview animation.
 */
export const resolveAndroidBackInterceptionEnabled = ({
    currentView,
    isOverlayOpen,
    backHandlerCount,
    hasHomeSubView = false,
}: {
    currentView: 'home' | 'player' | 'lattice';
    isOverlayOpen: boolean;
    backHandlerCount: number;
    hasHomeSubView?: boolean;
}): boolean => backHandlerCount > 0 || isOverlayOpen || currentView !== 'home' || hasHomeSubView;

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

export const useAndroidNativeBridge = ({
    currentSong,
    cachedCoverUrl,
    playerState,
    duration,
    currentTime,
    audioRef,
    getDisplayAudioElement,
    activeDeck,
    isShowingTail,
    isPlaybackHydrated = true,
    unknownArtistLabel,
    currentView,
    isDaylight,
    backgroundColor,
    onNavigateHome,
    onNavigateToPlayer,
    onNavigateBackFromLattice,
    onPlayExternalAudio,
    onPlaySong,
    onCloseOverlay,
    onPlay,
    onPause,
    onPrev,
    onNext,
    onSeek,
    loopMode,
    isFmMode,
    canShuffleQueue,
    onSetLoopMode,
    onShuffleQueue,
}: UseAndroidNativeBridgeOptions) => {
    // Panels and dialogs that sit on top of the stage: while any of them is up the system bars come
    // back, so their own close buttons and back gestures stay clear of the status bar.
    const useClassicGrid = useAndroidUiStore(state => state.useClassicGrid);
    const isQueueSheetOpen = useAndroidUiStore(state => state.isQueueSheetOpen);
    const isStylePickerOpen = useAndroidUiStore(state => state.isStylePickerOpen);
    const isQualityPickerOpen = useAndroidUiStore(state => state.isQualityPickerOpen);
    const isCommandPaletteOpen = useAndroidUiStore(state => state.isCommandPaletteOpen);
    const isCookieDialogOpen = useAndroidUiStore(state => state.isCookieDialogOpen);
    const isMobileStreamingMenuOpen = useAndroidUiStore(state => state.isMobileStreamingMenuOpen);
    const selectedCollection = useAndroidUiStore(state => state.selectedCollection);
    const expandedCarouselSectionId = useAndroidUiStore(state => state.expandedCarouselSectionId);
    const keepScreenOn = useAndroidUiStore(state => state.keepScreenOn);
    const preventDisplaySleepDuringPlayback = useDisplaySleepStore(state => state.preventDisplaySleepDuringPlayback);
    const isLoginWindowOpen = useLoginWindowStore(state => state.isOpen);
    const isSettingsModalOpen = useSettingsModalStore(state => state.settingsModalState.isOpen);
    const isSearchOpen = useSearchNavigationStore(state => state.isSearchOpen);
    const hasCollectionStack = useCollectionNavigationStore(state => Boolean(state.snapshot?.stack.length));
    const backHandlerCount = useSyncExternalStore(
        subscribeAndroidBackHandlerCount,
        getAndroidBackHandlerCount,
        () => 0,
    );
    // Split buffering (`isLoadingToPlay` while not yet PLAYING) from active playback so native
    // PlaybackStateCompat reports STATE_BUFFERING at 0.0x speed while still keeping foreground/lock protection.
    const isLoadingToPlay = usePlaybackStore(state => state.isLoadingToPlay);
    const storeAudioSrc = usePlaybackStore(state => state.audioSrc);
    const playQueue = usePlaybackStore(state => state.playQueue);
    const storeIsFmMode = usePlaybackStore(state => state.isFmMode);
    const storeLoopMode = useAudioSettingsStore(state => state.loopMode);
    const resolvedIsFmMode = isFmMode ?? storeIsFmMode;
    const effectiveRepeatMode: AndroidMediaRepeatMode = shownLoopMode(
        loopMode ?? storeLoopMode,
        resolvedIsFmMode,
    );
    const resolvedCanShuffleQueue = canShuffleQueue ?? (!resolvedIsFmMode && playQueue.length > 1);
    const queueMembersKey = playQueue.map(song => resolveSongMediaId(song)).sort().join('|');
    const [isQueueShuffled, setIsQueueShuffled] = useState(false);
    const shuffledQueueMembersKeyRef = useRef<string | null>(null);
    useEffect(() => {
        if (
            shuffledQueueMembersKeyRef.current !== null
            && (!resolvedCanShuffleQueue || shuffledQueueMembersKeyRef.current !== queueMembersKey)
        ) {
            shuffledQueueMembersKeyRef.current = null;
            setIsQueueShuffled(false);
        }
    }, [queueMembersKey, resolvedCanShuffleQueue]);
    const effectiveShuffleMode: AndroidMediaShuffleMode = (
        isQueueShuffled && resolvedCanShuffleQueue ? 'all' : 'none'
    );
    const isPlaying = playerState === PlayerState.PLAYING;
    const isBuffering = isLoadingToPlay && !isPlaying;
    const effectiveIsPlaying = isPlaying || isBuffering;
    const isOverlayOpen = isQueueSheetOpen || isStylePickerOpen || isQualityPickerOpen || isCommandPaletteOpen
        || isCookieDialogOpen || isMobileStreamingMenuOpen || isLoginWindowOpen || isSettingsModalOpen || isSearchOpen;
    const hasHomeSubView = currentView === 'home' && (
        selectedCollection !== null
        || expandedCarouselSectionId !== null
        || hasCollectionStack
    );
    const shouldInterceptBack = resolveAndroidBackInterceptionEnabled({
        currentView,
        isOverlayOpen,
        backHandlerCount,
        hasHomeSubView,
    });
    const shouldImmerse = resolveAndroidShouldImmerse({ currentView, useClassicGrid, isOverlayOpen, isSearchOpen });
    const lastBackInterceptionRef = useRef<boolean | null>(null);
    // The last state asked of the native shell, not the last state it reported: a report can be stale
    // (an event from before a request that is still in flight), and trusting one would drop the next
    // request. Every change of the desired state is sent exactly once.
    const requestedImmersiveRef = useRef<boolean | null>(null);
    const [isNativeStateRead, setIsNativeStateRead] = useState(false);

    const pushMediaStateRef = useRef<((overridePositionSec?: number, options?: { progressOnly?: boolean }) => void) | null>(null);
    const stopPositionSyncTimerRef = useRef<(() => void) | null>(null);
    const dismissalControllerRef = useRef<AndroidDismissalController | null>(null);
    if (!dismissalControllerRef.current) {
        dismissalControllerRef.current = createAndroidDismissalController();
    }
    const [dismissalRecoveryTick, setDismissalRecoveryTick] = useState(0);
    const lastCloseGenerationRef = useRef<number>(0);
    const localCoverCacheRef = useRef<{ rawCover: string; dataUrl: string } | null>(null);
    const lastSyncedMediaStructureRef = useRef<{ mediaId: string; coverUrl: string; queueSignature: string } | null>(null);
    const syncSystemBarAppearanceRef = useRef<(() => void) | null>(null);
    const handledMediaSeqsRef = useRef<Set<number>>(new Set());
    const handledSourceAuthSeqsRef = useRef<Set<number>>(new Set());
    const handledSharedContentSeqsRef = useRef<Set<number>>(new Set());
    const handledExternalIntentSeqsRef = useRef<Set<number>>(new Set());
    const isPlaybackHydratedRef = useRef(isPlaybackHydrated);
    isPlaybackHydratedRef.current = isPlaybackHydrated;
    const pendingHydrationExternalIntentRef = useRef<AndroidExternalIntentEvent | null>(null);
    const executeExternalIntentRef = useRef<((payload: AndroidExternalIntentEvent) => void) | null>(null);
    const lastBackgroundRef = useRef<boolean | null>(null);
    const handleMediaActionRef = useRef<((event: AndroidMediaActionEvent | null | undefined) => void) | null>(null);
    const [mediaListenerRegistered, setMediaListenerRegistered] = useState(false);
    const bridgeReadyNotifiedRef = useRef(false);

    const callbacksRef = useRef({
        onNavigateHome,
        onNavigateToPlayer,
        onNavigateBackFromLattice,
        onPlayExternalAudio,
        onPlaySong,
        onCloseOverlay,
        onPlay,
        onPause,
        onPrev,
        onNext,
        onSeek,
        onSetLoopMode,
        onShuffleQueue,
        currentSong,
        currentView,
        playerState,
        effectiveIsPlaying,
        isFmMode: resolvedIsFmMode,
        effectiveRepeatMode,
        canShuffleQueue: resolvedCanShuffleQueue,
        isQueueShuffled,
        queueMembersKey,
    });
    callbacksRef.current = {
        onNavigateHome,
        onNavigateToPlayer,
        onNavigateBackFromLattice,
        onPlayExternalAudio,
        onPlaySong,
        onCloseOverlay,
        onPlay,
        onPause,
        onPrev,
        onNext,
        onSeek,
        onSetLoopMode,
        onShuffleQueue,
        currentSong,
        currentView,
        playerState,
        effectiveIsPlaying,
        isFmMode: resolvedIsFmMode,
        effectiveRepeatMode,
        canShuffleQueue: resolvedCanShuffleQueue,
        isQueueShuffled,
        queueMembersKey,
    };

    const reconcileNativePlaybackStateAfterPlayAttempt = () => {
        const latestPlayback = usePlaybackStore.getState();
        if (latestPlayback.playerState === PlayerState.PLAYING || latestPlayback.isLoadingToPlay) {
            return;
        }
        const activeSong = callbacksRef.current.currentSong ?? latestPlayback.currentSong;
        if (activeSong && pushMediaStateRef.current) {
            pushMediaStateRef.current();
            return;
        }
        if (!activeSong) {
            const activePlugin = getAndroidNativePlugin();
            if (activePlugin) {
                void activePlugin.clearMediaState().catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to clear media state after play failure', error);
                });
            }
        }
    };

    const runAsyncPlayAttempt = (
        invoke: () => Promise<void> | void,
        song: SongResult | null,
        shouldReconcile: () => boolean,
    ) => {
        let settled: Promise<void>;
        try {
            settled = Promise.resolve(invoke());
        } catch (error: unknown) {
            settled = Promise.reject(error);
        }
        void settled
            .catch((error: unknown) => {
                logPlaybackFailure({
                    stage: 'native-action',
                    song,
                    error,
                });
            })
            .finally(() => {
                if (shouldReconcile()) {
                    reconcileNativePlaybackStateAfterPlayAttempt();
                }
            });
    };

    // Shared explicit playback resume helper used by both native mediaAction controls and external intents.
    // Reloads local SAF / Navidrome / unhydrated sources via onPlaySong when audioSrc has not been loaded yet.
    const runPlayRef = useRef<(options?: { reconcileNativeOnFailure?: boolean }) => void>(options => {
        const shouldReconcile = Boolean(options?.reconcileNativeOnFailure);
        if (dismissalControllerRef.current?.onExplicitResume()) {
            setDismissalRecoveryTick(tick => tick + 1);
        }
        const live = callbacksRef.current;
        const playbackState = usePlaybackStore.getState();
        const activeSong = live.currentSong ?? playbackState.currentSong;
        const hasLoadedAudioSrc = typeof playbackState.audioSrc === 'string'
            && playbackState.audioSrc.trim().length > 0;
        if (activeSong && !hasLoadedAudioSrc && live.onPlaySong) {
            if (playbackState.isLoadingToPlay) return;
            runAsyncPlayAttempt(() => live.onPlaySong?.(activeSong), activeSong, () => shouldReconcile);
            return;
        }
        runAsyncPlayAttempt(() => live.onPlay(), activeSong, () => shouldReconcile);
    });

    // Mark document root so Android-scoped safe-area, touch-target, and Lattice CSS rules activate deterministically.
    useEffect(() => {
        if (!isAndroidApp() || typeof document === 'undefined') return undefined;
        document.documentElement.setAttribute('data-android-app', 'true');
        return () => {
            document.documentElement.removeAttribute('data-android-app');
        };
    }, []);

    // Query native safe-area insets once and bind native MediaSession + background events.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;

        let disposed = false;
        const handles: AndroidPluginListenerHandle[] = [];

        void plugin.getSafeAreaInsets()
            .then(insets => {
                if (disposed) return;
                applySystemBarsState(insets);
            })
            .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read safe-area insets', error));

        if (typeof plugin.getAppInfo === 'function') {
            void plugin.getAppInfo()
                .then(info => {
                    if (disposed || !info?.versionName) return;
                    useAndroidVersionStore.getState().setNativeAppInfo(info);
                })
                .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read installed app info', error));
        }

        if (typeof plugin.getAudioInterruptionState === 'function') {
            void plugin.getAudioInterruptionState()
                .then(state => {
                    if (disposed) return;
                    recordAndroidAudioInterruption(state, Date.now());
                })
                .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read audio interruption state', error));
        }

        if (typeof plugin.getNetworkState === 'function') {
            void plugin.getNetworkState()
                .then(state => {
                    if (disposed) return;
                    recordAndroidNetworkState(state);
                })
                .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read network state', error));
        }

        // Live system-bar changes arrive on two channels: the Capacitor plugin event and a plain browser
        // event the native shell dispatches itself. Both carry the same snapshot; the mirrored writes
        // are idempotent, so whichever lands first wins and the second is a no-op.
        const onSystemBarsChanged = (state: AndroidSystemBarsState) => {
            if (disposed) return;
            applySystemBarsState(state);
        };
        const onBrowserInsetsChanged = (event: Event) => {
            onSystemBarsChanged((event as CustomEvent<AndroidSystemBarsState>).detail);
        };
        window.addEventListener(ANDROID_INSETS_CHANGED_EVENT, onBrowserInsetsChanged);

        const handleMediaAction = (event: AndroidMediaActionEvent | null | undefined) => {
            if (disposed || !event || typeof event.action !== 'string') return;
            if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
                const seen = handledMediaSeqsRef.current;
                if (seen.has(event.seq)) return;
                seen.add(event.seq);
                if (seen.size > MAX_TRACKED_MEDIA_ACTION_SEQS) {
                    const oldest = seen.values().next().value;
                    if (typeof oldest === 'number') seen.delete(oldest);
                }
            }
            const live = callbacksRef.current;
            console.info('[AndroidBridge] Native mediaAction:', event.action);
            switch (event.action) {
                case 'play':
                    runPlayRef.current({ reconcileNativeOnFailure: true });
                    break;
                case 'playFromMediaId': {
                    if (dismissalControllerRef.current?.onExplicitResume()) {
                        setDismissalRecoveryTick(tick => tick + 1);
                    }
                    const targetMediaId = typeof event.mediaId === 'string' ? event.mediaId.trim() : '';
                    if (!targetMediaId || !live.onPlaySong) {
                        runPlayRef.current({ reconcileNativeOnFailure: true });
                        break;
                    }
                    if (live.currentSong && resolveSongMediaId(live.currentSong) === targetMediaId) {
                        runPlayRef.current({ reconcileNativeOnFailure: true });
                        break;
                    }
                    void resolveSongByMediaId(targetMediaId, {
                        currentSong: live.currentSong,
                        playQueue: usePlaybackStore.getState().playQueue,
                    })
                        .then(matchedSong => {
                            if (disposed) return;
                            const latest = callbacksRef.current;
                            if (matchedSong && latest.onPlaySong) {
                                if (latest.currentSong && resolveSongMediaId(latest.currentSong) === resolveSongMediaId(matchedSong)) {
                                    runPlayRef.current({ reconcileNativeOnFailure: true });
                                    return;
                                }
                                runAsyncPlayAttempt(
                                    () => latest.onPlaySong?.(matchedSong),
                                    matchedSong,
                                    () => !disposed,
                                );
                                return;
                            }
                            runPlayRef.current({ reconcileNativeOnFailure: true });
                        })
                        .catch((error: unknown) => {
                            if (disposed) return;
                            logPlaybackFailure({
                                stage: 'native-action',
                                song: callbacksRef.current.currentSong,
                                error,
                            });
                            runPlayRef.current({ reconcileNativeOnFailure: true });
                        });
                    break;
                }
                case 'playFromSearch': {
                    if (dismissalControllerRef.current?.onExplicitResume()) {
                        setDismissalRecoveryTick(tick => tick + 1);
                    }
                    void resolveSongByVoiceSearch(
                        {
                            query: event.query,
                            mediaFocus: event.mediaFocus,
                            title: event.title,
                            artist: event.artist,
                            album: event.album,
                        },
                        {
                            currentSong: live.currentSong,
                            playQueue: usePlaybackStore.getState().playQueue,
                        },
                    )
                        .then(result => {
                            if (disposed) return;
                            if (result.kind === 'empty') {
                                runPlayRef.current();
                                return;
                            }
                            if (result.kind === 'matched') {
                                const latest = callbacksRef.current;
                                const songTitle = result.song.name || result.query;
                                if (latest.currentSong && resolveSongMediaId(latest.currentSong) === resolveSongMediaId(result.song)) {
                                    runPlayRef.current();
                                } else if (latest.onPlaySong) {
                                    void Promise.resolve(latest.onPlaySong(result.song)).catch((error: unknown) => {
                                        logPlaybackFailure({
                                            stage: 'native-action',
                                            song: result.song,
                                            error,
                                        });
                                    });
                                } else {
                                    runPlayRef.current();
                                }
                                setStatusMessage({
                                    type: 'info',
                                    text: i18n.t('android.system.voiceSearchPlaying', { title: songTitle }),
                                });
                                return;
                            }
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.voiceSearchNoResults', { query: result.query }),
                            });
                        })
                        .catch((error: unknown) => {
                            if (disposed) return;
                            logPlaybackFailure({
                                stage: 'native-action',
                                song: callbacksRef.current.currentSong,
                                error,
                            });
                        });
                    break;
                }
                case 'pause':
                    live.onPause();
                    break;
                case 'toggle':
                    if (live.playerState === PlayerState.PLAYING) {
                        live.onPause();
                    } else {
                        runPlayRef.current({ reconcileNativeOnFailure: true });
                    }
                    break;
                case 'next':
                    void Promise.resolve(live.onNext()).catch((error: unknown) => {
                        logPlaybackFailure({
                            stage: 'native-action',
                            song: live.currentSong,
                            error,
                        });
                    });
                    break;
                case 'previous':
                    void Promise.resolve(live.onPrev()).catch((error: unknown) => {
                        logPlaybackFailure({
                            stage: 'native-action',
                            song: live.currentSong,
                            error,
                        });
                    });
                    break;
                case 'seekTo':
                    if (typeof event.positionMs === 'number' && Number.isFinite(event.positionMs)) {
                        const targetSec = Math.max(0, event.positionMs / 1000);
                        live.onSeek(targetSec);
                        pushMediaStateRef.current?.(targetSec, { progressOnly: true });
                    }
                    break;
                case 'setRepeatMode': {
                    const requested = normalizeAndroidRepeatMode(event.repeatMode);
                    const targetMode = shownLoopMode(requested, live.isFmMode);
                    const setLoop = live.onSetLoopMode ?? useAudioSettingsStore.getState().handleSetLoopMode;
                    setLoop(targetMode);
                    if (targetMode === live.effectiveRepeatMode) {
                        pushMediaStateRef.current?.();
                    }
                    break;
                }
                case 'setShuffleMode': {
                    const requested = normalizeAndroidShuffleMode(event.shuffleMode);
                    if (requested === 'all' && live.canShuffleQueue && live.onShuffleQueue) {
                        shuffledQueueMembersKeyRef.current = live.queueMembersKey;
                        if (live.isQueueShuffled) {
                            pushMediaStateRef.current?.();
                        } else {
                            setIsQueueShuffled(true);
                        }
                        live.onShuffleQueue();
                    } else {
                        shuffledQueueMembersKeyRef.current = null;
                        if (live.isQueueShuffled) {
                            setIsQueueShuffled(false);
                        } else {
                            pushMediaStateRef.current?.();
                        }
                    }
                    break;
                }
                case 'close':
                    if (
                        typeof event.closeGeneration === 'number'
                        && Number.isFinite(event.closeGeneration)
                        && event.closeGeneration > 0
                    ) {
                        lastCloseGenerationRef.current = Math.max(
                            lastCloseGenerationRef.current,
                            Math.trunc(event.closeGeneration),
                        );
                    }
                    dismissalControllerRef.current?.onClose(live.effectiveIsPlaying, () => {
                        if (disposed) return;
                        const result = dismissalControllerRef.current?.onClosingTimeout(
                            callbacksRef.current.effectiveIsPlaying,
                        );
                        if (result?.recoveredToActive) {
                            setDismissalRecoveryTick(tick => tick + 1);
                        }
                    });
                    stopPositionSyncTimerRef.current?.();
                    pushMediaStateRef.current = null;
                    lastSyncedMediaStructureRef.current = null;
                    live.onPause();
                    break;
                default:
                    break;
            }
        };

        const handleBackgroundChange = (isBackground: boolean, emitBrowserEvent: boolean) => {
            if (disposed) return;
            const prev = lastBackgroundRef.current;
            if (prev === isBackground) return;
            lastBackgroundRef.current = isBackground;
            if (emitBrowserEvent) {
                window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, {
                    detail: { background: isBackground },
                }));
            }
            if (prev === true && !isBackground) {
                pushMediaStateRef.current?.();
                syncSystemBarAppearanceRef.current?.();
            }
        };

        const handleAudioInterruption = (event: AndroidAudioInterruptionEvent | null | undefined) => {
            if (disposed || !event) return;
            if (!recordAndroidAudioInterruption(event, Date.now(), {
                explicitPauseAtMs: getLastExplicitPauseIntentAt(),
            })) return;
            const live = callbacksRef.current;
            if (event.phase === 'noisy' || event.kind === 'becoming_noisy') {
                live.onPause({ immediate: true });
                return;
            }
            if (event.phase === 'conflict' || event.kind === 'external_media_conflict') {
                return;
            }
            if (event.phase === 'ended' && !event.active && consumeTransientInterruptionResume()) {
                void Promise.resolve(live.onPlay()).catch((error: unknown) => {
                    logPlaybackFailure({
                        stage: 'native-action',
                        song: live.currentSong,
                        error,
                    });
                });
            }
        };

        const handleNetworkStateChanged = (event: AndroidNetworkStateEvent | null | undefined) => {
            if (disposed || !event) return;
            recordAndroidNetworkState(event);
        };

        const onBrowserMediaAction = (event: Event) => {
            handleMediaAction((event as CustomEvent<AndroidMediaActionEvent>).detail);
        };
        const onBrowserAudioInterruption = (event: Event) => {
            handleAudioInterruption((event as CustomEvent<AndroidAudioInterruptionEvent>).detail);
        };
        const onBrowserNetworkChanged = (event: Event) => {
            handleNetworkStateChanged((event as CustomEvent<AndroidNetworkStateEvent>).detail);
        };
        const onBrowserBackgroundChanged = (event: Event) => {
            const detail = (event as CustomEvent<{ background?: boolean } | null>).detail;
            if (typeof detail?.background === 'boolean') {
                handleBackgroundChange(detail.background, false);
            }
        };
        window.addEventListener(ANDROID_MEDIA_ACTION_EVENT, onBrowserMediaAction);
        window.addEventListener(ANDROID_AUDIO_INTERRUPTION_EVENT, onBrowserAudioInterruption);
        window.addEventListener(ANDROID_NETWORK_CHANGED_EVENT, onBrowserNetworkChanged);
        window.addEventListener(ANDROID_BACKGROUND_EVENT, onBrowserBackgroundChanged);

        handleMediaActionRef.current = handleMediaAction;

        const registerListeners = async () => {
            try {
                const mediaHandle = await plugin.addListener('mediaAction', handleMediaAction);
                if (disposed) {
                    void mediaHandle.remove();
                } else {
                    handles.push(mediaHandle);
                    setMediaListenerRegistered(true);
                }

                const interruptionHandle = await plugin.addListener('audioInterruption', handleAudioInterruption);
                if (disposed) {
                    void interruptionHandle.remove();
                } else {
                    handles.push(interruptionHandle);
                }

                const networkHandle = await plugin.addListener('networkStateChanged', handleNetworkStateChanged);
                if (disposed) {
                    void networkHandle.remove();
                } else {
                    handles.push(networkHandle);
                }

                const bgHandle = await plugin.addListener('appBackgroundChanged', event => {
                    handleBackgroundChange(event.background, true);
                });
                if (disposed) {
                    void bgHandle.remove();
                } else {
                    handles.push(bgHandle);
                }

                const insetsHandle = await plugin.addListener('safeAreaInsetsChanged', onSystemBarsChanged);
                if (disposed) {
                    void insetsHandle.remove();
                } else {
                    handles.push(insetsHandle);
                }
            } catch (error) {
                console.warn('[AndroidBridge] Failed to attach native listeners', error);
            }
        };

        void registerListeners();

        return () => {
            disposed = true;
            handleMediaActionRef.current = null;
            bridgeReadyNotifiedRef.current = false;
            setMediaListenerRegistered(false);
            dismissalControllerRef.current?.dispose();
            window.removeEventListener(ANDROID_INSETS_CHANGED_EVENT, onBrowserInsetsChanged);
            window.removeEventListener(ANDROID_MEDIA_ACTION_EVENT, onBrowserMediaAction);
            window.removeEventListener(ANDROID_AUDIO_INTERRUPTION_EVENT, onBrowserAudioInterruption);
            window.removeEventListener(ANDROID_NETWORK_CHANGED_EVENT, onBrowserNetworkChanged);
            window.removeEventListener(ANDROID_BACKGROUND_EVENT, onBrowserBackgroundChanged);
            for (const handle of handles) {
                void handle.remove();
            }
        };
    }, []);

    // Explicit cold-start readiness handshake: notify native FoliaAndroidPlugin only after both the
    // mediaAction listener is attached and initial playback state hydration has settled, then consume
    // any buffered cold-start command (play / playFromMediaId) exactly once.
    useEffect(() => {
        if (!isAndroidApp() || !mediaListenerRegistered || !isPlaybackHydrated) return undefined;
        if (bridgeReadyNotifiedRef.current) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin || typeof plugin.notifyMediaBridgeReady !== 'function') {
            bridgeReadyNotifiedRef.current = true;
            return undefined;
        }
        bridgeReadyNotifiedRef.current = true;
        let cancelled = false;
        void plugin.notifyMediaBridgeReady()
            .then(result => {
                if (cancelled) return;
                if (result.pendingAction) {
                    handleMediaActionRef.current?.(result.pendingAction);
                }
            })
            .catch((error: unknown) => {
                if (!cancelled) {
                    bridgeReadyNotifiedRef.current = false;
                    console.warn('[AndroidBridge] Failed to notify native media bridge readiness', error);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [isPlaybackHydrated, mediaListenerRegistered]);

    // Persistent source auth listener mounted above Home so OAuth redirects and shared verification links
    // refresh account state even during cold start, when Home is hidden, or when Classic Grid is active.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;

        let disposed = false;
        let pluginHandle: AndroidPluginListenerHandle | null = null;

        const handleSourceAuthChanged = (event: AndroidSourceAuthChangedEvent | null | undefined) => {
            if (disposed || !event?.authenticated || !event.sourceId) return;
            if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
                const seen = handledSourceAuthSeqsRef.current;
                if (seen.has(event.seq)) return;
                seen.add(event.seq);
                if (seen.size > MAX_TRACKED_MEDIA_ACTION_SEQS) {
                    const oldest = seen.values().next().value;
                    if (typeof oldest === 'number') seen.delete(oldest);
                }
            }
            void omni.readAccount(event.sourceId, 'sign-in')
                .then(outcome => {
                    if (disposed) return;
                    const verified = isAccountReadVerified(outcome);
                    const detail: AndroidSourceAuthChangedEvent = verified
                        ? {
                            ...event,
                            authenticated: true,
                            verified: true,
                            readOutcome: outcome,
                        }
                        : {
                            ...event,
                            authenticated: false,
                            verified: false,
                            readOutcome: outcome,
                        };
                    if (!verified) {
                        console.warn('[AndroidBridge] Account verification did not succeed after native auth change', {
                            sourceId: event.sourceId,
                            outcome,
                        });
                    }
                    window.dispatchEvent(new CustomEvent<AndroidSourceAuthChangedEvent>(
                        ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
                        { detail },
                    ));
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to refresh account after native auth change', error);
                });
        };

        const onBrowserSourceAuthChanged = (event: Event) => {
            handleSourceAuthChanged((event as CustomEvent<AndroidSourceAuthChangedEvent | null>).detail);
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onBrowserSourceAuthChanged);

        const plugin = getAndroidNativePlugin();
        if (plugin) {
            void Promise.resolve(plugin.addListener('sourceAuthChanged', handleSourceAuthChanged))
                .then(handle => {
                    if (disposed) {
                        void handle.remove();
                    } else {
                        pluginHandle = handle;
                    }
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to attach sourceAuthChanged listener', error);
                });
        }

        return () => {
            disposed = true;
            window.removeEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onBrowserSourceAuthChanged);
            if (pluginHandle) {
                void pluginHandle.remove();
            }
        };
    }, []);

    // Show user-facing feedback when an Android external browser link fails to launch.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const onOutsideLinkFailure = (event: Event) => {
            const detail = (event as CustomEvent<OutsideLinkFailureDetail | null>).detail;
            if (!detail) return;
            if (detail.copied) {
                setStatusMessage({
                    type: 'info',
                    text: i18n.t('android.system.externalBrowserUnavailableCopied'),
                });
            } else {
                setStatusMessage({
                    type: 'error',
                    text: i18n.t('android.system.externalBrowserUnavailable'),
                });
            }
        };
        window.addEventListener(OUTSIDE_LINK_FAILURE_EVENT, onOutsideLinkFailure);
        return () => window.removeEventListener(OUTSIDE_LINK_FAILURE_EVENT, onOutsideLinkFailure);
    }, []);

    // Receive non-verification ACTION_SEND shared links/text from MainActivity and route them into search.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;

        const clearPendingSharedContent = () => {
            const host = window as unknown as Record<string, unknown>;
            if (ANDROID_PENDING_SHARED_CONTENT_GLOBAL in host) {
                host[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] = null;
            }
        };

        const handleSharedContent = (payload: AndroidSharedContentEvent | null | undefined) => {
            if (!payload) return;
            if (typeof payload.seq === 'number' && Number.isFinite(payload.seq)) {
                const seen = handledSharedContentSeqsRef.current;
                if (seen.has(payload.seq)) return;
                seen.add(payload.seq);
                if (seen.size > MAX_TRACKED_MEDIA_ACTION_SEQS) {
                    const oldest = seen.values().next().value;
                    if (typeof oldest === 'number') seen.delete(oldest);
                }
            }
            clearPendingSharedContent();

            const queryCandidate = (
                payload.queryHint?.trim()
                || payload.subject?.trim()
                || payload.url?.trim()
                || payload.text.trim()
            );
            if (!queryCandidate) return;

            const searchStore = useSearchNavigationStore.getState();
            searchStore.setSearchQuery(queryCandidate);
            if (callbacksRef.current.currentView !== 'home') {
                callbacksRef.current.onNavigateHome();
            }
            searchStore.openSearchOverlay();

            const hasUrl = Boolean(payload.url?.trim());
            setStatusMessage({
                type: 'info',
                text: i18n.t(hasUrl ? 'android.system.sharedLinkReceived' : 'android.system.sharedTextReceived'),
            });
        };

        const onBrowserSharedContent = (event: Event) => {
            handleSharedContent((event as CustomEvent<AndroidSharedContentEvent | null>).detail);
        };
        window.addEventListener(ANDROID_SHARED_CONTENT_EVENT, onBrowserSharedContent);

        const host = window as unknown as Record<string, unknown>;
        const pending = host[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] as AndroidSharedContentEvent | null | undefined;
        if (pending && typeof pending === 'object') {
            handleSharedContent(pending);
        }

        return () => {
            window.removeEventListener(ANDROID_SHARED_CONTENT_EVENT, onBrowserSharedContent);
        };
    }, []);

    // Unified Android external intent bridge: handles share, folia:// Deep Links, external audio files,
    // and unsupported intents from both warm events and cold-start pending handoff.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;

        let disposed = false;
        let pluginHandle: AndroidPluginListenerHandle | null = null;
        let playDeepLinkRequestSeq = 0;

        const clearPendingExternalIntent = () => {
            const host = window as unknown as Record<string, unknown>;
            if (ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL in host) {
                host[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = null;
            }
        };

        const openSearchWithQuery = (query: string) => {
            const searchStore = useSearchNavigationStore.getState();
            if (query) {
                searchStore.setSearchQuery(query);
            }
            if (callbacksRef.current.currentView !== 'home') {
                callbacksRef.current.onNavigateHome();
            }
            searchStore.openSearchOverlay();
        };

        const executeExternalIntent = (payload: AndroidExternalIntentEvent) => {
            if (disposed) return;

            if (payload.kind === 'share') {
                const queryCandidate = (
                    payload.queryHint?.trim()
                    || payload.subject?.trim()
                    || payload.url?.trim()
                    || payload.text?.trim()
                    || ''
                );
                if (!queryCandidate) {
                    setStatusMessage({
                        type: 'info',
                        text: i18n.t('android.system.externalIntentUnsupported'),
                    });
                    return;
                }
                openSearchWithQuery(queryCandidate);
                const hasUrl = Boolean(payload.url?.trim());
                setStatusMessage({
                    type: 'info',
                    text: i18n.t(hasUrl ? 'android.system.sharedLinkReceived' : 'android.system.sharedTextReceived'),
                });
                return;
            }

            if (payload.kind === 'deeplink') {
                const route = payload.route?.trim().toLowerCase() || '';
                if (route === 'search') {
                    const query = payload.query?.trim() || payload.queryHint?.trim() || '';
                    openSearchWithQuery(query);
                    setStatusMessage({
                        type: 'info',
                        text: query
                            ? i18n.t('android.system.deepLinkSearchOpened', { query })
                            : i18n.t('android.system.deepLinkViewOpened'),
                    });
                    return;
                }
                if (route === 'play') {
                    const requestSeq = ++playDeepLinkRequestSeq;
                    const hasSourceId = Boolean(payload.sourceId?.trim());
                    const hasTrackId = Boolean(payload.trackId?.trim());
                    const hasExternalUrl = Boolean(extractExternalPlayUrl(payload.url));
                    const hasQuery = Boolean(payload.query?.trim());

                    if (!hasSourceId && !hasTrackId && !hasExternalUrl && !hasQuery) {
                        const activeSong = callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong;
                        if (activeSong) {
                            callbacksRef.current.onNavigateToPlayer?.();
                            runPlayRef.current();
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkPlayOpened'),
                            });
                        } else {
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkPlayNoTrack'),
                            });
                        }
                        return;
                    }

                    const playbackState = usePlaybackStore.getState();
                    void resolvePlayDeepLinkSong(payload, {
                        currentSong: callbacksRef.current.currentSong ?? playbackState.currentSong,
                        playQueue: playbackState.playQueue,
                    })
                        .then(result => {
                            if (disposed || requestSeq !== playDeepLinkRequestSeq) return;
                            const latest = callbacksRef.current;
                            const activeSong = latest.currentSong ?? usePlaybackStore.getState().currentSong;

                            if (result.kind === 'matched') {
                                latest.onNavigateToPlayer?.();
                                if (activeSong && resolveSongMediaId(activeSong) === resolveSongMediaId(result.song)) {
                                    runPlayRef.current();
                                } else if (latest.onPlaySong) {
                                    if (dismissalControllerRef.current?.onExplicitResume()) {
                                        setDismissalRecoveryTick(tick => tick + 1);
                                    }
                                    void Promise.resolve(latest.onPlaySong(result.song)).catch((error: unknown) => {
                                        logPlaybackFailure({
                                            stage: 'native-action',
                                            song: result.song,
                                            error,
                                        });
                                    });
                                } else {
                                    runPlayRef.current();
                                }
                                const songTitle = result.song.name || result.query;
                                setStatusMessage({
                                    type: 'info',
                                    text: songTitle
                                        ? i18n.t('android.system.voiceSearchPlaying', { title: songTitle })
                                        : i18n.t('android.system.deepLinkPlayOpened'),
                                });
                                return;
                            }

                            if (result.kind === 'fallback_search') {
                                openSearchWithQuery(result.query);
                                setStatusMessage({
                                    type: 'info',
                                    text: i18n.t('android.system.deepLinkSearchOpened', { query: result.query }),
                                });
                                return;
                            }

                            if (result.kind === 'not_found') {
                                if (result.openSearch && result.query) {
                                    openSearchWithQuery(result.query);
                                }
                                setStatusMessage({
                                    type: 'info',
                                    text: i18n.t('android.system.voiceSearchNoResults', { query: result.query }),
                                });
                            }
                        })
                        .catch((error: unknown) => {
                            if (disposed || requestSeq !== playDeepLinkRequestSeq) return;
                            logPlaybackFailure({
                                stage: 'native-action',
                                song: callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong,
                                error,
                            });
                        });
                    return;
                }
                if (route === 'open') {
                    const target = payload.target?.trim().toLowerCase() || '';
                    if (target === 'player') {
                        const activeSong = callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong;
                        if (activeSong) {
                            callbacksRef.current.onNavigateToPlayer?.();
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkViewOpened'),
                            });
                        } else {
                            if (callbacksRef.current.currentView !== 'home') {
                                callbacksRef.current.onNavigateHome();
                            }
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkPlayNoTrack'),
                            });
                        }
                        return;
                    }
                    if (target === 'settings') {
                        useSettingsModalStore.getState().openSettings();
                        setStatusMessage({
                            type: 'info',
                            text: i18n.t('android.system.deepLinkViewOpened'),
                        });
                        return;
                    }
                    if (target === 'search') {
                        openSearchWithQuery('');
                        setStatusMessage({
                            type: 'info',
                            text: i18n.t('android.system.deepLinkViewOpened'),
                        });
                        return;
                    }
                    if (callbacksRef.current.currentView !== 'home') {
                        callbacksRef.current.onNavigateHome();
                    }
                    setStatusMessage({
                        type: 'info',
                        text: i18n.t('android.system.deepLinkViewOpened'),
                    });
                    return;
                }
                setStatusMessage({
                    type: 'info',
                    text: i18n.t('android.system.externalIntentUnsupported'),
                });
                return;
            }

            if (payload.kind === 'voice_search') {
                const playbackState = usePlaybackStore.getState();
                void resolveSongByVoiceSearch(
                    {
                        query: payload.query,
                        mediaFocus: payload.mediaFocus,
                        title: payload.title,
                        artist: payload.artist,
                        album: payload.album,
                    },
                    {
                        currentSong: callbacksRef.current.currentSong ?? playbackState.currentSong,
                        playQueue: playbackState.playQueue,
                    },
                )
                    .then(result => {
                        if (disposed) return;
                        const latest = callbacksRef.current;
                        const activeSong = latest.currentSong ?? usePlaybackStore.getState().currentSong;
                        if (result.kind === 'empty') {
                            if (activeSong) {
                                runPlayRef.current();
                            }
                            return;
                        }
                        if (result.kind === 'matched') {
                            const songTitle = result.song.name || result.query;
                            if (activeSong && resolveSongMediaId(activeSong) === resolveSongMediaId(result.song)) {
                                runPlayRef.current();
                            } else if (latest.onPlaySong) {
                                if (dismissalControllerRef.current?.onExplicitResume()) {
                                    setDismissalRecoveryTick(tick => tick + 1);
                                }
                                void Promise.resolve(latest.onPlaySong(result.song)).catch((error: unknown) => {
                                    logPlaybackFailure({
                                        stage: 'native-action',
                                        song: result.song,
                                        error,
                                    });
                                });
                            } else {
                                runPlayRef.current();
                            }
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.voiceSearchPlaying', { title: songTitle }),
                            });
                            return;
                        }
                        setStatusMessage({
                            type: 'info',
                            text: i18n.t('android.system.voiceSearchNoResults', { query: result.query }),
                        });
                    })
                    .catch((error: unknown) => {
                        if (disposed) return;
                        logPlaybackFailure({
                            stage: 'native-action',
                            song: callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong,
                            error,
                        });
                    });
                return;
            }

            if (payload.kind === 'audio') {
                const songs = buildExternalAudioLocalSongs(payload);
                const playExternalAudio = callbacksRef.current.onPlayExternalAudio;
                if (songs.length === 0 || !playExternalAudio) {
                    setStatusMessage({
                        type: 'error',
                        text: i18n.t('android.system.externalAudioOpenFailed'),
                    });
                    return;
                }
                const firstSong = songs[0];
                const skippedCount = normalizePositiveInt(payload.skippedCount);
                void Promise.resolve(playExternalAudio(firstSong, songs))
                    .then(() => {
                        if (disposed) return;
                        setStatusMessage({
                            type: 'info',
                            text: skippedCount > 0
                                ? i18n.t('android.system.externalAudioOpenedWithSkipped', {
                                    title: firstSong.title,
                                    count: skippedCount,
                                })
                                : i18n.t('android.system.externalAudioOpened', { title: firstSong.title }),
                        });
                    })
                    .catch((error: unknown) => {
                        console.warn('[AndroidBridge] Failed to play external audio intent', error);
                        if (disposed) return;
                        setStatusMessage({
                            type: 'error',
                            text: i18n.t('android.system.externalAudioOpenFailed'),
                        });
                    });
                return;
            }

            if (payload.reason && EXTERNAL_AUDIO_FAILURE_REASONS.has(payload.reason)) {
                setStatusMessage({
                    type: 'error',
                    text: i18n.t('android.system.externalAudioOpenFailed'),
                });
                return;
            }

            setStatusMessage({
                type: 'info',
                text: i18n.t('android.system.externalIntentUnsupported'),
            });
        };

        executeExternalIntentRef.current = executeExternalIntent;

        const handleExternalIntent = (payload: AndroidExternalIntentEvent | null | undefined) => {
            if (disposed || !payload) return;
            if (typeof payload.seq === 'number' && Number.isFinite(payload.seq)) {
                const seen = handledExternalIntentSeqsRef.current;
                if (seen.has(payload.seq)) return;
                seen.add(payload.seq);
                if (seen.size > MAX_TRACKED_MEDIA_ACTION_SEQS) {
                    const oldest = seen.values().next().value;
                    if (typeof oldest === 'number') seen.delete(oldest);
                }
            }
            clearPendingExternalIntent();
            if (requiresPlaybackHydration(payload) && !isPlaybackHydratedRef.current) {
                pendingHydrationExternalIntentRef.current = payload;
                return;
            }
            executeExternalIntent(payload);
        };

        const onBrowserExternalIntent = (event: Event) => {
            handleExternalIntent((event as CustomEvent<AndroidExternalIntentEvent | null>).detail);
        };
        window.addEventListener(ANDROID_EXTERNAL_INTENT_EVENT, onBrowserExternalIntent);

        const host = window as unknown as Record<string, unknown>;
        const pending = host[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] as AndroidExternalIntentEvent | null | undefined;
        if (pending && typeof pending === 'object') {
            handleExternalIntent(pending);
        }

        const plugin = getAndroidNativePlugin();
        if (plugin) {
            void Promise.resolve(plugin.addListener('externalIntent', handleExternalIntent))
                .then(handle => {
                    if (disposed) {
                        void handle.remove();
                    } else {
                        pluginHandle = handle;
                    }
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to attach externalIntent listener', error);
                });

            if (typeof plugin.consumePendingExternalIntent === 'function') {
                void plugin.consumePendingExternalIntent()
                    .then(result => {
                        if (disposed || !result.intent) return;
                        handleExternalIntent(result.intent);
                    })
                    .catch((error: unknown) => {
                        console.warn('[AndroidBridge] Failed to consume pending external intent', error);
                    });
            }
        }

        return () => {
            disposed = true;
            executeExternalIntentRef.current = null;
            pendingHydrationExternalIntentRef.current = null;
            window.removeEventListener(ANDROID_EXTERNAL_INTENT_EVENT, onBrowserExternalIntent);
            if (pluginHandle) {
                void pluginHandle.remove();
            }
        };
    }, []);

    // Replay any playback-dependent external intent (voice_search, folia://play, folia://open/player)
    // once initial IndexedDB playback session hydration has settled.
    useEffect(() => {
        if (!isAndroidApp() || !isPlaybackHydrated) return;
        const pending = pendingHydrationExternalIntentRef.current;
        if (!pending) return;
        pendingHydrationExternalIntentRef.current = null;
        executeExternalIntentRef.current?.(pending);
    }, [isPlaybackHydrated]);

    // True Android immersive mode: player stage (split or fullscreen lyrics), Lattice poster wall, and
    // Bravais library poster wall all hide the status and navigation bars consistently; the touch library
    // home screen and any panel or dialog opened over the stage bring them back. Only the desired state is
    // sent - the native shell owns the transition, and its snapshot (returned here and pushed on both
    // channels) is what the page mirrors.
    //
    // Nothing is sent until the shell's own state has been read once: a page that reloads inside an
    // immersive stage (or with the bars already restored) then starts from what the shell shows, instead
    // of toggling it for nothing. A shell that cannot answer still gets the desired state applied.
    useEffect(() => {
        if (!isAndroidApp()) return;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return;
        let cancelled = false;
        void plugin.getImmersiveMode()
            .then(state => {
                if (cancelled) return;
                requestedImmersiveRef.current = state.immersive;
                applySystemBarsState(state);
                setIsNativeStateRead(true);
            })
            .catch((error: unknown) => {
                if (cancelled) return;
                console.warn('[AndroidBridge] Failed to read immersive mode', error);
                setIsNativeStateRead(true);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        if (!isAndroidApp() || !isNativeStateRead) return;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return;
        if (requestedImmersiveRef.current === shouldImmerse) return;
        requestedImmersiveRef.current = shouldImmerse;
        void plugin.setImmersiveMode({ enabled: shouldImmerse })
            .then(state => applySystemBarsState(state))
            .catch((error: unknown) => {
                // Nothing was applied, so the next change of the desired state must be sent again.
                requestedImmersiveRef.current = null;
                console.warn('[AndroidBridge] Failed to set immersive mode', error);
            });
    }, [isNativeStateRead, shouldImmerse]);

    // Sync Android system status/navigation bar icon brightness with current surface polarity.
    // Re-syncs when overlays close or immersive mode toggles so system bar rebuilds keep dark icons in daylight.
    useEffect(() => {
        if (!isAndroidApp()) {
            syncSystemBarAppearanceRef.current = null;
            return undefined;
        }
        const plugin = getAndroidNativePlugin();
        if (!plugin) {
            syncSystemBarAppearanceRef.current = null;
            return undefined;
        }
        const syncAppearance = () => {
            const darkIcons = shouldUseDarkAndroidBarIcons({
                currentView,
                backgroundColor,
                isDaylight,
                isOverlayOpen,
            });
            void plugin.setSystemBarAppearance({ light: darkIcons }).catch(() => undefined);
        };
        syncSystemBarAppearanceRef.current = syncAppearance;
        syncAppearance();
        return () => {
            if (syncSystemBarAppearanceRef.current === syncAppearance) {
                syncSystemBarAppearanceRef.current = null;
            }
        };
    }, [currentView, backgroundColor, isDaylight, isOverlayOpen, shouldImmerse]);

    // Keep screen awake whenever the Player toggle is on OR "Prevent display sleep during playback" is enabled while playing.
    const shouldKeepScreenOn = (currentView === 'player' && keepScreenOn)
        || (preventDisplaySleepDuringPlayback && playerState === PlayerState.PLAYING);
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;
        void plugin.setKeepScreenOn({ enabled: shouldKeepScreenOn }).catch(() => undefined);
        return () => {
            void plugin.setKeepScreenOn({ enabled: false }).catch(() => undefined);
        };
    }, [shouldKeepScreenOn]);

    // Dynamically report visible edge-interactive rects (scrubber, carousels, poster/radio walls) for API 29+ gesture exclusion.
    useAndroidGestureExclusion(
        `${currentView}:${isOverlayOpen ? '1' : '0'}:${useClassicGrid ? '1' : '0'}:${hasHomeSubView ? '1' : '0'}`,
    );

    // Sync consumable back-navigation state to native OnBackPressedCallback.isEnabled for Android 13+ predictive back.
    useEffect(() => {
        if (!isAndroidApp()) return;
        const plugin = getAndroidNativePlugin();
        if (!plugin || typeof plugin.setBackInterceptionEnabled !== 'function') return;
        if (lastBackInterceptionRef.current === shouldInterceptBack) return;
        lastBackInterceptionRef.current = shouldInterceptBack;
        void plugin.setBackInterceptionEnabled({ enabled: shouldInterceptBack }).catch(() => {
            if (lastBackInterceptionRef.current === shouldInterceptBack) {
                lastBackInterceptionRef.current = null;
            }
        });
    }, [shouldInterceptBack]);

    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        return () => {
            const plugin = getAndroidNativePlugin();
            if (!plugin || typeof plugin.setBackInterceptionEnabled !== 'function') return;
            if (lastBackInterceptionRef.current === true) {
                lastBackInterceptionRef.current = false;
                void plugin.setBackInterceptionEnabled({ enabled: false }).catch(() => undefined);
            }
        };
    }, []);

    // Route Android hardware/gesture Back press cleanly: overlay -> lattice back -> player to home -> moveTaskToBack.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const onBack = (event: Event) => {
            if (event.defaultPrevented) {
                return;
            }
            if (runAndroidBackHandlers()) {
                event.preventDefault();
                return;
            }
            const live = callbacksRef.current;
            if (live.onCloseOverlay()) {
                event.preventDefault();
                return;
            }
            if (live.currentView === 'lattice') {
                event.preventDefault();
                if (live.onNavigateBackFromLattice) {
                    live.onNavigateBackFromLattice();
                } else {
                    live.onNavigateHome();
                }
                return;
            }
            if (live.currentView !== 'home') {
                event.preventDefault();
                live.onNavigateHome();
            }
        };
        window.addEventListener(ANDROID_BACK_EVENT, onBack);
        return () => window.removeEventListener(ANDROID_BACK_EVENT, onBack);
    }, []);

    // Push track metadata and playback state to Android 14 MediaPlaybackService.
    // Mirror live playback state and artwork to native MediaPlaybackService.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;

        const dismissalController = dismissalControllerRef.current;
        if (!dismissalController) return undefined;
        if (!currentSong) {
            dismissalController.syncWithPlayback({ hasSong: false, effectiveIsPlaying: false });
            pushMediaStateRef.current = null;
            stopPositionSyncTimerRef.current = null;
            localCoverCacheRef.current = null;
            lastSyncedMediaStructureRef.current = null;
            void plugin.clearMediaState().catch((error: unknown) => console.warn('[AndroidBridge] Failed to clear media state', error));
            return undefined;
        }

        const dismissalSync = dismissalController.syncWithPlayback({ hasSong: true, effectiveIsPlaying });
        if (!dismissalSync.allowSync) {
            pushMediaStateRef.current = null;
            stopPositionSyncTimerRef.current = null;
            lastSyncedMediaStructureRef.current = null;
            return undefined;
        }

        const rawCover = cachedCoverUrl || getSongCoverUrl(currentSong) || '';
        // Share the 600px player/Monet/expanded-poster bucket so song switches avoid an extra 512px fetch/decode.
        let resolvedCoverUrl = '';
        let needsLocalCoverResolve = false;
        if (rawCover.startsWith('https://')) {
            resolvedCoverUrl = getSizedCoverUrl(rawCover, 600);
        } else if (SUPPORTED_INLINE_COVER_PREFIX.test(rawCover) && rawCover.length <= MAX_INLINE_COVER_DATA_URL_LENGTH) {
            resolvedCoverUrl = rawCover;
        } else if (isLocalAndroidCoverUrl(rawCover)) {
            if (localCoverCacheRef.current?.rawCover === rawCover) {
                resolvedCoverUrl = localCoverCacheRef.current.dataUrl;
            } else {
                needsLocalCoverResolve = true;
            }
        }

        const mediaId = resolveSongMediaId(currentSong);
        const queue = buildAndroidMediaQueuePayload(playQueue, currentSong, unknownArtistLabel);
        const queueSignature = queue
            .map(item => `${item.mediaId}|${item.title}|${item.artist}|${item.album}|${item.coverUrl ?? ''}|${item.durationMs ?? 0}|${item.requiresNetwork ? 1 : 0}`)
            .join('\n');

        let lastStatePushAtMs = 0;

        const pushState = (overridePositionSec?: number, options?: { progressOnly?: boolean }) => {
            if (dismissalController.getState() !== 'none') return;
            lastStatePushAtMs = Date.now();
            const displayAudioEl = getDisplayAudioElement?.() ?? audioRef?.current;
            const signalPos = currentTime.get();
            const audioPos = displayAudioEl?.currentTime;
            const audioDur = displayAudioEl?.duration;
            const posSec = typeof overridePositionSec === 'number' && Number.isFinite(overridePositionSec)
                ? overridePositionSec
                : (Number.isFinite(signalPos) && signalPos > 0)
                    ? signalPos
                    : (typeof audioPos === 'number' && Number.isFinite(audioPos) && audioPos > 0 ? audioPos : signalPos);
            const providerDurMs = getSongDurationMs(currentSong);
            const fallbackDurMs = providerDurMs > 0
                ? providerDurMs
                : (typeof currentSong.durationMs === 'number' && Number.isFinite(currentSong.durationMs)
                    ? currentSong.durationMs
                    : 0);
            const safeDurMs = Number.isFinite(duration) && duration > 0
                ? Math.round(duration * 1000)
                : (typeof audioDur === 'number' && Number.isFinite(audioDur) && audioDur > 0
                    ? Math.round(audioDur * 1000)
                    : Math.max(0, Math.round(fallbackDurMs)));
            const rawPosMs = Number.isFinite(posSec) && posSec > 0 ? Math.round(posSec * 1000) : 0;
            const safePosMs = safeDurMs > 0 ? Math.min(rawPosMs, safeDurMs) : rawPosMs;
            const activeAudioSrc = displayAudioEl?.currentSrc || displayAudioEl?.src || storeAudioSrc;
            const requiresNetwork = resolveTrackRequiresNetwork(currentSong, activeAudioSrc);
            const activeMediaStreamCount = isPlaying || isBuffering
                ? (isShowingTail ? 2 : 1)
                : 0;
            const prevSynced = lastSyncedMediaStructureRef.current;
            const isSameSyncedTrack = prevSynced !== null && prevSynced.mediaId === mediaId;
            const omitCover = Boolean(options?.progressOnly && isSameSyncedTrack && prevSynced.coverUrl === resolvedCoverUrl);
            const omitQueue = Boolean(options?.progressOnly && isSameSyncedTrack && prevSynced.queueSignature === queueSignature);
            const payload: AndroidMediaStatePayload = {
                title: currentSong.name || 'Folia',
                artist: getSongArtistLabel(currentSong) || unknownArtistLabel,
                album: getSongAlbumLabel(currentSong) || '',
                isPlaying,
                isBuffering,
                activeMediaStreamCount,
                requiresNetwork,
                mediaId,
                durationMs: safeDurMs,
                positionMs: safePosMs,
                repeatMode: effectiveRepeatMode,
                shuffleMode: effectiveShuffleMode,
            };
            if (!omitCover) {
                payload.coverUrl = resolvedCoverUrl;
            }
            if (!omitQueue) {
                payload.queue = queue;
            }
            if (lastCloseGenerationRef.current > 0) {
                payload.closeAckGeneration = lastCloseGenerationRef.current;
            }
            lastSyncedMediaStructureRef.current = {
                mediaId,
                coverUrl: resolvedCoverUrl,
                queueSignature,
            };
            void plugin.updateMediaState(payload).catch((error: unknown) => console.warn('[AndroidBridge] Failed to sync media state', error));
        };

        let cancelled = false;
        pushMediaStateRef.current = pushState;
        pushState();

        if (needsLocalCoverResolve) {
            void resolveAndroidLocalCoverDataUrl(rawCover).then(dataUrl => {
                if (cancelled) return;
                localCoverCacheRef.current = { rawCover, dataUrl };
                if (dataUrl && dismissalController.getState() === 'none') {
                    resolvedCoverUrl = dataUrl;
                    pushState();
                }
            });
        }

        const displayAudioEl = getDisplayAudioElement?.() ?? audioRef?.current;
        const handleAudioSeeked = () => {
            if (!displayAudioEl || dismissalController.getState() !== 'none') return;
            const nextPos = displayAudioEl.currentTime;
            if (Number.isFinite(nextPos)) {
                pushState(Math.max(0, nextPos), { progressOnly: true });
            }
        };
        const handleAudioDurationReady = () => {
            if (!displayAudioEl || dismissalController.getState() !== 'none') return;
            if (Number.isFinite(displayAudioEl.duration) && displayAudioEl.duration > 0) {
                pushState(undefined, { progressOnly: true });
            }
        };
        const handleAudioTimeUpdate = () => {
            if (!effectiveIsPlaying || !displayAudioEl || dismissalController.getState() !== 'none') return;
            if (Date.now() - lastStatePushAtMs < POSITION_SYNC_INTERVAL_MS) return;
            pushState(undefined, { progressOnly: true });
        };
        if (displayAudioEl && typeof displayAudioEl.addEventListener === 'function') {
            displayAudioEl.addEventListener('seeked', handleAudioSeeked);
            displayAudioEl.addEventListener('loadedmetadata', handleAudioDurationReady);
            displayAudioEl.addEventListener('durationchange', handleAudioDurationReady);
            displayAudioEl.addEventListener('timeupdate', handleAudioTimeUpdate);
        }

        let timer: number | null = null;
        const stopTimer = () => {
            if (timer !== null) {
                window.clearInterval(timer);
                timer = null;
            }
        };
        if (effectiveIsPlaying) {
            timer = window.setInterval(() => pushState(undefined, { progressOnly: true }), POSITION_SYNC_INTERVAL_MS);
        }
        stopPositionSyncTimerRef.current = stopTimer;

        return () => {
            cancelled = true;
            stopTimer();
            if (displayAudioEl && typeof displayAudioEl.removeEventListener === 'function') {
                displayAudioEl.removeEventListener('seeked', handleAudioSeeked);
                displayAudioEl.removeEventListener('loadedmetadata', handleAudioDurationReady);
                displayAudioEl.removeEventListener('durationchange', handleAudioDurationReady);
                displayAudioEl.removeEventListener('timeupdate', handleAudioTimeUpdate);
            }
            if (pushMediaStateRef.current === pushState) {
                pushMediaStateRef.current = null;
            }
            if (stopPositionSyncTimerRef.current === stopTimer) {
                stopPositionSyncTimerRef.current = null;
            }
        };
    }, [activeDeck, audioRef, cachedCoverUrl, currentSong, currentTime, dismissalRecoveryTick, duration, effectiveIsPlaying, effectiveRepeatMode, effectiveShuffleMode, getDisplayAudioElement, isBuffering, isPlaying, isShowingTail, playQueue, storeAudioSrc, unknownArtistLabel]);
};
