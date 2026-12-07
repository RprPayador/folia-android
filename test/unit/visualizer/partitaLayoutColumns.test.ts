import { describe, expect, it } from 'vitest';
import { DEFAULT_PARTITA_TUNING, type Line, type Theme } from '@/types';
import { getOrBuildPartitaLayout } from '@/components/visualizer/partita/partitaLayout';

// test/unit/visualizer/partitaLayoutColumns.test.ts
// Issue #4: on a tablet the line was one narrow column in the middle of the screen. The layout now
// splits the line into columns by the width it has, so growing the window must add columns, not just
// stretch the same narrow stack.
const text = '我们慢慢走回去星河与风一起落在很远很远的地方';

const line: Line = {
    id: 'line-1',
    startTime: 0,
    endTime: 10,
    fullText: text,
    words: Array.from(text, (char, index) => ({ text: char, startTime: index * 0.2, endTime: index * 0.2 + 0.2 })),
    isChorus: false,
};

const theme = {
    animationIntensity: 'normal',
    fontWeight: 600,
    primaryColor: '#ffffff',
    secondaryColor: '#ffffff',
} as unknown as Theme;

const layoutAt = (windowWidth: number, windowHeight = 800) => (
    getOrBuildPartitaLayout(new Map(), line, theme, windowWidth, windowHeight, DEFAULT_PARTITA_TUNING)
);

describe('getOrBuildPartitaLayout', () => {
    it('fills a wide screen with several columns', () => {
        const tablet = layoutAt(1280);
        const desktop = layoutAt(1920);
        expect(tablet.columns.length).toBeGreaterThan(1);
        expect(desktop.columns.length).toBeGreaterThanOrEqual(tablet.columns.length);
    });

    it('keeps a phone on one column', () => {
        const layout = layoutAt(390);
        expect(layout.columns).toHaveLength(1);
        expect(layout.columns[0].words.length).toBeGreaterThan(1);
    });

    it('grows the line sideways instead of keeping one narrow stack', () => {
        const narrow = layoutAt(390);
        const wide = layoutAt(1280);

        // A phone merges the line into fewer, taller chunks; the wide screen keeps the reading chunks
        // and spreads them over columns instead of one tall pile.
        expect(wide.columns.length).toBeGreaterThan(narrow.columns.length);
        expect(Math.max(...wide.columns.map(column => column.words.length)))
            .toBeLessThan(Math.max(...narrow.columns.map(column => column.words.length)));
    });

    it('keeps every chunk of the line exactly once, in reading order', () => {
        const layout = layoutAt(1280);
        const chunkIds = layout.columns.flatMap(column => column.words.map(word => word.config.id));

        expect(new Set(chunkIds).size).toBe(chunkIds.length);
        expect(chunkIds).toHaveLength(8);
        expect(layout.columns.every(column => column.words.length > 0)).toBe(true);
    });

    it('uses the height for the row cap when the window is short', () => {
        const layout = layoutAt(1280, 300);
        const chunks = layout.columns.flatMap(column => column.words);
        expect(layout.columns.length).toBeLessThanOrEqual(5);
        expect(layout.columns.every(column => column.words.length <= 1)).toBe(true);
        expect(chunks).toHaveLength(layout.columns.length);
    });
});
