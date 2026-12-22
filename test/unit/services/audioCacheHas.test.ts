import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { hasCachedAudio, saveAudioBlob } from '../../../src/services/audioCache';

// test/unit/services/audioCacheHas.test.ts
// Verifies key-only IndexedDB audio cache existence checks, Electron precedence, and error fallback.

describe('hasCachedAudio', () => {
    beforeEach(async () => {
        vi.stubGlobal('window', {});
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        await appDatabase.delete();
    });

    it('checks IndexedDB by key without calling media_cache.get to deserialize the audio Blob', async () => {
        const blob = new Blob([new Uint8Array(128 * 1024)], { type: 'audio/mpeg' });
        await saveAudioBlob('audio_online:netease:100', blob);

        const mediaGetSpy = vi.spyOn(appDatabase.media_cache, 'get');

        await expect(hasCachedAudio('audio_online:netease:100')).resolves.toBe(true);
        await expect(hasCachedAudio('audio_online:netease:999')).resolves.toBe(false);
        expect(mediaGetSpy).not.toHaveBeenCalled();
    });

    it('prefers the Electron file cache when available and falls back to IndexedDB on miss', async () => {
        await saveAudioBlob('audio_idb_only', new Blob(['abc'], { type: 'audio/mpeg' }));

        const hasAudioCache = vi.fn(async (key: string) => key === 'audio_electron_hit');
        vi.stubGlobal('window', {
            electron: {
                getAudioCache: vi.fn(),
                hasAudioCache,
                saveAudioCache: vi.fn(),
            },
        });
        const mediaGetSpy = vi.spyOn(appDatabase.media_cache, 'get');

        await expect(hasCachedAudio('audio_electron_hit')).resolves.toBe(true);
        await expect(hasCachedAudio('audio_idb_only')).resolves.toBe(true);
        await expect(hasCachedAudio('audio_nowhere')).resolves.toBe(false);

        expect(hasAudioCache).toHaveBeenCalledTimes(3);
        expect(mediaGetSpy).not.toHaveBeenCalled();
    });

    it('returns false when IndexedDB throws during key existence check', async () => {
        vi.spyOn(appDatabase.media_cache, 'where').mockImplementationOnce(() => {
            throw new Error('IndexedDB unavailable');
        });

        await expect(hasCachedAudio('audio_error_case')).resolves.toBe(false);
    });
});
