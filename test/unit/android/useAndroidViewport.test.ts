// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAndroidViewport, type AndroidViewportState } from '../../../src/components/android/useAndroidViewport';
import { ANDROID_FOLD_POSTURE_CHANGED_EVENT, ANDROID_INSETS_CHANGED_EVENT } from '../../../src/utils/android/nativePlugin';
import { DEFAULT_ANDROID_FOLD_POSTURE } from '../../../src/utils/android/viewport';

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
    let originalCapacitor: unknown;
    let rafQueue: Map<number, FrameRequestCallback>;
    let nextRafId: number;
    let rafSpy: ReturnType<typeof vi.fn>;
    let cancelRafSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        originalScreenOrientation = (window.screen as { orientation?: unknown }).orientation;
        originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;
        document.documentElement.removeAttribute('data-android-multi-window');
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
        (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
        document.documentElement.removeAttribute('data-android-multi-window');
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
            fold: DEFAULT_ANDROID_FOLD_POSTURE,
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
            fold: DEFAULT_ANDROID_FOLD_POSTURE,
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
            fold: DEFAULT_ANDROID_FOLD_POSTURE,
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
        expect(addWindowSpy).toHaveBeenCalledWith(ANDROID_INSETS_CHANGED_EVENT, expect.any(Function));
        expect(addWindowSpy).toHaveBeenCalledWith(ANDROID_FOLD_POSTURE_CHANGED_EVENT, expect.any(Function));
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
        expect(removeWindowSpy).toHaveBeenCalledWith(ANDROID_INSETS_CHANGED_EVENT, expect.any(Function));
        expect(removeWindowSpy).toHaveBeenCalledWith(ANDROID_FOLD_POSTURE_CHANGED_EVENT, expect.any(Function));
        expect(removeOrientationSpy).toHaveBeenCalledWith('change', expect.any(Function));

        // Further events after unmount must not schedule new frames.
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('orientationchange'));
        window.dispatchEvent(new CustomEvent(ANDROID_INSETS_CHANGED_EVENT));
        mockOrientation.dispatchEvent(new Event('change'));
        expect(rafSpy).toHaveBeenCalledTimes(1);
    });

    it('recomputes viewport profile on folia-android-insets-changed when multi-window attribute toggles', async () => {
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
        Object.defineProperty(window.screen, 'width', { value: 924, configurable: true });
        Object.defineProperty(window.screen, 'height', { value: 1480, configurable: true });
        Object.defineProperty(window.screen, 'orientation', {
            value: { type: 'portrait-primary' },
            configurable: true,
            writable: true,
        });

        setWindowSize(924, 620);
        document.documentElement.setAttribute('data-android-multi-window', 'false');

        let latest: AndroidViewportState | null = null;
        const Probe = () => {
            latest = useAndroidViewport();
            return React.createElement('div', null, latest.profile);
        };

        await act(async () => {
            root.render(React.createElement(Probe));
        });
        expect(latest).toEqual({
            width: 924,
            height: 620,
            profile: 'tablet-portrait',
            isTablet: true,
            isLandscape: false,
            fold: DEFAULT_ANDROID_FOLD_POSTURE,
        });

        // Entering top-bottom split-screen updates data-android-multi-window and fires folia-android-insets-changed without resize.
        document.documentElement.setAttribute('data-android-multi-window', 'true');
        window.dispatchEvent(new CustomEvent(ANDROID_INSETS_CHANGED_EVENT, {
            detail: { isInMultiWindowMode: true },
        }));
        expect(rafSpy).toHaveBeenCalledTimes(1);
        await flushRaf();

        expect(latest).toEqual({
            width: 924,
            height: 620,
            profile: 'tablet-landscape',
            isTablet: true,
            isLandscape: true,
            fold: DEFAULT_ANDROID_FOLD_POSTURE,
        });

        // Exiting multi-window restores portrait lock on the next insets-changed event.
        document.documentElement.setAttribute('data-android-multi-window', 'false');
        window.dispatchEvent(new CustomEvent(ANDROID_INSETS_CHANGED_EVENT, {
            detail: { isInMultiWindowMode: false },
        }));
        expect(rafSpy).toHaveBeenCalledTimes(2);
        await flushRaf();

        expect(latest).toEqual({
            width: 924,
            height: 620,
            profile: 'tablet-portrait',
            isTablet: true,
            isLandscape: false,
            fold: DEFAULT_ANDROID_FOLD_POSTURE,
        });
    });
});
