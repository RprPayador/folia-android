import { removeFromCache, saveToCache } from '../../../services/db';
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

const sanitizePlaybackSong = (song: SongResult): SongResult => {
    const unified = normalizePlaybackSongSource(song) as UnifiedSong & { localData?: { id?: string } };
    const localSongId = unified.localRef?.songId || unified.localData?.id;
    if (!localSongId) return unified;
    const { localData: _legacyLocalData, ...snapshot } = unified;
    return { ...snapshot, isLocal: true, localRef: { songId: localSongId } } as UnifiedSong;
};

// Persists local playback as a lightweight songId reference while excluding ephemeral Stage and external audio snapshots.
export const persistPlaybackCache = async (song: SongResult | null, queue: SongResult[]) => {
    if (!song || isEphemeralPlaybackSong(song)) {
        return;
    }

    const sanitizedSong = sanitizePlaybackSong(song);
    const sanitizedQueue = queue
        .filter(queuedSong => !isEphemeralPlaybackSong(queuedSong))
        .map(sanitizePlaybackSong);
    await Promise.all([
        saveToCache('last_song', sanitizedSong),
        saveToCache('last_queue', sanitizedQueue),
    ]);
};

// Forgets the saved song and queue, so the next launch restores nothing: the player was emptied.
export const forgetPlaybackCache = async () => {
    await Promise.all([
        removeFromCache('last_song'),
        removeFromCache('last_queue'),
    ]);
};
