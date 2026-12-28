import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricData } from '@/types';
import type { StructuredLyric } from '@/types/navidrome';

// Unit tests for NavidromeLyricAdapter four-tier lyric parsing and fallback routing.

const parseLyricsAsyncMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/lyrics/workerClient', () => ({
    parseLyricsAsync: parseLyricsAsyncMock,
}));

const { NavidromeLyricAdapter } = await import('@/utils/lyrics/adapters/NavidromeLyricAdapter');

const sampleParsedResult = (text: string): LyricData => ({
    lines: [{ startTime: 1, endTime: 3, fullText: text, words: [{ text, startTime: 1, endTime: 3 }] }],
});

describe('NavidromeLyricAdapter', () => {
    const adapter = new NavidromeLyricAdapter();

    beforeEach(() => {
        parseLyricsAsyncMock.mockReset();
    });

    it('returns parsed LyricData directly from a structuredLyrics collection with synced lines', async () => {
        const collection: StructuredLyric[] = [
            {
                kind: 'main',
                synced: true,
                displayTitle: 'Song Title',
                displayArtist: 'Artist Name',
                line: [
                    { start: 1000, value: 'First line' },
                    { start: 4000, value: 'Second line' },
                ],
            },
        ];

        const result = await adapter.parse({ type: 'navidrome', structuredLyrics: collection });

        expect(result).not.toBeNull();
        expect(result?.title).toBe('Song Title');
        expect(result?.artist).toBe('Artist Name');
        expect(result?.lines.map(line => line.fullText)).toEqual(['First line', 'Second line']);
        expect(parseLyricsAsyncMock).not.toHaveBeenCalled();
    });

    it('falls back to parseLyricsAsync merging main and translation tracks when collection direct parse returns null', async () => {
        const expected = sampleParsedResult('Merged');
        parseLyricsAsyncMock.mockResolvedValueOnce(expected);

        const collection: StructuredLyric[] = [
            {
                kind: 'main',
                synced: false,
                line: [{ start: 1000, value: 'Main lyric' }],
            },
            {
                kind: 'translation',
                synced: false,
                line: [{ start: 1000, value: '翻译歌词' }],
            },
        ];

        const options = { includeInterludes: true };
        const result = await adapter.parse({ type: 'navidrome', structuredLyrics: collection }, options);

        expect(result).toBe(expected);
        expect(parseLyricsAsyncMock).toHaveBeenCalledTimes(1);
        expect(parseLyricsAsyncMock).toHaveBeenCalledWith(
            'lrc',
            '[00:01.00]Main lyric',
            '[00:01.00]翻译歌词',
            options,
        );
    });

    it('returns parsed LyricData directly from a single structuredLyrics object', async () => {
        const single: StructuredLyric = {
            synced: true,
            line: [{ start: 2000, value: 'Single track line' }],
        };

        const result = await adapter.parse({ type: 'navidrome', structuredLyrics: single });

        expect(result).not.toBeNull();
        expect(result?.lines).toHaveLength(1);
        expect(result?.lines[0].fullText).toBe('Single track line');
        expect(parseLyricsAsyncMock).not.toHaveBeenCalled();
    });

    it('falls back to parseLyricsAsync for a single unsynced structuredLyrics object', async () => {
        const expected = sampleParsedResult('Single fallback');
        parseLyricsAsyncMock.mockResolvedValueOnce(expected);

        const single: StructuredLyric = {
            synced: false,
            line: [{ start: 5000, value: 'Unsynced LRC text' }],
        };

        const result = await adapter.parse({ type: 'navidrome', structuredLyrics: single });

        expect(result).toBe(expected);
        expect(parseLyricsAsyncMock).toHaveBeenCalledWith(
            'lrc',
            '[00:05.00]Unsynced LRC text',
            '',
            {},
        );
    });

    it('normalizes a bare structuredLyrics line array and forwards it to parseLyricsAsync', async () => {
        const expected = sampleParsedResult('Bare array');
        parseLyricsAsyncMock.mockResolvedValueOnce(expected);

        const result = await adapter.parse({
            type: 'navidrome',
            structuredLyrics: [
                { start: 1000, value: 'Line A' },
                { start: 3000, value: 'Line B' },
            ],
        });

        expect(result).toBe(expected);
        expect(parseLyricsAsyncMock).toHaveBeenCalledTimes(1);
        const [format, mainText] = parseLyricsAsyncMock.mock.calls[0] as [string, string];
        expect(format).toBe('lrc');
        expect(mainText).toContain('Line A');
        expect(mainText).toContain('Line B');
    });

    it('normalizes plainLyrics and forwards it to parseLyricsAsync', async () => {
        const expected = sampleParsedResult('Plain');
        parseLyricsAsyncMock.mockResolvedValueOnce(expected);

        const result = await adapter.parse({
            type: 'navidrome',
            plainLyrics: '[00:02.50]Plain LRC line',
        });

        expect(result).toBe(expected);
        expect(parseLyricsAsyncMock).toHaveBeenCalledWith(
            'lrc',
            '[00:02.50]Plain LRC line',
            '',
            {},
        );
    });

    it('returns null when neither structuredLyrics nor plainLyrics has content', async () => {
        expect(await adapter.parse({ type: 'navidrome' })).toBeNull();
        expect(await adapter.parse({ type: 'navidrome', plainLyrics: '' })).toBeNull();
        expect(parseLyricsAsyncMock).not.toHaveBeenCalled();
    });
});
