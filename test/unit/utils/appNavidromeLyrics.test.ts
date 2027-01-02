import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricData } from '@/types';
import type { NavidromeConfig, NavidromeSong, StructuredLyric, StructuredLyricLine } from '@/types/navidrome';

// test/unit/utils/appNavidromeLyrics.test.ts
// Verifies Navidrome lyric priority degradation, blank legacy line filtering, gap-based hydration, and error absorption.

const mocks = vi.hoisted(() => ({
    parse: vi.fn(),
    getLyricsBySongId: vi.fn(),
    getLyrics: vi.fn(),
    getProviderSongMetadata: vi.fn(),
}));

vi.mock('@/utils/lyrics/LyricParserFactory', () => ({
    LyricParserFactory: {
        parse: (...args: unknown[]) => mocks.parse(...args),
    },
}));

vi.mock('@/services/navidromeService', () => ({
    navidromeApi: {
        getLyricsBySongId: (...args: unknown[]) => mocks.getLyricsBySongId(...args),
        getLyrics: (...args: unknown[]) => mocks.getLyrics(...args),
    },
}));

vi.mock('@/services/onlineMusic/songMetadata', () => ({
    getProviderSongMetadata: (...args: unknown[]) => mocks.getProviderSongMetadata(...args),
}));

const {
    selectPreferredStructuredLyric,
    resolvePreferredNavidromeLyrics,
    hydrateNavidromeLyricPayload,
} = await import('@/utils/appNavidromeLyrics');

const makeRenderableLyrics = (text: string): LyricData => ({
    lines: [
        {
            startTime: 1,
            endTime: 3,
            fullText: text,
            words: [{ text, startTime: 1, endTime: 3 }],
        },
    ],
});

const makeEmptyLyrics = (): LyricData => ({
    lines: [],
});

const makeConfig = (): NavidromeConfig => ({
    serverUrl: 'https://navidrome.example.com',
    username: 'tester',
    passwordHash: 'deadbeef',
});

const makeNavidromeSong = (overrides: Partial<NavidromeSong> = {}): NavidromeSong => ({
    id: 'navi-1',
    name: 'Test Track',
    artists: [{ id: 'art-1', name: 'Song Artist' }],
    album: { id: 'alb-1', name: 'Test Album', coverUrl: '' },
    durationMs: 210_000,
    isNavidrome: true,
    navidromeData: {
        id: 'nd-song-1',
        streamUrl: 'https://navidrome.example.com/stream/nd-song-1',
        albumId: 'nd-alb-1',
        artistId: 'nd-art-1',
        path: '/music/test.flac',
        suffix: 'flac',
    },
    ...overrides,
});

const makeEnhancedCueStructuredLyric = (): StructuredLyric => ({
    kind: 'main',
    synced: true,
    line: [{ start: 1000, value: 'Hello world' }],
    cueLine: [
        {
            index: 0,
            start: 1000,
            end: 2500,
            value: 'Hello world',
            cue: [
                { start: 1000, end: 1600, value: 'Hello ' },
                { start: 1600, end: 2500, value: 'world' },
            ],
        },
    ],
});

const makeLineSyncedStructuredLyric = (): StructuredLyric => ({
    kind: 'main',
    synced: true,
    line: [{ start: 1000, value: 'Plain synced line' }],
});

describe('appNavidromeLyrics', () => {
    beforeEach(() => {
        mocks.parse.mockReset();
        mocks.getLyricsBySongId.mockReset();
        mocks.getLyrics.mockReset();
        mocks.getProviderSongMetadata.mockReset();
        mocks.getProviderSongMetadata.mockReturnValue({
            artists: [{ id: 'meta-art-1', name: 'Provider Artist' }],
        });
        vi.restoreAllMocks();
    });

    describe('selectPreferredStructuredLyric', () => {
        it('prefers enhanced main structured lyrics and returns null for empty input', () => {
            const plain = makeLineSyncedStructuredLyric();
            const enhanced = makeEnhancedCueStructuredLyric();

            expect(selectPreferredStructuredLyric([plain, enhanced])).toBe(enhanced);
            expect(selectPreferredStructuredLyric(null)).toBeNull();
            expect(selectPreferredStructuredLyric(undefined)).toBeNull();
        });
    });

    describe('resolvePreferredNavidromeLyrics', () => {
        it('returns enhanced structured lyrics directly without parsing plain lyrics', async () => {
            const enhanced = makeEnhancedCueStructuredLyric();
            const parsedEnhanced = makeRenderableLyrics('Enhanced word line');
            mocks.parse.mockResolvedValueOnce(parsedEnhanced);

            const result = await resolvePreferredNavidromeLyrics({
                cachedStructuredLyrics: [enhanced],
                cachedPlainLyrics: '[00:01.00]Plain LRC',
            });

            expect(result).toBe(parsedEnhanced);
            expect(mocks.parse).toHaveBeenCalledTimes(1);
            expect(mocks.parse).toHaveBeenCalledWith({
                type: 'navidrome',
                structuredLyrics: [enhanced],
            });
        });

        it('prefers renderable plain LRC when structured lyrics lack word-level timing', async () => {
            const lineSynced = makeLineSyncedStructuredLyric();
            const parsedStructured = makeRenderableLyrics('Structured fallback');
            const parsedPlain = makeRenderableLyrics('Plain LRC preferred');
            mocks.parse
                .mockResolvedValueOnce(parsedStructured)
                .mockResolvedValueOnce(parsedPlain);

            const result = await resolvePreferredNavidromeLyrics({
                cachedStructuredLyrics: lineSynced,
                cachedPlainLyrics: '  [00:01.00]Plain LRC preferred  ',
            });

            expect(result).toBe(parsedPlain);
            expect(mocks.parse).toHaveBeenNthCalledWith(1, {
                type: 'navidrome',
                structuredLyrics: lineSynced,
            });
            expect(mocks.parse).toHaveBeenNthCalledWith(2, {
                type: 'navidrome',
                plainLyrics: '[00:01.00]Plain LRC preferred',
            });
        });

        it('falls back to renderable structured lyrics when plain lyrics are unrenderable', async () => {
            const lineSynced = makeLineSyncedStructuredLyric();
            const parsedStructured = makeRenderableLyrics('Structured fallback');
            mocks.parse
                .mockResolvedValueOnce(parsedStructured)
                .mockResolvedValueOnce(makeEmptyLyrics());

            const result = await resolvePreferredNavidromeLyrics({
                cachedStructuredLyrics: lineSynced,
                cachedPlainLyrics: 'unparseable plain text',
            });

            expect(result).toBe(parsedStructured);
            expect(mocks.parse).toHaveBeenCalledTimes(2);
        });

        it('filters blank lines from legacy StructuredLyricLine arrays before parsing', async () => {
            const legacyLines: StructuredLyricLine[] = [
                { start: 0, value: '   ' },
                { start: 1000, value: 'First real line' },
                { start: 2000, value: '\t\n' },
            ];
            const parsedLegacy = makeRenderableLyrics('First real line');
            mocks.parse.mockResolvedValueOnce(parsedLegacy);

            const result = await resolvePreferredNavidromeLyrics({
                cachedStructuredLyrics: legacyLines,
                cachedPlainLyrics: '[00:01.00]Ignored because legacy has no main object',
            });

            expect(result).toBe(parsedLegacy);
            expect(mocks.parse).toHaveBeenCalledTimes(1);
            expect(mocks.parse).toHaveBeenCalledWith({
                type: 'navidrome',
                structuredLyrics: [{ start: 1000, value: 'First real line' }],
            });
        });

        it('skips structured parsing when legacy line array contains only blank entries and falls back to plain lyrics', async () => {
            const blankLegacy: StructuredLyricLine[] = [
                { start: 0, value: '' },
                { start: 500, value: '   ' },
            ];
            const parsedPlain = makeRenderableLyrics('Recovered from plain');
            mocks.parse.mockResolvedValueOnce(parsedPlain);

            const result = await resolvePreferredNavidromeLyrics({
                cachedStructuredLyrics: blankLegacy,
                cachedPlainLyrics: '[00:01.00]Recovered from plain',
            });

            expect(result).toBe(parsedPlain);
            expect(mocks.parse).toHaveBeenCalledTimes(1);
            expect(mocks.parse).toHaveBeenCalledWith({
                type: 'navidrome',
                plainLyrics: '[00:01.00]Recovered from plain',
            });
        });

        it('parses cueLine-only structured lyrics and returns null when nothing is renderable', async () => {
            const cueOnly: StructuredLyric = {
                kind: 'main',
                synced: true,
                line: [],
                cueLine: [
                    {
                        index: 0,
                        start: 1000,
                        value: 'Cue only',
                        cue: [{ start: 1000, end: 2000, value: 'Cue only' }],
                    },
                ],
            };
            mocks.parse.mockResolvedValueOnce(makeEmptyLyrics());

            const result = await resolvePreferredNavidromeLyrics({
                cachedStructuredLyrics: cueOnly,
                cachedPlainLyrics: '   ',
            });

            expect(result).toBeNull();
            expect(mocks.parse).toHaveBeenCalledTimes(1);
            expect(mocks.parse).toHaveBeenCalledWith({
                type: 'navidrome',
                structuredLyrics: cueOnly,
            });
        });
    });

    describe('hydrateNavidromeLyricPayload', () => {
        it('returns immediately when navidromeData.id is missing', async () => {
            const song = makeNavidromeSong({
                navidromeData: {
                    ...makeNavidromeSong().navidromeData,
                    id: '',
                },
            });

            await hydrateNavidromeLyricPayload(makeConfig(), song);

            expect(mocks.getLyricsBySongId).not.toHaveBeenCalled();
            expect(mocks.getLyrics).not.toHaveBeenCalled();
        });

        it('skips network requests when enhanced structured lyrics are already cached', async () => {
            const song = makeNavidromeSong({
                cachedStructuredLyrics: [makeEnhancedCueStructuredLyric()],
            });

            await hydrateNavidromeLyricPayload(makeConfig(), song);

            expect(mocks.getLyricsBySongId).not.toHaveBeenCalled();
            expect(mocks.getLyrics).not.toHaveBeenCalled();
        });

        it('skips network requests when non-enhanced structured lyrics and plain lyrics are both cached', async () => {
            const song = makeNavidromeSong({
                cachedStructuredLyrics: makeLineSyncedStructuredLyric(),
                cachedPlainLyrics: '[00:01.00]Already cached',
            });

            await hydrateNavidromeLyricPayload(makeConfig(), song);

            expect(mocks.getLyricsBySongId).not.toHaveBeenCalled();
            expect(mocks.getLyrics).not.toHaveBeenCalled();
        });

        it('fetches only plain lyrics when non-enhanced structured lyrics are cached but plain lyrics are missing', async () => {
            const config = makeConfig();
            const song = makeNavidromeSong({
                cachedStructuredLyrics: makeLineSyncedStructuredLyric(),
            });
            mocks.getLyrics.mockResolvedValueOnce('[00:01.00]Fetched plain LRC');

            await hydrateNavidromeLyricPayload(config, song);

            expect(mocks.getLyricsBySongId).not.toHaveBeenCalled();
            expect(mocks.getLyrics).toHaveBeenCalledWith(config, 'Provider Artist', 'Test Track');
            expect(song.cachedPlainLyrics).toBe('[00:01.00]Fetched plain LRC');
        });

        it('falls back to song.artists or empty string when provider metadata has no artist and ignores blank plain lyrics', async () => {
            const config = makeConfig();
            mocks.getProviderSongMetadata.mockReturnValue({ artists: [] });
            const songWithArtist = makeNavidromeSong({
                cachedStructuredLyrics: makeLineSyncedStructuredLyric(),
            });
            mocks.getLyrics.mockResolvedValueOnce('   ');

            await hydrateNavidromeLyricPayload(config, songWithArtist);
            expect(mocks.getLyrics).toHaveBeenCalledWith(config, 'Song Artist', 'Test Track');
            expect(songWithArtist.cachedPlainLyrics).toBeUndefined();

            const songWithoutArtist = makeNavidromeSong({
                artists: [],
                cachedStructuredLyrics: makeLineSyncedStructuredLyric(),
            });
            mocks.getLyrics.mockResolvedValueOnce('[00:02.00]Found');

            await hydrateNavidromeLyricPayload(config, songWithoutArtist);
            expect(mocks.getLyrics).toHaveBeenLastCalledWith(config, '', 'Test Track');
            expect(songWithoutArtist.cachedPlainLyrics).toBe('[00:02.00]Found');
        });

        it('hydrates enhanced structured lyrics via getLyricsBySongId without requesting plain lyrics', async () => {
            const config = makeConfig();
            const enhanced = [makeEnhancedCueStructuredLyric()];
            const song = makeNavidromeSong();
            mocks.getLyricsBySongId.mockResolvedValueOnce(enhanced);

            await hydrateNavidromeLyricPayload(config, song);

            expect(mocks.getLyricsBySongId).toHaveBeenCalledWith(config, 'nd-song-1');
            expect(song.cachedStructuredLyrics).toBe(enhanced);
            expect(mocks.getLyrics).not.toHaveBeenCalled();
        });

        it('hydrates both non-enhanced structured lyrics and plain lyrics when cache is empty', async () => {
            const config = makeConfig();
            const lineSynced = [makeLineSyncedStructuredLyric()];
            const song = makeNavidromeSong();
            mocks.getLyricsBySongId.mockResolvedValueOnce(lineSynced);
            mocks.getLyrics.mockResolvedValueOnce('[00:01.00]Plain fallback');

            await hydrateNavidromeLyricPayload(config, song);

            expect(mocks.getLyricsBySongId).toHaveBeenCalledWith(config, 'nd-song-1');
            expect(song.cachedStructuredLyrics).toBe(lineSynced);
            expect(mocks.getLyrics).toHaveBeenCalledWith(config, 'Provider Artist', 'Test Track');
            expect(song.cachedPlainLyrics).toBe('[00:01.00]Plain fallback');
        });

        it('absorbs network errors with console.warn without throwing', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const networkError = new Error('Navidrome timeout');
            const song = makeNavidromeSong();
            mocks.getLyricsBySongId.mockRejectedValueOnce(networkError);

            await expect(hydrateNavidromeLyricPayload(makeConfig(), song)).resolves.toBeUndefined();
            expect(warnSpy).toHaveBeenCalledWith('[App] Failed to fetch Navidrome lyrics:', networkError);
            expect(song.cachedStructuredLyrics).toBeUndefined();
            expect(song.cachedPlainLyrics).toBeUndefined();
        });
    });
});
