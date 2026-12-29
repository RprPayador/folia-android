import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '@/services/appDatabase';
import {
    putCacheEntries,
    putCacheEntry,
    readCacheEntriesByKeys,
    readCacheKeysByPrefix,
} from '@/services/repositories/cacheRepository';

// test/unit/cache/cacheBatchPrimitives.test.ts
// Verifies table-scoped prefix primary-key scans, batched multi-key reads with legacy fallback, and batched writes.

const TABLES = ['api_cache', 'user_cache', 'media_cache', 'metadata_cache'] as const;

describe('cacheRepository batch primitives', () => {
    beforeEach(async () => {
        vi.restoreAllMocks();
        await Promise.all(TABLES.map(name => appDatabase.table(name).clear()));
    });

    it('readCacheKeysByPrefix scans only target tables using primaryKeys without deserializing rows', async () => {
        await putCacheEntries([
            { key: 'dual_theme_101', data: { name: 't1' } },
            { key: 'dual_theme_102', data: { name: 't2' } },
            { key: 'other_api_key', data: { ok: true } },
            { key: 'lyric_1', data: { text: 'hello' } },
            { key: 'cover_1', data: 'blob-ref' },
            { key: 'user_playlists', data: [1, 2] },
        ]);

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const apiToArraySpy = vi.spyOn(appDatabase.api_cache, 'toArray');
        const userWhereSpy = vi.spyOn(appDatabase.user_cache, 'where');
        const mediaWhereSpy = vi.spyOn(appDatabase.media_cache, 'where');
        const metadataWhereSpy = vi.spyOn(appDatabase.metadata_cache, 'where');
        const userToCollectionSpy = vi.spyOn(appDatabase.user_cache, 'toCollection');
        const mediaToCollectionSpy = vi.spyOn(appDatabase.media_cache, 'toCollection');
        const metadataToCollectionSpy = vi.spyOn(appDatabase.metadata_cache, 'toCollection');

        const keys = await readCacheKeysByPrefix('dual_theme_', ['api_cache']);

        expect(keys).toEqual(['dual_theme_101', 'dual_theme_102']);
        expect(apiBulkGetSpy).not.toHaveBeenCalled();
        expect(apiToArraySpy).not.toHaveBeenCalled();
        expect(userWhereSpy).not.toHaveBeenCalled();
        expect(mediaWhereSpy).not.toHaveBeenCalled();
        expect(metadataWhereSpy).not.toHaveBeenCalled();
        expect(userToCollectionSpy).not.toHaveBeenCalled();
        expect(mediaToCollectionSpy).not.toHaveBeenCalled();
        expect(metadataToCollectionSpy).not.toHaveBeenCalled();
    });

    it('readCacheEntriesByKeys groups by table, chunks bulkGet at 50 rows, deduplicates keys, and omits misses', async () => {
        const entries = Array.from({ length: 120 }, (_, i) => ({
            key: `dual_theme_${i}`,
            data: { index: i },
        }));
        await putCacheEntries(entries);
        await putCacheEntry('lyric_song_1', { lines: ['a'] });

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const apiGetSpy = vi.spyOn(appDatabase.api_cache, 'get');
        const metadataBulkGetSpy = vi.spyOn(appDatabase.metadata_cache, 'bulkGet');
        const userBulkGetSpy = vi.spyOn(appDatabase.user_cache, 'bulkGet');
        const mediaBulkGetSpy = vi.spyOn(appDatabase.media_cache, 'bulkGet');

        const requestedKeys = [
            ...entries.map(e => e.key),
            'dual_theme_0', // duplicate
            'dual_theme_missing',
            'lyric_song_1',
        ];
        const result = await readCacheEntriesByKeys<{ index?: number; lines?: string[] }>(requestedKeys);

        expect(result.size).toBe(121);
        expect(result.get('dual_theme_0')?.data).toEqual({ index: 0 });
        expect(result.get('dual_theme_119')?.data).toEqual({ index: 119 });
        expect(result.get('lyric_song_1')?.data).toEqual({ lines: ['a'] });
        expect(result.has('dual_theme_missing')).toBe(false);
        expect(typeof result.get('dual_theme_0')?.timestamp).toBe('number');

        // 121 unique api_cache keys -> ceil(121 / 50) = 3 bulkGet calls
        expect(apiBulkGetSpy).toHaveBeenCalledTimes(3);
        expect(apiGetSpy).not.toHaveBeenCalled();
        expect(metadataBulkGetSpy).toHaveBeenCalledTimes(1);
        expect(userBulkGetSpy).not.toHaveBeenCalled();
        expect(mediaBulkGetSpy).not.toHaveBeenCalled();
    });

    it('readCacheEntriesByKeys preserves movedOutOfApiCache fallback and batch migration', async () => {
        await appDatabase.api_cache.bulkPut([
            { key: 'automix_profile_song1', data: { bpm: 120 }, timestamp: 1000 },
            { key: 'user_profile', data: { nickname: 'folia' }, timestamp: 2000 },
        ]);

        const result = await readCacheEntriesByKeys<Record<string, unknown>>([
            'automix_profile_song1',
            'user_profile',
            'lyric_never_in_api',
        ]);

        expect(result.get('automix_profile_song1')).toEqual({
            key: 'automix_profile_song1',
            data: { bpm: 120 },
            timestamp: 1000,
        });
        expect(result.get('user_profile')).toEqual({
            key: 'user_profile',
            data: { nickname: 'folia' },
            timestamp: 2000,
        });
        expect(result.has('lyric_never_in_api')).toBe(false);

        // Migrated out of api_cache into their current target tables
        expect(await appDatabase.api_cache.get('automix_profile_song1')).toBeUndefined();
        expect(await appDatabase.api_cache.get('user_profile')).toBeUndefined();
        expect((await appDatabase.metadata_cache.get('automix_profile_song1'))?.data).toEqual({ bpm: 120 });
        expect((await appDatabase.user_cache.get('user_profile'))?.data).toEqual({ nickname: 'folia' });
    });

    it('putCacheEntries uses bulkPut per target table and preserves audio_* metadata parity with putCacheEntry', async () => {
        const apiBulkPutSpy = vi.spyOn(appDatabase.api_cache, 'bulkPut');
        const apiPutSpy = vi.spyOn(appDatabase.api_cache, 'put');
        const mediaBulkPutSpy = vi.spyOn(appDatabase.media_cache, 'bulkPut');

        const blob = new Blob([new Uint8Array(256)]);
        await putCacheEntries([
            { key: 'dual_theme_1', data: { name: 'one' } },
            { key: 'dual_theme_2', data: { name: 'two' } },
            { key: 'audio_track_99', data: blob },
        ]);

        expect(apiBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(apiPutSpy).not.toHaveBeenCalled();
        expect(mediaBulkPutSpy).toHaveBeenCalledTimes(1);

        const audioRow = await appDatabase.media_cache.get('audio_track_99');
        expect(audioRow).toBeDefined();
        expect(audioRow?.size).toBe(256);
        expect(audioRow?.lastAccessedAt).toBe(audioRow?.timestamp);
        expect(typeof audioRow?.timestamp).toBe('number');
    });

    it('handles empty inputs without touching IndexedDB tables', async () => {
        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const apiBulkPutSpy = vi.spyOn(appDatabase.api_cache, 'bulkPut');

        expect((await readCacheEntriesByKeys([])).size).toBe(0);
        await putCacheEntries([]);

        expect(apiBulkGetSpy).not.toHaveBeenCalled();
        expect(apiBulkPutSpy).not.toHaveBeenCalled();
    });
});
