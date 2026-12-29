import { extractRepresentativeColorsFromPixels } from './colorPalette';
import { isCoverFetchedThroughProxy } from './coverUrl';
import { oklabDistance, oklabToSrgb, srgbToOklab, type Oklab } from './oklab';
import { lyricProxyWebUrl } from '../services/lyricProxy';
import {
    coverProxyQueue,
    isAbortError,
    isCoverProxyUrl,
    type CoverProxyPriority,
} from './coverProxyQueue';
import { isElectronRuntime } from '../platform/runtime';

// src/utils/colorExtractor.ts
// Reads a cover's pixels and turns them into colours: identity colours for theme building
// (extractColors) and population-weighted ones for backgrounds (extractRepresentativeColors).

export interface CoverPixelLoadOptions {
    silent?: boolean;
    priority?: CoverProxyPriority;
    signal?: AbortSignal;
}

interface PendingPixelRead {
    promise: Promise<Uint8ClampedArray | null>;
    waiters: number;
    controller: AbortController | null;
    promote: () => void;
}

const SAMPLE_SIZE = 50;
const COLOR_CACHE_LIMIT = 64;

let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;
const pendingPixelReads = new Map<string, PendingPixelRead>();
const themeColorCache = new Map<string, string[]>();
const representativeColorCache = new Map<string, string[]>();

const acquireSampleContext = (): CanvasRenderingContext2D | null => {
    if (scratchCtx) return scratchCtx;
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    // Software-backed 2D surface avoids repeated GPU-to-CPU readback stalls on cover switches.
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    scratchCanvas = canvas;
    scratchCtx = ctx;
    return ctx;
};

const resetSampleContext = () => {
    scratchCanvas = null;
    scratchCtx = null;
};

const getCachedPalette = (cache: Map<string, string[]>, key: string): string[] | null => {
    const cached = cache.get(key);
    if (!cached) return null;
    cache.delete(key);
    cache.set(key, cached);
    return cached.slice();
};

const setCachedPalette = (cache: Map<string, string[]>, key: string, colors: string[]): void => {
    if (colors.length === 0) return;
    cache.delete(key);
    if (cache.size >= COLOR_CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, colors.slice());
};

/**
 * Rewrites no-CORS cover hosts (such as Bandcamp `*.bcbits.com` and SoundCloud `*.sndcdn.com`)
 * through the same-origin `/api/lyric-proxy` endpoint on web/Android builds so `<img crossOrigin>`
 * Canvas pixel reads and color extraction succeed without CORS failures.
 */
export const resolveCorsSafeImageUrl = (imageUrl: string): string => {
    const trimmed = imageUrl.trim();
    if (!trimmed) return trimmed;
    if (isElectronRuntime()) return trimmed;
    if (!isCoverFetchedThroughProxy(trimmed)) return trimmed;
    const httpsTarget = trimmed.replace(/^http:\/\//i, 'https://');
    return lyricProxyWebUrl(httpsTarget);
};

const readPixelsFromImageElement = (
    src: string,
    { crossOrigin, silent }: { crossOrigin: boolean; silent: boolean },
): Promise<Uint8ClampedArray | null> => new Promise<Uint8ClampedArray | null>((resolve) => {
    const img = new Image();
    if (crossOrigin) {
        img.crossOrigin = 'Anonymous';
    }

    img.onload = () => {
        const ctx = acquireSampleContext();
        if (!ctx || !scratchCanvas) {
            resolve(null);
            return;
        }

        try {
            // A 1000 px cover shrunk to 50 px with the default (low) filter is close to point
            // sampling: single JPEG-noise pixels survive as outlier colours.
            ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
            resolve(ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data);
        } catch (error) {
            // Drop a tainted shared canvas so subsequent CORS-clean covers can still be read.
            resetSampleContext();
            // 画布被跨源图片污染时 getImageData 抛错；不吞掉的话这个 Promise 永远不 resolve。
            if (!silent) console.warn('Failed to read image pixels for color extraction', error);
            resolve(null);
        }
    };

    img.onerror = (e) => {
        if (!silent) console.warn('Failed to load image for color extraction', e);
        resolve(null);
    };
    img.src = src;
});

const readPixelsFromBlob = async (blob: Blob, silent: boolean): Promise<Uint8ClampedArray | null> => {
    const objectUrl = URL.createObjectURL(blob);
    try {
        return await readPixelsFromImageElement(objectUrl, { crossOrigin: false, silent });
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
};

const attachWaiter = (
    requestUrl: string,
    entry: PendingPixelRead,
    signal?: AbortSignal,
): Promise<Uint8ClampedArray | null> => {
    if (!signal) {
        return entry.promise;
    }
    if (signal.aborted) {
        return Promise.resolve(null);
    }
    return new Promise<Uint8ClampedArray | null>((resolve) => {
        let done = false;
        const onAbort = () => {
            if (done) return;
            done = true;
            entry.waiters = Math.max(0, entry.waiters - 1);
            if (entry.waiters === 0 && entry.controller) {
                entry.controller.abort();
                if (pendingPixelReads.get(requestUrl) === entry) {
                    pendingPixelReads.delete(requestUrl);
                }
            }
            resolve(null);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        void entry.promise.then((pixels) => {
            if (done) return;
            done = true;
            signal.removeEventListener('abort', onAbort);
            resolve(pixels);
        });
    });
};

/**
 * 把图片缩到 50×50 读出像素（crossOrigin 匿名请求）。图片加载失败、没有 CORS 头、画布被污染（读像素抛
 * SecurityError）时都返回 null。silent：失败时不打 warn（墙上一批头像取色时用，失败只是回退）。
 */
export const loadImagePixels = (
    imageUrl: string,
    { silent = false, priority = 'high', signal }: CoverPixelLoadOptions = {},
): Promise<Uint8ClampedArray | null> => {
    if (signal?.aborted) return Promise.resolve(null);
    const requestUrl = resolveCorsSafeImageUrl(imageUrl);
    const existing = pendingPixelReads.get(requestUrl);
    if (existing) {
        if (priority === 'high') existing.promote();
        existing.waiters += 1;
        return attachWaiter(requestUrl, existing, signal);
    }

    const useProxyQueue = isCoverProxyUrl(requestUrl) && typeof fetch === 'function';
    const controller = useProxyQueue && typeof AbortController !== 'undefined' ? new AbortController() : null;
    const handle = useProxyQueue
        ? coverProxyQueue.enqueue(requestUrl, { priority, signal: controller?.signal })
        : null;

    const entry: PendingPixelRead = {
        promise: Promise.resolve(null),
        waiters: 1,
        controller,
        promote: () => handle?.promote(),
    };

    const task = (async (): Promise<Uint8ClampedArray | null> => {
        if (!handle) {
            return await readPixelsFromImageElement(requestUrl, { crossOrigin: true, silent });
        }
        try {
            const response = await handle.promise;
            if (!response.ok) {
                if (!silent) console.warn(`[ColorExtractor] Failed to fetch image for color extraction: ${response.status}`);
                return null;
            }
            const blob = await response.blob();
            if (controller?.signal.aborted) return null;
            return await readPixelsFromBlob(blob, silent);
        } catch (error) {
            if (isAbortError(error) || controller?.signal.aborted) {
                return null;
            }
            if (!silent) console.warn('[ColorExtractor] Failed to load image for color extraction', error);
            return null;
        }
    })().finally(() => {
        if (pendingPixelReads.get(requestUrl) === entry) {
            pendingPixelReads.delete(requestUrl);
        }
    });

    entry.promise = task;
    pendingPixelReads.set(requestUrl, entry);
    return attachWaiter(requestUrl, entry, signal);
};

type Cluster = Oklab & { weight: number; };

const MIN_ALPHA = 128;
// OKLab bin size before clustering: a little under two just-noticeable differences per axis.
const BIN_LIGHTNESS = 0.04;
const BIN_CHROMA_AXIS = 0.025;
const CLUSTER_ITERATIONS = 8;
// Two picks closer than this read as the same colour; the next distinct cluster goes in instead.
const MIN_PICK_DISTANCE = 0.06;

const smoothstep = (edge0: number, edge1: number, value: number) => {
    const progress = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
    return progress * progress * (3 - 2 * progress);
};

const binPixels = (imageData: Uint8ClampedArray): Cluster[] => {
    const bins = new Map<string, Cluster>();
    for (let index = 0; index < imageData.length; index += 4) {
        if (imageData[index + 3] < MIN_ALPHA) continue;
        const lab = srgbToOklab({ r: imageData[index], g: imageData[index + 1], b: imageData[index + 2] });
        const key = `${Math.round(lab.L / BIN_LIGHTNESS)}:${Math.round(lab.a / BIN_CHROMA_AXIS)}:${Math.round(lab.b / BIN_CHROMA_AXIS)}`;
        const bin = bins.get(key);
        if (bin) {
            bin.L += lab.L;
            bin.a += lab.a;
            bin.b += lab.b;
            bin.weight += 1;
        } else {
            bins.set(key, { ...lab, weight: 1 });
        }
    }
    return [...bins.values()].map(bin => ({ L: bin.L / bin.weight, a: bin.a / bin.weight, b: bin.b / bin.weight, weight: bin.weight }));
};

// Weighted k-means over the bins, seeded deterministically: the heaviest bin first, then each
// next seed where weight × squared distance to the seeds so far is largest (k-means++ without dice).
const clusterBins = (bins: Cluster[], clusterCount: number): Cluster[] => {
    const centers: Oklab[] = [];
    const heaviest = bins.reduce((best, bin) => (bin.weight > best.weight ? bin : best), bins[0]);
    centers.push(heaviest);
    while (centers.length < clusterCount) {
        let next: Cluster | null = null;
        let nextScore = 0;
        for (const bin of bins) {
            const nearest = Math.min(...centers.map(center => oklabDistance(bin, center)));
            const score = bin.weight * nearest * nearest;
            if (score > nextScore) {
                nextScore = score;
                next = bin;
            }
        }
        if (!next) break;
        centers.push(next);
    }

    let clusters: Cluster[] = [];
    for (let iteration = 0; iteration < CLUSTER_ITERATIONS; iteration += 1) {
        const sums = centers.map(() => ({ L: 0, a: 0, b: 0, weight: 0 }));
        for (const bin of bins) {
            let nearestIndex = 0;
            let nearestDistance = Infinity;
            centers.forEach((center, index) => {
                const distance = oklabDistance(bin, center);
                if (distance < nearestDistance) {
                    nearestDistance = distance;
                    nearestIndex = index;
                }
            });
            const sum = sums[nearestIndex];
            sum.L += bin.L * bin.weight;
            sum.a += bin.a * bin.weight;
            sum.b += bin.b * bin.weight;
            sum.weight += bin.weight;
        }
        clusters = sums
            .filter(sum => sum.weight > 0)
            .map(sum => ({ L: sum.L / sum.weight, a: sum.a / sum.weight, b: sum.b / sum.weight, weight: sum.weight }));
        centers.splice(0, centers.length, ...clusters);
    }
    return clusters;
};

// How much a cluster speaks for the cover's identity: it needs area (specks under ~1 % barely
// count, however loud), some chroma, and a lightness that is neither near-black nor paper-white.
// Grey clusters keep a floor so an all-grey cover still yields its greys in area order.
const scoreCluster = (cluster: Cluster, totalWeight: number) => {
    const share = cluster.weight / totalWeight;
    const area = Math.sqrt(share) * (0.1 + 0.9 * smoothstep(0.004, 0.03, share));
    const chroma = 0.2 + 0.8 * smoothstep(0.02, 0.13, Math.hypot(cluster.a, cluster.b));
    const lightness = 0.25 + 0.75 * Math.max(0, 1 - ((cluster.L - 0.62) / 0.42) ** 2);
    return area * chroma * lightness;
};

const toHex = ({ r, g, b }: { r: number; g: number; b: number; }) => (
    `#${[r, g, b].map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`
);

/**
 * The cover's identity colours for theme building, best first: pixels are clustered in OKLab and
 * each cluster is ranked by area × chroma × usable lightness, so a large calm colour beats a tiny
 * saturated sticker, and the second pick is a genuinely different colour rather than a shade of
 * the first.
 */
export const extractThemeColorsFromPixels = (imageData: Uint8ClampedArray, count: number): string[] => {
    if (count <= 0) return [];
    const bins = binPixels(imageData);
    if (bins.length === 0) return [];

    const clusters = clusterBins(bins, Math.min(bins.length, Math.max(count + 3, 8)));
    const totalWeight = clusters.reduce((sum, cluster) => sum + cluster.weight, 0);
    const ranked = clusters
        .map(cluster => ({ cluster, score: scoreCluster(cluster, totalWeight) }))
        .sort((left, right) => right.score - left.score);

    const picks: Cluster[] = [];
    for (const { cluster } of ranked) {
        if (picks.length >= count) break;
        if (picks.every(pick => oklabDistance(pick, cluster) >= MIN_PICK_DISTANCE)) {
            picks.push(cluster);
        }
    }
    return picks.map(pick => toHex(oklabToSrgb(pick)));
};

export const extractColors = async (
    imageUrl: string,
    count: number = 5,
    options: CoverPixelLoadOptions = {},
): Promise<string[]> => {
    const cacheKey = `${count}:${imageUrl}`;
    const cached = getCachedPalette(themeColorCache, cacheKey);
    if (cached) return cached;
    const pixels = await loadImagePixels(imageUrl, options);
    if (options.signal?.aborted) return [];
    const colors = pixels ? extractThemeColorsFromPixels(pixels, count) : [];
    setCachedPalette(themeColorCache, cacheKey, colors);
    return colors;
};

export const extractRepresentativeColors = async (
    imageUrl: string,
    count: number = 5,
    options: CoverPixelLoadOptions = {},
): Promise<string[]> => {
    const cacheKey = `${count}:${imageUrl}`;
    const cached = getCachedPalette(representativeColorCache, cacheKey);
    if (cached) return cached;
    const pixels = await loadImagePixels(imageUrl, options);
    if (options.signal?.aborted) return [];
    const colors = pixels ? extractRepresentativeColorsFromPixels(pixels, count) : [];
    setCachedPalette(representativeColorCache, cacheKey, colors);
    return colors;
};
