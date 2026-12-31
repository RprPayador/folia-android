// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '../../../src/types';
import { appDatabase } from '../../../src/services/appDatabase';
import { foliaPlaylistsDatabase } from '../../../src/services/foliaPlaylist/foliaPlaylistDatabase';
import {
    createFoliaPlaylistFromLocalSongs,
    getFoliaPlaylist,
    resetFoliaPlaylistStorage,
} from '../../../src/services/foliaPlaylist/foliaPlaylistService';
import { readPlaylistRow, repairLocalEntryRows } from '../../../src/services/foliaPlaylist/foliaPlaylistStorage';
import { deleteFolderSongs, deleteSongsByIds, removeImportedRoot } from '../../../src/services/localMusicService';
import { ensureLocalLibraryInitialized } from '../../../src/services/localLibraryCatalogService';
import { cleanupDirHandlesIfUnused } from '../../../src/services/localMusic/handleAndCover';
import { removeCachedCovers } from '../../../src/services/coverCache';
import { getDirHandles, getLocalLibrarySnapshot, saveDirHandles, saveLocalLibrarySnapshot } from '../../../src/services/db';

// test/unit/services/localMusicBatchDeletePerf.test.ts
// Regression and benchmark tests for batched local song deletion, root cleanup, cover cache cleanup, and playlist repair.

const LYRIC_PAYLOAD = Array.from(
    { length: 40 },
    (_, idx) => `[00:${String(idx).padStart(2, '0')}.00] Lyric line ${idx} payload text for realistic clone weight`,
).join('\n');

const makeLocalSong = (overrides: Partial<LocalSong> & { id: string }): LocalSong => {
    const folderName = overrides.folderName ?? 'RootA';
    return {
        fileName: `${overrides.id}.mp3`,
        filePath: `${folderName}/${overrides.id}.mp3`,
        folderName,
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
    };
};

const makeSnapshot = (rootFolderName: string, ignoredFolderPaths: string[] = []): LocalLibrarySnapshot => ({
    rootFolderName,
    scannedAt: 1000,
    ignoredFolderPaths,
    tree: {
        name: rootFolderName,
        relativePath: rootFolderName,
        hash: 'hash',
        files: [],
        children: [],
    },
});

const clearAllTables = async (): Promise<void> => {
    await resetFoliaPlaylistStorage();
    await Promise.all([
        appDatabase.local_music.clear(),
        appDatabase.local_library_assignments.clear(),
        appDatabase.local_library_entities.clear(),
        appDatabase.api_cache.clear(),
        appDatabase.user_cache.clear(),
        appDatabase.media_cache.clear(),
        appDatabase.metadata_cache.clear(),
    ]);
};

const seedLibraryDataset = async (options: {
    totalSongs: number;
    deleteCount: number;
    roots: readonly string[];
    rootBCount?: number;
}) => {
    const { totalSongs, deleteCount, roots, rootBCount } = options;
    const songs: LocalSong[] = [];
    for (let index = 0; index < totalSongs; index += 1) {
        let root: string;
        if (rootBCount !== undefined && index < rootBCount) {
            root = roots[1];
        } else {
            root = roots[index % roots.length];
            if (rootBCount !== undefined && root === roots[1]) {
                root = roots[0];
            }
        }
        songs.push(makeLocalSong({
            id: `song-${index}`,
            folderName: `${root}/Album ${index % 20}`,
            filePath: `${root}/Album ${index % 20}/track-${index}.mp3`,
            fileSize: 4_000_000 + index,
            fileLastModified: 1_700_000_000_000 + index,
            addedAt: 1000 + index,
        }));
    }

    await appDatabase.local_music.bulkPut(songs);
    await ensureLocalLibraryInitialized();

    const handles = Object.fromEntries(
        roots.map(root => [root, { kind: 'directory', name: root } as unknown as FileSystemDirectoryHandle]),
    );
    await saveDirHandles(handles);
    await Promise.all(roots.map(root => saveLocalLibrarySnapshot(makeSnapshot(root))));

    const targetSongs = rootBCount !== undefined
        ? songs.filter(song => song.folderName?.startsWith(`${roots[1]}/`)).slice(0, deleteCount)
        : songs.slice(0, deleteCount);

    await appDatabase.media_cache.bulkPut(
        targetSongs.map(song => ({
            key: `cover_local_${song.id}`,
            data: { backend: 'opfs', mimeType: 'image/jpeg', size: 1024, updatedAt: 1000 },
            timestamp: 1000,
        })),
    );

    // Distribute M = deleteCount stale entries across 4 playlists (with surviving entries in each)
    const playlistCount = 4;
    const perPlaylist = Math.ceil(targetSongs.length / playlistCount);
    const survivorStart = totalSongs - 20;
    const playlists = [];
    for (let pIndex = 0; pIndex < playlistCount; pIndex += 1) {
        const chunk = targetSongs.slice(pIndex * perPlaylist, (pIndex + 1) * perPlaylist);
        const survivors = songs.slice(survivorStart + pIndex * 2, survivorStart + pIndex * 2 + 2);
        const playlist = await createFoliaPlaylistFromLocalSongs(`Playlist ${pIndex}`, [...chunk, ...survivors]);
        playlists.push(playlist);
    }

    return { songs, targetSongs, playlists };
};

describe('localMusic batch delete & playlist repair performance and regression', () => {
    beforeEach(async () => {
        await clearAllTables();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await clearAllTables();
    });

    it('preserves exact order, minimum pos, entryCount, and cover when repairing multiple duplicates in the same playlist', async () => {
        const canonicalA = makeLocalSong({
            id: 'canon-a',
            filePath: 'RootA/Album/songA.mp3',
            folderName: 'RootA/Album',
            fileSize: 1111,
            fileLastModified: 2222,
            addedAt: 100,
        });
        const dupA1 = makeLocalSong({
            id: 'dup-a-1',
            filePath: 'RootA (2)/Album/songA.mp3',
            folderName: 'RootA (2)/Album',
            fileSize: 1111,
            fileLastModified: 2222,
            addedAt: 200,
        });
        const dupA2 = makeLocalSong({
            id: 'dup-a-2',
            filePath: 'RootA (3)/Album/songA.mp3',
            folderName: 'RootA (3)/Album',
            fileSize: 1111,
            fileLastModified: 2222,
            addedAt: 300,
        });
        const keepSong = makeLocalSong({
            id: 'keep-1',
            filePath: 'RootB/keep.mp3',
            folderName: 'RootB',
            fileSize: 3333,
            fileLastModified: 4444,
            addedAt: 400,
        });
        const goneSong = makeLocalSong({
            id: 'gone-1',
            filePath: 'RootC/gone.mp3',
            folderName: 'RootC',
            fileSize: 5555,
            fileLastModified: 6666,
            addedAt: 500,
        });

        await appDatabase.local_music.bulkPut([canonicalA, dupA1, dupA2, keepSong, goneSong]);

        // Playlist 1: dupA1 (pos 0), keepSong (pos 1), dupA2 (pos 2), canonicalA (pos 3), goneSong (pos 4)
        // Canonical already exists at pos 3, but dupA1 is earlier at pos 0 -> canonical moves to pos 0, dupA2 & goneSong removed.
        const p1 = await createFoliaPlaylistFromLocalSongs('P1', [dupA1, keepSong, dupA2, canonicalA, goneSong]);
        // Playlist 2: canonicalA (pos 0), dupA1 (pos 1), dupA2 (pos 2), keepSong (pos 3)
        // Canonical is already earliest at pos 0 -> stays at pos 0, dupA1 & dupA2 removed.
        const p2 = await createFoliaPlaylistFromLocalSongs('P2', [canonicalA, dupA1, dupA2, keepSong]);
        // Playlist 3: keepSong (pos 0), dupA1 (pos 1), dupA2 (pos 2)
        // Canonical not in playlist -> dupA1 replaced at pos 1, dupA2 removed.
        const p3 = await createFoliaPlaylistFromLocalSongs('P3', [keepSong, dupA1, dupA2]);

        const entriesDeleteSpy = vi.spyOn(foliaPlaylistsDatabase.entries, 'delete');
        const entriesGetSpy = vi.spyOn(foliaPlaylistsDatabase.entries, 'get');
        const entriesPutSpy = vi.spyOn(foliaPlaylistsDatabase.entries, 'put');
        const entriesBulkGetSpy = vi.spyOn(foliaPlaylistsDatabase.entries, 'bulkGet');
        const entriesBulkDeleteSpy = vi.spyOn(foliaPlaylistsDatabase.entries, 'bulkDelete');
        const entriesBulkPutSpy = vi.spyOn(foliaPlaylistsDatabase.entries, 'bulkPut');
        const playlistsGetSpy = vi.spyOn(foliaPlaylistsDatabase.playlists, 'get');
        const playlistsPutSpy = vi.spyOn(foliaPlaylistsDatabase.playlists, 'put');
        const playlistsBulkGetSpy = vi.spyOn(foliaPlaylistsDatabase.playlists, 'bulkGet');
        const playlistsBulkPutSpy = vi.spyOn(foliaPlaylistsDatabase.playlists, 'bulkPut');

        await repairLocalEntryRows(['gone-1']);

        expect(entriesDeleteSpy).not.toHaveBeenCalled();
        expect(entriesGetSpy).not.toHaveBeenCalled();
        expect(entriesPutSpy).not.toHaveBeenCalled();
        expect(playlistsGetSpy).not.toHaveBeenCalled();
        expect(playlistsPutSpy).not.toHaveBeenCalled();
        expect(entriesBulkGetSpy).toHaveBeenCalledTimes(1);
        expect(entriesBulkDeleteSpy).toHaveBeenCalledTimes(1);
        expect(entriesBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(playlistsBulkGetSpy).toHaveBeenCalledTimes(1);
        expect(playlistsBulkPutSpy).toHaveBeenCalledTimes(1);

        const loaded1 = await getFoliaPlaylist(p1.id);
        const loaded2 = await getFoliaPlaylist(p2.id);
        const loaded3 = await getFoliaPlaylist(p3.id);
        const row1 = await readPlaylistRow(p1.id);
        const row2 = await readPlaylistRow(p2.id);
        const row3 = await readPlaylistRow(p3.id);

        expect(loaded1?.entries.map(e => e.key)).toEqual(['local:canon-a', 'local:keep-1']);
        expect(row1?.entryCount).toBe(2);
        expect(row1?.coverLocalSongIds).toEqual(['canon-a', 'keep-1']);

        expect(loaded2?.entries.map(e => e.key)).toEqual(['local:canon-a', 'local:keep-1']);
        expect(row2?.entryCount).toBe(2);
        expect(row2?.coverLocalSongIds).toEqual(['canon-a', 'keep-1']);

        expect(loaded3?.entries.map(e => e.key)).toEqual(['local:keep-1', 'local:canon-a']);
        expect(row3?.entryCount).toBe(2);
        expect(row3?.coverLocalSongIds).toEqual(['keep-1', 'canon-a']);
    });

    it('batches deleteSongsByIds and removeImportedRoot with constant IndexedDB scans and transactions (S=2000, K=200, R=3, M=200)', async () => {
        const TOTAL_SONGS = 2000;
        const DELETE_COUNT = 200;
        const ROOTS = ['RootA', 'RootB', 'RootC'] as const;

        // --- 1. Benchmark & spy assertions for deleteSongsByIds ---
        const deleteDataset = await seedLibraryDataset({
            totalSongs: TOTAL_SONGS,
            deleteCount: DELETE_COUNT,
            roots: ROOTS,
        });

        const toArraySpy1 = vi.spyOn(appDatabase.local_music, 'toArray');
        const mediaDeleteSpy1 = vi.spyOn(appDatabase.media_cache, 'delete');
        const mediaBulkDeleteSpy1 = vi.spyOn(appDatabase.media_cache, 'bulkDelete');
        const entriesDeleteSpy1 = vi.spyOn(foliaPlaylistsDatabase.entries, 'delete');
        const entriesGetSpy1 = vi.spyOn(foliaPlaylistsDatabase.entries, 'get');
        const entriesPutSpy1 = vi.spyOn(foliaPlaylistsDatabase.entries, 'put');
        const playlistsGetSpy1 = vi.spyOn(foliaPlaylistsDatabase.playlists, 'get');
        const playlistsPutSpy1 = vi.spyOn(foliaPlaylistsDatabase.playlists, 'put');

        const deleteIds = deleteDataset.targetSongs.map(song => song.id);
        const deleteStart = performance.now();
        await deleteSongsByIds(deleteIds);
        const deleteMs = performance.now() - deleteStart;

        const deleteCounts = {
            localMusicToArray: toArraySpy1.mock.calls.length,
            mediaCacheDelete: mediaDeleteSpy1.mock.calls.length,
            mediaCacheBulkDelete: mediaBulkDeleteSpy1.mock.calls.length,
            entriesDelete: entriesDeleteSpy1.mock.calls.length,
            entriesGet: entriesGetSpy1.mock.calls.length,
            entriesPut: entriesPutSpy1.mock.calls.length,
            playlistsGet: playlistsGetSpy1.mock.calls.length,
            playlistsPut: playlistsPutSpy1.mock.calls.length,
        };

        expect(await appDatabase.local_music.count()).toBe(TOTAL_SONGS - DELETE_COUNT);
        expect(await appDatabase.media_cache.count()).toBe(0);
        for (const playlist of deleteDataset.playlists) {
            const updated = await readPlaylistRow(playlist.id);
            expect(updated?.entryCount).toBe(2);
        }

        vi.restoreAllMocks();
        await clearAllTables();

        // --- 2. Benchmark & spy assertions for removeImportedRoot ---
        const rootDataset = await seedLibraryDataset({
            totalSongs: TOTAL_SONGS,
            deleteCount: DELETE_COUNT,
            roots: ROOTS,
            rootBCount: DELETE_COUNT,
        });

        const toArraySpy2 = vi.spyOn(appDatabase.local_music, 'toArray');
        const mediaDeleteSpy2 = vi.spyOn(appDatabase.media_cache, 'delete');
        const mediaBulkDeleteSpy2 = vi.spyOn(appDatabase.media_cache, 'bulkDelete');
        const entriesDeleteSpy2 = vi.spyOn(foliaPlaylistsDatabase.entries, 'delete');
        const entriesGetSpy2 = vi.spyOn(foliaPlaylistsDatabase.entries, 'get');
        const entriesPutSpy2 = vi.spyOn(foliaPlaylistsDatabase.entries, 'put');
        const playlistsGetSpy2 = vi.spyOn(foliaPlaylistsDatabase.playlists, 'get');
        const playlistsPutSpy2 = vi.spyOn(foliaPlaylistsDatabase.playlists, 'put');

        const removeRootStart = performance.now();
        await removeImportedRoot('RootB');
        const removeRootMs = performance.now() - removeRootStart;

        const removeRootCounts = {
            localMusicToArray: toArraySpy2.mock.calls.length,
            mediaCacheDelete: mediaDeleteSpy2.mock.calls.length,
            mediaCacheBulkDelete: mediaBulkDeleteSpy2.mock.calls.length,
            entriesDelete: entriesDeleteSpy2.mock.calls.length,
            entriesGet: entriesGetSpy2.mock.calls.length,
            entriesPut: entriesPutSpy2.mock.calls.length,
            playlistsGet: playlistsGetSpy2.mock.calls.length,
            playlistsPut: playlistsPutSpy2.mock.calls.length,
        };

        expect(await appDatabase.local_music.count()).toBe(TOTAL_SONGS - DELETE_COUNT);
        expect(await appDatabase.media_cache.count()).toBe(0);
        for (const playlist of rootDataset.playlists) {
            const updated = await readPlaylistRow(playlist.id);
            expect(updated?.entryCount).toBe(2);
        }

        console.info(
            `[Benchmark:batchDelete] S=${TOTAL_SONGS} K=${DELETE_COUNT} R=${ROOTS.length} M=${DELETE_COUNT} `
            + `deleteSongsByIds=${deleteMs.toFixed(2)}ms counts=${JSON.stringify(deleteCounts)} | `
            + `removeImportedRoot=${removeRootMs.toFixed(2)}ms counts=${JSON.stringify(removeRootCounts)}`,
        );

        expect(deleteCounts.localMusicToArray).toBeLessThanOrEqual(1);
        expect(deleteCounts.mediaCacheDelete).toBe(0);
        expect(deleteCounts.mediaCacheBulkDelete).toBe(1);
        expect(deleteCounts.entriesDelete).toBe(0);
        expect(deleteCounts.entriesGet).toBe(0);
        expect(deleteCounts.entriesPut).toBe(0);
        expect(deleteCounts.playlistsGet).toBe(0);
        expect(deleteCounts.playlistsPut).toBe(0);

        expect(removeRootCounts.localMusicToArray).toBe(1);
        expect(removeRootCounts.mediaCacheDelete).toBe(0);
        expect(removeRootCounts.mediaCacheBulkDelete).toBe(1);
        expect(removeRootCounts.entriesDelete).toBe(0);
        expect(removeRootCounts.entriesGet).toBe(0);
        expect(removeRootCounts.entriesPut).toBe(0);
        expect(removeRootCounts.playlistsGet).toBe(0);
        expect(removeRootCounts.playlistsPut).toBe(0);
    }, 30_000);

    it('skips media_cache transactions on empty removeCachedCovers and deduplicates batch cover keys', async () => {
        const mediaBulkDeleteSpy = vi.spyOn(appDatabase.media_cache, 'bulkDelete');
        const mediaDeleteSpy = vi.spyOn(appDatabase.media_cache, 'delete');

        await removeCachedCovers([]);
        expect(mediaBulkDeleteSpy).not.toHaveBeenCalled();
        expect(mediaDeleteSpy).not.toHaveBeenCalled();

        await appDatabase.media_cache.bulkPut([
            { key: 'cover_local_a', data: { backend: 'opfs', mimeType: 'image/jpeg', size: 10, updatedAt: 1 }, timestamp: 1 },
            { key: 'cover_local_b', data: { backend: 'opfs', mimeType: 'image/jpeg', size: 10, updatedAt: 1 }, timestamp: 1 },
        ]);

        await removeCachedCovers(['cover_local_a', 'cover_local_a', 'cover_local_b', '']);
        expect(mediaDeleteSpy).not.toHaveBeenCalled();
        expect(mediaBulkDeleteSpy).toHaveBeenCalledTimes(1);
        expect(mediaBulkDeleteSpy).toHaveBeenCalledWith(['cover_local_a', 'cover_local_b']);
        expect(await appDatabase.media_cache.count()).toBe(0);
    });

    it('cleans multiple unused root handles in one local_music scan while preserving roots with ignored folders', async () => {
        const handles = {
            RootIgnored: { kind: 'directory', name: 'RootIgnored' } as unknown as FileSystemDirectoryHandle,
            RootUsed: { kind: 'directory', name: 'RootUsed' } as unknown as FileSystemDirectoryHandle,
            RootUnused1: { kind: 'directory', name: 'RootUnused1' } as unknown as FileSystemDirectoryHandle,
            RootUnused2: { kind: 'directory', name: 'RootUnused2' } as unknown as FileSystemDirectoryHandle,
        };
        await saveDirHandles(handles);
        await Promise.all([
            saveLocalLibrarySnapshot(makeSnapshot('RootIgnored', ['RootIgnored/Hidden'])),
            saveLocalLibrarySnapshot(makeSnapshot('RootUsed')),
            saveLocalLibrarySnapshot(makeSnapshot('RootUnused1')),
            saveLocalLibrarySnapshot(makeSnapshot('RootUnused2')),
        ]);
        await appDatabase.local_music.bulkPut([
            makeLocalSong({ id: 'used-song', folderName: 'RootUsed', filePath: 'RootUsed/a.mp3' }),
        ]);
        await ensureLocalLibraryInitialized();

        const toArraySpy = vi.spyOn(appDatabase.local_music, 'toArray');
        await cleanupDirHandlesIfUnused(['RootIgnored', 'RootUsed', 'RootUnused1', 'RootUnused2', 'RootUnused1']);

        expect(toArraySpy).toHaveBeenCalledTimes(1);
        const remainingHandles = await getDirHandles();
        expect(Object.keys(remainingHandles).sort()).toEqual(['RootIgnored', 'RootUsed']);
        expect(await getLocalLibrarySnapshot('RootIgnored')).not.toBeNull();
        expect(await getLocalLibrarySnapshot('RootUsed')).not.toBeNull();
        expect(await getLocalLibrarySnapshot('RootUnused1')).toBeNull();
        expect(await getLocalLibrarySnapshot('RootUnused2')).toBeNull();
    });

    it('batches cover cache removal in deleteFolderSongs with a single media_cache bulkDelete', async () => {
        const songs = [
            makeLocalSong({ id: 'sub-1', folderName: 'RootA/Sub', filePath: 'RootA/Sub/1.mp3' }),
            makeLocalSong({ id: 'sub-2', folderName: 'RootA/Sub/Nested', filePath: 'RootA/Sub/Nested/2.mp3' }),
            makeLocalSong({ id: 'keep-other', folderName: 'RootA/Other', filePath: 'RootA/Other/3.mp3' }),
        ];
        await appDatabase.local_music.bulkPut(songs);
        await ensureLocalLibraryInitialized();
        await appDatabase.media_cache.bulkPut([
            { key: 'cover_local_sub-1', data: { backend: 'opfs', mimeType: 'image/jpeg', size: 10, updatedAt: 1 }, timestamp: 1 },
            { key: 'cover_local_sub-2', data: { backend: 'opfs', mimeType: 'image/jpeg', size: 10, updatedAt: 1 }, timestamp: 1 },
            { key: 'cover_local_keep-other', data: { backend: 'opfs', mimeType: 'image/jpeg', size: 10, updatedAt: 1 }, timestamp: 1 },
        ]);

        const mediaDeleteSpy = vi.spyOn(appDatabase.media_cache, 'delete');
        const mediaBulkDeleteSpy = vi.spyOn(appDatabase.media_cache, 'bulkDelete');

        await deleteFolderSongs('RootA/Sub');

        expect(mediaDeleteSpy).not.toHaveBeenCalled();
        expect(mediaBulkDeleteSpy).toHaveBeenCalledTimes(1);
        expect(await appDatabase.media_cache.get('cover_local_sub-1')).toBeUndefined();
        expect(await appDatabase.media_cache.get('cover_local_sub-2')).toBeUndefined();
        expect(await appDatabase.media_cache.get('cover_local_keep-other')).toBeDefined();
    });
});
