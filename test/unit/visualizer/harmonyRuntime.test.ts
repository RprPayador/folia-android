import { describe, expect, it } from 'vitest';
import type { Line, LyricBackgroundVocal } from '@/types';
import {
    getLineBackgroundVocals,
    getLyricsBackgroundVocals,
    resolveHarmonyAlternateText,
    resolveHarmonySnapshot,
    resolveHarmonySnapshotFromVocals,
} from '@/components/visualizer/harmonyRuntime';

// test/unit/visualizer/harmonyRuntime.test.ts
// Covers the discrete top-overlay state for TTML background vocals.

const vocal: LyricBackgroundVocal = {
    text: 'echoes now',
    startTime: 2,
    endTime: 4,
    words: [
        { text: 'echoes', startTime: 2, endTime: 2.8 },
        { text: 'now', startTime: 3, endTime: 4 },
    ],
    translation: '回声此刻',
    romanization: 'huí shēng cǐ kè',
};

const line: Line = {
    fullText: 'Main line',
    startTime: 1,
    endTime: 5,
    words: [],
    backgroundVocal: vocal,
};

describe('harmony runtime', () => {
    it('keeps legacy singular background vocals compatible', () => {
        expect(getLineBackgroundVocals(line)).toEqual([vocal]);
    });

    it('only exposes vocals inside their own time window', () => {
        expect(resolveHarmonySnapshot(line, 1.99).lines).toEqual([]);
        expect(resolveHarmonySnapshot(line, 2).lines).toHaveLength(1);
        expect(resolveHarmonySnapshot(line, 4).lines).toHaveLength(1);
        expect(resolveHarmonySnapshot(line, 4.01).lines).toEqual([]);
    });

    it('preserves whitespace and changes only at word boundaries', () => {
        const firstWord = resolveHarmonySnapshot(line, 2.4);
        const gap = resolveHarmonySnapshot(line, 2.9);
        const secondWord = resolveHarmonySnapshot(line, 3.2);

        expect(firstWord.lines[0].tokens.map(token => token.text).join('')).toBe(vocal.text);
        expect(firstWord.lines[0].tokens.map(token => token.status)).toEqual(['active', 'static', 'waiting']);
        expect(gap.lines[0].tokens.map(token => token.status)).toEqual(['passed', 'static', 'waiting']);
        expect(secondWord.lines[0].tokens.map(token => token.status)).toEqual(['passed', 'static', 'active']);
        expect(firstWord.signature).not.toBe(gap.signature);
        expect(gap.signature).not.toBe(secondWord.signature);
    });

    it('supports multiple concurrent vocals in stable start-time order', () => {
        const later = { ...vocal, text: 'later', startTime: 2.5, words: [] };
        const multiLine: Line = {
            ...line,
            backgroundVocal: undefined,
            backgroundVocals: [later, vocal],
        };

        expect(resolveHarmonySnapshot(multiLine, 3).lines.map(entry => entry.vocal.text))
            .toEqual(['echoes now', 'later']);
    });

    it('keeps a harmony visible after its owning main line has ended', () => {
        const trailingVocal = { ...vocal, startTime: 4, endTime: 6 };
        const lines: Line[] = [
            { ...line, endTime: 5, backgroundVocal: trailingVocal },
            { ...line, fullText: 'Next line', startTime: 5, endTime: 7, backgroundVocal: undefined },
        ];
        const vocals = getLyricsBackgroundVocals(lines);

        expect(resolveHarmonySnapshotFromVocals(vocals, 5.5).lines[0]?.vocal).toBe(trailingVocal);
    });

    it('resolves harmony translation and romanization through the subtitle mode', () => {
        expect(resolveHarmonyAlternateText(vocal, 'translation')).toBe('回声此刻');
        expect(resolveHarmonyAlternateText(vocal, 'romanization')).toBe('huí shēng cǐ kè');
        expect(resolveHarmonyAlternateText(vocal, 'none')).toBeNull();
    });

    it('short-circuits empty and whitespace-only vocals to a shared empty snapshot', () => {
        const emptyA = resolveHarmonySnapshotFromVocals([], 1.5);
        const emptyB = resolveHarmonySnapshotFromVocals([], 2.5);
        expect(emptyA).toBe(emptyB);
        expect(emptyA.lines).toEqual([]);
        expect(emptyA.signature).toBe('');

        const whitespaceVocals: LyricBackgroundVocal[] = [
            { text: '   \t\n ', startTime: 0, endTime: 10, words: [] },
        ];
        const wsA = resolveHarmonySnapshotFromVocals(whitespaceVocals, 2);
        const wsB = resolveHarmonySnapshotFromVocals(whitespaceVocals, 5);
        expect(wsA).toBe(emptyA);
        expect(wsB).toBe(emptyA);
    });

    it('returns identical snapshot references on steady frames and updates at exact boundaries', () => {
        const vocals = [vocal];
        const beforeA = resolveHarmonySnapshotFromVocals(vocals, 0.5);
        const beforeB = resolveHarmonySnapshotFromVocals(vocals, 1.999);
        expect(beforeA).toBe(beforeB);
        expect(beforeA.lines).toEqual([]);

        // Exact vocal start & first word active [2, 2.8]
        const atStart = resolveHarmonySnapshotFromVocals(vocals, 2);
        const midFirst = resolveHarmonySnapshotFromVocals(vocals, 2.4);
        const atFirstEnd = resolveHarmonySnapshotFromVocals(vocals, 2.8);
        expect(midFirst).toBe(atStart);
        expect(atFirstEnd).toBe(atStart);
        expect(atStart.lines[0].tokens.map(token => token.status)).toEqual(['active', 'static', 'waiting']);

        // Gap between words (2.8, 3)
        const gapA = resolveHarmonySnapshotFromVocals(vocals, 2.801);
        const gapB = resolveHarmonySnapshotFromVocals(vocals, 2.999);
        expect(gapA).not.toBe(atStart);
        expect(gapB).toBe(gapA);
        expect(gapA.lines[0].tokens.map(token => token.status)).toEqual(['passed', 'static', 'waiting']);

        // Second word active [3, 4]
        const secondStart = resolveHarmonySnapshotFromVocals(vocals, 3);
        const secondEnd = resolveHarmonySnapshotFromVocals(vocals, 4);
        expect(secondStart).not.toBe(gapA);
        expect(secondEnd).toBe(secondStart);
        expect(secondStart.lines[0].tokens.map(token => token.status)).toEqual(['passed', 'static', 'active']);

        // After vocal ends (> 4)
        const afterA = resolveHarmonySnapshotFromVocals(vocals, 4.001);
        const afterB = resolveHarmonySnapshotFromVocals(vocals, 10);
        expect(afterA).toBe(afterB);
        expect(afterA.lines).toEqual([]);
    });

    it('invalidates the monotonic cursor cleanly on backward seeks and overlapping vocals', () => {
        const first: LyricBackgroundVocal = {
            text: 'first echo',
            startTime: 1,
            endTime: 5,
            words: [
                { text: 'first', startTime: 1, endTime: 2.5 },
                { text: 'echo', startTime: 3, endTime: 5 },
            ],
        };
        const second: LyricBackgroundVocal = {
            text: 'second',
            startTime: 2,
            endTime: 4,
            words: [{ text: 'second', startTime: 2, endTime: 4 }],
        };
        const third: LyricBackgroundVocal = {
            text: 'third',
            startTime: 6,
            endTime: 8,
            words: [{ text: 'third', startTime: 6, endTime: 8 }],
        };
        // Intentionally unsorted input
        const vocals = [third, second, first];

        // Forward sweep past all vocals
        expect(resolveHarmonySnapshotFromVocals(vocals, 1.5).lines.map(e => e.vocal.text)).toEqual(['first echo']);
        expect(resolveHarmonySnapshotFromVocals(vocals, 3.5).lines.map(e => e.vocal.text)).toEqual(['first echo', 'second']);
        expect(resolveHarmonySnapshotFromVocals(vocals, 7).lines.map(e => e.vocal.text)).toEqual(['third']);
        expect(resolveHarmonySnapshotFromVocals(vocals, 9).lines).toEqual([]);

        // Backward seek into overlapping region
        const sought = resolveHarmonySnapshotFromVocals(vocals, 2.2);
        expect(sought.lines.map(e => e.vocal.text)).toEqual(['first echo', 'second']);
        expect(sought.lines[0].tokens.map(t => t.status)).toEqual(['active', 'static', 'waiting']);
        expect(sought.lines[1].tokens.map(t => t.status)).toEqual(['active']);

        // Backward seek to before everything
        expect(resolveHarmonySnapshotFromVocals(vocals, 0.2).lines).toEqual([]);
    });
});
