// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAndroidViewport, type AndroidViewportState } from '../../../src/components/android/useAndroidViewport';

// Verifies useAndroidViewport initial classification, rAF coalescing across resize/orientation events, no-op suppression, and unmount cleanup.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setWindowSize = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
};

describe('useAndroidViewport', () => {
    let container: HTMLDivElement;
    let root: Root;
    let originalScreenOrientation: unknown;
    let rafQueue: Map<number, FrameRequestCallback>;
    let nextRafId: number;
    let rafSpy: ReturnType<typeof vi.fn>;
    let cancelRafSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        originalScreenOrientation = (window.screen as { orientation?: unknown }).orientation;
        rafQueue = new Map<number, FrameRequestCallback>();
        nextRafId = 1;
        rafSpy = vi.fn((cb: FrameRequestCallback) => {
            const id = nextRafId;
            nextRafId += 1;
            rafQueue.set(id, cb);
            return id;
        });
        cancelRafSpy = vi.fn((id: number) => {
            rafQueue.delete(id);
        });
        vi.stubGlobal('requestAnimationFrame', rafSpy);
        vi.stubGlobal('cancelAnimationFrame', cancelRafSpy);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        Object.defineProperty(window.screen, 'orientation', {
            value: originalScreenOrientation,
            configurable: true,
            writable: true,
        });
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const flushRaf = async () => {
        const pending = Array.from(rafQueue.entries());
        rafQueue.clear();
        await act(async () => {
            for (const [, cb] of pending) {
                cb(16);
            }
        });
    };

    it('classifies initial phone-portrait and tablet-landscape viewports accurately', async () => {
        setWindowSize(390, 844);
        let latest: AndroidViewportState | null = null;

        const Probe = () => {
            latest = useAndroidViewport();
            return React.createElement('div', { 'data-testid': 'viewport-probe' }, latest.profile);
        };

        await act(async () => {
            root.render(React.createElement(Probe));
        });

        expect(latest).toEqual({
            width: 390,
            height: 844,
            profile: 'phone-portrait',
            isTablet: false,
            isLandscape: false,
        });

        await act(async () => {
            root.unmount();
        });
        root = createRoot(container);
        setWindowSize(1280, 800);

        await act(async () => {
            root.render(React.createElement(Probe));
        });

        expect(latest).toEqual({
            width: 1280,
            height: 800,
            profile: 'tablet-landscape',
            isTablet: true,
            isLandscape: true,
        });
    });

    it('coalesces burst resize, orientationchange, and screen.orientation.change events into one rAF frame', async () => {
        const mockOrientation = new EventTarget();
        Object.defineProperty(window.screen, 'orientation', {
            value: mockOrientation,
            configurable: true,
            writable: true,
        });

        setWindowSize(390, 844);
        let renderCount = 0;
        let latest: AndroidViewportState | null = null;

        const Probe = () => {
            renderCount += 1;
            latest = useAndroidViewport();
            return React.createElement('div', null, `${latest.width}x${latest.height}`);
        };

        await act(async () => {
            root.render(React.createElement(Probe));
        });
        expect(renderCount).toBe(1);

        // Fire all three viewport event types before the animation frame runs.
        setWindowSize(844, 390);
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('orientationchange'));
        mockOrientation.dispatchEvent(new Event('change'));

        // Coalesced into a single requestAnimationFrame registration.
        expect(rafSpy).toHaveBeenCalledTimes(1);
        expect(renderCount).toBe(1);

        await flushRaf();

        expect(renderCount).toBe(2);
        expect(latest).toEqual({
            width: 844,
            height: 390,
            profile: 'phone-landscape',
            isTablet: false,
            isLandscape: true,
        });
    });

    it('skips redundant state updates when viewport dimensions and profile did not change', async () => {
        setWindowSize(1024, 768);
        let renderCount = 0;

        const Probe = () => {
            renderCount += 1;
            const viewport = useAndroidViewport();
            return React.createElement('div', null, viewport.profile);
        };

        await act(async () => {
            root.render(React.createElement(Probe));
        });
        expect(renderCount).toBe(1);

        window.dispatchEvent(new Event('resize'));
        expect(rafSpy).toHaveBeenCalledTimes(1);
        await flushRaf();

        // Identical width/height/profile returns previous state reference -> no extra render.
        expect(renderCount).toBe(1);
    });

    it('cancels pending rAF and detaches all three listener types on unmount', async () => {
        const mockOrientation = new EventTarget();
        const addOrientationSpy = vi.spyOn(mockOrientation, 'addEventListener');
        const removeOrientationSpy = vi.spyOn(mockOrientation, 'removeEventListener');
        const addWindowSpy = vi.spyOn(window, 'addEventListener');
        const removeWindowSpy = vi.spyOn(window, 'removeEventListener');

        Object.defineProperty(window.screen, 'orientation', {
            value: mockOrientation,
            configurable: true,
            writable: true,
        });

        setWindowSize(412, 915);
        const Probe = () => {
            const viewport = useAndroidViewport();
            return React.createElement('div', null, viewport.profile);
        };

        await act(async () => {
            root.render(React.createElement(Probe));
        });

        expect(addWindowSpy).toHaveBeenCalledWith('resize', expect.any(Function));
        expect(addWindowSpy).toHaveBeenCalledWith('orientationchange', expect.any(Function));
        expect(addOrientationSpy).toHaveBeenCalledWith('change', expect.any(Function));

        // Schedule a pending rAF before unmounting.
        setWindowSize(915, 412);
        window.dispatchEvent(new Event('resize'));
        expect(rafSpy).toHaveBeenCalledTimes(1);
        const scheduledId = rafSpy.mock.results[0]?.value as number;

        await act(async () => {
            root.unmount();
        });

        expect(cancelRafSpy).toHaveBeenCalledWith(scheduledId);
        expect(removeWindowSpy).toHaveBeenCalledWith('resize', expect.any(Function));
        expect(removeWindowSpy).toHaveBeenCalledWith('orientationchange', expect.any(Function));
        expect(removeOrientationSpy).toHaveBeenCalledWith('change', expect.any(Function));

        // Further events after unmount must not schedule new frames.
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('orientationchange'));
        mockOrientation.dispatchEvent(new Event('change'));
        expect(rafSpy).toHaveBeenCalledTimes(1);
    });
});
