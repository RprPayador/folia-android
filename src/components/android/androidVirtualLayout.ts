import { useEffect, useLayoutEffect, useState } from 'react';

// src/components/android/androidVirtualLayout.ts
// Shared width measurement and row height helpers for virtualized Android library lists.

const DEFAULT_CONTAINER_WIDTH = 390;
const DEFAULT_VIEWPORT_HEIGHT = 680;
const CARD_META_HEIGHT_PX = 76;

export interface WindowedRange {
    startRow: number;
    endRow: number;
}

/** Computes the visible + overscan row range for a section list/grid inside a shared ancestor scroll container. */
export function computeWindowedRange(
    container: HTMLElement | null,
    scroller: HTMLElement | null,
    rowCount: number,
    rowHeight: number,
    overscan = 4,
): WindowedRange {
    if (rowCount <= 0) return { startRow: 0, endRow: -1 };
    const safeRowHeight = Math.max(1, rowHeight);
    const scrollerHeight = scroller && scroller.clientHeight > 0
        ? scroller.clientHeight
        : DEFAULT_VIEWPORT_HEIGHT;

    let viewTop = 0;
    if (container && scroller && scroller.clientHeight > 0) {
        const containerRect = container.getBoundingClientRect();
        const scrollerRect = scroller.getBoundingClientRect();
        viewTop = scrollerRect.top - containerRect.top;
    }

    const viewBottom = viewTop + scrollerHeight;
    const rawStart = Math.floor(viewTop / safeRowHeight) - overscan;
    const rawEnd = Math.ceil(viewBottom / safeRowHeight) + overscan;
    if (rawEnd < 0 || rawStart >= rowCount) {
        return { startRow: 0, endRow: -1 };
    }
    const startRow = Math.max(0, Math.min(rowCount - 1, rawStart));
    const endRow = Math.max(startRow, Math.min(rowCount - 1, rawEnd));
    return { startRow, endRow };
}

/** Tracks the visible row range of a section container relative to an ancestor scroll container. */
export function useWindowedRange(
    containerRef: React.RefObject<HTMLElement | null>,
    scrollRootRef: React.RefObject<HTMLElement | null>,
    rowCount: number,
    rowHeight: number,
    layoutSignal: string | number,
    overscan = 4,
): WindowedRange {
    const [range, setRange] = useState<WindowedRange>(() => (
        computeWindowedRange(null, null, rowCount, rowHeight, overscan)
    ));

    useLayoutEffect(() => {
        const update = () => {
            const next = computeWindowedRange(
                containerRef.current,
                scrollRootRef.current,
                rowCount,
                rowHeight,
                overscan,
            );
            setRange(prev => (
                prev.startRow === next.startRow && prev.endRow === next.endRow ? prev : next
            ));
        };

        update();
        const scroller = scrollRootRef.current;
        if (!scroller) return undefined;

        scroller.addEventListener('scroll', update, { passive: true });
        let observer: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(update);
            observer.observe(scroller);
            if (containerRef.current) observer.observe(containerRef.current);
        }
        return () => {
            scroller.removeEventListener('scroll', update);
            observer?.disconnect();
        };
    }, [containerRef, layoutSignal, overscan, rowCount, rowHeight, scrollRootRef]);

    return range;
}

/** Measures an element's inner content width (clientWidth minus horizontal padding) via ResizeObserver. */
export function useElementContentWidth(
    ref: React.RefObject<HTMLElement | null>,
    fallbackWidth = DEFAULT_CONTAINER_WIDTH,
): number {
    const [width, setWidth] = useState<number>(fallbackWidth);

    useEffect(() => {
        const element = ref.current;
        if (!element) return;

        const measure = () => {
            const clientWidth = element.clientWidth;
            if (clientWidth <= 0) return;
            const style = typeof getComputedStyle === 'function' ? getComputedStyle(element) : null;
            const padLeft = style ? parseFloat(style.paddingLeft) || 0 : 0;
            const padRight = style ? parseFloat(style.paddingRight) || 0 : 0;
            const next = Math.max(120, Math.round(clientWidth - padLeft - padRight));
            setWidth(prev => (prev === next ? prev : next));
        };

        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);

    return width;
}

/** Computes the vertical height (px) of one gallery card grid row (1:1 square cover + text metadata + row gap). */
export function computeGalleryGridRowHeight(
    contentWidth: number,
    columns: number,
    viewportWidth?: number,
): number {
    const safeColumns = Math.max(1, columns);
    const vw = viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : contentWidth);
    const colGap = Math.max(12, Math.min(24, vw * 0.014));
    const rowGap = Math.max(20, Math.min(28, vw * 0.018));
    const cardWidth = Math.max(80, (contentWidth - colGap * (safeColumns - 1)) / safeColumns);
    return Math.ceil(cardWidth + CARD_META_HEIGHT_PX + rowGap);
}

/** Numeric bottom clearance (px) matching computeStreamingBottomPadding for virtualized bottom spacer rows. */
export function computeStreamingBottomPaddingPx({
    hasMiniPlayer,
    useLeftRail,
}: {
    hasMiniPlayer: boolean;
    useLeftRail: boolean;
}): number {
    if (useLeftRail) {
        return hasMiniPlayer ? 80 : 28;
    }
    return hasMiniPlayer ? 118 : 58;
}

/** Splits a flat array into fixed-size rows for virtualized multi-column grids. */
export function chunkItemsIntoRows<T>(items: readonly T[], columns: number): T[][] {
    const safeColumns = Math.max(1, columns);
    const rows: T[][] = [];
    for (let i = 0; i < items.length; i += safeColumns) {
        rows.push(items.slice(i, i + safeColumns));
    }
    return rows;
}
