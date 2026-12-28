import type { SongResult, UnifiedSong } from '../../types';
import type { NavidromeSong } from '../../types/navidrome';
import { omni } from '../../services/onlineMusic/omni';
import { getNavidromeConfig, navidromeApi } from '../../services/navidromeService';
import { getFromCache, getLocalSongs } from '../../services/db';
import { getLocalLibraryCatalogSnapshot } from '../../services/localLibraryEntityRepository';
import { buildLocalQueue } from '../../services/playbackAdapters';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl, getSongDurationMs } from '../../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../../utils/coverUrl';
import {
    ANDROID_LOCAL_MEDIA_PROXY_PATH,
    type AndroidMediaQueueItemPayload,
    type AndroidMediaRepeatMode,
    type AndroidMediaShuffleMode,
} from '../../utils/android/nativePlugin';
import { warnAndroidBridge } from './bridgeLogging';

// Pure media ID resolution, MediaSession queue payload building, local cover inline encoding, and notification dismissal state machine.

export const ANDROID_CLOSING_FALLBACK_TIMEOUT_MS = 2000;
const MAX_ANDROID_MEDIA_QUEUE_ITEMS = 20;
export const MAX_INLINE_COVER_DATA_URL_LENGTH = 192 * 1024;
const MAX_INLINE_COVER_RAW_BYTES = 144 * 1024;
const INLINE_COVER_TARGET_PX = 256;
const INLINE_COVER_JPEG_QUALITY = 0.82;
export const SUPPORTED_INLINE_COVER_PREFIX = /^data:image\/(?:jpeg|jpg|png|webp);base64,/i;

export const normalizeAndroidRepeatMode = (value: unknown): AndroidMediaRepeatMode => {
    if (value === 'one') return 'one';
    if (value === 'all') return 'all';
    return 'off';
};

export const normalizeAndroidShuffleMode = (value: unknown): AndroidMediaShuffleMode => (
    value === 'all' ? 'all' : 'none'
);

export const isLocalAndroidCoverUrl = (rawUrl: string): boolean => (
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
    } catch (error: unknown) {
        warnAndroidBridge('resolveSongByMediaId.cachedQueue', error, { mediaId: targetId });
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

export const resolveAndroidLocalCoverDataUrl = async (rawCover: string): Promise<string> => {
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
    } catch (error: unknown) {
        warnAndroidBridge('resolveAndroidLocalCoverDataUrl.fetch', error, { rawCover });
        return '';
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
