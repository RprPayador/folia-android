import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { animate, type MotionValue } from 'framer-motion';
import {
    applyHexCardFrameStyles,
    computeHexCardFrame,
    type HexCardFrameOptions,
    type HexCardFrameStyleCache,
} from './hexCardTransform';
import type { HexGridCoord } from './hexViewport';
import {
    computeHexDragBounds,
    computeHexWheelTarget,
    type HexDragBounds,
    type HexViewportSize,
    type HexWheelPoint,
} from './hexViewportInteraction';

// Coordinates hex grid drag bounds, wheel panning, centering animations, deferred focus commits, and style-cached rAF frame updates.
export interface UseHexViewportMotionOptions {
    containerRef: RefObject<HTMLDivElement | null>;
    containerSize: HexViewportSize;
    spacingX: number;
    spacingY: number;
    baseCoords: readonly HexGridCoord[];
    itemCount: number;
    dragX: MotionValue<number>;
    dragY: MotionValue<number>;
    renderedIndexesRef: RefObject<number[]>;
    updateRenderedIndexesForViewport: (dx: number, dy: number, force?: boolean) => void;
    cardFrameOptions: HexCardFrameOptions;
    focusedIndexRef: RefObject<number>;
    canWheel?: boolean;
    syncRenderedIndexesImmediately?: boolean;
}

export interface UseHexViewportMotionResult {
    dragBounds: HexDragBounds;
    wheelTargetRef: RefObject<HexWheelPoint>;
    focusedIndex: number;
    setFocusedIndex: React.Dispatch<React.SetStateAction<number>>;
    pendingFocusCommitTimeoutRef: RefObject<ReturnType<typeof setTimeout> | null>;
    cancelPendingFocusCommit: () => void;
    commitFocusedIndex: (index?: number) => void;
    scheduleFocusedIndexCommit: (delayMs?: number) => void;
    centerOnIndex: (index: number, snap?: boolean) => void;
    cardWrapperRefs: RefObject<(HTMLDivElement | null)[]>;
    cardFrameStyleCachesRef: RefObject<(HexCardFrameStyleCache | undefined)[]>;
}

const WHEEL_SPRING = { type: 'spring', stiffness: 560, damping: 48, mass: 0.65 } as const;
const CENTER_SPRING = { type: 'spring', stiffness: 220, damping: 28 } as const;

export const useHexViewportMotion = ({
    containerRef,
    containerSize,
    spacingX,
    spacingY,
    baseCoords,
    itemCount,
    dragX,
    dragY,
    renderedIndexesRef,
    updateRenderedIndexesForViewport,
    cardFrameOptions,
    focusedIndexRef,
    canWheel = true,
    syncRenderedIndexesImmediately = false,
}: UseHexViewportMotionOptions): UseHexViewportMotionResult => {
    const [focusedIndex, setFocusedIndex] = useState(focusedIndexRef.current);
    const pendingFocusCommitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const wheelTargetRef = useRef<HexWheelPoint>({ x: dragX.get(), y: dragY.get() });
    const cardWrapperRefs = useRef<(HTMLDivElement | null)[]>([]);
    const cardFrameStyleCachesRef = useRef<(HexCardFrameStyleCache | undefined)[]>([]);

    const dragBounds = useMemo(
        () => computeHexDragBounds(baseCoords, containerSize, spacingX, spacingY),
        [baseCoords, containerSize, spacingX, spacingY],
    );

    const cancelPendingFocusCommit = useCallback(() => {
        if (pendingFocusCommitTimeoutRef.current) {
            clearTimeout(pendingFocusCommitTimeoutRef.current);
            pendingFocusCommitTimeoutRef.current = null;
        }
    }, []);

    const commitFocusedIndex = useCallback((index = focusedIndexRef.current) => {
        cancelPendingFocusCommit();

        const safeIndex = Math.max(0, Math.min(index, Math.max(itemCount - 1, 0)));
        focusedIndexRef.current = safeIndex;
        setFocusedIndex((prev) => (prev === safeIndex ? prev : safeIndex));
    }, [cancelPendingFocusCommit, focusedIndexRef, itemCount]);

    const scheduleFocusedIndexCommit = useCallback((delayMs = 180) => {
        cancelPendingFocusCommit();

        pendingFocusCommitTimeoutRef.current = setTimeout(() => {
            pendingFocusCommitTimeoutRef.current = null;
            commitFocusedIndex();
        }, delayMs);
    }, [cancelPendingFocusCommit, commitFocusedIndex]);

    useEffect(() => cancelPendingFocusCommit, [cancelPendingFocusCommit]);

    // Keep the wheel target synced with drags and programmatic camera shifts.
    useEffect(() => {
        const syncWheelTarget = () => {
            wheelTargetRef.current = { x: dragX.get(), y: dragY.get() };
        };
        const unsubX = dragX.on('change', syncWheelTarget);
        const unsubY = dragY.on('change', syncWheelTarget);
        return () => {
            unsubX();
            unsubY();
        };
    }, [dragX, dragY]);

    const centerOnIndex = useCallback((index: number, snap = true) => {
        if (index < 0 || index >= baseCoords.length) return;
        const targetX = -baseCoords[index].baseX;
        const targetY = -baseCoords[index].baseY;

        commitFocusedIndex(index);
        updateRenderedIndexesForViewport(targetX, targetY, true);

        if (snap) {
            animate(dragX, targetX, CENTER_SPRING);
            animate(dragY, targetY, CENTER_SPRING);
        } else {
            dragX.set(targetX);
            dragY.set(targetY);
        }
    }, [baseCoords, commitFocusedIndex, dragX, dragY, updateRenderedIndexesForViewport]);

    const handleViewportWheel = useCallback((event: WheelEvent) => {
        if (!canWheel || itemCount === 0 || event.ctrlKey) return;
        if (event.target instanceof Element && event.target.closest('[data-wheel-scroll-region]')) return;

        event.preventDefault();
        const nextTarget = computeHexWheelTarget({
            currentTarget: wheelTargetRef.current,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            deltaMode: event.deltaMode,
            shiftKey: event.shiftKey,
            containerHeight: containerSize.height,
            dragBounds,
        });
        wheelTargetRef.current = nextTarget;

        animate(dragX, nextTarget.x, WHEEL_SPRING);
        animate(dragY, nextTarget.y, WHEEL_SPRING);
        scheduleFocusedIndexCommit(240);
    }, [
        canWheel,
        containerSize.height,
        dragBounds,
        dragX,
        dragY,
        itemCount,
        scheduleFocusedIndexCommit,
    ]);

    useEffect(() => {
        const element = containerRef.current;
        if (!element) return;

        element.addEventListener('wheel', handleViewportWheel, { passive: false });
        return () => element.removeEventListener('wheel', handleViewportWheel);
    }, [containerRef, handleViewportWheel]);

    // Single centralized rAF loop: subscribes to dragX/dragY once and writes only changed styles.
    useEffect(() => {
        let rafId: number | null = null;

        const update = () => {
            if (rafId !== null) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                const dx = dragX.get();
                const dy = dragY.get();
                updateRenderedIndexesForViewport(dx, dy);

                let closestIdx = focusedIndexRef.current;
                let minDistSq = Infinity;
                const activeIndexes = renderedIndexesRef.current;

                for (let activeIndex = 0; activeIndex < activeIndexes.length; activeIndex++) {
                    const i = activeIndexes[activeIndex];
                    if (i < 0 || i >= baseCoords.length) continue;
                    const coord = baseCoords[i];
                    const frame = computeHexCardFrame(coord, dx, dy, cardFrameOptions);

                    if (frame.distanceSq < minDistSq) {
                        minDistSq = frame.distanceSq;
                        closestIdx = i;
                    }

                    const el = cardWrapperRefs.current[i];
                    if (!el) continue;
                    const cache = cardFrameStyleCachesRef.current[i] ?? {};
                    cardFrameStyleCachesRef.current[i] = cache;
                    applyHexCardFrameStyles(el, frame, cache);
                }

                // Keep continuous focus out of React state during drag frames.
                focusedIndexRef.current = closestIdx;
            });
        };

        if (syncRenderedIndexesImmediately) {
            updateRenderedIndexesForViewport(dragX.get(), dragY.get());
        }
        update();

        const unsubX = dragX.on('change', update);
        const unsubY = dragY.on('change', update);
        return () => {
            unsubX();
            unsubY();
            if (rafId !== null) cancelAnimationFrame(rafId);
        };
    }, [
        baseCoords,
        cardFrameOptions,
        dragX,
        dragY,
        focusedIndexRef,
        renderedIndexesRef,
        syncRenderedIndexesImmediately,
        updateRenderedIndexesForViewport,
    ]);

    return {
        dragBounds,
        wheelTargetRef,
        focusedIndex,
        setFocusedIndex,
        pendingFocusCommitTimeoutRef,
        cancelPendingFocusCommit,
        commitFocusedIndex,
        scheduleFocusedIndexCommit,
        centerOnIndex,
        cardWrapperRefs,
        cardFrameStyleCachesRef,
    };
};
