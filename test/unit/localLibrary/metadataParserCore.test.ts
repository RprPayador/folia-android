import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IAudioMetadata } from 'music-metadata';

// test/unit/localLibrary/metadataParserCore.test.ts
// Verifies pure local audio metadata parsing helpers, lyric fallback & deduplication, ReplayGain fallback, legacy ID3 GBK repair, duration normalization, and cover hashing.

const parseBlobMock = vi.hoisted(() => vi.fn());

vi.mock('music-metadata', () => ({
    parseBlob: (...args: unknown[]) => parseBlobMock(...args),
}));

const {
    chooseBestLyricCandidate,
    extractEmbeddedMetadata,
    extractLyricText,
    getDurationFromParsedMetadata,
    hasEnhancedWordTimeline,
    hashCoverBytes,
    isTranslationLyricTag,
    syncTextToLrc,
} = await import('@/utils/metadataParserCore');

const makeParsedMetadata = (overrides: {
    common?: Partial<IAudioMetadata['common']>;
    format?: Partial<IAudioMetadata['format']>;
    native?: IAudioMetadata['native'];
} = {}): IAudioMetadata => ({
    common: {
        track: { no: null, of: null },
        disk: { no: null, of: null },
        movementIndex: { no: null, of: null },
        ...overrides.common,
    },
    format: {
        tagTypes: [],
        trackInfo: [],
        ...overrides.format,
    },
    native: overrides.native ?? {},
    quality: { warnings: [] },
});

describe('metadataParserCore', () => {
    beforeEach(() => {
        parseBlobMock.mockReset();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe('syncTextToLrc', () => {
        it('returns undefined for empty input or unsupported timeStampFormat !== 2', () => {
            expect(syncTextToLrc(undefined)).toBeUndefined();
            expect(syncTextToLrc([])).toBeUndefined();
            expect(syncTextToLrc([{ timestamp: 1000, text: 'hello' }], 1)).toBeUndefined();
            expect(syncTextToLrc([{ timestamp: 1000, text: 'hello' }], 3)).toBeUndefined();
        });

        it('filters blank text and invalid timestamps and formats LRC lines for timeStampFormat === 2 or undefined', () => {
            const formatted = syncTextToLrc(
                [
                    { timestamp: undefined, text: 'missing timestamp' },
                    { timestamp: 500, text: '   ' },
                    { timestamp: 1250, text: '  First line  ' },
                    { timestamp: 65_430, text: 'Second line' },
                ],
                2,
            );

            expect(formatted).toBe('[00:01.25]First line\n[01:05.43]Second line\n');
            expect(syncTextToLrc([{ timestamp: 0, text: 'No format specified' }])).toBe('[00:00.00]No format specified\n');
            expect(syncTextToLrc([{ timestamp: undefined, text: 'only invalid' }], 2)).toBeUndefined();
        });
    });

    describe('hasEnhancedWordTimeline & chooseBestLyricCandidate', () => {
        it('detects angle-bracket and inline multi-timestamp word timelines', () => {
            expect(hasEnhancedWordTimeline('[00:01.00]<00:01.00>Hel<00:01.50>lo')).toBe(true);
            expect(hasEnhancedWordTimeline('[00:01.00]Hel[00:01.50]lo')).toBe(true);
            expect(hasEnhancedWordTimeline('[00:01.00]Plain synced line')).toBe(false);
            expect(hasEnhancedWordTimeline('Unsynced plain text')).toBe(false);
        });

        it('returns undefined for empty candidates, prefers enhanced word timeline, and falls back to first candidate', () => {
            expect(chooseBestLyricCandidate([])).toBeUndefined();

            const plain = { text: '[00:01.00]Line synced', isTranslation: false, hasTimeline: true };
            const enhanced = { text: '[00:01.00]<00:01.00>Word<00:01.50> synced', isTranslation: false, hasTimeline: true };
            const secondPlain = { text: '[00:02.00]Another plain', isTranslation: false, hasTimeline: true };

            expect(chooseBestLyricCandidate([plain, enhanced])).toBe(enhanced);
            expect(chooseBestLyricCandidate([plain, secondPlain])).toBe(plain);
        });
    });

    describe('isTranslationLyricTag', () => {
        it('identifies translation tags by language, descriptor, or id', () => {
            expect(isTranslationLyricTag({ language: 'CHI' })).toBe(true);
            expect(isTranslationLyricTag({ language: 'zho' })).toBe(true);
            expect(isTranslationLyricTag({ descriptor: 'Chinese Translation' })).toBe(true);
            expect(isTranslationLyricTag({ descriptor: 'trans-zh' })).toBe(true);
            expect(isTranslationLyricTag({ descriptor: '中文译文' })).toBe(true);
            expect(isTranslationLyricTag({ id: 'TXXX:LYRICS_TRANSLATION' })).toBe(true);
            expect(isTranslationLyricTag({ id: 'USLT:trans' })).toBe(true);

            expect(isTranslationLyricTag({ language: 'eng', descriptor: 'main', id: 'USLT' })).toBe(false);
        });
    });

    describe('extractLyricText', () => {
        it('extracts direct syncText, string value, nested object value, and tag.text in priority order', () => {
            expect(extractLyricText({
                syncText: [{ timestamp: 1000, text: 'Synced' }],
                timeStampFormat: 2,
                text: 'Ignored fallback',
            })).toEqual({
                text: '[00:01.00]Synced\n',
                hasTimeline: true,
            });

            expect(extractLyricText({ value: '[00:02.00]Timed string' })).toEqual({
                text: '[00:02.00]Timed string',
                hasTimeline: true,
            });

            expect(extractLyricText({ value: 'Plain string' })).toEqual({
                text: 'Plain string',
                hasTimeline: false,
            });

            expect(extractLyricText({
                value: { syncText: [{ timestamp: 2000, text: 'Nested sync' }], timeStampFormat: 2 },
            })).toEqual({
                text: '[00:02.00]Nested sync\n',
                hasTimeline: true,
            });

            expect(extractLyricText({
                value: { text: '[00:03.00]Nested text' },
            })).toEqual({
                text: '[00:03.00]Nested text',
                hasTimeline: true,
            });

            expect(extractLyricText({ text: 'Fallback text' })).toEqual({
                text: 'Fallback text',
                hasTimeline: false,
            });

            expect(extractLyricText({ text: '   ' })).toEqual({
                text: undefined,
                hasTimeline: false,
            });
        });
    });

    describe('getDurationFromParsedMetadata', () => {
        it('normalizes non-finite, zero, and negative durations to 0 and rounds positive seconds to milliseconds', () => {
            expect(getDurationFromParsedMetadata(undefined)).toBe(0);
            expect(getDurationFromParsedMetadata(Number.NaN)).toBe(0);
            expect(getDurationFromParsedMetadata(Number.POSITIVE_INFINITY)).toBe(0);
            expect(getDurationFromParsedMetadata(Number.NEGATIVE_INFINITY)).toBe(0);
            expect(getDurationFromParsedMetadata(0)).toBe(0);
            expect(getDurationFromParsedMetadata(-12.5)).toBe(0);

            expect(getDurationFromParsedMetadata(12.3456)).toBe(12_346);
            expect(getDurationFromParsedMetadata(180)).toBe(180_000);
        });
    });

    describe('hashCoverBytes', () => {
        it('hashes bytes with sha256: prefix and returns undefined when crypto.subtle is unavailable', async () => {
            const payload = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
            const expectedHex = createHash('sha256').update(payload).digest('hex');

            expect(await hashCoverBytes(payload)).toBe(`sha256:${expectedHex}`);

            vi.stubGlobal('crypto', {});
            expect(await hashCoverBytes(payload)).toBeUndefined();
        });
    });

    describe('extractEmbeddedMetadata', () => {
        it('falls back to parsed.native lyric/uslt/sylt tags when common.lyrics is empty and prioritizes enhanced timeline + separates distinct translations', async () => {
            parseBlobMock.mockResolvedValueOnce(makeParsedMetadata({
                common: {
                    title: 'Demo Song',
                    artist: 'Demo Artist',
                    artists: ['Demo Artist'],
                    album: 'Demo Album',
                    track: { no: 3, of: 10 },
                    disk: { no: 1, of: 2 },
                    lyrics: [],
                },
                format: {
                    duration: 201.2346,
                    bitrate: 320_000,
                },
                native: {
                    'ID3v2.4': [
                        { id: 'COMM', value: 'Comment ignored' },
                        { id: 'USLT', value: 'Unsynced plain text' },
                        { id: 'LYRICS', value: '[00:01.00]Line synced original' },
                        { id: 'SYLT', value: '[00:01.00]<00:01.00>Word <00:01.50>original' },
                        { id: 'USLT:trans', value: '[00:01.00]<00:01.00>Word <00:01.50>original' },
                        { id: 'TXXX:LYRICS_TRANSLATION', value: '[00:01.00]中文翻译' },
                    ],
                },
            }));

            const file = new File([new Uint8Array([1, 2, 3])], 'demo.mp3', { type: 'audio/mpeg' });
            const result = await extractEmbeddedMetadata(file, false);

            expect(parseBlobMock).toHaveBeenCalledWith(expect.any(Blob), { skipCovers: true });
            expect(result.lyrics).toBe('[00:01.00]<00:01.00>Word <00:01.50>original');
            expect(result.translationLyrics).toBe('[00:01.00]中文翻译');
            expect(result.trackNumber).toBe(3);
            expect(result.discNumber).toBe(1);
            expect(result.bitrate).toBe(320_000);
            expect(result.duration).toBe(201_235);
            expect(result.cover).toBeUndefined();
            expect(result.coverAssetId).toBeUndefined();
        });

        it('deduplicates translation when it matches the chosen original lyric text', async () => {
            parseBlobMock.mockResolvedValueOnce(makeParsedMetadata({
                common: {
                    lyrics: [
                        { language: 'chi', text: '[00:01.00]Same lyric\r\n' } as unknown as NonNullable<IAudioMetadata['common']['lyrics']>[number],
                    ],
                },
            }));

            const file = new File([new Uint8Array([1])], 'same.mp3', { type: 'audio/mpeg' });
            const result = await extractEmbeddedMetadata(file, false);

            expect(result.lyrics).toBe('[00:01.00]Same lyric');
            expect(result.translationLyrics).toBeUndefined();
        });

        it('prefers common ReplayGain tags and falls back to format trackGain, trackPeakLevel, and albumGain', async () => {
            parseBlobMock.mockResolvedValueOnce(makeParsedMetadata({
                common: {
                    replaygain_track_gain: { dB: -7.5, ratio: 0.42 },
                    replaygain_track_peak: { dB: 0, ratio: 0.95 },
                    replaygain_album_gain: { dB: -6.2, ratio: 0.49 },
                    replaygain_album_peak: { dB: 0, ratio: 0.98 },
                },
                format: {
                    trackGain: -3.0,
                    trackPeakLevel: 0.8,
                    albumGain: -2.0,
                },
            }));

            const file = new File([new Uint8Array([1])], 'rg-tags.flac', { type: 'audio/flac' });
            const taggedResult = await extractEmbeddedMetadata(file, false);
            expect(taggedResult.replayGain).toBe(-7.5);
            expect(taggedResult.replayGainTrackGain).toBe(-7.5);
            expect(taggedResult.replayGainTrackPeak).toBe(0.95);
            expect(taggedResult.replayGainAlbumGain).toBe(-6.2);
            expect(taggedResult.replayGainAlbumPeak).toBe(0.98);

            parseBlobMock.mockResolvedValueOnce(makeParsedMetadata({
                common: {},
                format: {
                    trackGain: -4.25,
                    trackPeakLevel: 0.88,
                    albumGain: -5.1,
                },
            }));

            const fallbackResult = await extractEmbeddedMetadata(file, false);
            expect(fallbackResult.replayGain).toBe(-4.25);
            expect(fallbackResult.replayGainTrackGain).toBe(-4.25);
            expect(fallbackResult.replayGainTrackPeak).toBe(0.88);
            expect(fallbackResult.replayGainAlbumGain).toBe(-5.1);
            expect(fallbackResult.replayGainAlbumPeak).toBeUndefined();
        });

        it('repairs Latin-1-decoded GBK text only when legacy ID3 tags are present', async () => {
            // "该死的温柔" encoded as GBK bytes and decoded as ISO-8859-1.
            const gbkMojibake = '¸ÃËÀµÄÎÂÈá';

            parseBlobMock.mockResolvedValueOnce(makeParsedMetadata({
                common: {
                    title: gbkMojibake,
                    artist: gbkMojibake,
                    artists: [gbkMojibake, 'Normal Artist'],
                    album: gbkMojibake,
                },
                format: {
                    tagTypes: ['ID3v2.3'],
                },
            }));

            const id3File = new File([new Uint8Array([1])], 'legacy.mp3', { type: 'audio/mpeg' });
            const repaired = await extractEmbeddedMetadata(id3File, false);
            expect(repaired.title).toBe('该死的温柔');
            expect(repaired.artist).toBe('该死的温柔');
            expect(repaired.artists).toEqual(['该死的温柔', 'Normal Artist']);
            expect(repaired.album).toBe('该死的温柔');

            parseBlobMock.mockResolvedValueOnce(makeParsedMetadata({
                common: {
                    title: gbkMojibake,
                    artist: gbkMojibake,
                    artists: [gbkMojibake],
                    album: gbkMojibake,
                },
                format: {
                    tagTypes: ['vorbis'],
                },
            }));

            const vorbisFile = new File([new Uint8Array([1])], 'modern.ogg', { type: 'audio/ogg' });
            const untouched = await extractEmbeddedMetadata(vorbisFile, false);
            expect(untouched.title).toBe(gbkMojibake);
            expect(untouched.artist).toBe(gbkMojibake);
            expect(untouched.artists).toEqual([gbkMojibake]);
            expect(untouched.album).toBe(gbkMojibake);
        });

        it('extracts cover Blob and sha256 coverAssetId when includeCover is true and applies DSDIFF type hint', async () => {
            const coverBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
            const expectedHash = createHash('sha256').update(coverBytes).digest('hex');

            parseBlobMock.mockResolvedValueOnce(makeParsedMetadata({
                common: {
                    title: 'DSD Track',
                    picture: [
                        {
                            format: 'image/jpeg',
                            data: coverBytes,
                        },
                    ],
                },
            }));

            const dffFile = new File([new Uint8Array([1, 2, 3, 4])], 'track.dff', { type: '' });
            const result = await extractEmbeddedMetadata(dffFile, true);

            expect(parseBlobMock).toHaveBeenCalledTimes(1);
            const [passedBlob, passedOptions] = parseBlobMock.mock.calls[0] as [Blob, unknown];
            expect(passedBlob.type).toBe('audio/dsd');
            expect(passedOptions).toBeUndefined();

            expect(result.cover).toBeInstanceOf(Blob);
            expect(result.cover?.type).toBe('image/jpeg');
            expect(result.cover?.size).toBe(coverBytes.length);
            expect(result.coverAssetId).toBe(`sha256:${expectedHash}`);
        });
    });
});
