import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractThemeColorsFromPixels, loadImagePixels } from '../../../src/utils/colorExtractor';
import { hexToOklch, getHueDistance } from '../../../src/utils/themeColorMath';

// test/unit/utils/colorExtractor.test.ts

type Pixel = [number, number, number, number?];

const image = (...regions: Array<[Pixel, number]>) => new Uint8ClampedArray(
    regions.flatMap(([[r, g, b, a = 255], count]) => Array.from({ length: count }, () => [r, g, b, a]).flat()),
);

const oklchHue = (color: string) => hexToOklch(color)!.h;

describe('extractThemeColorsFromPixels', () => {
    it('leads with a large calm colour, not a tiny saturated sticker', () => {
        const colors = extractThemeColorsFromPixels(image(
            [[62, 92, 140], 1700], // muted blue sky, most of the cover
            [[236, 232, 224], 780], // paper-white border
            [[255, 0, 40], 20], // a small red logo
        ), 5);

        expect(getHueDistance(oklchHue(colors[0]), oklchHue('#3e5c8c'))).toBeLessThan(10);
        expect(colors.indexOf(colors.find(color => getHueDistance(oklchHue(color), oklchHue('#ff0028')) < 10) ?? '')).not.toBe(0);
    });

    it('returns the cover\'s second colour as a separate pick instead of shades of the first', () => {
        const colors = extractThemeColorsFromPixels(image(
            [[24, 120, 128], 1300],
            [[30, 132, 140], 200],
            [[226, 120, 52], 1000],
        ), 5);

        const hues = colors.slice(0, 2).map(oklchHue);
        expect(getHueDistance(hues[0], hues[1])).toBeGreaterThan(90);
    });

    it('still yields the greys of an all-grey cover', () => {
        const colors = extractThemeColorsFromPixels(image(
            [[40, 40, 42], 1800],
            [[180, 180, 178], 700],
        ), 5);

        expect(colors).toHaveLength(2);
        expect(colors.every(color => hexToOklch(color)!.C < 0.02)).toBe(true);
    });

    it('ignores transparent pixels and handles empty input', () => {
        expect(extractThemeColorsFromPixels(image([[255, 0, 0, 10], 50], [[20, 40, 60], 10]), 3)).toHaveLength(1);
        expect(extractThemeColorsFromPixels(new Uint8ClampedArray(), 3)).toEqual([]);
        expect(extractThemeColorsFromPixels(image([[20, 40, 60], 10]), 0)).toEqual([]);
    });
});

describe('loadImagePixels cover proxy integration', () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('returns null immediately without fetching when signal is already aborted', async () => {
        const fetchMock = vi.fn();
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const controller = new AbortController();
        controller.abort();

        const pixels = await loadImagePixels('/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2Faborted.jpg', {
            silent: true,
            priority: 'low',
            signal: controller.signal,
        });
        expect(pixels).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('retries transient 503 responses on proxied cover URLs before returning null on exhausted failure', async () => {
        vi.useFakeTimers();
        const fetchMock = vi.fn(() => Promise.resolve(new Response('', {
            status: 503,
            headers: { 'Retry-After': '0' },
        })));
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        const pending = loadImagePixels('/api/lyric-proxy?url=https%3A%2F%2Fp1.music.126.net%2F503-test.jpg', {
            silent: true,
            priority: 'low',
        });
        await vi.runAllTimersAsync();

        await expect(pending).resolves.toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(4); // 1 initial + 3 bounded retries
    });
});
