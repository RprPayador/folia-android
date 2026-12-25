// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PonderChapterTimeline, { computeSpacedTickPositions } from '@/components/ponder/PonderChapterTimeline';
import { createPonderStageNodes } from '@/components/ponder/ponderStageNodes';

// test/unit/ponder/ponderChapterTimelineA11y.test.ts
// Verifies WCAG 2.2 SC 2.5.8 minimum 24px tick spacing and non-overlapping segment controls in PonderChapterTimeline.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, params?: Record<string, unknown>) => `${key}:${String(params?.index ?? '')}`,
        }),
    };
});

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('computeSpacedTickPositions', () => {
    it('enforces at least 24px center-to-center spacing and clamps edges within [12, width - 12]', () => {
        const denseTicks = [0, 0.01, 0.025, 0.05, 0.5, 0.98, 0.99, 1];
        const positions = computeSpacedTickPositions(denseTicks, 522, 24);

        expect(positions).toHaveLength(denseTicks.length);
        expect(positions[0]).toBeGreaterThanOrEqual(12);
        expect(positions[positions.length - 1]).toBeLessThanOrEqual(522 - 12);
        for (let i = 1; i < positions.length; i += 1) {
            expect(positions[i] - positions[i - 1]).toBeGreaterThanOrEqual(24);
        }
    });

    it('returns an empty list when segmentWidth is non-positive or ticks are empty', () => {
        expect(computeSpacedTickPositions([], 400)).toEqual([]);
        expect(computeSpacedTickPositions([0.1, 0.5], 0)).toEqual([]);
    });
});

describe('PonderChapterTimeline', () => {
    it('avoids rendering an interactive .pd-seg-hit button beneath current chapter keyframe ticks', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const onSelectChapter = vi.fn();
        const onSeekToTick = vi.fn();
        const nodes = createPonderStageNodes();

        act(() => {
            root!.render(
                React.createElement(PonderChapterTimeline, {
                    chapters: ['Intro', 'Stage', 'Outro'],
                    current: 1,
                    ticks: [0.02, 0.04, 0.5, 0.96],
                    nodes,
                    onSelectChapter,
                    onSeekToTick,
                }),
            );
        });

        const segments = Array.from(container.querySelectorAll('.pd-seg'));
        expect(segments).toHaveLength(3);

        // Non-current chapters have interactive button .pd-seg-hit.
        expect(segments[0].querySelector('button.pd-seg-hit')).not.toBeNull();
        expect(segments[2].querySelector('button.pd-seg-hit')).not.toBeNull();

        // Current chapter with ticks renders a non-interactive span instead of an overlapping button.
        expect(segments[1].querySelector('button.pd-seg-hit')).toBeNull();
        expect(segments[1].querySelector('span.pd-seg-hit')?.getAttribute('aria-current')).toBe('step');

        const tickButtons = Array.from(segments[1].querySelectorAll<HTMLButtonElement>('button.pd-tick'));
        expect(tickButtons).toHaveLength(4);
        act(() => {
            tickButtons[2].click();
        });
        expect(onSeekToTick).toHaveBeenCalledWith(2);
        expect(onSelectChapter).not.toHaveBeenCalled();
    });
});
