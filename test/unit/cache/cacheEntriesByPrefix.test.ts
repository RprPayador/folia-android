import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    putCacheEntries,
    putCacheEntry,
    readCacheEntriesByKey,
    readCacheEntriesByKeys,
    readCacheEntriesByPrefix,
    readCacheKeysByPrefix,
} from '@/services/repositories/cacheRepository';
import { appDatabase } from '@/services/appDatabase';

// test/unit/cache/cacheEntriesByPrefix.test.ts
// A prefix read used to load every row of every cache table and keep those with the prefix. It now
// lists keys first and reads only those rows; what it returns, and in what order, must not change.

const TABLES = ['api_cache', 'user_cache', 'media_cache', 'metadata_cache'];

// The old read, kept here as the answer the new one is held to.
const wholeTableRead = async (prefix: string) => {
    const rows = (await Promise.all(TABLES.map(name => appDatabase.table(name).toArray()))).flat();
    const byKey = new Map<string, { key: string; data: unknown; timestamp: number }>();
    rows.forEach(entry => {
        if (entry.key.startsWith(prefix)) {
            byKey.set(entry.key, { key: entry.key, data: entry.data, timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : 0 });
        }
    });
    return Array.from(byKey.values());
};

describe('reading cache entries by key prefix', () => {
    beforeEach(async () => {
        await Promise.all(TABLES.map(name => appDatabase.table(name).clear()));
        await putCacheEntry('dual_theme_b', { light: 'b' });
        await putCacheEntry('dual_theme_a', { light: 'a' });
        await putCacheEntry('playlist_detail_7', { id: 7 });
        await putCacheEntry('playlist_tracks_7', [1, 2, 3]);
        await putCacheEntry('audio_42', new Blob([new Uint8Array(300)]));
        // A key left in api_cache by an older version and also in its own table now: the later table wins.
        await appDatabase.api_cache.put({ key: 'playlist_detail_9', data: { from: 'api' }, timestamp: 1 });
        await appDatabase.metadata_cache.put({ key: 'playlist_detail_9', data: { from: 'metadata' }, timestamp: 2 });
        // A row written without a timestamp reads as 0.
        await appDatabase.api_cache.put({ key: 'dual_theme_c', data: { light: 'c' } } as never);
    });

    it('returns what the whole-table read returned', async () => {
        for (const prefix of ['dual_theme_', 'playlist_', 'playlist_detail_', 'audio_', 'nothing_']) {
            expect(await readCacheEntriesByPrefix(prefix)).toEqual(await wholeTableRead(prefix));
        }
        expect((await readCacheEntriesByPrefix('dual_theme_')).map(entry => entry.key)).toEqual(['dual_theme_a', 'dual_theme_b', 'dual_theme_c']);
        expect((await readCacheEntriesByPrefix('playlist_detail_9'))[0].data).toEqual({ from: 'metadata' });
        expect((await readCacheEntriesByPrefix('dual_theme_c'))[0].timestamp).toBe(0);
    });
});

// The lyric export reads every `lyric_` row of two tables. The rows are now read fifty at a time
// with a pause between; the answer must be the one a single read of all of them gave.
describe('reading many cache entries by key', () => {
    const isLyric = (key: string) => key.startsWith('lyric_');
    const EXPORT_TABLES = ['metadata_cache', 'api_cache'] as const;

    // The read before the batches, kept here as the answer: keys, then one bulkGet of every match.
    const oneReadOfEveryRow = async () => {
        const perTable = await Promise.all(EXPORT_TABLES.map(async name => {
            const table = appDatabase.table(name);
            const keys = (await table.toCollection().primaryKeys()).map(String).filter(isLyric);
            return (await table.bulkGet(keys)).filter(Boolean);
        }));
        const byKey = new Map<string, { key: string; data: unknown; timestamp: number }>();
        perTable.flat().forEach(entry => {
            byKey.set(entry.key, { key: entry.key, data: entry.data, timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : 0 });
        });
        return Array.from(byKey.values());
    };

    beforeEach(async () => {
        await Promise.all(TABLES.map(name => appDatabase.table(name).clear()));
        await appDatabase.metadata_cache.bulkPut(Array.from({ length: 130 }, (_, i) => ({
            key: `lyric_online:netease:${i}${i % 3 === 0 ? '_state' : ''}`, data: { lines: [{ text: `line ${i}` }] }, timestamp: i,
        })));
        // Older copies left in api_cache, some under the same key: the later table wins.
        await appDatabase.api_cache.bulkPut(Array.from({ length: 60 }, (_, i) => ({
            key: `lyric_${i * 2}`, data: { lines: [{ text: `old ${i}` }] }, timestamp: 1000 + i,
        })));
        await appDatabase.api_cache.put({ key: 'lyric_online:netease:5', data: { from: 'api' }, timestamp: 1 });
        await appDatabase.metadata_cache.put({ key: 'playlist_detail_1', data: { id: 1 }, timestamp: 1 });
    });

    it('returns what one read of every row returned, in the same order', async () => {
        const rows = await readCacheEntriesByKey(isLyric, [...EXPORT_TABLES]);
        expect(rows).toHaveLength(190);
        expect(rows).toEqual(await oneReadOfEveryRow());
        expect(rows.find(row => row.key === 'lyric_online:netease:5')?.data).toEqual({ from: 'api' });
    });
});

describe('batch cache primitives (readCacheKeysByPrefix, readCacheEntriesByKeys, putCacheEntries)', () => {
    beforeEach(async () => {
        await Promise.all(TABLES.map(name => appDatabase.table(name).clear()));
    });

    it('readCacheKeysByPrefix scans only specified tables via primaryKeys without bulkGet', async () => {
        await putCacheEntries([
            { key: 'dual_theme_1', data: { id: 1 } },
            { key: 'dual_theme_2', data: { id: 2 } },
            { key: 'other_key', data: { id: 3 } },
            { key: 'lyric_1', data: { lines: [] } },
        ]);

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const userWhereSpy = vi.spyOn(appDatabase.user_cache, 'where');
        const mediaWhereSpy = vi.spyOn(appDatabase.media_cache, 'where');
        const metadataWhereSpy = vi.spyOn(appDatabase.metadata_cache, 'where');

        const keys = await readCacheKeysByPrefix('dual_theme_', ['api_cache']);

        expect(keys).toEqual(['dual_theme_1', 'dual_theme_2']);
        expect(apiBulkGetSpy).not.toHaveBeenCalled();
        expect(userWhereSpy).not.toHaveBeenCalled();
        expect(mediaWhereSpy).not.toHaveBeenCalled();
        expect(metadataWhereSpy).not.toHaveBeenCalled();
        vi.restoreAllMocks();
    });

    it('readCacheEntriesByKeys reads across routed tables in chunks and migrates legacy movedOutOfApiCache keys', async () => {
        await putCacheEntries([
            { key: 'dual_theme_10', data: { theme: 10 } },
            { key: 'lyric_online:netease:10_meta', data: { title: 'Ten' } },
        ]);
        // Legacy key still sitting in api_cache that now routes to metadata_cache.
        await appDatabase.api_cache.put({ key: 'automix_profile_42', data: { bpm: 120 }, timestamp: 500 });

        const entries = await readCacheEntriesByKeys<Record<string, unknown>>([
            'dual_theme_10',
            'lyric_online:netease:10_meta',
            'automix_profile_42',
            'dual_theme_missing',
            'dual_theme_10',
        ]);

        expect(entries.size).toBe(3);
        expect(entries.get('dual_theme_10')?.data).toEqual({ theme: 10 });
        expect(entries.get('lyric_online:netease:10_meta')?.data).toEqual({ title: 'Ten' });
        expect(entries.get('automix_profile_42')?.data).toEqual({ bpm: 120 });
        expect(entries.get('automix_profile_42')?.timestamp).toBe(500);
        // Legacy entry should have been migrated to metadata_cache and deleted from api_cache.
        expect(await appDatabase.api_cache.get('automix_profile_42')).toBeUndefined();
        expect((await appDatabase.metadata_cache.get('automix_profile_42'))?.data).toEqual({ bpm: 120 });
    });

    it('putCacheEntries groups by table with one bulkPut per table and populates audio_* metadata', async () => {
        const apiBulkPutSpy = vi.spyOn(appDatabase.api_cache, 'bulkPut');
        const metadataBulkPutSpy = vi.spyOn(appDatabase.metadata_cache, 'bulkPut');
        const mediaBulkPutSpy = vi.spyOn(appDatabase.media_cache, 'bulkPut');

        const blob = new Blob([new Uint8Array(128)]);
        await putCacheEntries([
            { key: 'dual_theme_1', data: { a: 1 } },
            { key: 'dual_theme_2', data: { a: 2 } },
            { key: 'lyric_online:netease:1_meta', data: { title: 'Song 1' } },
            { key: 'lyric_online:netease:2_meta', data: { title: 'Song 2' } },
            { key: 'audio_99', data: blob },
        ]);

        expect(apiBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(metadataBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(mediaBulkPutSpy).toHaveBeenCalledTimes(1);

        const audioRow = await appDatabase.media_cache.get('audio_99');
        expect(audioRow?.size).toBe(128);
        expect(typeof audioRow?.lastAccessedAt).toBe('number');
        vi.restoreAllMocks();
    });
});
