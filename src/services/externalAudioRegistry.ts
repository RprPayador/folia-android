import type { LocalSong, SongResult } from '../types';
import {
    isExternalAudioLocalSong,
    isExternalAudioSongId,
} from '../utils/appPlaybackGuards';

// In-memory session registry for Android external audio intents (never persisted to IndexedDB).

const externalAudioSongsById = new Map<string, LocalSong>();

const extractExternalAudioSongId = (song: SongResult | null | undefined): string | null => {
    if (!song) return null;
    const candidate = song as SongResult & {
        localRef?: { songId?: string };
        localData?: { id?: string; androidTreeUri?: string };
    };
    const candidates = [
        song.sourceRef?.kind === 'local' ? song.sourceRef.mediaId : undefined,
        candidate.localRef?.songId,
        candidate.localData?.id,
    ];
    for (const songId of candidates) {
        if (isExternalAudioSongId(songId)) {
            return songId!;
        }
    }
    return null;
};

/** Registers a single ephemeral external audio LocalSong in memory for queue switching and recovery. */
export const registerExternalAudioSong = (song: LocalSong | null | undefined): void => {
    if (!song || !isExternalAudioLocalSong(song)) return;
    externalAudioSongsById.set(song.id, song);
};

/** Registers a batch of ephemeral external audio LocalSongs in memory. */
export const registerExternalAudioSongs = (songs: readonly (LocalSong | null | undefined)[]): void => {
    for (const song of songs) {
        registerExternalAudioSong(song);
    }
};

/** Looks up an ephemeral external audio LocalSong by ID from the session registry. */
export const getExternalAudioSong = (songId: string | null | undefined): LocalSong | null => {
    if (!songId) return null;
    return externalAudioSongsById.get(songId) ?? null;
};

/** Refreshes an already-registered external audio entry (e.g. after lazy embedded cover extraction). */
export const updateExternalAudioSong = (song: LocalSong | null | undefined): void => {
    if (!song || !isExternalAudioLocalSong(song)) return;
    if (!externalAudioSongsById.has(song.id)) return;
    externalAudioSongsById.set(song.id, song);
};

/** Removes any registry entries not referenced by `activeSongIds`. */
export const pruneExternalAudioRegistry = (activeSongIds: ReadonlySet<string>): void => {
    for (const songId of externalAudioSongsById.keys()) {
        if (!activeSongIds.has(songId)) {
            externalAudioSongsById.delete(songId);
        }
    }
};

/** Retains only external audio entries still referenced by the active song or playback queue. */
export const retainExternalAudioSongsForPlayback = (
    currentSong: SongResult | null | undefined,
    playQueue: readonly SongResult[],
): void => {
    if (externalAudioSongsById.size === 0) return;
    const retainedIds = new Set<string>();
    const currentId = extractExternalAudioSongId(currentSong);
    if (currentId) {
        retainedIds.add(currentId);
    }
    for (const queuedSong of playQueue) {
        const queuedId = extractExternalAudioSongId(queuedSong);
        if (queuedId) {
            retainedIds.add(queuedId);
        }
    }
    pruneExternalAudioRegistry(retainedIds);
};

/** Clears all entries from the session external audio registry. */
export const clearExternalAudioRegistry = (): void => {
    externalAudioSongsById.clear();
};

/** Returns the current number of entries held in the session external audio registry. */
export const getExternalAudioRegistrySize = (): number => externalAudioSongsById.size;
