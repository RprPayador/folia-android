// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as colorExtractor from '@/utils/colorExtractor';
import {
    acquireBravaisArtistTone,
    peekArtistTone,
    useBravaisArtistTone,
    type BravaisArtistTone,
} from '@/library/suites/bravais/bravaisArtistTone';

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
    const data = new Uint8ClampedArray(4 * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
    }
    return data;
};

describe('bravaisArtistTone cancellation and cleanup', () => {
    it('cancels active sampling on last holder release without poisoning cache and allows re-acquire', async () => {
        const signals: AbortSignal[] = [];
        const priorities: Array<string | undefined> = [];
        let callIndex = 0;

        const spy = vi.spyOn(colorExtractor, 'loadImagePixels').mockImplementation((_url, options) => {
            callIndex += 1;
            priorities.push(options?.priority);
            if (options?.signal) signals.push(options.signal);
            if (callIndex === 1) {
                return new Promise<Uint8ClampedArray | null>((resolve) => {
                    options?.signal?.addEventListener('abort', () => resolve(null), { once: true });
                });
            }
            return Promise.resolve(solidPixels(180, 40, 40));
        });

        const url = 'https://p1.music.126.net/artist-tone-abort-test.jpg';
        const release1 = acquireBravaisArtistTone(url);
        const release2 = acquireBravaisArtistTone(url);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(priorities).toEqual(['low']);
        expect(signals).toHaveLength(1);
        expect(signals[0].aborted).toBe(false);

        // Releasing one of two holders keeps the sampling task alive.
        release1();
        expect(signals[0].aborted).toBe(false);

        // Releasing the last holder aborts the task cleanly.
        release2();
        expect(signals[0].aborted).toBe(true);
        await Promise.resolve();
        await Promise.resolve();

        // Aborted task must not poison the tone cache.
        expect(peekArtistTone(url)).toBeUndefined();

        // Re-acquiring starts a fresh load and resolves to the computed tone.
        const release3 = acquireBravaisArtistTone(url);
        expect(spy).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => {
            expect(peekArtistTone(url)).toBe('hsl(0 62% 66%)');
        });
        release3();
    });

    it('drops queued artist tone requests before they ever start when released', async () => {
        const requestedUrls: string[] = [];
        const spy = vi.spyOn(colorExtractor, 'loadImagePixels').mockImplementation((url, options) => {
            requestedUrls.push(url);
            return new Promise<Uint8ClampedArray | null>((resolve) => {
                options?.signal?.addEventListener('abort', () => resolve(null), { once: true });
            });
        });

        // Fill all 3 MAX_ACTIVE slots.
        const releases = [1, 2, 3].map(i => acquireBravaisArtistTone(`https://p1.music.126.net/artist-slot-${i}.jpg`));
        expect(spy).toHaveBeenCalledTimes(3);

        // 4th URL is queued, not yet active.
        const queuedUrl = 'https://p1.music.126.net/artist-queued-cancel.jpg';
        const releaseQueued = acquireBravaisArtistTone(queuedUrl);
        expect(spy).toHaveBeenCalledTimes(3);

        // Release queued URL before any active slot frees up.
        releaseQueued();

        // Now abort the 3 active slots so pump() drains.
        releases.forEach(release => release());
        await Promise.resolve();
        await Promise.resolve();

        expect(requestedUrls.some(url => url.includes('artist-queued-cancel.jpg'))).toBe(false);
        expect(peekArtistTone(queuedUrl)).toBeUndefined();
    });

    it('cleans up and aborts sampling when useBravaisArtistTone unmounts', async () => {
        let capturedSignal: AbortSignal | undefined;
        let lastTone: BravaisArtistTone | undefined;

        vi.spyOn(colorExtractor, 'loadImagePixels').mockImplementation((_url, options) => {
            capturedSignal = options?.signal;
            return new Promise<Uint8ClampedArray | null>((resolve) => {
                options?.signal?.addEventListener('abort', () => resolve(null), { once: true });
            });
        });

        const url = 'https://p1.music.126.net/artist-hook-unmount.jpg';
        const Harness = ({ enabled }: { enabled: boolean }) => {
            lastTone = useBravaisArtistTone(url, enabled);
            return null;
        };

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(createElement(Harness, { enabled: true }));
        });

        expect(capturedSignal).toBeDefined();
        expect(capturedSignal!.aborted).toBe(false);
        expect(lastTone).toBeUndefined();

        act(() => {
            root!.unmount();
        });
        root = null;

        expect(capturedSignal!.aborted).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(peekArtistTone(url)).toBeUndefined();
    });
});
