import { describe, expect, it } from 'vitest';
import { DEFAULT_PARTITA_TUNING, type Line, type Theme } from '@/types';
import { buildPartitaLayoutCacheKey } from '@/components/visualizer/partita/partitaLayout';

// test/unit/visualizer/partitaLayoutCacheKey.test.ts
// Partita keeps built columns in a Map bounded only by an LRU, so anything that changes the
// layout has to change the key or a line already on screen keeps its stale columns.
const line = (fullText: string, wordSegments?: string[]): Line => ({
    id: 'line-1',
    startTime: 0,
    endTime: 4,
    fullText,
    words: Array.from(fullText, (text, index) => ({ text, startTime: index, endTime: index + 1 })),
    isChorus: false,
    wordSegments,
});

const theme = { animationIntensity: 'calm', fontWeight: 600 } as unknown as Theme;

const key = (source: Line, windowWidth = 1280) => buildPartitaLayoutCacheKey(source, theme, windowWidth, 900, DEFAULT_PARTITA_TUNING);

describe('buildPartitaLayoutCacheKey', () => {
    it('separates a saved word segmentation from the default split', () => {
        expect(key(line('把回忆拼好给你', ['把', '回忆', '拼好', '给', '你'])))
            .not.toBe(key(line('把回忆拼好给你')));
    });

    it('separates two segmentations of the same line', () => {
        expect(key(line('把回忆拼好给你', ['把回忆', '拼好', '给你'])))
            .not.toBe(key(line('把回忆拼好给你', ['把', '回忆', '拼好', '给', '你'])));
    });

    it('separates a moved boundary that keeps the segment count', () => {
        expect(key(line('把回忆拼好给你', ['把', '回忆拼', '好', '给', '你'])))
            .not.toBe(key(line('把回忆拼好给你', ['把', '回忆', '拼好', '给', '你'])));
    });

    it('stays stable for the same line and segmentation', () => {
        expect(key(line('把回忆', ['把', '回忆']))).toBe(key(line('把回忆', ['把', '回忆'])));
    });

    it('separates a phone from a wide screen, so the columns are rebuilt at the new width', () => {
        expect(key(line('把回忆拼好给你'), 390)).not.toBe(key(line('把回忆拼好给你'), 1280));
    });
});
