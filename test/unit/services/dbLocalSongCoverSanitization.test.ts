import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { getLocalSong, getLocalSongs, getLocalSongsByIds, saveLocalSong, saveLocalSongs } from '../../../src/services/db';
import type { LocalSong } from '../../../src/types';

// test/unit/services/dbLocalSongCoverSanitization.test.ts
// Verifies getLocalSongs returns lightweight records without reading or deleting legacy cover binaries.

type LegacyLocalSong = LocalSong & { embeddedCover?: unknown };

const buildLocalSong = (id: string): LocalSong => ({
    id,
    fileName: `${id}.mp3`,
    filePath: `/music/${id}.mp3`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: { title: id, titleSource: 'filename', artistNames: [] },
    duration: 180000,
    fileSize: 1024,
    mimeType: 'audio/mpeg',
    addedAt: 1,
});

describe('db local song cover sanitization', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('does not read local_cover_assets while loading local songs', async () => {
        const assetId = `sha256:${'b'.repeat(64)}`;
        await appDatabase.local_music.put({ ...buildLocalSong('runtime-cover-song'), localCoverAssetId: assetId });
        const assetRead = vi.spyOn(appDatabase.local_cover_assets, 'get');
        const assetArrayRead = vi.spyOn(appDatabase.local_cover_assets, 'toArray');

        const songs = await getLocalSongs();

        expect(songs[0]).toMatchObject({ localCoverAssetId: assetId });
        expect(assetRead).not.toHaveBeenCalled();
        expect(assetArrayRead).not.toHaveBeenCalled();
    });

    it('strips a valid legacy Blob from returned songs but preserves it for background migration', async () => {
        const legacy = { ...buildLocalSong('legacy-cover-song'), embeddedCover: new Blob(['cover'], { type: 'image/png' }) };
        await appDatabase.local_music.put(legacy as LegacyLocalSong);

        const songs = await getLocalSongs();

        expect(songs[0]).not.toHaveProperty('embeddedCover');
        expect((await appDatabase.local_music.get('legacy-cover-song') as LegacyLocalSong)?.embeddedCover).toBeInstanceOf(Blob);
    });

    it('removes invalid legacy cover payloads during lightweight reads', async () => {
        await appDatabase.local_music.put({
            ...buildLocalSong('invalid-cover-song'),
            embeddedCover: { size: 20, type: 'image/png' },
        } as LegacyLocalSong);

        const songs = await getLocalSongs();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(songs[0]).not.toHaveProperty('embeddedCover');
        expect(await appDatabase.local_music.get('invalid-cover-song')).not.toHaveProperty('embeddedCover');
    });

    it('reads one local song by id with the same sanitization and without a full-table read', async () => {
        const legacy = { ...buildLocalSong('single-read-song'), embeddedCover: new Blob(['cover'], { type: 'image/png' }) };
        await appDatabase.local_music.put(legacy as LegacyLocalSong);
        await appDatabase.local_music.put(buildLocalSong('other-song'));
        const fullRead = vi.spyOn(appDatabase.local_music, 'toArray');

        const song = await getLocalSong('single-read-song');

        expect(song).toMatchObject({ id: 'single-read-song' });
        expect(song).not.toHaveProperty('embeddedCover');
        expect(fullRead).not.toHaveBeenCalled();
        expect(await getLocalSong('missing-song')).toBeUndefined();
    });

    it('reads local songs in batches by primary keys with deduplication, sanitization, and without full-table toArray()', async () => {
        const songsToSeed: LegacyLocalSong[] = [];
        for (let i = 0; i < 250; i += 1) {
            songsToSeed.push(buildLocalSong(`target-song-${i}`));
        }
        songsToSeed[0] = {
            ...songsToSeed[0],
            embeddedCover: new Blob(['cover'], { type: 'image/png' }),
        };
        for (let i = 0; i < 100; i += 1) {
            songsToSeed.push(buildLocalSong(`unrelated-song-${i}`));
        }
        await appDatabase.local_music.bulkPut(songsToSeed as LocalSong[]);

        const fullRead = vi.spyOn(appDatabase.local_music, 'toArray');
        const bulkGetSpy = vi.spyOn(appDatabase.local_music, 'bulkGet');

        const requestedIds = [
            ...Array.from({ length: 250 }, (_, i) => `target-song-${i}`),
            'target-song-0',
            'target-song-1',
            'missing-song-id',
        ];
        const loaded = await getLocalSongsByIds(requestedIds);

        expect(loaded).toHaveLength(250);
        expect(loaded.find(song => song.id === 'target-song-0')).not.toHaveProperty('embeddedCover');
        expect(loaded.some(song => song.id.startsWith('unrelated-song-'))).toBe(false);
        expect(fullRead).not.toHaveBeenCalled();
        // 251 unique IDs -> 2 batches (200 + 51)
        expect(bulkGetSpy).toHaveBeenCalledTimes(2);
        expect(await getLocalSongsByIds([])).toEqual([]);
    });

    it('rejects when saving one local song fails', async () => {
        const failure = new Error('single write failed');
        vi.spyOn(appDatabase.local_music, 'bulkPut').mockRejectedValueOnce(failure);

        await expect(saveLocalSong(buildLocalSong('failed-single-song'))).rejects.toBe(failure);
    });

    it('rejects when saving multiple local songs fails', async () => {
        const failure = new Error('batch write failed');
        vi.spyOn(appDatabase.local_music, 'bulkPut').mockRejectedValueOnce(failure);

        await expect(saveLocalSongs([
            buildLocalSong('failed-batch-song-1'),
            buildLocalSong('failed-batch-song-2'),
        ])).rejects.toBe(failure);
    });
});
