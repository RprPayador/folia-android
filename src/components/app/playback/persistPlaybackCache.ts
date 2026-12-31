import { removeFromCacheResult, saveToCacheResult } from '../../../services/db';
import { usePlaybackStore } from '../../../stores/usePlaybackStore';
import type { SongResult, UnifiedSong } from '../../../types';
import {
    isExternalAudioPlaybackSong,
    isStagePlaybackSong,
    normalizePlaybackSongSource,
} from '../../../utils/appPlaybackGuards';

// src/components/app/playback/persistPlaybackCache.ts

const isEphemeralPlaybackSong = (song: SongResult | null | undefined): boolean => (
    isStagePlaybackSong(song) || isExternalAudioPlaybackSong(song)
);

export interface PlaybackCacheWriteError {
    key: string;
    error: unknown;
}

export interface PlaybackCacheWriteResult {
    ok: boolean;
    errors?: PlaybackCacheWriteError[];
}

const sanitizePlaybackSong = (song: SongResult): SongResult => {
    const unified = normalizePlaybackSongSource(song) as UnifiedSong & { localData?: { id?: string } };
    const localSongId = unified.localRef?.songId || unified.localData?.id;
    if (!localSongId) return unified;
    const { localData: _legacyLocalData, ...snapshot } = unified;
    return { ...snapshot, isLocal: true, localRef: { songId: localSongId } } as UnifiedSong;
};

// Persists local playback as a lightweight songId reference while excluding ephemeral Stage and external audio snapshots.
export const persistPlaybackCache = async (
    song: SongResult | null,
    queue: SongResult[],
): Promise<PlaybackCacheWriteResult> => {
    if (!song || isEphemeralPlaybackSong(song)) {
        return { ok: true };
    }

    const sanitizedSong = sanitizePlaybackSong(song);
    const sanitizedQueue = queue
        .filter(queuedSong => !isEphemeralPlaybackSong(queuedSong))
        .map(sanitizePlaybackSong);
    const [songResult, queueResult] = await Promise.all([
        saveToCacheResult('last_song', sanitizedSong),
        saveToCacheResult('last_queue', sanitizedQueue),
    ]);

    const errors: PlaybackCacheWriteError[] = [];
    if (!songResult.ok) errors.push({ key: 'last_song', error: songResult.error });
    if (!queueResult.ok) errors.push({ key: 'last_queue', error: queueResult.error });

    if (errors.length > 0) {
        console.error(
            `[PlaybackCache] Failed to persist playback cache (${errors.map(item => item.key).join(', ')})`,
            errors,
        );
        return { ok: false, errors };
    }

    const playbackStore = usePlaybackStore.getState();
    if (playbackStore.sessionCacheOverwriteFrozen) {
        playbackStore.setSessionCacheOverwriteFrozen(false);
        playbackStore.markSessionStateHydrated();
    }

    return { ok: true };
};

// Forgets the saved song and queue, so the next launch restores nothing: the player was emptied.
export const forgetPlaybackCache = async (): Promise<PlaybackCacheWriteResult> => {
    if (usePlaybackStore.getState().sessionCacheOverwriteFrozen) {
        console.warn('[PlaybackCache] Skipped clearing playback cache while session cache overwrite is frozen');
        return { ok: true };
    }

    const [songResult, queueResult] = await Promise.all([
        removeFromCacheResult('last_song'),
        removeFromCacheResult('last_queue'),
    ]);

    const errors: PlaybackCacheWriteError[] = [];
    if (!songResult.ok) errors.push({ key: 'last_song', error: songResult.error });
    if (!queueResult.ok) errors.push({ key: 'last_queue', error: queueResult.error });

    if (errors.length > 0) {
        console.error(
            `[PlaybackCache] Failed to clear playback cache (${errors.map(item => item.key).join(', ')})`,
            errors,
        );
        return { ok: false, errors };
    }

    return { ok: true };
};
