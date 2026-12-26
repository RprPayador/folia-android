import { createContext, useContext, useEffect, useState, type RefObject } from 'react';
import {
    ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
    ANDROID_SPLIT_STAGE_TRANSITION_MS,
    type SplitStageLayoutInfo,
} from './definition';

// src/components/visualizer/splitStageLayout.ts
// Shared Android split-landscape stage detection, safe-zone context, and throttled container-size observer for visualizers.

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

const DEFAULT_SPLIT_STAGE_LAYOUT: SplitStageLayoutInfo = {
    isSplitLandscape: false,
    insetLeftRatio: 0,
    selfBackdrop: false,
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
            const entry = entries[entries.length - 1];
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
