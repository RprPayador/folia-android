import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import {
    evictOldestAudioCacheBytes,
    pruneAudioCacheToLimit,
    putCacheEntry,
    touchAudioCacheEntry,
} from '../../../src/services/repositories/cacheRepository';

// test/unit/services/cacheRepositoryQuota.test.ts
// Verifies Dexie media_cache audio_* metadata recording, LRU pruning, legacy compatibility, and cover/playlist isolation.

const makeBlob = (bytes: number, type = 'audio/mpeg'): Blob => new Blob([new Uint8Array(bytes)], { type });

describe('cacheRepository audio_* LRU quota pruning', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        await appDatabase.delete();
    });

    it('records size and lastAccessedAt when storing audio_* entries, without adding them to cover_*', async () => {
        await putCacheEntry('audio_track_1', makeBlob(1024));
        await putCacheEntry('cover_track_1', makeBlob(512, 'image/png'));

        const audioEntry = await appDatabase.media_cache.get('audio_track_1');
        expect(audioEntry?.size).toBe(1024);
        expect(typeof audioEntry?.lastAccessedAt).toBe('number');

        const coverEntry = await appDatabase.media_cache.get('cover_track_1');
        expect(coverEntry?.size).toBeUndefined();
        expect(coverEntry?.lastAccessedAt).toBeUndefined();
    });

    it('skips pruning when limitBytes is 0 (unbounded)', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_1', data: makeBlob(1000), timestamp: 100, size: 1000, lastAccessedAt: 100 },
            { key: 'audio_2', data: makeBlob(1000), timestamp: 200, size: 1000, lastAccessedAt: 200 },
        ]);

        const result = await pruneAudioCacheToLimit(0);
        expect(result.evictedKeys).toEqual([]);
        expect(await appDatabase.media_cache.count()).toBe(2);
    });

    it('evicts least recently accessed audio_* entries first and preserves cover_* and user playlists', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_oldest', data: makeBlob(600), timestamp: 100, size: 600, lastAccessedAt: 100 },
            { key: 'audio_middle', data: makeBlob(600), timestamp: 200, size: 600, lastAccessedAt: 200 },
            { key: 'audio_newest', data: makeBlob(600), timestamp: 300, size: 600, lastAccessedAt: 300 },
            { key: 'cover_important', data: makeBlob(5000, 'image/jpeg'), timestamp: 50 },
        ]);
        await appDatabase.api_cache.put({
            key: 'folia_playlist:user-1',
            data: { id: 'user-1', songs: ['a'] },
            timestamp: 10,
        });

        const result = await pruneAudioCacheToLimit(1200);
        expect(result.evictedKeys).toEqual(['audio_oldest']);
        expect(result.evictedBytes).toBe(600);
        expect(result.remainingBytes).toBe(1200);

        expect(await appDatabase.media_cache.get('audio_oldest')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_middle')).toBeDefined();
        expect(await appDatabase.media_cache.get('audio_newest')).toBeDefined();
        expect(await appDatabase.media_cache.get('cover_important')).toBeDefined();
        expect(await appDatabase.api_cache.get('folia_playlist:user-1')).toBeDefined();
    });

    it('respects touchAudioCacheEntry updates so recently accessed old entries stay retained', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_a', data: makeBlob(500), timestamp: 100, size: 500, lastAccessedAt: 100 },
            { key: 'audio_b', data: makeBlob(500), timestamp: 200, size: 500, lastAccessedAt: 200 },
            { key: 'audio_c', data: makeBlob(500), timestamp: 300, size: 500, lastAccessedAt: 300 },
        ]);

        await touchAudioCacheEntry('audio_a', 500);
        const result = await pruneAudioCacheToLimit(1000);

        expect(result.evictedKeys).toEqual(['audio_b']);
        expect(await appDatabase.media_cache.get('audio_a')).toBeDefined();
        expect(await appDatabase.media_cache.get('audio_b')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_c')).toBeDefined();
    });

    it('computes Blob.size and falls back to timestamp for legacy audio_* entries missing metadata', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_legacy_old', data: makeBlob(700), timestamp: 10 },
            { key: 'audio_legacy_new', data: makeBlob(700), timestamp: 20 },
        ]);

        const result = await pruneAudioCacheToLimit(800);
        expect(result.evictedKeys).toEqual(['audio_legacy_old']);
        expect(result.evictedBytes).toBe(700);
        expect(result.remainingBytes).toBe(700);
        expect(await appDatabase.media_cache.get('audio_legacy_new')).toBeDefined();
    });

    it('reclaims target bytes from oldest audio_* entries in evictOldestAudioCacheBytes without touching covers', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_1', data: makeBlob(400), timestamp: 100, size: 400, lastAccessedAt: 100 },
            { key: 'audio_2', data: makeBlob(400), timestamp: 200, size: 400, lastAccessedAt: 200 },
            { key: 'audio_3', data: makeBlob(400), timestamp: 300, size: 400, lastAccessedAt: 300 },
            { key: 'cover_keep', data: makeBlob(4000, 'image/png'), timestamp: 1 },
        ]);

        const result = await evictOldestAudioCacheBytes(700, { preserveKeys: ['audio_3'] });
        expect(result.evictedKeys).toEqual(['audio_1', 'audio_2']);
        expect(result.evictedBytes).toBe(800);
        expect(await appDatabase.media_cache.get('audio_3')).toBeDefined();
        expect(await appDatabase.media_cache.get('cover_keep')).toBeDefined();
    });
});
