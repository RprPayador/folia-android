import { createContext, useContext, useEffect, useState, type RefObject } from 'react';
import {
    ANDROID_FOLD_RIGHT_CSS_VAR,
    ANDROID_FOLD_TOP_CSS_VAR,
    ANDROID_SAFE_AREA_MAX_INSET_RATIO,
    ANDROID_SPLIT_STAGE_INSET_LEFT_CSS_VAR,
    ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
    ANDROID_SPLIT_STAGE_TRANSITION_MS,
    ANDROID_TABLETOP_STAGE_INSET_BOTTOM_RATIO,
    type AndroidStageMode,
    type SplitStageLayoutInfo,
} from './definition';

// src/components/visualizer/splitStageLayout.ts
// Shared Android split-landscape / foldable stage detection, safe-zone context, and throttled container-size observer for visualizers.

export interface VisualizerContainerSize {
    width: number;
    height: number;
}

export interface UseVisualizerContainerSizeOptions {
    fallbackWidth?: number;
    fallbackHeight?: number;
    /** Trailing throttle duration (ms) while `html[data-android-stage]` animates between split and fullscreen. */
    stageTransitionThrottleMs?: number;
}

export interface AndroidStageSafeArea {
    stageMode: AndroidStageMode;
    isSplitLandscape: boolean;
    isTabletop: boolean;
    isBookFoldAligned: boolean;
    insetLeftRatio: number;
    insetBottomRatio: number;
}

export const DEFAULT_ANDROID_STAGE_SAFE_AREA: AndroidStageSafeArea = {
    stageMode: 'fullscreen',
    isSplitLandscape: false,
    isTabletop: false,
    isBookFoldAligned: false,
    insetLeftRatio: 0,
    insetBottomRatio: 0,
};

const DEFAULT_SPLIT_STAGE_LAYOUT: SplitStageLayoutInfo = {
    ...DEFAULT_ANDROID_STAGE_SAFE_AREA,
    selfBackdrop: false,
};

const SAFE_AREA_EPSILON = 1e-4;

const clampSafeInsetRatio = (ratio: number): number => (
    Math.max(0, Math.min(ANDROID_SAFE_AREA_MAX_INSET_RATIO, ratio))
);

const parseAndroidStageMode = (raw: string | null | undefined): AndroidStageMode => {
    if (raw === 'split-landscape' || raw === 'tabletop') return raw;
    return 'fullscreen';
};

/** Parses a CSS px or % length into a normalized viewport ratio, returning null when missing or non-positive. */
const parseCssLengthToRatio = (raw: string | null | undefined, viewportExtent: number): number | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.endsWith('%')) {
        const percent = Number.parseFloat(trimmed.slice(0, -1));
        if (!Number.isFinite(percent) || percent <= 0) return null;
        return percent / 100;
    }
    const px = Number.parseFloat(trimmed);
    if (!Number.isFinite(px) || px <= 0) return null;
    if (!Number.isFinite(viewportExtent) || viewportExtent <= 0) return null;
    return px / viewportExtent;
};

const readCssVarCandidates = (
    root: HTMLElement,
    doc: Document,
    win: Window | null,
    names: readonly string[],
    includeSurface = false,
): string | null => {
    for (const name of names) {
        const inline = root.style.getPropertyValue(name).trim();
        if (inline) return inline;
    }
    if (includeSurface) {
        const surface = doc.querySelector<HTMLElement>('[data-testid="player-visual-surface"]');
        if (surface) {
            for (const name of names) {
                const inline = surface.style.getPropertyValue(name).trim();
                if (inline) return inline;
                if (win && typeof win.getComputedStyle === 'function') {
                    const computed = win.getComputedStyle(surface).getPropertyValue(name).trim();
                    if (computed && !computed.startsWith('var(')) return computed;
                }
            }
        }
    }
    if (win && typeof win.getComputedStyle === 'function') {
        const computedRoot = win.getComputedStyle(root);
        for (const name of names) {
            const computed = computedRoot.getPropertyValue(name).trim();
            if (computed && !computed.startsWith('var(')) return computed;
        }
    }
    return null;
};

const isSameSafeArea = (a: AndroidStageSafeArea, b: AndroidStageSafeArea): boolean => (
    a.stageMode === b.stageMode
    && a.isSplitLandscape === b.isSplitLandscape
    && a.isTabletop === b.isTabletop
    && a.isBookFoldAligned === b.isBookFoldAligned
    && Math.abs(a.insetLeftRatio - b.insetLeftRatio) < SAFE_AREA_EPSILON
    && Math.abs(a.insetBottomRatio - b.insetBottomRatio) < SAFE_AREA_EPSILON
);

/**
 * Reads the current Android stage mode and normalized foldable safe-area inset ratios from
 * `document.documentElement` attributes and native-synced fold CSS variables.
 */
export const readAndroidStageSafeArea = (
    doc: Document | null | undefined = typeof document === 'undefined' ? null : document,
    win: Window | null | undefined = typeof window === 'undefined' ? null : window,
): AndroidStageSafeArea => {
    const root = doc?.documentElement;
    if (!root || !doc) return DEFAULT_ANDROID_STAGE_SAFE_AREA;

    const stageMode = parseAndroidStageMode(root.getAttribute('data-android-stage'));
    const isSplitLandscape = stageMode === 'split-landscape';
    const isTabletop = stageMode === 'tabletop';
    const isBookFoldAligned = isSplitLandscape && root.getAttribute('data-android-fold-aligned') === 'book';

    if (isSplitLandscape) {
        if (!isBookFoldAligned) {
            return {
                stageMode,
                isSplitLandscape: true,
                isTabletop: false,
                isBookFoldAligned: false,
                insetLeftRatio: ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
                insetBottomRatio: 0,
            };
        }
        const viewportWidth = win ? win.innerWidth : 0;
        const rawLeft = readCssVarCandidates(
            root,
            doc,
            win ?? null,
            [ANDROID_SPLIT_STAGE_INSET_LEFT_CSS_VAR, ANDROID_FOLD_RIGHT_CSS_VAR],
            true,
        );
        const parsedRatio = parseCssLengthToRatio(rawLeft, viewportWidth);
        const insetLeftRatio = parsedRatio !== null
            ? clampSafeInsetRatio(parsedRatio)
            : ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO;
        return {
            stageMode,
            isSplitLandscape: true,
            isTabletop: false,
            isBookFoldAligned: true,
            insetLeftRatio,
            insetBottomRatio: 0,
        };
    }

    if (isTabletop) {
        const viewportHeight = win ? win.innerHeight : 0;
        const rawTop = readCssVarCandidates(root, doc, win ?? null, [ANDROID_FOLD_TOP_CSS_VAR], false);
        const foldTopRatio = parseCssLengthToRatio(rawTop, viewportHeight);
        const insetBottomRatio = foldTopRatio !== null && foldTopRatio < 1
            ? clampSafeInsetRatio(1 - foldTopRatio)
            : ANDROID_TABLETOP_STAGE_INSET_BOTTOM_RATIO;
        return {
            stageMode,
            isSplitLandscape: false,
            isTabletop: true,
            isBookFoldAligned: false,
            insetLeftRatio: 0,
            insetBottomRatio,
        };
    }

    return DEFAULT_ANDROID_STAGE_SAFE_AREA;
};

/**
 * Subscribes to Android stage attributes (`data-android-stage`, `data-android-fold-aligned`,
 * `data-android-fold-posture`, `style`) and viewport resize events to provide reactive
 * horizontal/vertical foldable safe-area ratios. Always returns zero insets when disabled.
 */
export const useAndroidStageSafeArea = (disabled = false): AndroidStageSafeArea => {
    const [safeArea, setSafeArea] = useState<AndroidStageSafeArea>(() => (
        disabled ? DEFAULT_ANDROID_STAGE_SAFE_AREA : readAndroidStageSafeArea()
    ));

    useEffect(() => {
        if (disabled || typeof document === 'undefined') {
            setSafeArea(current => (
                isSameSafeArea(current, DEFAULT_ANDROID_STAGE_SAFE_AREA)
                    ? current
                    : DEFAULT_ANDROID_STAGE_SAFE_AREA
            ));
            return undefined;
        }

        const root = document.documentElement;
        let rafId: number | null = null;

        const commit = () => {
            const next = readAndroidStageSafeArea();
            setSafeArea(current => (isSameSafeArea(current, next) ? current : next));
        };

        const scheduleResizeCommit = () => {
            if (typeof requestAnimationFrame === 'function') {
                if (rafId !== null) return;
                rafId = requestAnimationFrame(() => {
                    rafId = null;
                    commit();
                });
            } else {
                commit();
            }
        };

        commit();

        let observer: MutationObserver | null = null;
        if (typeof MutationObserver !== 'undefined') {
            observer = new MutationObserver(commit);
            observer.observe(root, {
                attributes: true,
                attributeFilter: [
                    'data-android-stage',
                    'data-android-fold-aligned',
                    'data-android-fold-posture',
                    'style',
                ],
            });
        }

        if (typeof window !== 'undefined') {
            window.addEventListener('resize', scheduleResizeCommit);
        }

        return () => {
            observer?.disconnect();
            if (typeof window !== 'undefined') {
                window.removeEventListener('resize', scheduleResizeCommit);
            }
            if (rafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(rafId);
            }
        };
    }, [disabled]);

    return disabled ? DEFAULT_ANDROID_STAGE_SAFE_AREA : safeArea;
};

export const SplitStageLayoutContext = createContext<SplitStageLayoutInfo>(DEFAULT_SPLIT_STAGE_LAYOUT);

/** Reads the current visualizer layer's split-stage framing contract provided by VisualizerStyleTransition. */
export const useSplitStageLayout = (): SplitStageLayoutInfo => useContext(SplitStageLayoutContext);

/** Reads whether `html[data-android-stage='split-landscape']` is currently active. */
export const readIsAndroidSplitLandscapeStage = (): boolean => (
    typeof document !== 'undefined'
        && document.documentElement.getAttribute('data-android-stage') === 'split-landscape'
);

/** Subscribes to `html[data-android-stage='split-landscape']` without coupling visualizers to Android UI stores. */
export const useIsAndroidSplitLandscapeStage = (disabled = false): boolean => {
    const [isSplit, setIsSplit] = useState(() => (!disabled ? readIsAndroidSplitLandscapeStage() : false));

    useEffect(() => {
        if (disabled || typeof document === 'undefined') {
            setIsSplit(false);
            return undefined;
        }
        const root = document.documentElement;
        const sync = () => {
            const next = root.getAttribute('data-android-stage') === 'split-landscape';
            setIsSplit(current => (current === next ? current : next));
        };
        sync();
        if (typeof MutationObserver === 'undefined') return undefined;
        const observer = new MutationObserver(sync);
        observer.observe(root, { attributes: true, attributeFilter: ['data-android-stage'] });
        return () => observer.disconnect();
    }, [disabled]);

    return isSplit;
};

const readFallbackSize = (fallbackWidth: number, fallbackHeight: number): VisualizerContainerSize => {
    if (typeof window === 'undefined') {
        return { width: fallbackWidth, height: fallbackHeight };
    }
    return {
        width: Math.max(1, Math.round(window.innerWidth || fallbackWidth)),
        height: Math.max(1, Math.round(window.innerHeight || fallbackHeight)),
    };
};

const readNodeOrFallbackSize = (
    node: HTMLElement | null,
    fallbackWidth: number,
    fallbackHeight: number,
): VisualizerContainerSize => {
    if (node) {
        const width = Math.round(node.clientWidth);
        const height = Math.round(node.clientHeight);
        if (width > 0 && height > 0) {
            return { width, height };
        }
    }
    return readFallbackSize(fallbackWidth, fallbackHeight);
};

/**
 * Observes a visualizer container's rendered width & height via ResizeObserver, coalescing updates
 * during the 420ms Android split/fullscreen stage transition so typography layouts do not recompute
 * on every animation frame. Falls back to `window` resize events when ResizeObserver is unavailable.
 */
export const useVisualizerContainerSize = (
    ref: RefObject<HTMLElement | null>,
    options: UseVisualizerContainerSizeOptions = {},
): VisualizerContainerSize => {
    const fallbackWidth = options.fallbackWidth ?? 1200;
    const fallbackHeight = options.fallbackHeight ?? 800;
    const stageTransitionThrottleMs = options.stageTransitionThrottleMs ?? ANDROID_SPLIT_STAGE_TRANSITION_MS;

    const [size, setSize] = useState<VisualizerContainerSize>(() => readFallbackSize(fallbackWidth, fallbackHeight));

    useEffect(() => {
        const node = ref.current;
        const commitSize = (nextWidth: number, nextHeight: number) => {
            if (nextWidth < 1 || nextHeight < 1) return;
            setSize(current => (
                current.width === nextWidth && current.height === nextHeight
                    ? current
                    : { width: nextWidth, height: nextHeight }
            ));
        };

        const initial = readNodeOrFallbackSize(node, fallbackWidth, fallbackHeight);
        commitSize(initial.width, initial.height);

        if (!node || typeof ResizeObserver === 'undefined') {
            if (typeof window === 'undefined') return undefined;
            const handleWindowResize = () => {
                const next = readNodeOrFallbackSize(node, fallbackWidth, fallbackHeight);
                commitSize(next.width, next.height);
            };
            window.addEventListener('resize', handleWindowResize);
            return () => window.removeEventListener('resize', handleWindowResize);
        }

        let rafId: number | null = null;
        let throttleTimer: number | null = null;
        let transitionUntil = 0;
        let pendingSize: VisualizerContainerSize | null = null;

        const flushPending = () => {
            if (!pendingSize) return;
            const { width, height } = pendingSize;
            pendingSize = null;
            commitSize(width, height);
        };

        const scheduleMeasure = (nextWidth: number, nextHeight: number) => {
            if (nextWidth < 1 || nextHeight < 1) return;
            pendingSize = { width: nextWidth, height: nextHeight };
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const remaining = transitionUntil - now;

            if (remaining > 0) {
                if (rafId !== null && typeof cancelAnimationFrame === 'function') {
                    cancelAnimationFrame(rafId);
                    rafId = null;
                }
                if (throttleTimer !== null) {
                    window.clearTimeout(throttleTimer);
                }
                throttleTimer = window.setTimeout(() => {
                    throttleTimer = null;
                    const measuredWidth = Math.round(node.clientWidth);
                    const measuredHeight = Math.round(node.clientHeight);
                    if (measuredWidth > 0 && measuredHeight > 0) {
                        pendingSize = { width: measuredWidth, height: measuredHeight };
                    }
                    flushPending();
                }, Math.max(16, Math.ceil(remaining)));
                return;
            }

            if (throttleTimer !== null) {
                return;
            }

            if (typeof requestAnimationFrame === 'function') {
                if (rafId !== null) return;
                rafId = requestAnimationFrame(() => {
                    rafId = null;
                    flushPending();
                });
            } else {
                flushPending();
            }
        };

        let stageObserver: MutationObserver | null = null;
        if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined' && stageTransitionThrottleMs > 0) {
            const root = document.documentElement;
            let lastStage = root.getAttribute('data-android-stage');
            stageObserver = new MutationObserver(() => {
                const nextStage = root.getAttribute('data-android-stage');
                if (nextStage === lastStage) return;
                lastStage = nextStage;
                const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                transitionUntil = now + stageTransitionThrottleMs;
            });
            stageObserver.observe(root, { attributes: true, attributeFilter: ['data-android-stage'] });
        }

        const resizeObserver = new ResizeObserver(entries => {
            const entry = entries.at(-1);
            const rectWidth = entry ? Math.round(entry.contentRect.width) : 0;
            const rectHeight = entry ? Math.round(entry.contentRect.height) : 0;
            const width = rectWidth > 0 ? rectWidth : Math.round(node.clientWidth);
            const height = rectHeight > 0 ? rectHeight : Math.round(node.clientHeight);
            if (width > 0 && height > 0) {
                scheduleMeasure(width, height);
            }
        });
        resizeObserver.observe(node);

        return () => {
            resizeObserver.disconnect();
            stageObserver?.disconnect();
            if (rafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(rafId);
            }
            if (throttleTimer !== null) {
                window.clearTimeout(throttleTimer);
            }
        };
    }, [ref, fallbackWidth, fallbackHeight, stageTransitionThrottleMs]);

    return size;
};

/** Computes the horizontal safe-zone left inset ratio (0 outside split-landscape, 0.42 in split-landscape). */
export const resolveSplitStageInsetLeftRatio = (isSplitLandscape: boolean): number => (
    isSplitLandscape ? ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO : 0
);
