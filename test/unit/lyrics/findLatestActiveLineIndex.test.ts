import { describe, expect, it } from 'vitest';
import type { Line, LyricData } from '@/types';
import { findLatestActiveLineIndex } from '@/utils/appPlaybackHelpers';

// Verifies that the indexed & interval-cached findLatestActiveLineIndex matches the naive reverse scan on all edges.

const referenceFindLatestActiveLineIndex = (lines: LyricData['lines'], time: number): number => {
    if (!Number.isFinite(time)) {
        return -1;
    }
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index];
        if (!line || time < line.startTime) {
            continue;
        }
        if (time <= (line.renderHints?.renderEndTime ?? line.endTime)) {
            return index;
        }
    }
    return -1;
};

const makeLine = (
    startTime: number,
    endTime: number,
    renderEndTime?: number,
): Line => ({
    words: [],
    startTime,
    endTime,
    fullText: `${startTime}-${endTime}`,
    ...(renderEndTime !== undefined
        ? {
            renderHints: {
                rawDuration: Math.max(endTime - startTime, 0),
                renderEndTime,
                timingClass: 'normal',
                lineTransitionMode: 'normal',
                wordRevealMode: 'normal',
            },
        }
        : {}),
});

const assertMatchesReference = (lines: LyricData['lines'], times: number[]) => {
    for (const time of times) {
        expect(findLatestActiveLineIndex(lines, time), `time=${time}`).toBe(
            referenceFindLatestActiveLineIndex(lines, time),
        );
    }
};

describe('findLatestActiveLineIndex', () => {
    it('returns -1 for empty arrays and non-finite times', () => {
        const empty: Line[] = [];
        expect(findLatestActiveLineIndex(empty, 0)).toBe(-1);
        expect(findLatestActiveLineIndex(empty, 10)).toBe(-1);

        const lines = [makeLine(1, 5), makeLine(6, 10)];
        expect(findLatestActiveLineIndex(lines, Number.NaN)).toBe(-1);
        expect(findLatestActiveLineIndex(lines, Number.POSITIVE_INFINITY)).toBe(-1);
        expect(findLatestActiveLineIndex(lines, Number.NEGATIVE_INFINITY)).toBe(-1);
        // Subsequent valid query still works after non-finite queries.
        expect(findLatestActiveLineIndex(lines, 3)).toBe(0);
    });

    it('handles intro, interlude, outro, and exact startTime/endTime boundaries', () => {
        const lines = [
            makeLine(5, 10),
            makeLine(15, 20),
            makeLine(25, 30),
        ];

        const probes = [
            -10, -0.001, 0, 4.9999, 5, 5.0001, 7.5, 9.9999, 10, 10.0001,
            12.5, 14.9999, 15, 17, 20, 20.0001, 22, 24.9999, 25, 30, 30.0001, 100,
        ];

        // Forward pass (hits interval cache across consecutive frames)
        assertMatchesReference(lines, probes);
        // Reverse pass (tests lower-bound open/closed precision)
        assertMatchesReference(lines, [...probes].reverse());
    });

    it('respects renderHints.renderEndTime when extending, shortening, or zeroing endTime', () => {
        const lines = [
            makeLine(2, 4, 7),
            makeLine(8, 14, 11),
            makeLine(12, 15, 0),
            makeLine(16, 20, 20),
        ];

        const probes = [
            1.99, 2, 4, 4.01, 6.99, 7, 7.01,
            7.99, 8, 10.99, 11, 11.01, 12, 13.5, 15, 15.99, 16, 20, 20.01,
        ];

        assertMatchesReference(lines, probes);
        assertMatchesReference(lines, [...probes].reverse());
    });

    it('handles overlapping lines where a long line wraps short lines and resumes afterward', () => {
        const lines = [
            makeLine(0, 20),      // long outer line
            makeLine(3, 6),       // inner short line 1
            makeLine(5, 8),       // overlapping inner short line 2
            makeLine(10, 12),     // inner short line 3
            makeLine(20, 25),     // starts exactly at long line's endTime (effectiveEnd === nextStart)
        ];

        const probes = [
            -1, 0, 1, 2.999, 3, 4.999, 5, 6, 6.001, 7.999, 8, 8.001,
            9.999, 10, 11, 12, 12.001, 15, 19.999, 20, 20.001, 25, 25.001,
        ];

        // Forward sequential scan
        assertMatchesReference(lines, probes);
        // Reverse sequential scan
        assertMatchesReference(lines, [...probes].reverse());
        // Direct jump to fallback region (12..20) then exact nextStart (20)
        expect(findLatestActiveLineIndex(lines, 14)).toBe(0);
        expect(findLatestActiveLineIndex(lines, 19.999999)).toBe(0);
        expect(findLatestActiveLineIndex(lines, 20)).toBe(4);
        // Jump back into fallback region then exact short-line end (12)
        expect(findLatestActiveLineIndex(lines, 13)).toBe(0);
        expect(findLatestActiveLineIndex(lines, 12)).toBe(3);
    });

    it('handles multiple lines sharing the same startTime including zero-duration lines', () => {
        const lines = [
            makeLine(5, 12),
            makeLine(5, 8),
            makeLine(5, 5),
            makeLine(10, 14),
        ];

        const probes = [
            4.999, 5, 5.001, 7.999, 8, 8.001, 9.999, 10, 10.001, 12, 14, 14.001,
        ];

        assertMatchesReference(lines, probes);
        assertMatchesReference(lines, [...probes].reverse());
        // Specifically verify cache invalidation when seeking from (5, 8] back to exact 5
        expect(findLatestActiveLineIndex(lines, 6)).toBe(1);
        expect(findLatestActiveLineIndex(lines, 5)).toBe(2);
    });

    it('matches reference across 60fps forward playback, random seeks, and alternating dual-consumer queries', () => {
        const lines: Line[] = [];
        for (let i = 0; i < 200; i += 1) {
            const start = i * 1.5;
            const end = i % 7 === 0 ? start + 4.2 : start + 1.2;
            const renderEnd = i % 5 === 0 ? end + 0.4 : undefined;
            lines.push(makeLine(start, end, renderEnd));
        }

        // 60fps-like forward sweep across intro, overlaps, gaps, and outro
        for (let frame = -60; frame <= 18_500; frame += 1) {
            const time = frame / 60;
            expect(findLatestActiveLineIndex(lines, time)).toBe(
                referenceFindLatestActiveLineIndex(lines, time),
            );
        }

        // Deterministic PRNG random seeks + alternating queries on the same array
        let seed = 0x12345678;
        const nextRand = () => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 0x100000000;
        };

        for (let step = 0; step < 1000; step += 1) {
            const tMain = nextRand() * 320 - 5;
            const tPreview = nextRand() * 320 - 5;
            expect(findLatestActiveLineIndex(lines, tMain)).toBe(
                referenceFindLatestActiveLineIndex(lines, tMain),
            );
            expect(findLatestActiveLineIndex(lines, tPreview)).toBe(
                referenceFindLatestActiveLineIndex(lines, tPreview),
            );
        }
    });

    it('safely falls back to reverse linear scan for unsorted, sparse, or non-finite line data', () => {
        const unsorted = [
            makeLine(10, 15),
            makeLine(2, 6),
            makeLine(8, 12),
            makeLine(5, 11),
        ];

        assertMatchesReference(unsorted, [-1, 0, 2, 5, 6, 8, 10, 11, 12, 15, 16]);

        const sparse = [makeLine(1, 4), undefined as unknown as Line, makeLine(5, 9)];
        assertMatchesReference(sparse, [0, 1, 3, 4, 4.5, 5, 7, 9, 10]);

        const withNaN = [makeLine(1, Number.NaN), makeLine(2, 6)];
        assertMatchesReference(withNaN, [0, 1, 2, 4, 6, 7]);
    });

    it('rebuilds the cached index when lines array length mutates in place', () => {
        const lines = [makeLine(0, 5), makeLine(10, 15)];

        // Warm the cache on the gap (5, 10)
        expect(findLatestActiveLineIndex(lines, 7)).toBe(-1);

        // Push a new line covering 6..9 (out-of-order after 10 -> triggers fallback on rebuild)
        lines.push(makeLine(6, 9));
        expect(findLatestActiveLineIndex(lines, 7)).toBe(2);

        // Pop it back -> length changes again, sorted index rebuilt
        lines.pop();
        expect(findLatestActiveLineIndex(lines, 7)).toBe(-1);
        expect(findLatestActiveLineIndex(lines, 12)).toBe(1);

        // Append a sorted line at the end
        lines.push(makeLine(20, 25));
        expect(findLatestActiveLineIndex(lines, 22)).toBe(2);
    });

    it('keeps independent caches for separate lines array references', () => {
        const mainLines = [makeLine(0, 10), makeLine(10, 20)];
        const incomingLines = [makeLine(0, 5), makeLine(5, 12)];

        expect(findLatestActiveLineIndex(mainLines, 8)).toBe(0);
        expect(findLatestActiveLineIndex(incomingLines, 8)).toBe(1);
        expect(findLatestActiveLineIndex(mainLines, 9)).toBe(0);
        expect(findLatestActiveLineIndex(incomingLines, 4)).toBe(0);
    });
});
