import type { SongResult } from '../../types';
import type { OmniRequestRunner } from '../../types/onlineMusic';
import { getPlaybackSongKey } from '../../utils/appPlaybackGuards';
import { getCacheEntriesByKey } from '../db';
import { omni } from '../onlineMusic/omni';
import {
    saveLyricCacheSongMetadataBatch,
    songToExportMetadata,
    type LyricCacheSongMetadata,
    type LyricCacheSongMetadataBatchEntry,
} from './lyricCacheMetadata';
import type { FoliaLyricDocumentSong } from '../../utils/lyrics/foliaLyricDocument';
import { throwIfAborted, type ExportableLyric, type LyricExportRunContext } from './types';

// src/services/lyricExport/resolveExportMetadata.ts
// Fills in title / artist for export entries so files get readable names.
//
// Online lyric cache entries carry no song identity beyond their key, so names come from, in order:
// what the entry already has (the `_meta` sidecar, or the local library) -> song lists already
// cached on this device (playlists, the last queue) -> the provider, through Omni -> the lyrics'
// own `[ti:]` / `[ar:]` tags -> nothing (the file is then named after the key). A name that is only
// half known (title without artist) keeps looking, so files do not lose their artist.

const SONG_LIST_KEY = (key: string) => (
    key === 'last_queue'
    || key === 'last_song'
    || key === 'user_liked_songs'
    || key.startsWith('playlist_tracks_')
    || (key.startsWith('online_provider_') && key.includes('playlist_tracks_'))
);

const MAX_WALK_DEPTH = 3;

const looksLikeSong = (value: unknown): value is SongResult => {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Record<string, unknown>;
    // `artists` is what tells a song apart from a playlist envelope that also has `id` and `name`.
    return (typeof candidate.id === 'number' || typeof candidate.id === 'string')
        && typeof candidate.name === 'string'
        && candidate.name.length > 0
        && (Array.isArray(candidate.artists) || Array.isArray(candidate.ar));
};

// Cached lists come in several envelopes (bare arrays, `{ tracks }`, `{ songs }`), so walk a few
// levels instead of hard-coding each one.
const collectSongs = (value: unknown, sink: SongResult[], depth = 0): void => {
    if (depth > MAX_WALK_DEPTH || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
        value.forEach(item => collectSongs(item, sink, depth + 1));
        return;
    }
    if (looksLikeSong(value)) {
        sink.push(value);
        return;
    }
    Object.values(value).forEach(item => collectSongs(item, sink, depth + 1));
};

/** songKey -> metadata (and the song's own id) from every song list already cached on this device. */
export const buildCachedSongMetadataIndex = async (): Promise<Map<string, LyricCacheSongMetadata>> => {
    const entries = await getCacheEntriesByKey<unknown>(SONG_LIST_KEY, ['metadata_cache', 'api_cache', 'user_cache']);
    const index = new Map<string, LyricCacheSongMetadata>();
    for (const entry of entries) {
        const songs: SongResult[] = [];
        collectSongs(entry.data, songs);
        for (const song of songs) {
            try {
                const key = getPlaybackSongKey(song);
                if (!index.has(key)) index.set(key, { ...songToExportMetadata(song), songId: song.id });
            } catch {
                // A malformed cached row must not stop the rest of the index.
            }
        }
    }
    return index;
};

/**
 * An online song's offset is stored under `song.id`, which the cache key does not always carry
 * (QQ keys by songMid). Whenever a lookup hands us the real song, its id replaces the guess.
 * Runs before applyUserAdjustments reads the offset.
 */
const offsetKeyFrom = (entry: ExportableLyric, songId: string | number | undefined) => (
    entry.providerRef && songId !== undefined && songId !== '' ? { offsetKey: songId } : {}
);

const isComplete = (song: FoliaLyricDocumentSong) => Boolean(song.title && song.artist);

/** Last resort: the lyrics' own `[ti:]` / `[ar:]` tags, only for whatever is still unknown. */
const withLyricTagFallback = (entry: ExportableLyric): ExportableLyric => (
    isComplete(entry.song)
        ? entry
        : { ...entry, song: mergeSong(entry.song, { title: entry.lyrics.title, artist: entry.lyrics.artist }) }
);

const mergeSong = (base: FoliaLyricDocumentSong, extra: FoliaLyricDocumentSong | undefined): FoliaLyricDocumentSong => ({
    ...base,
    title: base.title || extra?.title,
    artist: base.artist || extra?.artist,
    album: base.album || extra?.album,
    durationMs: base.durationMs || extra?.durationMs,
});

/** Returns entries with the best names available; never rejects because a lookup failed. */
export const resolveExportMetadata = async (
    entries: ExportableLyric[],
    { resolveOnline }: { resolveOnline: boolean },
    { signal, onProgress }: LyricExportRunContext = {},
): Promise<ExportableLyric[]> => {
    if (entries.every(entry => isComplete(entry.song))) {
        return entries.slice();
    }

    const index = await buildCachedSongMetadataIndex();
    const withCached = entries.map(entry => {
        if (isComplete(entry.song)) return entry;
        const cached = index.get(entry.songKey);
        return cached ? { ...entry, song: mergeSong(entry.song, cached), ...offsetKeyFrom(entry, cached.songId) } : entry;
    });

    const missing = resolveOnline
        ? withCached.map((entry, position) => ({ entry, position })).filter(({ entry }) => !isComplete(entry.song) && entry.providerRef)
        : [];
    if (missing.length > 0) {
        await lookUpOnline(withCached, missing, { signal, onProgress });
    }

    return withCached.map(withLyricTagFallback);
};

type MissingEntry = { entry: ExportableLyric; position: number };

const toAbortError = (signal: AbortSignal): Error => (
    signal.reason instanceof Error ? signal.reason : new DOMException('Lyric export aborted', 'AbortError')
);

const lookUpOnline = async (
    entries: ExportableLyric[],
    missing: MissingEntry[],
    { signal, onProgress }: LyricExportRunContext,
): Promise<void> => {
    let done = 0;
    onProgress?.({ phase: 'metadata', done, total: missing.length });

    const byProvider = new Map<string, MissingEntry[]>();
    for (const item of missing) {
        const providerId = item.entry.providerRef?.providerId;
        if (!providerId) continue;
        const group = byProvider.get(providerId);
        if (group) group.push(item);
        else byProvider.set(providerId, [item]);
    }

    const metadataToSave: LyricCacheSongMetadataBatchEntry[] = [];

    for (const [providerId, group] of byProvider) {
        throwIfAborted(signal);
        const groupEndDone = done + group.length;
        const advanceProgress = (count: number) => {
            const nextDone = Math.min(groupEndDone, done + count);
            if (nextDone !== done) {
                done = nextDone;
                onProgress?.({ phase: 'metadata', done, total: missing.length });
            }
        };

        const run: OmniRequestRunner = async (work) => {
            throwIfAborted(signal);
            if (!signal) {
                const result = await work();
                advanceProgress(Array.isArray(result) ? result.length : 1);
                return result;
            }
            let onAbort: (() => void) | undefined;
            const abortPromise = new Promise<never>((_resolve, reject) => {
                onAbort = () => {
                    reject(toAbortError(signal));
                };
                signal.addEventListener('abort', onAbort, { once: true });
            });
            try {
                const result = await Promise.race([work(), abortPromise]);
                advanceProgress(Array.isArray(result) ? result.length : 1);
                return result;
            } finally {
                if (onAbort) {
                    signal.removeEventListener('abort', onAbort);
                }
            }
        };

        const mediaIds = group.map(item => item.entry.providerRef?.mediaId ?? '');
        try {
            const details = await omni.getSongDetails(providerId, mediaIds, { run });
            throwIfAborted(signal);

            for (let index = 0; index < group.length; index += 1) {
                const { entry, position } = group[index];
                const detail = details.at(index);
                if (!detail || detail.status === 'missing') {
                    continue;
                }
                if (detail.status === 'skipped') {
                    throwIfAborted(signal);
                    if (detail.error instanceof Error) {
                        throw detail.error;
                    }
                    throw new DOMException('Lyric export aborted', 'AbortError');
                }
                if (detail.status === 'failed') {
                    console.warn('[lyricExport] Song detail lookup failed', entry.songKey, detail.error);
                    continue;
                }
                const metadata = songToExportMetadata(detail.song);
                entries[position] = { ...entry, song: mergeSong(entry.song, metadata), ...offsetKeyFrom(entry, detail.song.id) };
                // Remember the answer (and the song's own id, which keys its offset) so the next
                // export of this song stays offline.
                metadataToSave.push({ songKey: entry.songKey, metadata: { ...metadata, songId: detail.song.id } });
            }
        } catch (error) {
            throwIfAborted(signal);
            if (error instanceof DOMException && error.name === 'AbortError') {
                throw error;
            }
            console.warn('[lyricExport] Song detail lookup failed', providerId, error);
        }

        if (done < groupEndDone) {
            done = groupEndDone;
            onProgress?.({ phase: 'metadata', done, total: missing.length });
        }
    }

    throwIfAborted(signal);
    if (metadataToSave.length > 0) {
        await saveLyricCacheSongMetadataBatch(metadataToSave);
    }
};
