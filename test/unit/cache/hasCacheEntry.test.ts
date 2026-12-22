import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { hasCacheEntry, putCacheEntry } from '../../../src/services/repositories/cacheRepository';

// test/unit/cache/hasCacheEntry.test.ts
// Verifies key-only IndexedDB existence checks across cache tables and legacy api_cache fallbacks.

describe('hasCacheEntry', () => {
    beforeEach(async () => {
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('returns true for stored keys and false for missing keys without reading full entries via get', async () => {
        const blob = new Blob([new Uint8Array(64 * 1024)], { type: 'audio/mpeg' });
        await putCacheEntry('audio_online:netease:1', blob);
        await putCacheEntry('lyric_online:netease:1', { lrc: '[00:00.00]test' });
        await putCacheEntry('last_song', { id: '1' });

        const mediaGetSpy = vi.spyOn(appDatabase.media_cache, 'get');
        const metadataGetSpy = vi.spyOn(appDatabase.metadata_cache, 'get');
        const apiGetSpy = vi.spyOn(appDatabase.api_cache, 'get');

        await expect(hasCacheEntry('audio_online:netease:1')).resolves.toBe(true);
        await expect(hasCacheEntry('audio_online:netease:missing')).resolves.toBe(false);
        await expect(hasCacheEntry('lyric_online:netease:1')).resolves.toBe(true);
        await expect(hasCacheEntry('last_song')).resolves.toBe(true);

        expect(mediaGetSpy).not.toHaveBeenCalled();
        expect(metadataGetSpy).not.toHaveBeenCalled();
        expect(apiGetSpy).not.toHaveBeenCalled();
    });

    it('checks legacy api_cache for keys moved out of api_cache without migrating or reading payloads', async () => {
        await appDatabase.api_cache.put({
            key: 'automix_profile_track_1',
            data: { bpm: 120 },
            timestamp: Date.now(),
        });

        const apiGetSpy = vi.spyOn(appDatabase.api_cache, 'get');
        const metadataGetSpy = vi.spyOn(appDatabase.metadata_cache, 'get');

        await expect(hasCacheEntry('automix_profile_track_1')).resolves.toBe(true);
        await expect(hasCacheEntry('automix_profile_missing')).resolves.toBe(false);
        expect(apiGetSpy).not.toHaveBeenCalled();
        expect(metadataGetSpy).not.toHaveBeenCalled();
        expect(await appDatabase.metadata_cache.get('automix_profile_track_1')).toBeUndefined();
    });
});
