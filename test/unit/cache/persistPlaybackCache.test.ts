import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetPlaybackCache, persistPlaybackCache } from '@/components/app/playback/persistPlaybackCache';
import { removeFromCacheResult, saveToCacheResult } from '@/services/db';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { SongResult } from '@/types';

// test/unit/cache/persistPlaybackCache.test.ts

vi.mock('@/services/db', () => ({
    saveToCacheResult: vi.fn(),
    removeFromCacheResult: vi.fn(),
}));

const song = (id: number, name: string, patch: Partial<SongResult> = {}): SongResult => ({
    id,
    name,
    artists: [],
    album: { id: 1, name: 'Album' },
    durationMs: 1000,
    ...patch,
});

describe('persistPlaybackCache', () => {
    beforeEach(() => {
        usePlaybackStore.setState({
            sessionCacheOverwriteFrozen: false,
            sessionStateHydrated: false,
        });
        vi.mocked(saveToCacheResult).mockReset();
        vi.mocked(saveToCacheResult).mockResolvedValue({ ok: true });
        vi.mocked(removeFromCacheResult).mockReset();
        vi.mocked(removeFromCacheResult).mockResolvedValue({ ok: true });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('persists a mixed-source queue without discarding local or Navidrome entries', async () => {
        const netease = song(1, 'NetEase');
        const local = song(-1, 'Local', {
            isLocal: true,
            localRef: { songId: 'local-1' },
        } as Partial<SongResult>);
        const navidrome = song(-1, 'Navidrome', {
            isNavidrome: true,
            navidromeData: {
                id: 'navi-1',
                streamUrl: 'https://example.com/navi-1',
                albumId: 'album-1',
                artistId: 'artist-1',
                path: 'navi-1.flac',
                suffix: 'flac',
            },
        } as Partial<SongResult>);

        const result = await persistPlaybackCache(local, [netease, local, navidrome]);

        expect(result).toEqual({ ok: true });
        expect(saveToCacheResult).toHaveBeenCalledWith('last_queue', [
            expect.objectContaining(netease),
            expect.objectContaining({
                isLocal: true,
                localRef: { songId: 'local-1' },
            }),
            expect.objectContaining(navidrome),
        ]);
    });

    it('skips persisting last_song and last_queue when the active song is an external audio file', async () => {
        const external = song(-1, 'External Recording', {
            isLocal: true,
            localRef: { songId: 'android-external-audio:folia-external-audio://staged/abc123' },
            sourceRef: { kind: 'local', mediaId: 'android-external-audio:folia-external-audio://staged/abc123' },
        } as Partial<SongResult>);

        const result = await persistPlaybackCache(external, [external]);

        expect(result).toEqual({ ok: true });
        expect(saveToCacheResult).not.toHaveBeenCalled();
    });

    it('filters external audio entries out of a mixed queue while persisting regular playback', async () => {
        const netease = song(1, 'NetEase');
        const local = song(-1, 'Library Local', {
            isLocal: true,
            localRef: { songId: 'local-1' },
        } as Partial<SongResult>);
        const external = song(-1, 'External Audio', {
            isLocal: true,
            localRef: { songId: 'android-external-audio:folia-external-audio://staged/xyz789' },
            sourceRef: { kind: 'local', mediaId: 'android-external-audio:folia-external-audio://staged/xyz789' },
        } as Partial<SongResult>);

        const result = await persistPlaybackCache(netease, [netease, external, local]);

        expect(result).toEqual({ ok: true });
        expect(saveToCacheResult).toHaveBeenCalledWith('last_song', expect.objectContaining(netease));
        expect(saveToCacheResult).toHaveBeenCalledWith('last_queue', [
            expect.objectContaining(netease),
            expect.objectContaining({
                isLocal: true,
                localRef: { songId: 'local-1' },
            }),
        ]);
    });

    it('returns ok:false with structured errors and logs diagnostics without throwing when persist fails', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const quotaError = new DOMException('Quota exceeded', 'QuotaExceededError');
        vi.mocked(saveToCacheResult)
            .mockResolvedValueOnce({ ok: true })
            .mockResolvedValueOnce({ ok: false, error: quotaError });

        const track = song(1, 'Track 1');
        const result = await persistPlaybackCache(track, [track]);

        expect(result).toEqual({
            ok: false,
            errors: [{ key: 'last_queue', error: quotaError }],
        });
        expect(errorSpy).toHaveBeenCalledWith(
            '[PlaybackCache] Failed to persist playback cache (last_queue)',
            [{ key: 'last_queue', error: quotaError }],
        );
    });

    it('returns ok:false with structured errors and logs diagnostics without throwing when forgetPlaybackCache fails', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const closedError = new Error('DatabaseClosedError');
        vi.mocked(removeFromCacheResult)
            .mockResolvedValueOnce({ ok: false, error: closedError })
            .mockResolvedValueOnce({ ok: true });

        const result = await forgetPlaybackCache();

        expect(result).toEqual({
            ok: false,
            errors: [{ key: 'last_song', error: closedError }],
        });
        expect(errorSpy).toHaveBeenCalledWith(
            '[PlaybackCache] Failed to clear playback cache (last_song)',
            [{ key: 'last_song', error: closedError }],
        );
    });

    it('skips clearing persisted session in forgetPlaybackCache while overwrite is frozen, but allows manual play persistence', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        usePlaybackStore.setState({ sessionCacheOverwriteFrozen: true });

        const forgetResult = await forgetPlaybackCache();
        expect(forgetResult).toEqual({ ok: true });
        expect(removeFromCacheResult).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
            '[PlaybackCache] Skipped clearing playback cache while session cache overwrite is frozen',
        );

        const track = song(2, 'Manual Track');
        const persistResult = await persistPlaybackCache(track, [track]);
        expect(persistResult).toEqual({ ok: true });
        expect(saveToCacheResult).toHaveBeenCalledTimes(2);
        expect(usePlaybackStore.getState().sessionCacheOverwriteFrozen).toBe(false);
        expect(usePlaybackStore.getState().sessionStateHydrated).toBe(true);
    });

    it('persists a shuffled queue order alongside the current song', async () => {
        const current = song(1, 'Current');
        const second = song(2, 'Second');
        const third = song(3, 'Third');

        const result = await persistPlaybackCache(current, [current, third, second]);

        expect(result).toEqual({ ok: true });
        expect(saveToCacheResult).toHaveBeenCalledWith('last_song', expect.objectContaining({ id: 1, name: 'Current' }));
        expect(saveToCacheResult).toHaveBeenCalledWith('last_queue', [
            expect.objectContaining({ id: 1, name: 'Current' }),
            expect.objectContaining({ id: 3, name: 'Third' }),
            expect.objectContaining({ id: 2, name: 'Second' }),
        ]);
    });

    it('returns safely without writing cache when currentSong is null', async () => {
        await expect(persistPlaybackCache(null, [song(1, 'A'), song(2, 'B')])).resolves.toEqual({ ok: true });
        expect(saveToCacheResult).not.toHaveBeenCalled();
    });
});
