import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Pixi from 'pixi.js';

// test/unit/lattice/latticeLyricRaster.test.ts
// 歌词场景的测量缓存跨挂载共享（电台墙每次切歌、浏览、拖动都会重建场景），网页字体加载完时作废。

type Listener = () => void;

const setup = async () => {
    vi.resetModules();
    const listeners = new Map<string, Listener[]>();
    const fonts = {
        addEventListener: vi.fn((type: string, listener: Listener) => {
            listeners.set(type, [...(listeners.get(type) ?? []), listener]);
        }),
    };
    const measureText = vi.fn((text: string) => ({
        width: text.length * 10,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: text.length * 10,
    }));
    const context = {
        font: '',
        fillStyle: '',
        direction: 'ltr',
        textAlign: 'start',
        measureText,
        scale: vi.fn(),
        fillText: vi.fn(),
    };
    const createCanvas = vi.fn(() => ({ width: 0, height: 0, getContext: () => context }));
    vi.stubGlobal('document', { fonts, createElement: createCanvas });
    const { createLatticeRaster } = await import('../../../src/components/app/lattice/lyrics/latticeLyricRaster');
    const createdTextures: Array<{ source: unknown; destroy: ReturnType<typeof vi.fn> }> = [];
    const pixi = {
        CanvasSource: vi.fn(function (this: Record<string, unknown>, opts: { resource: unknown; resolution: number }) {
            this.resource = opts.resource;
            this.resolution = opts.resolution;
        }),
        Texture: vi.fn(function (this: { source: unknown; destroy: ReturnType<typeof vi.fn> }, opts: { source: unknown }) {
            this.source = opts.source;
            this.destroy = vi.fn();
            createdTextures.push(this);
        }),
    } as unknown as typeof Pixi;
    const fire = (type: string) => listeners.get(type)?.forEach(listener => listener());
    return { createLatticeRaster, pixi, fonts, measureText, createCanvas, createdTextures, fire };
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('Lattice lyric measurement cache', () => {
    it('is shared by every runtime, so a rebuilt scene measures nothing again', async () => {
        const { createLatticeRaster, pixi, measureText } = await setup();
        const first = createLatticeRaster(pixi);
        expect(first.measure('電台', '600 24px serif')).toEqual({ width: 20, height: 10 });
        const second = createLatticeRaster(pixi);
        second.measure('電台', '600 24px serif');
        expect(measureText).toHaveBeenCalledTimes(1);
    });

    it('is dropped when a web font finishes loading, with one listener for all runtimes', async () => {
        const { createLatticeRaster, pixi, fonts, measureText, fire } = await setup();
        const raster = createLatticeRaster(pixi);
        createLatticeRaster(pixi);
        expect(fonts.addEventListener).toHaveBeenCalledTimes(1);
        raster.measure('radio', '600 24px serif');
        fire('loadingdone');
        createLatticeRaster(pixi).measure('radio', '600 24px serif');
        expect(measureText).toHaveBeenCalledTimes(2);
    });
});

describe('Lattice lyric glyph texture LRU cache', () => {
    it('reuses cached glyph textures across releases without recreating canvases', async () => {
        const { createLatticeRaster, pixi, createCanvas, createdTextures } = await setup();
        const raster = createLatticeRaster(pixi);
        // 1 canvas was created for the shared measurement context.
        expect(createCanvas).toHaveBeenCalledTimes(1);

        const first = raster.rasterize('星光', '600 32px sans-serif', 32, 2, false);
        expect(createCanvas).toHaveBeenCalledTimes(2);
        expect(createdTextures).toHaveLength(1);

        // Release returns the texture to the LRU pool instead of destroying it immediately.
        raster.release(first.texture);
        expect(createdTextures[0].destroy).not.toHaveBeenCalled();

        // A subsequent line or song asking for the same word gets an instant cache hit.
        const second = raster.rasterize('星光', '600 32px sans-serif', 32, 2, false);
        expect(second.texture).toBe(first.texture);
        expect(createCanvas).toHaveBeenCalledTimes(2);
        expect(createdTextures).toHaveLength(1);

        raster.release(second.texture);
        raster.destroy();
        expect(createdTextures[0].destroy).toHaveBeenCalledWith(true);
    });

    it('invalidates cached glyph textures on font reload while deferring destruction of active refs', async () => {
        const { createLatticeRaster, pixi, createdTextures, fire } = await setup();
        const raster = createLatticeRaster(pixi);

        const activeGlyph = raster.rasterize('微风', '600 32px sans-serif', 32, 2, false);
        const idleGlyph = raster.rasterize('夜空', '600 32px sans-serif', 32, 2, false);
        raster.release(idleGlyph.texture);

        fire('loadingdone');
        // Idle cached textures are destroyed immediately; active textures stay valid until released.
        expect(createdTextures[1].destroy).toHaveBeenCalledWith(true);
        expect(createdTextures[0].destroy).not.toHaveBeenCalled();

        // New rasterize after font load creates a fresh texture instead of returning the stale active one.
        const freshGlyph = raster.rasterize('微风', '600 32px sans-serif', 32, 2, false);
        expect(freshGlyph.texture).not.toBe(activeGlyph.texture);

        raster.release(activeGlyph.texture);
        expect(createdTextures[0].destroy).toHaveBeenCalledWith(true);

        raster.destroy();
        expect(createdTextures[2].destroy).toHaveBeenCalledWith(true);
    });
});
