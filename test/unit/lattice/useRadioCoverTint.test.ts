// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as colorExtractor from '@/utils/colorExtractor';
import { sampleCover, useRadioCoverTint, type RadioCoverTint } from '@/components/app/lattice/radio/useRadioCoverTint';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
    if (root) {
        act(() => {
            root!.unmount();
        });
        root = null;
    }
    container?.remove();
    container = null;
    vi.restoreAllMocks();
});

const solidPixels = (r: number, g: number, b: number): Uint8ClampedArray => {
    const data = new Uint8ClampedArray(16 * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
    }
    return data;
};

describe('useRadioCoverTint cancellation and AbortSignal', () => {
    it('passes AbortSignal to loadImagePixels, ref-counts shared callers, and does not poison cache on abort', async () => {
        const signals: AbortSignal[] = [];
        const priorities: Array<string | undefined> = [];
        let callCount = 0;

        const spy = vi.spyOn(colorExtractor, 'loadImagePixels').mockImplementation((_url, options) => {
            callCount += 1;
            priorities.push(options?.priority);
            if (options?.signal) signals.push(options.signal);
            if (callCount === 1) {
                return new Promise<Uint8ClampedArray | null>((resolve) => {
                    options?.signal?.addEventListener('abort', () => resolve(null), { once: true });
                });
            }
            return Promise.resolve(solidPixels(220, 60, 40));
        });

        const url = 'https://p1.music.126.net/radio-cover-abort-test.jpg';
        const controller1 = new AbortController();
        const controller2 = new AbortController();

        const p1 = sampleCover(url, controller1.signal);
        const p2 = sampleCover(url, controller2.signal);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(priorities).toEqual(['low']);
        expect(signals).toHaveLength(1);
        expect(signals[0].aborted).toBe(false);

        // Aborting one of two callers keeps the underlying load alive.
        controller1.abort();
        expect(signals[0].aborted).toBe(false);
        await expect(p1).resolves.toEqual({ color: null, veil: null });

        // Aborting the last caller aborts the underlying loadImagePixels call.
        controller2.abort();
        expect(signals[0].aborted).toBe(true);
        await expect(p2).resolves.toEqual({ color: null, veil: null });
        await Promise.resolve();

        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        // Re-sampling after abort starts a fresh load instead of returning a poisoned cached FAILED entry.
        const fresh = await sampleCover(url);
        expect(spy).toHaveBeenCalledTimes(2);
        expect(fresh.color).toMatch(/^#[0-9a-f]{6}$/i);
    });

    it('aborts pending cover sampling when useRadioCoverTint unmounts or becomes deferred', async () => {
        const signals: AbortSignal[] = [];
        let latest: RadioCoverTint | null = null;

        vi.spyOn(colorExtractor, 'loadImagePixels').mockImplementation((_url, options) => {
            if (options?.signal) signals.push(options.signal);
            return new Promise<Uint8ClampedArray | null>((resolve) => {
                options?.signal?.addEventListener('abort', () => resolve(null), { once: true });
            });
        });

        const coverUrl = 'https://p1.music.126.net/radio-hook-unmount-test.jpg';
        const Harness = ({ deferred }: { deferred: boolean }) => {
            latest = useRadioCoverTint(coverUrl, { deferred });
            return null;
        };

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(createElement(Harness, { deferred: false }));
        });

        expect(signals).toHaveLength(1);
        expect(signals[0].aborted).toBe(false);
        expect(latest).toEqual({ settled: false, color: null, veil: null });

        // Switching to deferred cancels the in-flight sample.
        act(() => {
            root!.render(createElement(Harness, { deferred: true }));
        });
        expect(signals[0].aborted).toBe(true);

        // Switching back to non-deferred restarts sampling cleanly (cache was not poisoned).
        act(() => {
            root!.render(createElement(Harness, { deferred: false }));
        });
        expect(signals).toHaveLength(2);
        expect(signals[1].aborted).toBe(false);

        // Unmounting cancels the active sampling task.
        act(() => {
            root!.unmount();
        });
        root = null;
        expect(signals[1].aborted).toBe(true);
    });
});
