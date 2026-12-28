import { describe, expect, it } from 'vitest';
import { buildTimedWords, estimateLrcLineEndTime } from '@/utils/lyrics/estimatedLineTiming';

// Unit tests for buildTimedWords and estimateLrcLineEndTime, including non-positive duration boundaries.

describe('estimatedLineTiming', () => {
    describe('buildTimedWords', () => {
        it('returns an empty list for empty or whitespace-only text', () => {
            expect(buildTimedWords('', 1, 4)).toEqual([]);
            expect(buildTimedWords('   \t\n  ', 1, 4)).toEqual([]);
        });

        it('splits CJK tokens by grapheme, gives punctuation zero weight, and preserves emoji and Extension B characters', () => {
            const words = buildTimedWords('你好，🎵𠀀', 10, 14);
            expect(words.map(word => word.text)).toEqual(['你', '好', '，', '🎵', '𠀀']);

            // Punctuation receives the 0.05s minimum floor while regular CJK/emoji graphemes receive equal weight.
            const firstDuration = words[0].endTime - words[0].startTime;
            const secondDuration = words[1].endTime - words[1].startTime;
            const punctDuration = words[2].endTime - words[2].startTime;
            const emojiDuration = words[3].endTime - words[3].startTime;
            const extBDuration = words[4].endTime - words[4].startTime;

            expect(firstDuration).toBeCloseTo(secondDuration, 6);
            expect(firstDuration).toBeCloseTo(emojiDuration, 6);
            expect(firstDuration).toBeCloseTo(extBDuration, 6);
            expect(punctDuration).toBeCloseTo(0.05, 6);
            expect(firstDuration).toBeGreaterThan(punctDuration);
        });

        it('weights Western words proportionally to 1 + length * 0.15', () => {
            const words = buildTimedWords('go extraordinary', 0, 10);
            expect(words.map(word => word.text)).toEqual(['go', 'extraordinary']);

            const shortWeight = 1 + ('go'.length * 0.15);
            const longWeight = 1 + ('extraordinary'.length * 0.15);
            const totalWeight = shortWeight + longWeight;
            const activeDuration = 10 * 0.9;

            expect(words[0].startTime).toBeCloseTo(0, 6);
            expect(words[0].endTime).toBeCloseTo((shortWeight / totalWeight) * activeDuration, 6);
            expect(words[1].startTime).toBeCloseTo(words[0].endTime, 6);
            expect(words[1].endTime).toBeCloseTo(activeDuration, 6);
        });

        it.each([
            { label: 'endTime equals startTime', text: '测试歌词文本', startTime: 12, endTime: 12 },
            { label: 'endTime earlier than startTime', text: '乱序时间戳测试', startTime: 25, endTime: 20 },
            { label: 'negative endTime delta with Western words', text: 'hello world again', startTime: 5, endTime: 2 },
            { label: 'ultra-short positive duration (< 0.1s)', text: '短行压缩测试', startTime: 3, endTime: 3.02 },
            { label: 'punctuation-only CJK line with inverted time', text: '你，。！？', startTime: 8, endTime: 7.5 },
        ])('never produces collapsed or inverted word timings when $label', ({ text, startTime, endTime }) => {
            const words = buildTimedWords(text, startTime, endTime);
            const effectiveEndTime = startTime + Math.max(endTime - startTime, 0.1);

            expect(words.length).toBeGreaterThan(0);
            for (let i = 0; i < words.length; i += 1) {
                const word = words[i];
                expect(word.startTime).toBeGreaterThanOrEqual(startTime - 1e-9);
                expect(word.endTime).toBeGreaterThan(word.startTime);
                expect(word.endTime).toBeLessThanOrEqual(effectiveEndTime + 1e-9);
                if (i > 0) {
                    expect(word.startTime).toBeGreaterThanOrEqual(words[i - 1].startTime);
                }
            }
        });

        it('scales down normally when token minimum durations exceed a valid line endTime', () => {
            // 10 CJK characters in 0.15s: 9 * (0.135 / 10) + 0.05 = 0.1715s > 0.15s, triggering positive scaling.
            const words = buildTimedWords('一二三四五六七八九十', 2, 2.15);
            expect(words).toHaveLength(10);
            expect(words[0].startTime).toBeCloseTo(2, 6);
            expect(words[words.length - 1].endTime).toBeCloseTo(2.15, 6);
            for (const word of words) {
                expect(word.endTime).toBeGreaterThan(word.startTime);
            }
        });
    });

    describe('estimateLrcLineEndTime', () => {
        it.each([
            {
                label: 'defaults to 5s duration when there is no next line',
                text: 'Hello',
                startTime: 10,
                nextStartTime: undefined,
                expected: 15,
            },
            {
                label: 'uses nextStartTime directly for normal gaps',
                text: 'Short line',
                startTime: 10,
                nextStartTime: 14,
                expected: 14,
            },
            {
                label: 'clamps long interludes to reading time + 2s when duration > 5s',
                text: 'Hi',
                startTime: 10,
                nextStartTime: 30,
                // text.length = 2 => estimatedReadingTime = 1 => +2 = 3s
                expected: 13,
            },
            {
                label: 'does not clamp gaps of 5s or less even if reading time + 2s is smaller',
                text: 'Hi',
                startTime: 10,
                nextStartTime: 15,
                expected: 15,
            },
            {
                label: 'preserves nextStartTime when next line timestamp is equal to or earlier than current line',
                text: 'Overlap',
                startTime: 20,
                nextStartTime: 18,
                expected: 18,
            },
        ])('$label', ({ text, startTime, nextStartTime, expected }) => {
            expect(estimateLrcLineEndTime(text, startTime, nextStartTime)).toBeCloseTo(expected, 6);
        });
    });
});
