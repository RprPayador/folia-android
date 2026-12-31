import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';

// Unit tests for lyricCacheMetadata sidecar key generation, QQ songId preservation, and empty-title guard.

const saveToCacheMock = vi.hoisted(() => vi.fn());
const saveManyToCacheMock = vi.hoisted(() => vi.fn());

vi.mock('@/services/db', () => ({
    saveToCache: saveToCacheMock,
    saveManyToCache: saveManyToCacheMock,
}));

const {
    getLyricCacheMetadataKey,
    LYRIC_CACHE_META_SUFFIX,
    saveLyricCacheSongMetadata,
    saveLyricCacheSongMetadataBatch,
    saveLyricCacheSongMetadataBySongKey,
    songToExportMetadata,
} = await import('@/services/lyricExport/lyricCacheMetadata');

const createOnlineSong = (overrides: Partial<SongResult> = {}): SongResult => ({
    id: 123456,
    name: 'Test Track',
    artists: [{ id: 1, name: 'Artist A' }, { id: 2, name: 'Artist B' }],
    album: { id: 10, name: 'Test Album' },
    durationMs: 215000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '123456' },
    ...overrides,
});

describe('lyricCacheMetadata', () => {
    beforeEach(() => {
        saveToCacheMock.mockReset();
        saveToCacheMock.mockResolvedValue(undefined);
        saveManyToCacheMock.mockReset();
        saveManyToCacheMock.mockResolvedValue(undefined);
    });

    describe('songToExportMetadata', () => {
        it('extracts title, artist, album, and positive durationMs', () => {
            const song = createOnlineSong({ durationMs: 185000 });
            expect(songToExportMetadata(song)).toEqual({
                title: 'Test Track',
                artist: 'Artist A, Artist B',
                album: 'Test Album',
                durationMs: 185000,
            });
        });

        it('omits durationMs when duration is zero or non-positive and normalizes empty title', () => {
            const zeroDurationSong = createOnlineSong({ name: '', durationMs: 0 });
            const metadata = songToExportMetadata(zeroDurationSong);
            expect(metadata.title).toBeUndefined();
            expect('durationMs' in metadata).toBe(false);

            const negativeDurationSong = createOnlineSong({ durationMs: -50 });
            expect('durationMs' in songToExportMetadata(negativeDurationSong)).toBe(false);
        });
    });

    describe('getLyricCacheMetadataKey', () => {
        it('builds lyric_<songKey>_meta key including QQ songMid cache keys', () => {
            const neteaseSong = createOnlineSong({
                id: 9988,
                sourceRef: { kind: 'online', providerId: 'netease', mediaId: '9988' },
            });
            expect(getLyricCacheMetadataKey(neteaseSong)).toBe(`lyric_online:netease:9988${LYRIC_CACHE_META_SUFFIX}`);

            const qqSong = createOnlineSong({
                id: 556677,
                sourceRef: { kind: 'online', providerId: 'qq', mediaId: '001AbCdEfGhIjK' },
            });
            expect(getLyricCacheMetadataKey(qqSong)).toBe('lyric_online:qq:001AbCdEfGhIjK_meta');
        });
    });

    describe('saveLyricCacheSongMetadata', () => {
        it('writes metadata with numeric songId preserved alongside QQ songMid cache key', () => {
            const qqSong = createOnlineSong({
                id: 556677,
                name: 'QQ Track',
                sourceRef: { kind: 'online', providerId: 'qq', mediaId: '001AbCdEfGhIjK' },
                durationMs: 240000,
            });

            saveLyricCacheSongMetadata(qqSong);

            expect(saveToCacheMock).toHaveBeenCalledTimes(1);
            expect(saveToCacheMock).toHaveBeenCalledWith('lyric_online:qq:001AbCdEfGhIjK_meta', {
                title: 'QQ Track',
                artist: 'Artist A, Artist B',
                album: 'Test Album',
                durationMs: 240000,
                songId: 556677,
            });
        });
    });

    describe('saveLyricCacheSongMetadataBySongKey', () => {
        it('persists metadata under lyric_<songKey>_meta when title is non-empty', async () => {
            await saveLyricCacheSongMetadataBySongKey('netease:42', {
                title: 'Hello',
                artist: 'World',
                songId: 42,
            });

            expect(saveToCacheMock).toHaveBeenCalledTimes(1);
            expect(saveToCacheMock).toHaveBeenCalledWith('lyric_netease:42_meta', {
                title: 'Hello',
                artist: 'World',
                songId: 42,
            });
        });

        it('skips saveToCache when metadata.title is missing or empty', async () => {
            await saveLyricCacheSongMetadataBySongKey('netease:42', { title: '', artist: 'World' });
            await saveLyricCacheSongMetadataBySongKey('netease:43', { artist: 'World' });

            expect(saveToCacheMock).not.toHaveBeenCalled();
        });
    });

    describe('saveLyricCacheSongMetadataBatch', () => {
        it('writes 50 valid metadata entries in a single saveManyToCache call and filters empty titles', async () => {
            const batch = [
                ...Array.from({ length: 50 }, (_, index) => ({
                    songKey: `online:netease:${index + 1}`,
                    metadata: { title: `Song ${index + 1}`, artist: 'Artist', songId: index + 1 },
                })),
                { songKey: 'online:netease:empty1', metadata: { title: '', artist: 'Artist' } },
                { songKey: 'online:netease:empty2', metadata: { artist: 'Artist' } },
            ];

            await saveLyricCacheSongMetadataBatch(batch);

            expect(saveToCacheMock).not.toHaveBeenCalled();
            expect(saveManyToCacheMock).toHaveBeenCalledTimes(1);
            const written = saveManyToCacheMock.mock.calls[0][0] as Array<{ key: string; data: unknown }>;
            expect(written).toHaveLength(50);
            expect(written[0]).toEqual({
                key: 'lyric_online:netease:1_meta',
                data: { title: 'Song 1', artist: 'Artist', songId: 1 },
            });
            expect(written[49]).toEqual({
                key: 'lyric_online:netease:50_meta',
                data: { title: 'Song 50', artist: 'Artist', songId: 50 },
            });
        });

        it('does not call saveManyToCache when every entry has an empty or missing title', async () => {
            await saveLyricCacheSongMetadataBatch([
                { songKey: 'online:netease:1', metadata: { title: '', artist: 'A' } },
                { songKey: 'online:netease:2', metadata: { artist: 'B' } },
            ]);

            expect(saveManyToCacheMock).not.toHaveBeenCalled();
        });
    });
});
