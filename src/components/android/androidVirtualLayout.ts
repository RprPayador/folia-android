import { useLayoutEffect, useState } from 'react';
import { ANDROID_INSETS_CHANGED_EVENT } from '../../utils/android/nativePlugin';

// src/components/android/androidVirtualLayout.ts
// Shared width measurement and row height helpers for virtualized Android library lists.

const DEFAULT_CONTAINER_WIDTH = 390;
const DEFAULT_VIEWPORT_HEIGHT = 680;
const CARD_META_HEIGHT_PX = 84;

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

/**
 * Measures an element's inner content width (clientWidth minus horizontal padding) via ResizeObserver.
 * Accepts the DOM node directly (from a callback ref / state) so late-mounted or swapped containers
 * are always observed immediately before paint.
 */
export function useElementContentWidth(
    element: HTMLElement | null,
    fallbackWidth = DEFAULT_CONTAINER_WIDTH,
): number {
    const [width, setWidth] = useState<number>(fallbackWidth);

    useLayoutEffect(() => {
        if (!element) return undefined;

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
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [element]);

    return width;
}

/** Matches androidLibrary.css `.android-gallery-grid` row-gap: clamp(20px, 1.8vw, 28px). */
export function computeGalleryGridRowGap(viewportWidth?: number): number {
    const vw = viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : DEFAULT_CONTAINER_WIDTH);
    return Math.max(20, Math.min(28, vw * 0.018));
}

/** Matches androidLibrary.css `--android-gutter`: clamp(14px, 3vw, 42px). */
export function computeGalleryGridGutter(viewportWidth?: number): number {
    const vw = viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : DEFAULT_CONTAINER_WIDTH);
    return Math.max(14, Math.min(42, vw * 0.03));
}

/** Computes the estimated vertical stride (px) of one gallery card grid row (1:1 square cover + text metadata + row gap). */
export function computeGalleryGridRowHeight(
    contentWidth: number,
    columns: number,
    viewportWidth?: number,
): number {
    const safeColumns = Math.max(1, columns);
    const vw = viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : contentWidth);
    const colGap = Math.max(12, Math.min(24, vw * 0.014));
    const rowGap = computeGalleryGridRowGap(vw);
    const cardWidth = Math.max(80, (contentWidth - colGap * (safeColumns - 1)) / safeColumns);
    return Math.ceil(cardWidth + CARD_META_HEIGHT_PX + rowGap);
}

/** Reads the tallest rendered `.android-gallery-grid` row height and computed CSS row-gap inside a container. */
export function measureGalleryGridRowMetrics(
    container: HTMLElement | null,
): { cardHeight: number; rowGap: number } | null {
    if (!container) return null;
    const grids = container.querySelectorAll<HTMLElement>('.android-gallery-grid');
    let maxCardHeight = 0;
    let measuredRowGap = 0;
    for (let i = 0; i < grids.length; i += 1) {
        const grid = grids[i];
        const height = grid.getBoundingClientRect().height;
        if (height > maxCardHeight) {
            maxCardHeight = height;
        }
        if (measuredRowGap === 0 && typeof getComputedStyle === 'function') {
            const parsedGap = parseFloat(getComputedStyle(grid).rowGap);
            if (Number.isFinite(parsedGap) && parsedGap > 0) {
                measuredRowGap = parsedGap;
            }
        }
    }
    if (maxCardHeight <= 0) return null;
    return { cardHeight: maxCardHeight, rowGap: measuredRowGap };
}

/**
 * Measures real rendered `.android-gallery-grid` row heights (including WebView font metrics and
 * system font-size scaling) and returns a pixel-accurate row stride + row gap, falling back to
 * `computeGalleryGridRowHeight` when DOM geometry is unavailable (e.g. jsdom).
 */
export function useMeasuredGalleryRowStride(
    container: HTMLElement | null,
    gridWidth: number,
    columns: number,
    layoutSignal: string | number,
): { rowStride: number; rowGap: number } {
    const estimatedRowGap = computeGalleryGridRowGap();
    const estimatedRowStride = computeGalleryGridRowHeight(gridWidth, columns);
    const measureKey = `${gridWidth}:${columns}`;
    const [measured, setMeasured] = useState<{ key: string; cardHeight: number; rowGap: number } | null>(null);

    useLayoutEffect(() => {
        if (!container) return undefined;

        const sync = () => {
            const metrics = measureGalleryGridRowMetrics(container);
            if (!metrics) return;
            setMeasured(prev => {
                if (prev && prev.key === measureKey) {
                    const nextCardHeight = Math.max(prev.cardHeight, metrics.cardHeight);
                    const nextRowGap = metrics.rowGap > 0 ? metrics.rowGap : prev.rowGap;
                    if (
                        Math.abs(nextCardHeight - prev.cardHeight) <= 0.5
                        && Math.abs(nextRowGap - prev.rowGap) <= 0.5
                    ) {
                        return prev;
                    }
                    return { key: measureKey, cardHeight: nextCardHeight, rowGap: nextRowGap };
                }
                return { key: measureKey, cardHeight: metrics.cardHeight, rowGap: metrics.rowGap };
            });
        };

        sync();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(sync);
        const grids = container.querySelectorAll<HTMLElement>('.android-gallery-grid');
        grids.forEach(grid => observer.observe(grid));
        return () => observer.disconnect();
    }, [container, layoutSignal, measureKey]);

    if (measured && measured.key === measureKey && measured.cardHeight > 0) {
        const rowGap = measured.rowGap > 0 ? measured.rowGap : estimatedRowGap;
        return {
            rowStride: Math.ceil(measured.cardHeight + rowGap),
            rowGap,
        };
    }

    return {
        rowStride: estimatedRowStride,
        rowGap: estimatedRowGap,
    };
}

const parseCssPx = (raw: string | null | undefined): number => {
    if (!raw) return 0;
    const parsed = parseFloat(raw.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const isUnresolvedCssExpression = (raw: string): boolean => (
    raw.length > 0 && !Number.isFinite(Number.parseFloat(raw))
);

export interface SafeAreaInsetsPx {
    top: number;
    bottom: number;
}

const createSafeAreaInsetsProbe = (): HTMLDivElement => {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;bottom:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:var(--folia-safe-top,0px);padding-bottom:var(--folia-safe-bottom,0px);';
    return probe;
};

const readSafeAreaEdgePx = (edge: 'top' | 'bottom', probeEl?: HTMLElement | null): number => {
    if (typeof document === 'undefined') return 0;
    const root = document.documentElement;
    if (!root) return 0;

    const androidVar = edge === 'top' ? '--android-safe-top' : '--android-safe-bottom';
    const foliaVar = edge === 'top' ? '--folia-safe-top' : '--folia-safe-bottom';
    const paddingProp = edge === 'top' ? 'paddingTop' : 'paddingBottom';

    const inlineAndroid = root.style.getPropertyValue(androidVar).trim();
    const inlineFolia = root.style.getPropertyValue(foliaVar).trim();
    let resolved = Math.max(parseCssPx(inlineAndroid), parseCssPx(inlineFolia));

    if (typeof getComputedStyle === 'function') {
        const rootStyle = getComputedStyle(root);
        const computedAndroid = rootStyle.getPropertyValue(androidVar).trim();
        const computedFolia = rootStyle.getPropertyValue(foliaVar).trim();
        resolved = Math.max(
            resolved,
            parseCssPx(computedAndroid),
            parseCssPx(computedFolia),
        );
        if (probeEl) {
            resolved = Math.max(resolved, parseCssPx(getComputedStyle(probeEl)[paddingProp]));
        } else if (
            document.body
            && (isUnresolvedCssExpression(computedFolia) || isUnresolvedCssExpression(inlineFolia))
        ) {
            const tempProbe = createSafeAreaInsetsProbe();
            document.body.appendChild(tempProbe);
            try {
                resolved = Math.max(resolved, parseCssPx(getComputedStyle(tempProbe)[paddingProp]));
            } finally {
                tempProbe.remove();
            }
        }
    }

    return resolved;
};

/**
 * Resolves the effective top safe-area inset in pixels from `--folia-safe-top`
 * (covering both CSS `env(safe-area-inset-top)` and native-injected `--android-safe-top`).
 * Returns `0` in non-DOM environments.
 */
export function readSafeAreaTopPx(probeEl?: HTMLElement | null): number {
    return readSafeAreaEdgePx('top', probeEl);
}

/**
 * Resolves the effective bottom safe-area inset in pixels from `--folia-safe-bottom`
 * (covering both CSS `env(safe-area-inset-bottom)` and native-injected `--android-safe-bottom`).
 * Returns `0` in non-DOM environments.
 */
export function readSafeAreaBottomPx(probeEl?: HTMLElement | null): number {
    return readSafeAreaEdgePx('bottom', probeEl);
}

/**
 * Subscribes to live top and bottom safe-area insets (`--folia-safe-top/bottom` and
 * `--android-safe-top/bottom`), reacting to native style mutations on `document.documentElement`,
 * `folia-android-insets-changed`, and viewport resizes.
 */
export function useSafeAreaInsetsPx(): SafeAreaInsetsPx {
    const [insets, setInsets] = useState<SafeAreaInsetsPx>(() => ({
        top: readSafeAreaTopPx(),
        bottom: readSafeAreaBottomPx(),
    }));

    useLayoutEffect(() => {
        if (typeof document === 'undefined' || !document.documentElement) return undefined;

        let probeEl: HTMLDivElement | null = null;
        if (document.body) {
            probeEl = createSafeAreaInsetsProbe();
            document.body.appendChild(probeEl);
        }

        const sync = () => {
            const nextTop = readSafeAreaTopPx(probeEl);
            const nextBottom = readSafeAreaBottomPx(probeEl);
            setInsets(prev => (
                Math.abs(prev.top - nextTop) <= 0.5 && Math.abs(prev.bottom - nextBottom) <= 0.5
                    ? prev
                    : { top: nextTop, bottom: nextBottom }
            ));
        };

        sync();

        let observer: MutationObserver | null = null;
        if (typeof MutationObserver !== 'undefined') {
            observer = new MutationObserver(sync);
            observer.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['style', 'data-android-immersive'],
            });
        }

        const win = typeof window !== 'undefined' ? window : null;
        win?.addEventListener('resize', sync);
        win?.addEventListener(ANDROID_INSETS_CHANGED_EVENT, sync);
        const visualViewport = win?.visualViewport ?? null;
        visualViewport?.addEventListener('resize', sync);

        return () => {
            observer?.disconnect();
            win?.removeEventListener('resize', sync);
            win?.removeEventListener(ANDROID_INSETS_CHANGED_EVENT, sync);
            visualViewport?.removeEventListener('resize', sync);
            probeEl?.remove();
        };
    }, []);

    return insets;
}

/**
 * Subscribes to the live bottom safe-area inset (`--folia-safe-bottom` / `--android-safe-bottom`),
 * reacting to native style mutations on `document.documentElement`, `folia-android-insets-changed`,
 * and viewport resizes.
 */
export function useSafeAreaBottomPx(): number {
    return useSafeAreaInsetsPx().bottom;
}

/** Numeric bottom clearance (px) matching computeStreamingBottomPadding for virtualized bottom spacer rows. */
export function computeStreamingBottomPaddingPx({
    hasMiniPlayer,
    useLeftRail,
    safeBottomPx = 0,
}: {
    hasMiniPlayer: boolean;
    useLeftRail: boolean;
    safeBottomPx?: number;
}): number {
    const base = useLeftRail
        ? (hasMiniPlayer ? 80 : 28)
        : (hasMiniPlayer ? 118 : 58);
    const safe = Number.isFinite(safeBottomPx) && safeBottomPx > 0 ? Math.ceil(safeBottomPx) : 0;
    return base + safe;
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
