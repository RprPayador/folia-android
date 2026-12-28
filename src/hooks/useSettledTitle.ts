import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    fitTitle,
    fitTitleToWidth,
    readTitleMetrics,
    titleFitIsPredictable,
    titleFitNeedsCorrection,
    type TitleMetrics,
} from '../utils/fitSettledTitle';
import { sharedTitleFitCache, titleFitCacheKey, type TitleFitCache } from '../utils/settledTitleCache';
import { isAndroidRuntime } from '../platform/runtime';
import { useFontsEpoch } from './useFontsEpoch';
import { useViewportSettle } from './useViewportSettle';

// src/hooks/useSettledTitle.ts — fit a title to the box it is heading for, before it gets there.

export type TitleFitter = (node: HTMLElement, text: string, metrics: TitleMetrics) => string;

// A null fitter keeps the original CSS-only behavior; probes can compare strategies on the real wall.
const defaultFitter: TitleFitter = (_node, text, metrics) => fitTitleToWidth(text, metrics);
export const TitleFitterContext = createContext<TitleFitter | null>(defaultFitter);

// Shared so a poster that pans back into view reuses its earlier measurement. A probe measuring
// cache misses provides its own instance so results cannot leak between trials.
export const TitleFitCacheContext = createContext<TitleFitCache>(sharedTitleFitCache);

type Options = {
    /** Width the box is heading for, in layout pixels; null when it cannot be predicted. */
    measureWidth?: (node: HTMLElement) => number | null;
    /**
     * Replaces the computed-style read entirely. `epoch` changes whenever a loaded face or a
     * settled resize could have moved the typography, so a caller may cache against it and hand
     * back metrics without touching the DOM - which is what keeps a wall of posters mounting in one
     * commit from forcing a style recalc per card.
     */
    readMetrics?: (node: HTMLElement, epoch: string) => TitleMetrics | null;
    /**
     * Pure-memory metrics lookup without touching the DOM. When typography for this shape and epoch
     * is already cached, `useSettledTitle` resolves cached fits synchronously during render so newly
     * mounted posters settle in a single pass without a follow-up `useLayoutEffect` state commit.
     */
    readCachedMetrics?: (epoch: string) => TitleMetrics | null;
};

type Fit = {
    source: string;
    key: string;
    value: string;
    metrics: TitleMetrics;
    /** False where the model is known to diverge, which sends this straight to the browser. */
    predictable: boolean;
    /** Whether the browser has confirmed this one, or handed back a better answer. */
    checked: boolean;
};

/**
 * The fitted preview of `text`, plus whether it has landed.
 *
 * The fit is computed from the width the box is heading for rather than measured off the box it
 * currently has, which is what lets it be right on the first paint: an expanding card knows its
 * target rect before the spring starts, and the measurement is arithmetic over font metrics, so
 * nothing has to be laid out first. The browser still gets the last word - see the second effect -
 * it just no longer has to be asked once per candidate.
 */
export function useSettledTitle(text: string, expanded: boolean, options?: Options) {
    const { measureWidth, readMetrics, readCachedMetrics } = options ?? {};
    const fitter = useContext(TitleFitterContext);
    const cache = useContext(TitleFitCacheContext);
    const ref = useRef<HTMLElement>(null);
    const [fit, setFit] = useState<Fit | null>(null);
    const fontsEpoch = useFontsEpoch();
    const viewport = useViewportSettle();
    const epoch = `${fontsEpoch}|${viewport.epoch}`;

    // Fast path for remounted / panned-in posters whose shape typography and fitted text are
    // already cached: settle synchronously on the first render instead of committing a second pass.
    let syncFit: Fit | null = null;
    if (fitter && readCachedMetrics) {
        const cachedMetrics = readCachedMetrics(epoch);
        if (cachedMetrics) {
            const key = titleFitCacheKey(text, cachedMetrics);
            const cached = cache.get(key);
            if (cached !== undefined) {
                syncFit = {
                    source: text,
                    key,
                    value: cached,
                    metrics: cachedMetrics,
                    predictable: true,
                    checked: true,
                };
            }
        }
    }
    const activeFit = syncFit ?? fit;
    const syncFitKey = syncFit?.key ?? null;

    // Before paint, so the untruncated title is never the thing on screen. `expanded` is a
    // dependency because it changes the type size this is measured against, and the two epochs
    // because a loaded face or a settled window resize move the metrics under an unchanged box.
    useLayoutEffect(() => {
        if (syncFitKey !== null) return;
        const node = ref.current;
        if (!node || !fitter) return;
        const metrics = readMetrics
            ? readMetrics(node, epoch)
            : readTitleMetrics(node, measureWidth?.(node) ?? null);
        if (!metrics) {
            setFit(previous => (previous === null ? previous : null));
            return;
        }
        const key = titleFitCacheKey(text, metrics);
        const cached = cache.get(key);
        const value = cached ?? fitter(node, text, metrics);
        if (cached === undefined) cache.set(key, value);
        const checked = cached !== undefined;
        // A cached answer was already confirmed when it was first measured, by whichever poster
        // asked for it; only a fresh one owes a read.
        setFit(previous => (
            previous && previous.source === text && previous.key === key && previous.value === value && previous.checked === checked
                ? previous
                : {
                    source: text, key, value, metrics,
                    predictable: titleFitIsPredictable(text, metrics),
                    checked,
                }
        ));
    }, [text, expanded, fitter, cache, measureWidth, readMetrics, epoch, syncFitKey]);

    // One read back, against the settled rule that drops the CSS clamp: a prediction that came out
    // a line long would bleed through the padding, and one that came out short cut the title
    // earlier than it had to. Either way the browser's own binary search settles it, and the
    // corrected answer goes into the cache so no other poster repeats the work.
    //
    // A read cannot catch every difference - a cut a grapheme or two short still occupies three
    // lines - so a fit the model cannot predict skips the read and goes straight to the browser.
    //
    // A read that agrees is noted in a ref, not in state. As state it rendered every new title a
    // second time; React runs this effect right after the sync commit of the fit, so that render
    // was still pending when the wall's next pan update came, every commit of a fast pan left work
    // behind, and after 50 in a row React stopped the wall with "maximum update depth" (#185).
    const confirmed = useRef<Fit | null>(null);
    useEffect(() => {
        const node = ref.current;
        if (!node || !fitter || !activeFit || activeFit.checked || confirmed.current === activeFit || activeFit.source !== text || viewport.resizing) return;
        const verifyFit = () => {
            if (ref.current !== node || confirmed.current === activeFit) return;
            confirmed.current = activeFit;
            if (activeFit.predictable && !titleFitNeedsCorrection(node, text, activeFit.value, activeFit.metrics.maxLines)) return;
            const corrected = fitTitle(node, text, { width: `${activeFit.metrics.width}px`, maxLines: activeFit.metrics.maxLines });
            cache.set(activeFit.key, corrected);
            if (corrected === activeFit.value) return;
            setFit(current => (current === activeFit ? { ...current, value: corrected, checked: true } : current));
        };
        if (!isAndroidRuntime()) {
            verifyFit();
            return;
        }
        // On Android, wait until after the frame paints (clean layout tree) before reading
        // `clientHeight` / `getComputedStyle` so song-switch reflow commits never force a 35ms layout.
        let timer: ReturnType<typeof setTimeout> | null = null;
        const frame = requestAnimationFrame(() => {
            timer = setTimeout(verifyFit, 0);
        });
        return () => {
            cancelAnimationFrame(frame);
            if (timer !== null) clearTimeout(timer);
        };
    }, [activeFit, cache, fitter, text, viewport.resizing]);

    return {
        ref,
        value: activeFit?.source === text ? activeFit.value : text,
        // A drag-resize is deliberately not settled: the clamp goes back on while the previous
        // preview is still showing, so a fit measured against the old type size cannot overflow.
        settled: activeFit?.source === text && !viewport.resizing,
    };
}
