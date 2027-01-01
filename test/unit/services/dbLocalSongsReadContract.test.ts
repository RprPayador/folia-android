import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { getLocalSongResult, getLocalSongs, getLocalSongsResult } from '../../../src/services/db';
import type { LocalSong } from '../../../src/types';

// test/unit/services/dbLocalSongsReadContract.test.ts
// 验证本地曲库读取层明确区分“合法空曲库”与“IndexedDB 初始化/读取失败”，禁止静默降级为空数组。

describe('db local songs read contract', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('returns an empty list when the local library is genuinely empty', async () => {
        const songs = await getLocalSongs();
        const result = await getLocalSongsResult();

        expect(songs).toEqual([]);
        expect(result).toEqual({ ok: true, songs: [] });
    });

    it('rejects getLocalSongs and reports ok:false in getLocalSongsResult when ensureLocalLibraryInitialized fails', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const initFailure = new Error('primaryKeys transaction aborted');
        vi.spyOn(appDatabase.local_music, 'toCollection').mockImplementation(() => ({
            primaryKeys: () => Promise.reject(initFailure),
        }) as unknown as ReturnType<typeof appDatabase.local_music.toCollection>);

        await expect(getLocalSongs()).rejects.toBe(initFailure);
        await expect(getLocalSongsResult()).resolves.toEqual({ ok: false, error: initFailure });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Failed to get local songs', initFailure);
    });

    it('rejects getLocalSongs and reports ok:false in getLocalSongsResult when readLocalSongs fails', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const readFailure = new Error('local_music toArray failed');
        vi.spyOn(appDatabase.local_music, 'toArray').mockRejectedValue(readFailure);

        await expect(getLocalSongs()).rejects.toBe(readFailure);
        await expect(getLocalSongsResult()).resolves.toEqual({ ok: false, error: readFailure });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Failed to get local songs', readFailure);
    });

    it('reads a single local song by primary key via getLocalSongResult without scanning the whole table', async () => {
        const storedSong = {
            id: 'local-single-1',
            title: 'Single Track',
            artist: 'Tester',
            album: 'Album',
            duration: 180000,
            fileName: 'single.flac',
            path: 'Music/single.flac',
        } as unknown as LocalSong;
        await appDatabase.local_music.put(storedSong);

        const getSpy = vi.spyOn(appDatabase.local_music, 'get');
        const toArraySpy = vi.spyOn(appDatabase.local_music, 'toArray');
        const toCollectionSpy = vi.spyOn(appDatabase.local_music, 'toCollection');

        const hit = await getLocalSongResult('local-single-1');
        expect(hit.ok).toBe(true);
        if (hit.ok) {
            expect(hit.song?.id).toBe('local-single-1');
            expect(hit.song?.title).toBe('Single Track');
        }
        expect(getSpy).toHaveBeenCalledTimes(1);
        expect(getSpy).toHaveBeenCalledWith('local-single-1');
        expect(toArraySpy).not.toHaveBeenCalled();
        expect(toCollectionSpy).not.toHaveBeenCalled();
    });

    it('returns ok:true with song:undefined when getLocalSongResult misses', async () => {
        const toArraySpy = vi.spyOn(appDatabase.local_music, 'toArray');

        const miss = await getLocalSongResult('missing-local-id');
        expect(miss).toEqual({ ok: true, song: undefined });
        expect(toArraySpy).not.toHaveBeenCalled();
    });

    it('reports ok:false in getLocalSongResult when local_music.get throws', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const readFailure = new Error('local_music get failed');
        vi.spyOn(appDatabase.local_music, 'get').mockRejectedValue(readFailure);

        await expect(getLocalSongResult('local-broken-1')).resolves.toEqual({ ok: false, error: readFailure });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Failed to get local song', readFailure);
    });
});
