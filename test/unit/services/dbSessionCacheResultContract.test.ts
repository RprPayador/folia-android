import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import {
    getFromCache,
    getFromCacheResult,
    getSessionDataResult,
    hasInCache,
    removeFromCacheResult,
    saveSessionDataResult,
    saveToCacheResult,
} from '../../../src/services/db';

// test/unit/services/dbSessionCacheResultContract.test.ts
// Verifies explicit cache/session read & write result contracts and structured error logging.

describe('db session & cache explicit result contract', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('distinguishes cache miss ({ ok: true, value: null }) from hit ({ ok: true, value })', async () => {
        await expect(getFromCacheResult('last_song')).resolves.toEqual({ ok: true, value: null });

        const saved = await saveToCacheResult('last_song', { id: 'track-1', name: 'Track 1' });
        expect(saved).toEqual({ ok: true });

        await expect(getFromCacheResult<{ id: string; name: string }>('last_song')).resolves.toEqual({
            ok: true,
            value: { id: 'track-1', name: 'Track 1' },
        });

        await expect(removeFromCacheResult('last_song')).resolves.toEqual({ ok: true });
        await expect(getFromCacheResult('last_song')).resolves.toEqual({ ok: true, value: null });
    });

    it('captures DatabaseClosedError (including versionchange close) in getFromCacheResult, saveToCacheResult, and removeFromCacheResult', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const closedError = new Dexie.DatabaseClosedError();

        vi.spyOn(appDatabase.api_cache, 'get').mockRejectedValueOnce(closedError);
        const readResult = await getFromCacheResult('last_song');
        expect(readResult).toEqual({ ok: false, error: closedError });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Cache read failed for key "last_song"', closedError);

        vi.spyOn(appDatabase.api_cache, 'put').mockRejectedValueOnce(closedError);
        const writeResult = await saveToCacheResult('last_song', { id: 'track-1' });
        expect(writeResult).toEqual({ ok: false, error: closedError });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Cache save failed for key "last_song"', closedError);

        vi.spyOn(appDatabase.api_cache, 'delete').mockRejectedValueOnce(closedError);
        const removeResult = await removeFromCacheResult('last_song');
        expect(removeResult).toEqual({ ok: false, error: closedError });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Cache remove failed for key "last_song"', closedError);
    });

    it('captures QuotaExceededError in saveToCacheResult and saveSessionDataResult', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const quotaError = new DOMException('Quota exceeded', 'QuotaExceededError');

        vi.spyOn(appDatabase.api_cache, 'put').mockRejectedValueOnce(quotaError);
        await expect(saveToCacheResult('last_queue', [{ id: 'track-1' }])).resolves.toEqual({
            ok: false,
            error: quotaError,
        });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Cache save failed for key "last_queue"', quotaError);

        vi.spyOn(appDatabase.session, 'put').mockRejectedValueOnce(quotaError);
        await expect(saveSessionDataResult('fileName', 'track.flac')).resolves.toEqual({
            ok: false,
            error: quotaError,
        });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Failed to save session key "fileName"', quotaError);
    });

    it('returns explicit results for getSessionDataResult and saveSessionDataResult on success and failure', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        await expect(saveSessionDataResult('fileName', 'song.mp3')).resolves.toEqual({ ok: true });
        await expect(getSessionDataResult()).resolves.toEqual({
            ok: true,
            value: { fileName: 'song.mp3' },
        });

        const closedError = new Dexie.DatabaseClosedError();
        vi.spyOn(appDatabase.session, 'bulkGet').mockRejectedValueOnce(closedError);
        await expect(getSessionDataResult()).resolves.toEqual({
            ok: false,
            error: closedError,
        });
        expect(errorSpy).toHaveBeenCalledWith('[DB] Failed to read session data', closedError);
    });

    it('logs structured errors in legacy compatibility wrappers getFromCache and hasInCache without throwing', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const readError = new Dexie.DatabaseClosedError();

        vi.spyOn(appDatabase.api_cache, 'get').mockRejectedValueOnce(readError);
        await expect(getFromCache('last_song')).resolves.toBeNull();
        expect(errorSpy).toHaveBeenCalledWith('[DB] Cache read failed for key "last_song"', readError);

        const countError = new Error('IndexedDB count failed');
        vi.spyOn(appDatabase.api_cache, 'where').mockImplementationOnce(() => ({
            equals: () => ({
                count: () => Promise.reject(countError),
            }),
        }) as unknown as ReturnType<typeof appDatabase.api_cache.where>);
        await expect(hasInCache('last_song')).resolves.toBe(false);
        expect(errorSpy).toHaveBeenCalledWith('[DB] Cache existence check failed for key "last_song"', countError);
    });
});
