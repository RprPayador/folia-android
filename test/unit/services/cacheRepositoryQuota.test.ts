import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const createDeferred = <T>() => {
    let resolve: (value: T) => void = () => undefined;
    let reject: (reason?: unknown) => void = () => undefined;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

describe('cacheRepository audio_* LRU quota pruning', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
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

    it('falls back safely to Blob.size or 0 bytes without NaN when audio_* metadata is corrupted', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_nan_blob', data: makeBlob(500), timestamp: 100, size: Number.NaN, lastAccessedAt: Number.NaN },
            { key: 'audio_neg_nonblob', data: 'not-a-blob', timestamp: 200, size: -250, lastAccessedAt: 200 },
            { key: 'audio_missing_nonblob', data: { broken: true }, timestamp: Number.NaN },
            { key: 'audio_valid', data: makeBlob(600), timestamp: 400, size: 600, lastAccessedAt: 400 },
        ]);

        const result = await pruneAudioCacheToLimit(600);
        expect(Number.isNaN(result.evictedBytes)).toBe(false);
        expect(Number.isNaN(result.remainingBytes)).toBe(false);
        // Total valid bytes = 500 (from audio_nan_blob) + 0 + 0 + 600 = 1100; evicting audio_missing_nonblob (0, ts->0)
        // and audio_nan_blob (500, ts=100) brings remainingBytes to 600.
        expect(result.evictedKeys).toEqual(['audio_missing_nonblob', 'audio_nan_blob']);
        expect(result.evictedBytes).toBe(500);
        expect(result.remainingBytes).toBe(600);
        expect(await appDatabase.media_cache.get('audio_valid')).toBeDefined();
        expect(await appDatabase.media_cache.get('audio_neg_nonblob')).toBeDefined();
    });

    it('coalesces concurrent pruneAudioCacheToLimit calls with identical limitBytes and no preserveKeys, then clears in-flight state', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_1', data: makeBlob(500), timestamp: 100, size: 500, lastAccessedAt: 100 },
            { key: 'audio_2', data: makeBlob(500), timestamp: 200, size: 500, lastAccessedAt: 200 },
            { key: 'audio_3', data: makeBlob(500), timestamp: 300, size: 500, lastAccessedAt: 300 },
        ]);

        const originalBulkDelete = appDatabase.media_cache.bulkDelete.bind(appDatabase.media_cache);
        const firstDeleteStarted = createDeferred<void>();
        const releaseFirstDelete = createDeferred<void>();
        let deleteCallCount = 0;

        vi.spyOn(appDatabase.media_cache, 'bulkDelete').mockImplementation((keys) => {
            deleteCallCount += 1;
            const callNo = deleteCallCount;
            return new Dexie.Promise<void>((resolve, reject) => {
                void (async () => {
                    try {
                        if (callNo === 1) {
                            firstDeleteStarted.resolve(undefined);
                            await releaseFirstDelete.promise;
                        }
                        await originalBulkDelete(keys);
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                })();
            });
        });

        const firstPromise = pruneAudioCacheToLimit(1000);
        const secondPromise = pruneAudioCacheToLimit(1000);

        await firstDeleteStarted.promise;
        releaseFirstDelete.resolve(undefined);

        const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
        expect(firstResult).toEqual(secondResult);
        expect(firstResult.evictedKeys).toEqual(['audio_1']);
        expect(deleteCallCount).toBe(1);

        // After completion, inFlightLimitPrune is cleared so a subsequent call runs a fresh prune.
        await appDatabase.media_cache.put({ key: 'audio_4', data: makeBlob(500), timestamp: 400, size: 500, lastAccessedAt: 400 });
        const thirdResult = await pruneAudioCacheToLimit(1000);
        expect(thirdResult.evictedKeys).toEqual(['audio_2']);
        expect(deleteCallCount).toBe(2);
    });

    it('serializes interleaved prune/evict tasks via enqueueAudioPrune and isolates errors from subsequent tasks', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_1', data: makeBlob(400), timestamp: 100, size: 400, lastAccessedAt: 100 },
            { key: 'audio_2', data: makeBlob(400), timestamp: 200, size: 400, lastAccessedAt: 200 },
            { key: 'audio_3', data: makeBlob(400), timestamp: 300, size: 400, lastAccessedAt: 300 },
            { key: 'audio_4', data: makeBlob(400), timestamp: 400, size: 400, lastAccessedAt: 400 },
        ]);

        const originalBulkDelete = appDatabase.media_cache.bulkDelete.bind(appDatabase.media_cache);
        const events: string[] = [];
        const firstGate = createDeferred<void>();
        const firstEntered = createDeferred<void>();
        let callIndex = 0;

        vi.spyOn(appDatabase.media_cache, 'bulkDelete').mockImplementation((keys) => {
            callIndex += 1;
            const currentCall = callIndex;
            const keyList = Array.from(keys).map(String);
            events.push(`start:${currentCall}:${keyList.join(',')}`);
            return new Dexie.Promise<void>((resolve, reject) => {
                void (async () => {
                    try {
                        if (currentCall === 1) {
                            firstEntered.resolve(undefined);
                            await firstGate.promise;
                        }
                        if (currentCall === 2) {
                            events.push('fail:2');
                            reject(new Error('Simulated IndexedDB delete failure'));
                            return;
                        }
                        await originalBulkDelete(keys);
                        events.push(`end:${currentCall}`);
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                })();
            });
        });

        // Task 1: prune to 1200 (evicts audio_1)
        const task1 = pruneAudioCacheToLimit(1200);
        // Task 2: queued prune with preserveKeys (will fail during bulkDelete)
        const task2 = pruneAudioCacheToLimit(800, { preserveKeys: ['audio_4'] });
        const task2Result = task2.then(
            () => null,
            (error: unknown) => error,
        );
        // Task 3: evictOldestAudioCacheBytes(400) (must still run after task2 fails)
        const task3 = evictOldestAudioCacheBytes(400);

        await firstEntered.promise;
        // Task 2 must not have started bulkDelete before task 1 finishes.
        expect(events).toEqual(['start:1:audio_1']);

        firstGate.resolve(undefined);

        const res1 = await task1;
        const err2 = await task2Result;
        expect(err2).toBeInstanceOf(Error);
        expect((err2 as Error).message).toBe('Simulated IndexedDB delete failure');
        const res3 = await task3;

        expect(res1.evictedKeys).toEqual(['audio_1']);
        expect(res3.evictedKeys).toEqual(['audio_2']);
        expect(events).toEqual([
            'start:1:audio_1',
            'end:1',
            'start:2:audio_2',
            'fail:2',
            'start:3:audio_2',
            'end:3',
        ]);
        expect(await appDatabase.media_cache.get('audio_1')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_2')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_3')).toBeDefined();
        expect(await appDatabase.media_cache.get('audio_4')).toBeDefined();
    });

    it('falls back to evicting preserveKeys in LRU order in pruneAudioCacheToLimit, while evictOldestAudioCacheBytes strictly skips preserveKeys', async () => {
        await appDatabase.media_cache.bulkPut([
            { key: 'audio_keep_old', data: makeBlob(500), timestamp: 100, size: 500, lastAccessedAt: 100 },
            { key: 'audio_keep_new', data: makeBlob(500), timestamp: 200, size: 500, lastAccessedAt: 200 },
            { key: 'audio_normal', data: makeBlob(500), timestamp: 300, size: 500, lastAccessedAt: 300 },
        ]);

        // evictOldestAudioCacheBytes strictly skips preserveKeys even when targetFreeBytes (1200) is not met.
        const evictResult = await evictOldestAudioCacheBytes(1200, {
            preserveKeys: ['audio_keep_old', 'audio_keep_new'],
        });
        expect(evictResult.evictedKeys).toEqual(['audio_normal']);
        expect(evictResult.evictedBytes).toBe(500);
        expect(await appDatabase.media_cache.get('audio_keep_old')).toBeDefined();
        expect(await appDatabase.media_cache.get('audio_keep_new')).toBeDefined();

        // pruneAudioCacheToLimit evicts non-preserved first, then falls back to preserveKeys in LRU order when still over limit.
        const pruneResult = await pruneAudioCacheToLimit(500, {
            preserveKeys: ['audio_keep_old', 'audio_keep_new'],
        });
        expect(pruneResult.evictedKeys).toEqual(['audio_keep_old']);
        expect(pruneResult.evictedBytes).toBe(500);
        expect(pruneResult.remainingBytes).toBe(500);
        expect(await appDatabase.media_cache.get('audio_keep_old')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_keep_new')).toBeDefined();
    });
});
