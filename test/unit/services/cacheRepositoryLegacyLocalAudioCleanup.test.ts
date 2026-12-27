import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    appDatabase,
    LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY,
} from '../../../src/services/appDatabase';
import {
    cleanupLegacyLocalAudioCache,
    clearCacheTables,
} from '../../../src/services/repositories/cacheRepository';

// test/unit/services/cacheRepositoryLegacyLocalAudioCleanup.test.ts
// Verifies one-time, idempotent, prefix-exact cleanup of legacy audio_local: and audioLevel_local: entries.

const makeBlob = (bytes: number, type = 'audio/mpeg'): Blob => new Blob([new Uint8Array(bytes)], { type });

describe('cleanupLegacyLocalAudioCache', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('removes only audio_local: and audioLevel_local: entries while preserving online audio and local covers', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => { });

        await appDatabase.media_cache.bulkPut([
            { key: 'audio_local:song-1', data: makeBlob(1024), timestamp: 100, size: 1024, lastAccessedAt: 100 },
            { key: 'audio_local:android-external-audio:42', data: makeBlob(2048), timestamp: 110, size: 2048, lastAccessedAt: 110 },
            { key: 'audio_online:netease:1', data: makeBlob(4096), timestamp: 120, size: 4096, lastAccessedAt: 120 },
            { key: 'cover_local_song-1', data: makeBlob(512, 'image/jpeg'), timestamp: 130 },
        ]);
        await appDatabase.metadata_cache.bulkPut([
            { key: 'audioLevel_local:song-1', data: 'lossless', timestamp: 100 },
            { key: 'audioLevel_online:netease:1', data: 'high', timestamp: 120 },
        ]);

        const first = await cleanupLegacyLocalAudioCache();
        expect(first.skipped).toBe(false);
        expect(first.removedAudioKeys.sort()).toEqual([
            'audio_local:android-external-audio:42',
            'audio_local:song-1',
        ]);
        expect(first.removedLevelKeys).toEqual(['audioLevel_local:song-1']);

        expect(await appDatabase.media_cache.get('audio_local:song-1')).toBeUndefined();
        expect(await appDatabase.media_cache.get('audio_local:android-external-audio:42')).toBeUndefined();
        expect(await appDatabase.metadata_cache.get('audioLevel_local:song-1')).toBeUndefined();

        expect(await appDatabase.media_cache.get('audio_online:netease:1')).toBeDefined();
        expect(await appDatabase.media_cache.get('cover_local_song-1')).toBeDefined();
        expect(await appDatabase.metadata_cache.get('audioLevel_online:netease:1')).toBeDefined();
        expect(await appDatabase.api_cache.get(LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY)).toBeDefined();

        // Repeated calls are idempotent and short-circuit on the persisted marker.
        const second = await cleanupLegacyLocalAudioCache();
        expect(second).toEqual({
            skipped: true,
            removedAudioKeys: [],
            removedLevelKeys: [],
        });

        // Clearing general caches preserves the one-time cleanup marker.
        await clearCacheTables();
        expect(await appDatabase.api_cache.get(LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY)).toBeDefined();
    });

    it('degrades silently on storage failure without writing the completion marker', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });
        vi.spyOn(appDatabase.api_cache, 'get').mockRejectedValueOnce(new Error('idb unavailable'));

        const result = await cleanupLegacyLocalAudioCache();

        expect(result).toEqual({
            skipped: false,
            removedAudioKeys: [],
            removedLevelKeys: [],
        });
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(await appDatabase.api_cache.get(LEGACY_LOCAL_AUDIO_CACHE_CLEANUP_MARKER_KEY)).toBeUndefined();
    });
});
