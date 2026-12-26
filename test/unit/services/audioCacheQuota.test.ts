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
});
