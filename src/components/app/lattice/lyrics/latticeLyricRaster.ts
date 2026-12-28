import type { Texture } from 'pixi.js';
import type { MeasureText } from './latticeLyricLayout';
import { isAndroidRuntime } from '../../../../platform/runtime';

// src/components/app/lattice/lyrics/latticeLyricRaster.ts
// Typography probing bisects the font sizes and token wrapping measures every grapheme prefix, so one
// layout asks for the same (text, font) pair many times over. Bounded, shared by every runtime, and
// dropped whenever a web font finishes loading.
const MEASURE_CACHE_LIMIT = 4096;

// Bound the per-runtime glyph texture cache by both entry count and decoded pixel area so repeated
// words across lines and song switches reuse GPU textures without unbounded VRAM growth.
const TEXTURE_CACHE_LIMIT = 256;
const TEXTURE_CACHE_MAX_PIXELS = 12_000_000;
const ANDROID_TEXTURE_CACHE_LIMIT = 128;
const ANDROID_TEXTURE_CACHE_MAX_PIXELS = 4_000_000;

interface CachedGlyphEntry {
    key: string;
    texture: Texture;
    width: number;
    height: number;
    pad: number;
    pixels: number;
    refs: number;
    stale: boolean;
}

export interface RasterizedGlyph {
    texture: Texture;
    width: number;
    height: number;
    pad: number;
}

// The measurement context and its cache outlive any one runtime: a lyric scene is torn down and built
// again whenever its card stops showing lyrics (the radio wall does so on every song switch, browse and
// drag), and a fresh cache paid the whole typography probe and every line's wrapping again each time.
// Any 2D context measures alike, so all runtimes share one. A web font that finishes loading makes every
// measurement taken before it stale (they fell back to another face), so the cache listens to the document
// itself: a runtime's fontsEpoch (useFontsEpoch) counts from 0 per mount and misses a font that landed while
// no lyric scene was up.
let sharedContext: CanvasRenderingContext2D | null = null;
// Keyed font first so no separator has to be reserved out of the measured text.
const measurements = new Map<string, Map<string, { width: number; height: number }>>();
let measured = 0;
const clearMeasureCache = () => { measurements.clear(); measured = 0; };
const textureInvalidators = new Set<() => void>();
const onDocumentFontsLoaded = () => {
    clearMeasureCache();
    textureInvalidators.forEach(invalidate => invalidate());
};
let watchingFonts = false;

/** One shared measurement context; glyph textures are pooled in a bounded per-runtime LRU cache. */
export function createLatticeRaster(pixi: typeof import('pixi.js')) {
    sharedContext ??= document.createElement('canvas').getContext('2d');
    const context = sharedContext;
    if (!context) throw new Error('Lattice text rasterization is unavailable');
    if (!watchingFonts) {
        watchingFonts = true;
        // Lives as long as the cache does (the page): one listener shared by every runtime.
        document.fonts.addEventListener('loadingdone', onDocumentFontsLoaded);
    }

    const glyphCache = new Map<string, CachedGlyphEntry>();
    const textureToEntry = new Map<Texture, CachedGlyphEntry>();
    let cachedPixels = 0;

    const destroyEntry = (entry: CachedGlyphEntry) => {
        if (glyphCache.get(entry.key) === entry) glyphCache.delete(entry.key);
        textureToEntry.delete(entry.texture);
        cachedPixels = Math.max(0, cachedPixels - entry.pixels);
        entry.texture.destroy(true);
    };

    const maxEntries = isAndroidRuntime() ? ANDROID_TEXTURE_CACHE_LIMIT : TEXTURE_CACHE_LIMIT;
    const maxPixels = isAndroidRuntime() ? ANDROID_TEXTURE_CACHE_MAX_PIXELS : TEXTURE_CACHE_MAX_PIXELS;

    const evictIfNeeded = () => {
        if (glyphCache.size <= maxEntries && cachedPixels <= maxPixels) return;
        for (const entry of glyphCache.values()) {
            if (glyphCache.size <= maxEntries && cachedPixels <= maxPixels) break;
            if (entry.refs <= 0) destroyEntry(entry);
        }
    };

    const invalidateTextures = () => {
        for (const entry of [...glyphCache.values()]) {
            if (entry.refs <= 0) {
                destroyEntry(entry);
            } else {
                entry.stale = true;
                glyphCache.delete(entry.key);
            }
        }
    };
    textureInvalidators.add(invalidateTextures);

    const measure: MeasureText = (text, font) => {
        let byText = measurements.get(font);
        const cached = byText?.get(text);
        if (cached) return cached;
        context.font = font;
        const metrics = context.measureText(text);
        const size = { width: metrics.width, height: metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent };
        if (measured >= MEASURE_CACHE_LIMIT) { clearMeasureCache(); byText = undefined; }
        if (!byText) { byText = new Map(); measurements.set(font, byText); }
        byText.set(text, size);
        measured++;
        return size;
    };
    /**
     * `resolution` is device pixels per CSS pixel of the surface; the texture reports CSS-pixel size.
     * `rtl` paints with an RTL base direction, so a word's trailing space lands on its left and the
     * first letter sits at the raster's right edge, where the mirrored sweep starts.
     */
    const rasterize = (text: string, font: string, fontPx: number, resolution: number, rtl = false): RasterizedGlyph => {
        const key = `${font}\0${resolution}\0${rtl ? '1' : '0'}\0${text}`;
        const cached = glyphCache.get(key);
        if (cached) {
            cached.refs += 1;
            // Refresh LRU recency so hot words survive evictions across line and song changes.
            glyphCache.delete(key);
            glyphCache.set(key, cached);
            return { texture: cached.texture, width: cached.width, height: cached.height, pad: cached.pad };
        }
        context.font = font;
        const metrics = context.measureText(text);
        const leftOverhang = Number.isFinite(metrics.actualBoundingBoxLeft) ? Math.max(0, metrics.actualBoundingBoxLeft) : 0;
        const rightOverhang = Number.isFinite(metrics.actualBoundingBoxRight) ? Math.max(0, metrics.actualBoundingBoxRight - metrics.width) : 0;
        const actualAscent = Number.isFinite(metrics.actualBoundingBoxAscent) ? Math.max(0, metrics.actualBoundingBoxAscent) : 0;
        const actualDescent = Number.isFinite(metrics.actualBoundingBoxDescent) ? Math.max(0, metrics.actualBoundingBoxDescent) : 0;
        // Glow halos are expanded by Pixi's BlurFilter padding, not by glyph canvas margins; keep
        // measured overhang plus a tight AA cushion so glyph textures upload ~50% fewer empty pixels.
        const pad = Math.ceil(Math.max(fontPx * 0.12, leftOverhang + 2, rightOverhang + 2, 4));
        const width = Math.max(1, Math.ceil(metrics.width + pad * 2));
        const ascent = Math.max(fontPx, actualAscent);
        const height = Math.ceil(ascent + Math.max(fontPx * 0.3, actualDescent) + pad * 2);
        const surface = document.createElement('canvas');
        const pixelWidth = Math.ceil(width * resolution);
        const pixelHeight = Math.ceil(height * resolution);
        surface.width = pixelWidth; surface.height = pixelHeight;
        const paint = surface.getContext('2d');
        if (!paint) throw new Error('Lattice text texture is unavailable');
        paint.scale(resolution, resolution); paint.font = font; paint.fillStyle = '#ffffff';
        if (rtl) { paint.direction = 'rtl'; paint.textAlign = 'left'; }
        paint.fillText(text, pad, pad + ascent);
        // Construct at resolution 1 and set the real one afterwards. Given `resolution` up front,
        // CanvasSource derives width = canvas.width / resolution, TextureSource multiplies it back,
        // and resizeCanvas() compares that float with the integer canvas size using `!==`: for any
        // resolution whose round trip is inexact (0.76, 1.14, 1.52, 1.75...) it reassigns
        // canvas.width, which wipes the glyph just painted. The setter only rescales width/height.
        // Keep the explicit 1: omitted, the derivation divides by undefined and only works because
        // TextureSource treats the resulting NaN as "no width given".
        const source = new pixi.CanvasSource({ resource: surface, resolution: 1 });
        source.resolution = resolution;
        const texture = new pixi.Texture({ source });
        const pixels = pixelWidth * pixelHeight;
        const entry: CachedGlyphEntry = { key, texture, width, height, pad, pixels, refs: 1, stale: false };
        glyphCache.set(key, entry);
        textureToEntry.set(texture, entry);
        cachedPixels += pixels;
        evictIfNeeded();
        return { texture, width, height, pad };
    };

    const release = (texture: Texture) => {
        const entry = textureToEntry.get(texture);
        if (!entry) {
            texture.destroy(true);
            return;
        }
        entry.refs = Math.max(0, entry.refs - 1);
        if (entry.refs === 0) {
            if (entry.stale) destroyEntry(entry);
            else evictIfNeeded();
        }
    };

    const destroy = () => {
        textureInvalidators.delete(invalidateTextures);
        for (const entry of [...textureToEntry.values()]) {
            destroyEntry(entry);
        }
        glyphCache.clear();
        textureToEntry.clear();
        cachedPixels = 0;
    };

    return { measure, rasterize, release, clearMeasureCache, invalidateTextures, destroy };
}
export type LatticeRaster = ReturnType<typeof createLatticeRaster>;
