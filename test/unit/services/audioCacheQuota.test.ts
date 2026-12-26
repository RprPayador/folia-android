import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import {
    announceCacheLimit,
    AUDIO_CACHE_TOUCH_THROTTLE_MS,
    getCachedAudioBlob,
    onAudioCached,
    resetAudioCacheTouchThrottle,
    saveAudioBlob,
} from '../../../src/services/audioCache';
import * as cacheRepository from '../../../src/services/repositories/cacheRepository';
import { useAudioSettingsStore } from '../../../src/stores/useAudioSettingsStore';

// test/unit/services/audioCacheQuota.test.ts
// Verifies Android/WebView Dexie audio cache quota enforcement, LRU access touch, QuotaExceededError recovery, and limit-change pruning.

const BYTES_PER_GB = 1024 * 1024 * 1024;
const makeBlob = (bytes: number, type = 'audio/mpeg'): Blob => new Blob([new Uint8Array(bytes)], { type });

const createLocalStorageMock = (): Storage => {
    const store = new Map<string, string>();
    return {
        get length() {
            return store.size;
        },
        clear: () => store.clear(),
        getItem: (key: string) => store.get(key) ?? null,
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        removeItem: (key: string) => {
            store.delete(key);
        },
        setItem: (key: string, value: string) => {
            store.set(key, value);
        },
    };
};

describe('audioCache Dexie quota & LRU eviction', () => {
    beforeEach(async () => {
        const storage = createLocalStorageMock();
        vi.stubGlobal('localStorage', storage);
        vi.stubGlobal('window', { localStorage: storage });
        resetAudioCacheTouchThrottle();
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 5 });
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        resetAudioCacheTouchThrottle();
        await appDatabase.delete();
    });

    it('does not evict any audio entries when mediaCacheLimitGb is 0 (unbounded)', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 0 });

        await saveAudioBlob('audio_u1', makeBlob(2048));
        await saveAudioBlob('audio_u2', makeBlob(2048));
        await saveAudioBlob('audio_u3', makeBlob(2048));

        const keys = await appDatabase.media_cache.toCollection().primaryKeys();
        expect(keys.sort()).toEqual(['audio_u1', 'audio_u2', 'audio_u3']);
    });

    it('skips caching a single Blob larger than the configured limit and warns without notifying listeners', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 1000 / BYTES_PER_GB });
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const listener = vi.fn();
        const unsubscribe = onAudioCached(listener);

        await saveAudioBlob('audio_too_large', makeBlob(1500));
        unsubscribe();

        expect(await appDatabase.media_cache.get('audio_too_large')).toBeUndefined();
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[AudioCache] Skipping cache write'));
        expect(listener).not.toHaveBeenCalled();
    });

    it('enforces the byte limit in LRU order and keeps recently read entries over older unread ones', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 1000 / BYTES_PER_GB });
        let now = 100_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);

        await saveAudioBlob('audio_1', makeBlob(400));
        now += 1_000;
        await saveAudioBlob('audio_2', makeBlob(400));

        // Reading audio_1 refreshes its lastAccessedAt, making audio_2 the LRU entry.
        now += 1_000;
        const readBlob = await getCachedAudioBlob('audio_1');
        expect(readBlob?.size).toBe(400);

        now += 1_000;
        await saveAudioBlob('audio_3', makeBlob(400));

        expect(await appDatabase.media_cache.get('audio_1')).toBeDefined();
        expect(await appDatabase.media_cache.get('audio_2')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_3')).toBeDefined();

        const remainingAudioRows = await appDatabase.media_cache.where('key').startsWith('audio_').toArray();
        const totalBytes = remainingAudioRows.reduce((sum, row) => sum + (row.size ?? 0), 0);
        expect(totalBytes).toBeLessThanOrEqual(1000);
    });

    it('throttles repeated lastAccessedAt writes on rapid consecutive getCachedAudioBlob hits', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 0 });
        let now = 200_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const touchSpy = vi.spyOn(cacheRepository, 'touchAudioCacheEntry');

        await saveAudioBlob('audio_hot', makeBlob(256));

        now += 1_000;
        await getCachedAudioBlob('audio_hot');
        now += 5_000;
        await getCachedAudioBlob('audio_hot');
        expect(touchSpy).toHaveBeenCalledTimes(1);

        now += AUDIO_CACHE_TOUCH_THROTTLE_MS;
        await getCachedAudioBlob('audio_hot');
        expect(touchSpy).toHaveBeenCalledTimes(2);
    });

    it('evicts oldest audio entries and retries once when IndexedDB throws QuotaExceededError', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 0 });
        let now = 300_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        await saveAudioBlob('audio_old', makeBlob(600));
        now += 1_000;
        await saveAudioBlob('audio_mid', makeBlob(600));
        await appDatabase.media_cache.put({ key: 'cover_safe', data: makeBlob(2000, 'image/png'), timestamp: 1 });

        const originalPut = appDatabase.media_cache.put.bind(appDatabase.media_cache);
        let failedOnce = false;
        vi.spyOn(appDatabase.media_cache, 'put').mockImplementation((...args) => {
            if (!failedOnce) {
                failedOnce = true;
                const quotaError = new Error('Storage quota exceeded');
                quotaError.name = 'QuotaExceededError';
                return Dexie.Promise.reject(quotaError);
            }
            return originalPut(...args);
        });

        now += 1_000;
        await saveAudioBlob('audio_new', makeBlob(400));

        expect(await appDatabase.media_cache.get('audio_old')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_new')).toBeDefined();
        expect(await appDatabase.media_cache.get('cover_safe')).toBeDefined();
    });

    it('degrades gracefully without throwing when QuotaExceededError cannot be recovered', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 0 });
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const listener = vi.fn();
        const unsubscribe = onAudioCached(listener);

        vi.spyOn(appDatabase.media_cache, 'put').mockImplementation(() => {
            const quotaError = new Error('Storage quota exceeded');
            quotaError.name = 'QuotaExceededError';
            return Dexie.Promise.reject(quotaError);
        });

        await expect(saveAudioBlob('audio_fail', makeBlob(400))).resolves.toBeUndefined();
        unsubscribe();

        expect(warnSpy).toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
    });

    it('immediately prunes Dexie audio cache when lowering mediaCacheLimitGb while preserving cover_* entries', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 5 });
        let now = 400_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);

        await saveAudioBlob('audio_a', makeBlob(500));
        now += 1_000;
        await saveAudioBlob('audio_b', makeBlob(500));
        now += 1_000;
        await saveAudioBlob('audio_c', makeBlob(500));
        await appDatabase.media_cache.put({ key: 'cover_preserved', data: makeBlob(3000, 'image/jpeg'), timestamp: 1 });

        const loweredLimitGb = 1000 / BYTES_PER_GB;
        useAudioSettingsStore.getState().handleSetMediaCacheLimitGb(loweredLimitGb);
        await announceCacheLimit();

        expect(await appDatabase.media_cache.get('audio_a')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_b')).toBeDefined();
        expect(await appDatabase.media_cache.get('audio_c')).toBeDefined();
        expect(await appDatabase.media_cache.get('cover_preserved')).toBeDefined();
    });

    it('continues delegating to window.electron on desktop without touching Dexie pruning', async () => {
        const setMediaCacheLimit = vi.fn(async () => true);
        const saveAudioCache = vi.fn(async () => true);
        vi.stubGlobal('window', {
            localStorage: createLocalStorageMock(),
            electron: {
                getAudioCache: vi.fn(),
                hasAudioCache: vi.fn(),
                saveAudioCache,
                setMediaCacheLimit,
            },
        });
        const pruneSpy = vi.spyOn(cacheRepository, 'pruneAudioCacheToLimit');
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 2 });

        await saveAudioBlob('audio_desktop', makeBlob(256));
        await announceCacheLimit();

        expect(saveAudioCache).toHaveBeenCalledWith(
            'audio_desktop',
            expect.any(ArrayBuffer),
            'audio/mpeg',
            2 * BYTES_PER_GB,
        );
        expect(setMediaCacheLimit).toHaveBeenCalledWith(2 * BYTES_PER_GB);
        expect(pruneSpy).not.toHaveBeenCalled();
    });

    it.each<{ label: string; createError: () => unknown }>([
        {
            label: 'single-layer Dexie inner QuotaExceededError',
            createError: () => {
                const inner = new Error('Quota reached');
                inner.name = 'QuotaExceededError';
                return Object.assign(new Error('Dexie wrapped write failure'), { name: 'AbortError', inner });
            },
        },
        {
            label: 'multi-layer Dexie inner QuotaExceededError',
            createError: () => {
                const leaf = new Error('Deep quota exceeded');
                leaf.name = 'QuotaExceededError';
                const mid = Object.assign(new Error('Transaction aborted'), { name: 'TransactionInactiveError', inner: leaf });
                return Object.assign(new Error('Outer Dexie error'), { name: 'DatabaseClosedError', inner: mid });
            },
        },
        {
            label: 'Firefox NS_ERROR_DOM_QUOTA_REACHED',
            createError: () => Object.assign(new Error('Firefox quota exceeded'), { name: 'NS_ERROR_DOM_QUOTA_REACHED' }),
        },
        {
            label: 'legacy DOMException code 22',
            createError: () => Object.assign(new Error('DOMException 22'), { name: 'DOMException', code: 22 }),
        },
    ])('recovers by evicting oldest audio entry and retrying when put fails with $label', async ({ createError }) => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 0 });
        let now = 500_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const listener = vi.fn();
        const unsubscribe = onAudioCached(listener);

        await saveAudioBlob('audio_oldest', makeBlob(600));
        now += 1_000;
        await saveAudioBlob('audio_newer', makeBlob(600));
        listener.mockClear();

        const originalPut = appDatabase.media_cache.put.bind(appDatabase.media_cache);
        let failedOnce = false;
        vi.spyOn(appDatabase.media_cache, 'put').mockImplementation((...args) => {
            if (!failedOnce) {
                failedOnce = true;
                return Dexie.Promise.reject(createError());
            }
            return originalPut(...args);
        });

        now += 1_000;
        await saveAudioBlob('audio_recovered', makeBlob(400));
        unsubscribe();

        expect(await appDatabase.media_cache.get('audio_oldest')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_recovered')).toBeDefined();
        expect(listener).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith('audio_recovered', undefined);
    });

    it('rethrows non-quota errors directly without evicting existing entries or notifying listeners', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 0 });
        const now = 600_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const evictSpy = vi.spyOn(cacheRepository, 'evictOldestAudioCacheBytes');
        const listener = vi.fn();
        const unsubscribe = onAudioCached(listener);

        await saveAudioBlob('audio_existing', makeBlob(500));
        listener.mockClear();

        const dataError = new Error('Key path invalid');
        dataError.name = 'DataError';
        vi.spyOn(appDatabase.media_cache, 'put').mockImplementation(() => Dexie.Promise.reject(dataError));

        await expect(saveAudioBlob('audio_broken', makeBlob(300))).rejects.toBe(dataError);
        unsubscribe();

        expect(evictSpy).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
        expect(await appDatabase.media_cache.get('audio_existing')).toBeDefined();
    });

    it('degrades gracefully without notifying listeners when retry write after eviction still fails', async () => {
        useAudioSettingsStore.setState({ mediaCacheLimitGb: 0 });
        const now = 700_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const listener = vi.fn();
        const unsubscribe = onAudioCached(listener);

        await saveAudioBlob('audio_evictable', makeBlob(800));
        listener.mockClear();

        let attempts = 0;
        vi.spyOn(appDatabase.media_cache, 'put').mockImplementation(() => {
            attempts += 1;
            const err = new Error(`Quota still full on attempt ${attempts}`);
            err.name = 'QuotaExceededError';
            return Dexie.Promise.reject(err);
        });

        await expect(saveAudioBlob('audio_retry_fail', makeBlob(300))).resolves.toBeUndefined();
        unsubscribe();

        expect(attempts).toBe(2);
        expect(await appDatabase.media_cache.get('audio_evictable')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_retry_fail')).toBeUndefined();
        expect(listener).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('[AudioCache] Retry after quota eviction failed'),
            expect.any(Error),
        );
    });

    it('self-heals by removing non-Blob dirty records and returning null from getCachedAudioBlob', async () => {
        await appDatabase.media_cache.put({
            key: 'audio_dirty_string',
            data: 'corrupted-not-a-blob',
            timestamp: 100,
            size: 20,
            lastAccessedAt: 100,
        });
        await appDatabase.media_cache.put({
            key: 'audio_dirty_object',
            data: { invalid: true },
            timestamp: 200,
            size: 16,
            lastAccessedAt: 200,
        });

        expect(await getCachedAudioBlob('audio_dirty_string')).toBeNull();
        expect(await appDatabase.media_cache.get('audio_dirty_string')).toBeUndefined();

        expect(await getCachedAudioBlob('audio_dirty_object')).toBeNull();
        expect(await appDatabase.media_cache.get('audio_dirty_object')).toBeUndefined();
    });
});
