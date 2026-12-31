import { beforeEach, describe, expect, it, vi } from 'vitest';
import { persistPlaybackCache } from '@/components/app/playback/persistPlaybackCache';
import { saveToCache } from '@/services/db';
import type { SongResult } from '@/types';

// test/unit/cache/persistPlaybackCache.test.ts

vi.mock('@/services/db', () => ({
    saveToCache: vi.fn(),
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
        vi.mocked(saveToCache).mockReset();
        vi.mocked(saveToCache).mockResolvedValue(undefined);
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

        await persistPlaybackCache(local, [netease, local, navidrome]);

        expect(saveToCache).toHaveBeenCalledWith('last_queue', [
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

        await persistPlaybackCache(external, [external]);

        expect(saveToCache).not.toHaveBeenCalled();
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

        await persistPlaybackCache(netease, [netease, external, local]);

        expect(saveToCache).toHaveBeenCalledWith('last_song', expect.objectContaining(netease));
        expect(saveToCache).toHaveBeenCalledWith('last_queue', [
            expect.objectContaining(netease),
            expect.objectContaining({
                isLocal: true,
                localRef: { songId: 'local-1' },
            }),
        ]);
    });

    it('persists a shuffled queue order alongside the current song', async () => {
        const current = song(1, 'Current');
        const second = song(2, 'Second');
        const third = song(3, 'Third');

        await persistPlaybackCache(current, [current, third, second]);

        expect(saveToCache).toHaveBeenCalledWith('last_song', expect.objectContaining({ id: 1, name: 'Current' }));
        expect(saveToCache).toHaveBeenCalledWith('last_queue', [
            expect.objectContaining({ id: 1, name: 'Current' }),
            expect.objectContaining({ id: 3, name: 'Third' }),
            expect.objectContaining({ id: 2, name: 'Second' }),
        ]);
    });

    it('returns safely without writing cache when currentSong is null', async () => {
        await expect(persistPlaybackCache(null, [song(1, 'A'), song(2, 'B')])).resolves.toBeUndefined();
        expect(saveToCache).not.toHaveBeenCalled();
    });
});
