import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PonderStageNodes } from './ponderStageNodes';

// src/components/ponder/PonderChapterTimeline.tsx
// The lesson's one timeline: a bar cut into its chapters. The chapter on screen is the wide
// segment; it fills as the chapter plays and carries a dot for each keyframe. A click on a segment
// goes to that chapter, a click on a dot to that keyframe, and a segment under the pointer or the
// keyboard shows its chapter's name. The fill and the dots are written by the lesson timeline
// (usePonderTimeline) through the node table; how the bar looks and moves is in ponder.css.

const TICK_MIN_SPACING_PX = 24;

/** Computes pixel centers for keyframe ticks within [12, width - 12] so adjacent 24px targets never overlap. */
export const computeSpacedTickPositions = (
    ticks: readonly number[],
    segmentWidth: number,
    minSpacing = TICK_MIN_SPACING_PX,
): number[] => {
    if (ticks.length === 0 || segmentWidth <= 0) return [];
    const half = minSpacing / 2;
    const minX = Math.min(half, segmentWidth / 2);
    const maxX = Math.max(minX, segmentWidth - half);

    const positions = ticks.map(fraction => {
        const clamped = Math.max(0, Math.min(1, fraction));
        return Math.max(minX, Math.min(maxX, clamped * segmentWidth));
    });

    for (let i = 1; i < positions.length; i += 1) {
        if (positions[i] - positions[i - 1] < minSpacing) {
            positions[i] = positions[i - 1] + minSpacing;
        }
    }

    const last = positions.length - 1;
    if (positions[last] > maxX) {
        positions[last] = maxX;
        for (let i = last - 1; i >= 0; i -= 1) {
            if (positions[i + 1] - positions[i] < minSpacing) {
                positions[i] = positions[i + 1] - minSpacing;
            }
        }
        if (positions[0] < minX) {
            for (let i = 0; i < positions.length; i += 1) {
                positions[i] = minX + i * minSpacing;
            }
        }
    }

    return positions;
};

type PonderChapterTimelineProps = {
    /** The chapters' names, in order. */
    chapters: string[];
    /** The chapter on screen. */
    current: number;
    /** Where each keyframe of that chapter sits, 0..1. */
    ticks: number[];
    nodes: PonderStageNodes;
    onSelectChapter: (index: number) => void;
    onSeekToTick: (index: number) => void;
};

const PonderChapterTimeline: React.FC<PonderChapterTimelineProps> = ({
    chapters,
    current,
    ticks,
    nodes,
    onSelectChapter,
    onSeekToTick,
}) => {
    const { t } = useTranslation();
    const currentSegRef = useRef<HTMLDivElement | null>(null);
    const [currentSegWidth, setCurrentSegWidth] = useState(0);
    const widthRef = useRef(0);

    useLayoutEffect(() => {
        const el = currentSegRef.current;
        if (!el) return;
        const measure = (nextRaw: number) => {
            const next = Math.round(nextRaw);
            if (next === widthRef.current) return;
            widthRef.current = next;
            setCurrentSegWidth(next);
        };
        measure(el.getBoundingClientRect().width);
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([entry]) => {
            measure(entry.contentRect.width);
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [current, chapters.length]);

    const tickPositions = useMemo(
        () => computeSpacedTickPositions(ticks, currentSegWidth, TICK_MIN_SPACING_PX),
        [ticks, currentSegWidth],
    );

    return (
        <div className="pd-timeline">
            {chapters.map((name, index) => {
                const isCurrent = index === current;
                const label = `${index + 1} · ${name}`;
                const hasCurrentTicks = isCurrent && ticks.length > 0;
                return (
                    <div
                        key={index}
                        ref={isCurrent ? currentSegRef : undefined}
                        className="pd-seg"
                        data-current={isCurrent || undefined}
                        data-past={index < current || undefined}
                    >
                        {hasCurrentTicks ? (
                            <span className="pd-seg-hit" aria-current="step" />
                        ) : (
                            <button
                                type="button"
                                className="pd-seg-hit"
                                aria-label={label}
                                aria-current={isCurrent ? 'step' : undefined}
                                onClick={() => onSelectChapter(index)}
                            />
                        )}
                        <span className="pd-seg-track">
                            <i
                                ref={isCurrent ? (node => { nodes.progressFill = node; }) : undefined}
                                data-testid={isCurrent ? 'ponder-progress-fill' : undefined}
                                className="pd-seg-fill"
                            />
                        </span>
                        <span aria-hidden="true" className="pd-seg-tip">{label}</span>
                        {isCurrent && ticks.map((fraction, tick) => {
                            const leftStyle = tick < tickPositions.length
                                ? `${tickPositions[tick]}px`
                                : `clamp(12px, ${fraction * 100}%, calc(100% - 12px))`;
                            return (
                                <button
                                    key={tick}
                                    type="button"
                                    ref={node => { nodes.ticks[tick] = node; }}
                                    data-testid="ponder-keyframe-tick"
                                    className="pd-tick"
                                    style={{ left: leftStyle }}
                                    aria-label={t('ponder.seekKeyframe', { index: tick + 1 })}
                                    onClick={() => onSeekToTick(tick)}
                                />
                            );
                        })}
                    </div>
                );
            })}
        </div>
    );
};

export default PonderChapterTimeline;
