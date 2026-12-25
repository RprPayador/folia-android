import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, SongResult } from '../../../../src/types';
import { appDatabase } from '../../../../src/services/appDatabase';
import {
    addPickedSongsToFoliaPlaylist,
    createFoliaPlaylist,
    createFoliaPlaylistFromLocalSongs,
    createFoliaPlaylistFromPickedSongs,
    getFoliaPlaylist,
    removeDeletedLocalSongsFromFoliaPlaylists,
    resetFoliaPlaylistStorage,
    setLocalSongFavorite,
    toggleLocalSongFavorite,
} from '../../../../src/services/foliaPlaylist/foliaPlaylistService';
import { repairLocalEntryRows } from '../../../../src/services/foliaPlaylist/foliaPlaylistStorage';
import { sanitizeLocalSongForStorage } from '../../../../src/services/repositories/localSongRepository';

// test/unit/services/foliaPlaylist/foliaPlaylistIndexPerf.test.ts
// Regression and benchmark tests verifying local_music duplicateImportKey indexed queries eliminate full-table scans.

const LYRIC_PAYLOAD = Array.from({ length: 40 }, (_, idx) => `[00:${String(idx).padStart(2, '0')}.00] Lyric line ${idx} payload text for realistic clone weight`).join('\n');

const makeLocalSong = (overrides: Partial<LocalSong> & { id: string }): LocalSong => ({
    fileName: `${overrides.id}.mp3`,
    filePath: `Library/${overrides.id}.mp3`,
    folderName: 'Library',
    duration: 210000,
    fileSize: 5_000_000,
    fileLastModified: 1_700_000_000_000,
    mimeType: 'audio/mpeg',
    addedAt: 1000,
    title: `Song ${overrides.id}`,
    titleOrigin: 'import',
    importedMetadata: {
        title: `Song ${overrides.id}`,
        titleSource: 'filename',
        artistNames: ['Artist'],
    },
    localLyricsContent: LYRIC_PAYLOAD,
    ...overrides,
});

const localPlaybackSong = (songId: string): SongResult => ({
    id: songId,
    name: `Song ${songId}`,
    artists: [{ id: 0, name: 'Artist' }],
    album: { id: 0, name: '' },
    durationMs: 210000,
    localRef: { songId },
} as SongResult);

describe('foliaPlaylist duplicateImportKey indexed lookup & benchmark', () => {
    beforeEach(async () => {
        await resetFoliaPlaylistStorage();
        await appDatabase.local_music.clear();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await resetFoliaPlaylistStorage();
        await appDatabase.local_music.clear();
    });

    it('maintains duplicateImportKey through sanitizeLocalSongForStorage and direct put/update hooks', async () => {
        const sanitized = sanitizeLocalSongForStorage(makeLocalSong({
            id: 'sanitized-1',
            filePath: 'Music (2)/Disc/a.flac',
            folderName: 'Music (2)',
            fileSize: 1234,
            fileLastModified: 5678,
        }));
        expect(sanitized.duplicateImportKey).toBe('Music::Disc/a.flac::1234::5678');

        // Direct bulkPut (without sanitizeLocalSongForStorage) still populates duplicateImportKey via Dexie hook.
        await appDatabase.local_music.bulkPut([
            makeLocalSong({
                id: 'direct-1',
                filePath: 'Music/Disc/a.flac',
                folderName: 'Music',
                fileSize: 1234,
                fileLastModified: 5678,
            }),
        ]);
        const stored = await appDatabase.local_music.get('direct-1');
        expect(stored?.duplicateImportKey).toBe('Music::Disc/a.flac::1234::5678');

        // Updating metadata fields recomputes duplicateImportKey automatically.
        await appDatabase.local_music.update('direct-1', { fileSize: 9999 });
        expect((await appDatabase.local_music.get('direct-1'))?.duplicateImportKey).toBe('Music::Disc/a.flac::9999::5678');

        // Clearing fileLastModified removes duplicateImportKey.
        await appDatabase.local_music.update('direct-1', { fileLastModified: undefined });
        expect((await appDatabase.local_music.get('direct-1'))?.duplicateImportKey).toBeUndefined();
    });

    it('never calls local_music.toArray() on favorite, playlist add/create, or repairLocalEntryRows hot paths', async () => {
        const original = makeLocalSong({
            id: 'orig-track',
            filePath: 'Library/Album/track.mp3',
            folderName: 'Library',
            fileSize: 4096,
            fileLastModified: 1700000000000,
            addedAt: 100,
        });
        const duplicate = makeLocalSong({
            id: 'dup-track',
            filePath: 'Library (2)/Album/track.mp3',
            folderName: 'Library (2)',
            fileSize: 4096,
            fileLastModified: 1700000000000,
            addedAt: 200,
        });
        const sole = makeLocalSong({
            id: 'sole-track',
            filePath: 'Other/sole.mp3',
            folderName: 'Other',
            fileSize: 2048,
            fileLastModified: 1700000000001,
            addedAt: 300,
        });
        const noMeta = makeLocalSong({
            id: 'no-meta',
            filePath: 'Other/nometa.mp3',
            folderName: 'Other',
            fileLastModified: undefined,
            addedAt: 400,
        });

        await appDatabase.local_music.bulkPut([original, duplicate, sole, noMeta]);

        const toArraySpy = vi.spyOn(appDatabase.local_music, 'toArray');

        // 1. setLocalSongFavorite & toggleLocalSongFavorite
        const fav = await setLocalSongFavorite(duplicate, true);
        expect(fav?.entryCount).toBe(1);
        expect(await toggleLocalSongFavorite(duplicate)).toBe(false);
        expect(await toggleLocalSongFavorite(noMeta)).toBe(true);

        // 2. createFoliaPlaylistFromPickedSongs & addPickedSongsToFoliaPlaylist
        const created = await createFoliaPlaylistFromPickedSongs('Picked', [
            localPlaybackSong('dup-track'),
            localPlaybackSong('missing-id'),
        ]);
        expect(created.result).toEqual({ added: 1, duplicates: 0, rejected: 1 });
        expect((await getFoliaPlaylist(created.playlist.id))?.entries.map(e => e.key)).toEqual(['local:orig-track']);

        const target = await createFoliaPlaylist('Target', []);
        const added = await addPickedSongsToFoliaPlaylist(target.id, [
            localPlaybackSong('dup-track'),
            localPlaybackSong('sole-track'),
        ]);
        expect(added.result).toEqual({ added: 2, duplicates: 0, rejected: 0 });
        expect((await getFoliaPlaylist(target.id))?.entries.map(e => e.key)).toEqual(['local:orig-track', 'local:sole-track']);

        // 3. repairLocalEntryRows (including duplicate canonicalization & removedSongIds)
        const needsRepair = await createFoliaPlaylistFromLocalSongs('Needs Repair', [duplicate, sole]);
        await repairLocalEntryRows();
        expect((await getFoliaPlaylist(needsRepair.id))?.entries.map(e => e.key)).toEqual(['local:orig-track', 'local:sole-track']);

        await removeDeletedLocalSongsFromFoliaPlaylists(['sole-track']);
        expect((await getFoliaPlaylist(needsRepair.id))?.entries.map(e => e.key)).toEqual(['local:orig-track']);

        expect(toArraySpy).not.toHaveBeenCalled();
    });

    it('keeps indexed hot-path reads O(1) instead of O(N) on a 2,000-song library with lyric payloads', async () => {
        const TOTAL_SONGS = 2000;
        const songs: LocalSong[] = Array.from({ length: TOTAL_SONGS }, (_, index) => makeLocalSong({
            id: `song-${index}`,
            filePath: `Library/Album ${Math.floor(index / 20)}/track-${index}.mp3`,
            folderName: 'Library',
            fileSize: 4_000_000 + index,
            fileLastModified: 1_700_000_000_000 + index,
            addedAt: 1000 + index,
        }));
        const dupOfZero = makeLocalSong({
            id: 'song-0-dup',
            filePath: 'Library (2)/Album 0/track-0.mp3',
            folderName: 'Library (2)',
            fileSize: songs[0].fileSize,
            fileLastModified: songs[0].fileLastModified,
            addedAt: 5000,
        });
        await appDatabase.local_music.bulkPut([...songs, dupOfZero]);

        const playlist = await createFoliaPlaylist('Large Lib Target', []);
        const toArraySpy = vi.spyOn(appDatabase.local_music, 'toArray');

        // Measure indexed hot paths
        const indexedStart = performance.now();
        const isFav = await toggleLocalSongFavorite(dupOfZero);
        const addResult = await addPickedSongsToFoliaPlaylist(playlist.id, [localPlaybackSong('song-0-dup')]);
        await repairLocalEntryRows();
        const indexedMs = performance.now() - indexedStart;

        expect(isFav).toBe(true);
        expect(addResult.result).toEqual({ added: 1, duplicates: 0, rejected: 0 });
        expect(toArraySpy).not.toHaveBeenCalled();

        // Compare against baseline full-table scan cost on the same 2,001-record dataset
        const fullScanStart = performance.now();
        const allRows = await appDatabase.local_music.toArray();
        const fullScanMs = performance.now() - fullScanStart;

        expect(allRows.length).toBe(TOTAL_SONGS + 1);
        console.info(`[Benchmark:local_music] N=${allRows.length} indexedHotPaths=${indexedMs.toFixed(2)}ms fullTableScan=${fullScanMs.toFixed(2)}ms`);
    }, 30_000);
});
