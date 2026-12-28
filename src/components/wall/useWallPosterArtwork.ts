import { useEffect, useMemo, useState } from 'react';
import {
    ANDROID_MOSAIC_COVER_MAX_SIZE,
    getOriginalCoverUrl,
    getSizedCoverUrl,
    resolveWallCoverMaxSize,
    resolveWallCoverSizeStep,
    resolveWallCoverSizeSteps,
} from '../../utils/coverUrl';
import { isAndroidRuntime } from '../../platform/runtime';

// src/components/wall/useWallPosterArtwork.ts
// Picks which variant of a cover one poster paints. The wall draws the same list (the play queue,
// or the explore page's entries) at four gears and repeats it across the plane, so handing every
// card the provider's original meant a full-size decode per instance; a card asks for the step its
// own box needs instead.

/**
 * Variants known to have decoded. A poster that pans back in, or one of the other instances of the
 * same song that a repeating wall always has, can paint one of these on its first frame instead of
 * fading up from the empty card colour. Insertion ordered, oldest evicted first; only upgrades are
 * recorded, so this stays far smaller than the number of posters on screen.
 */
const MAX_TRACKED_VARIANTS = 600;
const ANDROID_MAX_TRACKED_VARIANTS = 96;
const ANDROID_MAX_CONCURRENT_DECODES = 4;
const decodedVariants = new Map<string, true>();
/** Resting variants already bound by a mounted Android poster so sibling tiles share one texture URL. */
const requestedRestingVariants = new Map<string, true>();
/** In-flight decodes, so one URL is fetched once however many posters want it at the same moment. */
const decodingVariants = new Map<string, Promise<boolean>>();
/**
 * Variants that would not load. A local cover whose binary is missing from the asset store answers
 * 404 for every size, and without this a card would ask again on each gear change and each press.
 * Bounded like the decoded set, and for the same reason.
 */
const failedVariants = new Map<string, true>();

let activeAndroidDecodes = 0;
const androidDecodeWaiters: Array<() => void> = [];

const acquireAndroidDecodeSlot = (): Promise<void> => {
    if (activeAndroidDecodes < ANDROID_MAX_CONCURRENT_DECODES) {
        activeAndroidDecodes += 1;
        return Promise.resolve();
    }
    return new Promise<void>(resolve => {
        androidDecodeWaiters.push(() => {
            activeAndroidDecodes += 1;
            resolve();
        });
    });
};

const releaseAndroidDecodeSlot = (): void => {
    activeAndroidDecodes = Math.max(0, activeAndroidDecodes - 1);
    const next = androidDecodeWaiters.shift();
    if (next) next();
};

/**
 * Clears tracked decoded/failed artwork variants when closing a poster wall on Android so stale
 * multi-size URLs are not retained across browsing sessions.
 */
export const trimWallPosterArtworkCache = (): void => {
    decodedVariants.clear();
    requestedRestingVariants.clear();
    failedVariants.clear();
};

/** Ladder step the URL was cut at; `Infinity` stands for the wall cap, or the provider's own asset where a poster keeps it. */
type PosterArtwork = {
    /** Cover this variant came from. A queue shift can point one slot at a different song. */
    cover: string;
    step: number;
    url: string;
};

const remember = (registry: Map<string, true>, url: string): void => {
    const limit = isAndroidRuntime() ? ANDROID_MAX_TRACKED_VARIANTS : MAX_TRACKED_VARIANTS;
    registry.delete(url);
    registry.set(url, true);
    while (registry.size > limit) {
        const oldest = registry.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        registry.delete(oldest);
    }
};

// Past the top step a poster gets the wall cap, not the provider's original: a wall of distinct
// multi-megapixel covers outgrows Chromium's decode cache and each tile raster decodes one again.
// A poster that is one picture spread over a whole block (`keepOriginal`) keeps the original on
// desktop, and caps at 1024px on Android so a single album wall never pulls a 3000px asset.
const variantUrl = (cover: string, step: number, keepOriginal = false, android = isAndroidRuntime()): string => {
    if (Number.isFinite(step)) return getSizedCoverUrl(cover, step);
    if (keepOriginal) {
        return android ? getSizedCoverUrl(cover, ANDROID_MOSAIC_COVER_MAX_SIZE) : getOriginalCoverUrl(cover);
    }
    return getSizedCoverUrl(cover, resolveWallCoverMaxSize(android));
};

// Waits for a decoded frame rather than a load event: the swap that follows is then a repaint of
// something already rasterized, instead of a decode landing in the middle of the expansion spring.
const decodeVariant = (url: string): Promise<boolean> => {
    if (!url || typeof Image === 'undefined' || failedVariants.has(url)) return Promise.resolve(false);
    const pending = decodingVariants.get(url);
    if (pending) return pending;

    const throttled = isAndroidRuntime();
    const runDecode = (): Promise<boolean> => {
        const image = new Image();
        image.decoding = 'async';
        image.src = url;
        return (typeof image.decode === 'function'
            ? image.decode()
            : new Promise<void>((resolve, reject) => {
                image.onload = () => resolve();
                image.onerror = () => reject(new Error(`Cover variant failed: ${url}`));
            }))
            .then(() => {
                remember(decodedVariants, url);
                return true;
            })
            .catch(() => {
                remember(failedVariants, url);
                return false;
            })
            .finally(() => {
                image.onload = null;
                image.onerror = null;
                // Drop the detached Image element's decoded bitmap handle once decode completes.
                image.src = '';
            });
    };

    const request = (throttled
        ? acquireAndroidDecodeSlot().then(() => runDecode().finally(releaseAndroidDecodeSlot))
        : runDecode()
    ).finally(() => { decodingVariants.delete(url); });
    decodingVariants.set(url, request);
    return request;
};

/**
 * Best variant of `cover` this box can paint without waiting: its own step when that is already
 * decoded, otherwise the sharpest decoded step below it, which is blurry for a moment but beats an
 * empty card. Stand-ins are only ever coarser - reaching for a decoded step above the box would
 * hand a thumbnail-sized card the full-size bitmap some other card pulled, which is the cost this
 * whole path exists to avoid. With nothing decoded the box's own step is returned and simply loads.
 */
const pickDisplay = (cover: string, targetStep: number, keepOriginal: boolean, android: boolean): PosterArtwork => {
    const targetUrl = variantUrl(cover, targetStep, keepOriginal, android);
    if (decodedVariants.has(targetUrl)) return { cover, step: targetStep, url: targetUrl };

    const steps = resolveWallCoverSizeSteps(android);
    // On Android, resting tiles stay within compact [256, 384] buckets (<= 0.56 MB RGBA). If a
    // sibling tile of the same song already decoded or bound a sharper resting bucket (e.g. 384
    // when a 256 tile mounts), reuse that URL directly so Chromium shares one single GPU texture.
    if (android && !keepOriginal && Number.isFinite(targetStep)) {
        for (const step of steps) {
            if (step <= targetStep) continue;
            const url = variantUrl(cover, step, false, android);
            if (decodedVariants.has(url) || requestedRestingVariants.has(url)) return { cover, step, url };
        }
    }

    for (let index = steps.length - 1; index >= 0; index -= 1) {
        const step = steps[index];
        if (step >= targetStep) continue;
        const url = variantUrl(cover, step, false, android);
        if (decodedVariants.has(url)) return { cover, step, url };
    }

    if (android && !keepOriginal && Number.isFinite(targetStep) && targetUrl) {
        remember(requestedRestingVariants, targetUrl);
    }

    return { cover, step: targetStep, url: targetUrl };
};

/** Fetches the variant a box of `sizePx` will need, off the path of the interaction that opens it. */
export const prewarmWallPosterArtwork = (cover: string | undefined, sizePx: number): void => {
    if (!cover) return;
    const android = isAndroidRuntime();
    const url = variantUrl(cover, resolveWallCoverSizeStep(sizePx, android), false, android);
    if (!url || decodedVariants.has(url) || failedVariants.has(url)) return;
    void decodeVariant(url);
};

/**
 * Artwork one poster should paint for a box `sizePx` device pixels across.
 *
 * The returned URL moves up to the step the box deserves only once that step has finished decoding,
 * so a card that changes gear keeps painting what it already had for the length of the reflow
 * instead of blanking. It never trades back down either: a collapsed card holding a sharper copy
 * costs nothing to keep, while dropping to a smaller variant would buy a refetch and a second swap.
 *
 * `keepOriginal` lets a box past the top step paint the provider's original instead of
 * `COVER_MAX_SIZE` - for one picture spread over many tiles, where there is only one to decode.
 */
export const useWallPosterArtwork = (
    cover: string | undefined,
    sizePx: number,
    { keepOriginal = false }: { keepOriginal?: boolean } = {},
): string => {
    const source = cover ?? '';
    const android = isAndroidRuntime();
    const targetStep = resolveWallCoverSizeStep(sizePx, android);
    const [ready, setReady] = useState<PosterArtwork>(() => pickDisplay(source, targetStep, keepOriginal, android));
    // Recomputed only when this slot changes song; the artwork of the previous one must not linger.
    const current = useMemo(
        () => (ready.cover === source ? ready : pickDisplay(source, targetStep, keepOriginal, android)),
        [ready, source, targetStep, keepOriginal, android],
    );

    useEffect(() => {
        if (!source || (current.cover === source && current.step >= targetStep)) return;
        const url = variantUrl(source, targetStep, keepOriginal, android);
        const upgrade = (step = targetStep, nextUrl = url) => setReady({ cover: source, step, url: nextUrl });
        if (decodedVariants.has(url)) {
            upgrade();
            return;
        }
        if (android && !keepOriginal && Number.isFinite(targetStep)) {
            for (const step of resolveWallCoverSizeSteps(true)) {
                if (step <= targetStep) continue;
                const reusableUrl = variantUrl(source, step, false, true);
                if (decodedVariants.has(reusableUrl) || requestedRestingVariants.has(reusableUrl)) {
                    upgrade(step, reusableUrl);
                    return;
                }
            }
        }
        let cancelled = false;
        void decodeVariant(url).then(decoded => {
            if (decoded && !cancelled) upgrade();
        });
        return () => { cancelled = true; };
    }, [current, source, targetStep, keepOriginal, android]);

    return current.url;
};
