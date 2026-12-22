import { useEffect, useState } from 'react';

// src/components/android/androidVirtualLayout.ts
// Shared width measurement and row height helpers for react-window virtualized Android library lists.

const DEFAULT_CONTAINER_WIDTH = 390;
const CARD_META_HEIGHT_PX = 76;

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
