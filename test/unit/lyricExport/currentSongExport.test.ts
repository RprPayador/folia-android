import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, LyricData, SongResult } from '@/types';

// test/unit/lyricExport/currentSongExport.test.ts
// Single-song export reads the song's raw lyric source, not the lyrics the display setter produced.

const loadStateMock = vi.hoisted(() => vi.fn());
const songCacheMock = vi.hoisted(() => vi.fn());
const segmentationMock = vi.hoisted(() => vi.fn());
const getLocalSongResultMock = vi.hoisted(() => vi.fn());
const getLocalSongsMock = vi.hoisted(() => vi.fn(async () => []));

vi.mock('@/utils/onlineLyricsState', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/onlineLyricsState')>()),
    loadOnlineLyricsState: loadStateMock,
}));
vi.mock('@/services/onlineMusic/resourceCache', () => ({ getSongCacheWithLegacyMigration: songCacheMock }));
vi.mock('@/services/lyricSegmentation', () => ({ loadSegmentationBySongKey: segmentationMock }));
vi.mock('@/services/db', () => ({
    getLocalSongResult: getLocalSongResultMock,
    getLocalSongs: getLocalSongsMock,
    saveToCache: vi.fn(),
}));

const { buildCurrentSongExportEntry } = await import('@/services/lyricExport/currentSongExport');

const lines = (...texts: string[]): LyricData => ({
    isWordByWord: false,
    lines: texts.map((fullText, index) => ({ startTime: index * 2, endTime: index * 2 + 1, fullText, words: [] })),
});

const song = { id: 42, name: 'Song', artists: [{ id: 1, name: 'Artist' }], album: { id: 0, name: '' }, durationMs: 0 } as SongResult;

beforeEach(() => {
    loadStateMock.mockReset();
    songCacheMock.mockReset();
    segmentationMock.mockReset().mockResolvedValue(null);
    getLocalSongResultMock.mockReset().mockResolvedValue({ ok: true, song: undefined });
    getLocalSongsMock.mockReset().mockResolvedValue([]);
});

describe('buildCurrentSongExportEntry', () => {
    it('exports the cached lyrics, not the filtered and staff-trimmed ones on screen', async () => {
        loadStateMock.mockResolvedValue(null);
        songCacheMock.mockResolvedValue(lines('作词：someone', 'first line'));

        const entry = await buildCurrentSongExportEntry({
            song,
            onScreenLyrics: lines('first line'),
            activeLocalLyricsSource: null,
            localLyricsPriority: 'local',
        });

        expect(entry?.lyrics.lines.map(line => line.fullText)).toEqual(['作词：someone', 'first line']);
        expect(entry?.song).toMatchObject({ title: 'Song', artist: 'Artist', key: 'online:netease:42' });
    });

    it('prefers an imported file, like playback does', async () => {
        loadStateMock.mockResolvedValue({ lyricsSource: 'imported', importedLyrics: lines('imported'), hasOnlineOverride: false });
        songCacheMock.mockResolvedValue(lines('provider'));

        const entry = await buildCurrentSongExportEntry({ song, onScreenLyrics: null, activeLocalLyricsSource: null, localLyricsPriority: 'local' });

        expect(entry?.source).toBe('imported');
        expect(entry?.lyrics.lines[0].fullText).toBe('imported');
    });

    it('skips an instrumental placeholder, as the batch export does', async () => {
        loadStateMock.mockResolvedValue(null);
        songCacheMock.mockResolvedValue(lines('纯音乐，请欣赏'));

        const entry = await buildCurrentSongExportEntry({ song, onScreenLyrics: lines('纯音乐，请欣赏'), activeLocalLyricsSource: null, localLyricsPriority: 'local' });

        expect(entry).toBeNull();
    });

    it('falls back to the lyrics on screen when nothing is cached yet', async () => {
        loadStateMock.mockResolvedValue(null);
        songCacheMock.mockResolvedValue(null);

        const entry = await buildCurrentSongExportEntry({ song, onScreenLyrics: lines('on screen'), activeLocalLyricsSource: null, localLyricsPriority: 'local' });

        expect(entry?.lyrics.lines[0].fullText).toBe('on screen');
    });

    it('reads a local song by primary key via getLocalSongResult without calling getLocalSongs', async () => {
        const localSong = {
            id: 'local-export-1',
            name: 'Local Track',
            artists: [{ id: 0, name: 'Local Artist' }],
            album: { id: 0, name: 'Local Album' },
            durationMs: 180000,
            isLocal: true,
            sourceRef: { kind: 'local', mediaId: 'local-export-1' },
            localRef: { songId: 'local-export-1' },
        } as unknown as SongResult;
        const storedLocalSong = {
            id: 'local-export-1',
            title: 'Local Track',
            artist: 'Local Artist',
            album: 'Local Album',
            duration: 180000,
            fileName: 'local-track.flac',
            filePath: 'Library/local-track.flac',
            lyricsSource: 'online',
            matchedLyrics: lines('first local lyric line'),
        } as unknown as LocalSong;

        getLocalSongResultMock.mockResolvedValueOnce({ ok: true, song: storedLocalSong });

        const entry = await buildCurrentSongExportEntry({
            song: localSong,
            onScreenLyrics: lines('screen fallback'),
            activeLocalLyricsSource: 'online',
            localLyricsPriority: 'online',
        });

        expect(getLocalSongResultMock).toHaveBeenCalledTimes(1);
        expect(getLocalSongResultMock).toHaveBeenCalledWith('local-export-1');
        expect(getLocalSongsMock).not.toHaveBeenCalled();
        expect(entry?.source).toBe('online');
        expect(entry?.lyrics.lines[0].fullText).toBe('first local lyric line');
        expect(entry?.localPath).toBe('Library/local-track');
    });

    it('propagates read errors from getLocalSongResult when exporting a local song', async () => {
        const localSong = {
            id: 'local-export-err',
            name: 'Broken Local Track',
            artists: [{ id: 0, name: 'Local Artist' }],
            album: { id: 0, name: 'Local Album' },
            durationMs: 180000,
            isLocal: true,
            sourceRef: { kind: 'local', mediaId: 'local-export-err' },
            localRef: { songId: 'local-export-err' },
        } as unknown as SongResult;
        const dbError = new Error('local_music get failed');
        getLocalSongResultMock.mockResolvedValueOnce({ ok: false, error: dbError });

        await expect(buildCurrentSongExportEntry({
            song: localSong,
            onScreenLyrics: lines('screen fallback'),
            activeLocalLyricsSource: 'local',
            localLyricsPriority: 'local',
        })).rejects.toBe(dbError);
        expect(getLocalSongsMock).not.toHaveBeenCalled();
    });
});
