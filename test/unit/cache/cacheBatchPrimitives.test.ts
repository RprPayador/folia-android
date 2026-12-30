import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    putCacheEntries,
    putCacheEntry,
    readCacheEntriesByKeys,
    readCacheKeysByPrefix,
} from '@/services/repositories/cacheRepository';
import { appDatabase } from '@/services/appDatabase';

// test/unit/cache/cacheBatchPrimitives.test.ts
// Verifies table-targeted prefix key queries and batched cache read/write primitives.

const CACHE_TABLES = ['api_cache', 'user_cache', 'media_cache', 'metadata_cache'] as const;

describe('cache batch primitives', () => {
    beforeEach(async () => {
        vi.restoreAllMocks();
        await Promise.all(CACHE_TABLES.map(name => appDatabase[name].clear()));
    });

    it('reads only primary keys from targeted tables without deserializing rows or touching other tables', async () => {
        await putCacheEntries([
            { key: 'dual_theme_10', data: { name: 'ten' } },
            { key: 'dual_theme_2', data: { name: 'two' } },
            { key: 'other_api_key', data: { ok: true } },
            { key: 'lyric_1', data: { lines: [] } },
        ]);

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const apiToArraySpy = vi.spyOn(appDatabase.api_cache, 'toArray');
        const userWhereSpy = vi.spyOn(appDatabase.user_cache, 'where');
        const mediaWhereSpy = vi.spyOn(appDatabase.media_cache, 'where');
        const metadataWhereSpy = vi.spyOn(appDatabase.metadata_cache, 'where');

        const keys = await readCacheKeysByPrefix('dual_theme_', ['api_cache']);

        expect(keys).toEqual(['dual_theme_10', 'dual_theme_2']);
        expect(apiBulkGetSpy).not.toHaveBeenCalled();
        expect(apiToArraySpy).not.toHaveBeenCalled();
        expect(userWhereSpy).not.toHaveBeenCalled();
        expect(mediaWhereSpy).not.toHaveBeenCalled();
        expect(metadataWhereSpy).not.toHaveBeenCalled();
    });

    it('routes batched writes across tables with consistent timestamp and audio metadata', async () => {
        const audioBlob = new Blob([new Uint8Array(256)]);
        const apiPutSpy = vi.spyOn(appDatabase.api_cache, 'put');
        const apiBulkPutSpy = vi.spyOn(appDatabase.api_cache, 'bulkPut');
        const mediaBulkPutSpy = vi.spyOn(appDatabase.media_cache, 'bulkPut');
        const metadataBulkPutSpy = vi.spyOn(appDatabase.metadata_cache, 'bulkPut');

        await putCacheEntries([
            { key: 'dual_theme_1', data: { light: 'a' } },
            { key: 'dual_theme_2', data: { light: 'b' } },
            { key: 'audio_track_9', data: audioBlob },
            { key: 'lyric_track_9', data: { text: 'hello' } },
        ]);

        expect(apiPutSpy).not.toHaveBeenCalled();
        expect(apiBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(mediaBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(metadataBulkPutSpy).toHaveBeenCalledTimes(1);

        const audioRow = await appDatabase.media_cache.get('audio_track_9');
        expect(audioRow).toBeDefined();
        expect(audioRow?.size).toBe(256);
        expect(typeof audioRow?.lastAccessedAt).toBe('number');
        expect(audioRow?.lastAccessedAt).toBe(audioRow?.timestamp);

        const lyricRow = await appDatabase.metadata_cache.get('lyric_track_9');
        expect(lyricRow?.data).toEqual({ text: 'hello' });
    });

    it('batches reads in chunks of 50 per table and preserves movedOutOfApiCache lazy migration', async () => {
        const themeEntries = Array.from({ length: 120 }, (_, index) => ({
            key: `dual_theme_${index + 1}`,
            data: { index: index + 1 },
        }));
        await putCacheEntries(themeEntries);
        await putCacheEntry('lyric_song_1', { lines: ['a'] });
        await appDatabase.api_cache.put({
            key: 'automix_profile_legacy_7',
            data: { bpm: 128 },
            timestamp: 12345,
        });

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const metadataBulkGetSpy = vi.spyOn(appDatabase.metadata_cache, 'bulkGet');

        const requestedKeys = [
            ...themeEntries.map(entry => entry.key),
            'dual_theme_1',
            'dual_theme_missing',
            'lyric_song_1',
            'automix_profile_legacy_7',
        ];
        const map = await readCacheEntriesByKeys<{ index?: number; lines?: string[]; bpm?: number }>(requestedKeys);

        expect(map.size).toBe(122);
        expect(map.get('dual_theme_1')?.data).toEqual({ index: 1 });
        expect(map.get('dual_theme_120')?.data).toEqual({ index: 120 });
        expect(map.has('dual_theme_missing')).toBe(false);
        expect(map.get('lyric_song_1')?.data).toEqual({ lines: ['a'] });
        expect(map.get('automix_profile_legacy_7')).toEqual({
            key: 'automix_profile_legacy_7',
            data: { bpm: 128 },
            timestamp: 12345,
        });

        // 121 unique api_cache keys -> 3 chunks (50 + 50 + 21) + 1 legacy api_cache lookup for automix_profile_legacy_7.
        expect(apiBulkGetSpy).toHaveBeenCalledTimes(4);
        expect(metadataBulkGetSpy).toHaveBeenCalledTimes(1);

        // Legacy key was migrated from api_cache to metadata_cache.
        expect(await appDatabase.api_cache.get('automix_profile_legacy_7')).toBeUndefined();
        expect((await appDatabase.metadata_cache.get('automix_profile_legacy_7'))?.data).toEqual({ bpm: 128 });
    });
});
