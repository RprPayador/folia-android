import { describe, expect, it, vi } from 'vitest';
import type { LyricLine as TtmlLyricLine, Syllable as TtmlSyllable, TTMLResult } from '@applemusic-like-lyrics/ttml';
import type { Word } from '@/types';
import { buildLyricDataFromTTMLResult } from '@/utils/lyrics/ttmlConversion';

// test/unit/lyrics/ttmlConversion.test.ts
// Verifies TTML-to-LyricData conversion: fallback word building, #1257 line-level estimation & exemptions,
// western syllable joining vs CJK/space splitting, clamping/chorus/alternate texts, and cross-agent harmony folding.

const makeMockTimedWords = (text: string, startTime: number, endTime: number): Word[] => {
    const tokens = text.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];
    const span = Math.max(endTime - startTime, 0) / tokens.length;
    return tokens.map((token, index) => ({
        text: token,
        startTime: startTime + index * span,
        endTime: startTime + (index + 1) * span,
    }));
};

const makeResult = (
    lines: TtmlLyricLine[],
    metadata: TTMLResult['metadata'] = {},
): TTMLResult => ({
    lines,
    metadata,
});

const makeSyllable = (overrides: Partial<TtmlSyllable> & { text: string }): TtmlSyllable => ({
    startTime: 0,
    endTime: 1000,
    ...overrides,
});

describe('buildLyricDataFromTTMLResult', () => {
    it('falls back to buildTimedWords when syllables are empty and returns [] for whitespace-only text', () => {
        const builder = vi.fn(makeMockTimedWords);
        const data = buildLyricDataFromTTMLResult(
            makeResult([
                { text: 'Hello world', startTime: 1000, endTime: 3000, words: [] },
                { text: '   \t  ', startTime: 3000, endTime: 4000, words: [] },
            ]),
            builder,
        );

        expect(builder).toHaveBeenCalledTimes(1);
        expect(builder).toHaveBeenCalledWith('Hello world', 1, 3);
        expect(data.lines[0].words.map(w => w.text)).toEqual(['Hello', 'world']);
        expect(data.lines[1].words).toEqual([]);
    });

    it('estimates word timing for line-timed single-syllable TTML (#1257) when multi-word and keeps original when single-word', () => {
        const builder = vi.fn(makeMockTimedWords);
        const data = buildLyricDataFromTTMLResult(
            makeResult([
                {
                    text: 'Line timed phrase',
                    startTime: 2000,
                    endTime: 5000,
                    words: [makeSyllable({ text: ' Line timed phrase ', startTime: 2000, endTime: 5000 })],
                },
                {
                    text: 'Solo',
                    startTime: 5000,
                    endTime: 6000,
                    words: [makeSyllable({ text: 'Solo', startTime: 5000, endTime: 6000 })],
                },
            ], { timingMode: 'Line' }),
            builder,
        );

        expect(data.isWordByWord).toBe(false);
        expect(data.ttml?.timingMode).toBe('Line');
        expect(data.lines[0].words.map(w => w.text)).toEqual(['Line', 'timed', 'phrase']);
        expect(data.lines[0].words[0].syllables).toBeUndefined();

        // Single-word estimation returns 1 word -> falls through to original syllable preservation.
        expect(data.lines[1].words).toHaveLength(1);
        expect(data.lines[1].words[0].syllables).toHaveLength(1);
        expect(data.lines[1].words[0].syllables?.[0].text).toBe('Solo');
    });

    it('exempts single-syllable lines with ruby, numeric emptyBeat (including 0), or obscene from #1257 estimation', () => {
        const builder = vi.fn(makeMockTimedWords);
        const data = buildLyricDataFromTTMLResult(
            makeResult([
                {
                    text: 'Two words',
                    startTime: 1000,
                    endTime: 2000,
                    words: [makeSyllable({
                        text: 'Two words',
                        startTime: 1000,
                        endTime: 2000,
                        ruby: [{ text: 'fu', startTime: 1000, endTime: 1500 }],
                    })],
                },
                {
                    text: 'Beat zero',
                    startTime: 2000,
                    endTime: 3000,
                    words: [makeSyllable({
                        text: 'Beat zero',
                        startTime: 2000,
                        endTime: 3000,
                        emptyBeat: 0,
                    })],
                },
                {
                    text: 'Bad word',
                    startTime: 3000,
                    endTime: 4000,
                    words: [makeSyllable({
                        text: 'Bad word',
                        startTime: 3000,
                        endTime: 4000,
                        obscene: true,
                    })],
                },
            ]),
            builder,
        );

        expect(builder).not.toHaveBeenCalled();
        expect(data.lines[0].words).toHaveLength(1);
        expect(data.lines[0].words[0].syllables?.[0].ruby).toEqual([{ text: 'fu', startTime: 1, endTime: 1.5 }]);
        expect(data.lines[1].words).toHaveLength(1);
        expect(data.lines[1].words[0].syllables?.[0].emptyBeat).toBe(0);
        expect(data.lines[2].words).toHaveLength(1);
        expect(data.lines[2].words[0].syllables?.[0].obscene).toBe(true);
    });

    it('merges contiguous western/digit/hyphen syllables and splits on endsWithSpace or CJK/Kana/Hangul boundaries', () => {
        const data = buildLyricDataFromTTMLResult(
            makeResult([
                {
                    text: "rock-n'roll 2026 世界 かな 한글",
                    startTime: 0,
                    endTime: 6000,
                    words: [
                        makeSyllable({ text: 'rock', startTime: 0, endTime: 300 }),
                        makeSyllable({ text: '-n', startTime: 300, endTime: 500 }),
                        makeSyllable({ text: "'roll", startTime: 500, endTime: 800, endsWithSpace: true }),
                        makeSyllable({ text: '20', startTime: 800, endTime: 1000 }),
                        makeSyllable({ text: '26', startTime: 1000, endTime: 1200 }),
                        makeSyllable({ text: '世', startTime: 1200, endTime: 1500 }),
                        makeSyllable({ text: '界', startTime: 1500, endTime: 1800 }),
                        makeSyllable({ text: 'か', startTime: 1800, endTime: 2100 }),
                        makeSyllable({ text: 'な', startTime: 2100, endTime: 2400 }),
                        makeSyllable({ text: '한', startTime: 2400, endTime: 2700 }),
                        makeSyllable({ text: '글', startTime: 2700, endTime: 3000 }),
                    ],
                },
            ], { timingMode: 'Word' }),
            makeMockTimedWords,
        );

        expect(data.isWordByWord).toBe(true);
        const words = data.lines[0].words;
        expect(words.map(w => w.text)).toEqual([
            "rock-n'roll",
            '2026',
            '世',
            '界',
            'か',
            'な',
            '한',
            '글',
        ]);
        expect(words[0].startTime).toBe(0);
        expect(words[0].endTime).toBe(0.8);
        expect(words[0].syllables).toHaveLength(3);
        expect(words[1].syllables).toHaveLength(2);
    });

    it('clamps negative timestamps to 0, detects Chorus songPart, maps agents, and extracts main & background alternate texts', () => {
        const data = buildLyricDataFromTTMLResult(
            makeResult(
                [
                    {
                        id: 'L1',
                        agentId: 'v1',
                        songPart: '  ChOrUs ',
                        blockIndex: 1,
                        text: 'Main line',
                        startTime: -500,
                        endTime: 2500,
                        words: [
                            makeSyllable({ text: 'Main', startTime: -200, endTime: 1000, endsWithSpace: true }),
                            makeSyllable({ text: 'line', startTime: 1000, endTime: 2500 }),
                        ],
                        translations: [
                            { text: '   ', language: 'en' },
                            { text: '主行翻译', language: 'zh-CN' },
                        ],
                        romanizations: [
                            {
                                text: 'zhu hang',
                                language: 'zh-Latn',
                                words: [makeSyllable({ text: 'zhu', startTime: 0, endTime: 1000 })],
                            },
                        ],
                        backgroundVocal: {
                            text: 'Echo',
                            startTime: -100,
                            endTime: 1500,
                            words: [],
                            translations: [{ text: '回声', language: 'zh-CN' }],
                            romanizations: [{ text: 'hui sheng' }],
                        },
                    },
                ],
                {
                    timingMode: 'Word',
                    agents: {
                        v1: { id: 'v1', name: 'Lead', type: 'person' },
                        v2: { id: '', type: 'group' },
                    },
                },
            ),
            makeMockTimedWords,
        );

        expect(data.ttml?.agents).toEqual({
            v1: { id: 'v1', name: 'Lead', type: 'person' },
            v2: { id: 'v2', type: 'group' },
        });

        const [line] = data.lines;
        expect(line.startTime).toBe(0);
        expect(line.endTime).toBe(2.5);
        expect(line.words[0].startTime).toBe(0);
        expect(line.isChorus).toBe(true);
        expect(line.chorusOrigin).toBe('source');
        expect(line.translation).toBe('主行翻译');
        expect(line.romanization).toBe('zhu hang');
        expect(line.alternateTexts).toEqual([
            { role: 'translation', language: 'zh-CN', text: '主行翻译' },
            {
                role: 'romanization',
                language: 'zh-Latn',
                text: 'zhu hang',
                syllables: [{ text: 'zhu', startTime: 0, endTime: 1 }],
            },
        ]);

        expect(line.backgroundVocal?.startTime).toBe(0);
        expect(line.backgroundVocal?.translation).toBe('回声');
        expect(line.backgroundVocal?.romanization).toBe('hui sheng');
        expect(line.backgroundVocal?.alternateTexts).toHaveLength(2);
        expect(line.backgroundVocals).toHaveLength(1);
    });

    it('folds overlapping cross-agent harmony lines in the same or unspecified block while preserving non-matching lines', () => {
        const data = buildLyricDataFromTTMLResult(
            makeResult([
                // Main line (v1, block 0, 1s..5s)
                {
                    text: 'Lead A',
                    agentId: 'v1',
                    blockIndex: 0,
                    startTime: 1000,
                    endTime: 5000,
                    words: [],
                },
                // Different agent, same block, overlaps (2s..4s) + carries its own backgroundVocal -> folded!
                {
                    text: 'Harmony B',
                    agentId: 'v2',
                    blockIndex: 0,
                    startTime: 2000,
                    endTime: 4000,
                    words: [],
                    translations: [{ text: '和声 B' }],
                    backgroundVocal: {
                        text: 'Nested echo',
                        startTime: 2500,
                        endTime: 3500,
                        words: [],
                    },
                },
                // Different agent, missing blockIndex, overlaps Lead A (3s..4.5s) -> folded!
                {
                    text: 'Harmony C',
                    agentId: 'v3',
                    startTime: 3000,
                    endTime: 4500,
                    words: [],
                },
                // Same agent v1, overlaps Lead A -> NOT folded.
                {
                    text: 'Same agent',
                    agentId: 'v1',
                    blockIndex: 0,
                    startTime: 3500,
                    endTime: 5500,
                    words: [],
                },
                // Different agent v2, DIFFERENT blockIndex (1), overlaps -> NOT folded.
                {
                    text: 'Other block',
                    agentId: 'v2',
                    blockIndex: 1,
                    startTime: 2000,
                    endTime: 4000,
                    words: [],
                },
                // Different agent v2, same block 0, non-overlapping (starts exactly at 5.5s === Same agent endTime) -> NOT folded.
                {
                    text: 'Sequential',
                    agentId: 'v2',
                    blockIndex: 0,
                    startTime: 5500,
                    endTime: 7000,
                    words: [],
                },
            ]),
            makeMockTimedWords,
        );

        expect(data.lines.map(l => l.fullText)).toEqual([
            'Lead A',
            'Same agent',
            'Other block',
            'Sequential',
        ]);

        const lead = data.lines[0];
        expect(lead.backgroundVocals?.map(v => v.text)).toEqual([
            'Harmony B',
            'Nested echo',
            'Harmony C',
        ]);
        expect(lead.backgroundVocal?.text).toBe('Harmony B');
        expect(lead.backgroundVocals?.[0].agentId).toBe('v2');
        expect(lead.backgroundVocals?.[0].translation).toBe('和声 B');
    });
});
