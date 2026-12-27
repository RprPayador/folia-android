// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    resolveAndroidBackInterceptionEnabled,
    useAndroidNativeBridge,
    type UseAndroidNativeBridgeOptions,
} from '@/hooks/useAndroidNativeBridge';
import {
    collectAndroidGestureExclusionRects,
    serializeGestureExclusionRects,
    useAndroidGestureExclusion,
} from '@/hooks/useAndroidGestureExclusion';
import { useAndroidUiStore } from '@/components/android/androidUiStore';
import { useLoginWindowStore } from '@/components/login/loginWindowStore';
import { useCollectionNavigationStore } from '@/stores/useCollectionNavigationStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { useSettingsModalStore } from '@/stores/useSettingsModalStore';
import { PlayerState } from '@/types';
import {
    ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT,
    getAndroidBackHandlerCount,
    registerAndroidBackHandler,
    subscribeAndroidBackHandlerCount,
} from '@/utils/androidRuntime';
import {
    createFakeFoliaAndroidPlugin,
    resetAndroidDocumentRootStyles,
} from './fakeFoliaAndroidPlugin';

// Tests predictive back interception state sync and dynamic gesture exclusion rect reporting.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
};

const makeDomRect = (left: number, top: number, right: number, bottom: number): DOMRect => ({
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
    x: left,
    y: top,
    toJSON: () => ({}),
} as DOMRect);

const resetAllStores = () => {
    useAndroidUiStore.setState({
        useClassicGrid: false,
        isQueueSheetOpen: false,
        isStylePickerOpen: false,
        isQualityPickerOpen: false,
        isCommandPaletteOpen: false,
        isCookieDialogOpen: false,
        isMobileStreamingMenuOpen: false,
        selectedCollection: null,
        expandedCarouselSectionId: null,
        keepScreenOn: false,
    });
    useDesktopSettingsStore.setState({
        preventDisplaySleepDuringPlayback: false,
    });
    useLoginWindowStore.setState({ isOpen: false });
    useSettingsModalStore.setState(prev => ({
        settingsModalState: { ...prev.settingsModalState, isOpen: false },
    }));
    useSearchNavigationStore.setState({ isSearchOpen: false });
    useCollectionNavigationStore.getState().clear();
    usePlaybackStore.setState({
        currentSong: null,
        audioSrc: null,
        playerState: PlayerState.PAUSED,
        isLoadingToPlay: false,
        duration: 0,
    });
};

describe('Android predictive back interception sync', () => {
    let container: HTMLDivElement;
    let root: Root;
    let fakeNative: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;
    const unregisterBackHandlers: Array<() => void> = [];

    const mountBridge = (initialProps: Partial<UseAndroidNativeBridgeOptions> = {}) => {
        const defaults: UseAndroidNativeBridgeOptions = {
            currentSong: null,
            cachedCoverUrl: null,
            playerState: PlayerState.PAUSED,
            duration: 0,
            currentTime: motionValue(0),
            unknownArtistLabel: 'Unknown',
            currentView: 'home',
            isDaylight: false,
            onNavigateHome: vi.fn(),
            onCloseOverlay: vi.fn(() => false),
            onPlay: vi.fn(),
            onPause: vi.fn(),
            onPrev: vi.fn(),
            onNext: vi.fn(),
            onSeek: vi.fn(),
        };
        let currentProps: UseAndroidNativeBridgeOptions = { ...defaults, ...initialProps };

        const Probe: React.FC<{ options: UseAndroidNativeBridgeOptions }> = ({ options }) => {
            useAndroidNativeBridge(options);
            return null;
        };

        const render = async (patch?: Partial<UseAndroidNativeBridgeOptions>) => {
            if (patch) {
                currentProps = { ...currentProps, ...patch };
            }
            await act(async () => {
                root.render(React.createElement(Probe, { options: currentProps }));
                await flushMicrotasks();
            });
        };

        return { render };
    };

    beforeEach(() => {
        resetAllStores();
        resetAndroidDocumentRootStyles();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        while (unregisterBackHandlers.length > 0) {
            unregisterBackHandlers.pop()?.();
        }
        act(() => {
            root.unmount();
        });
        container.remove();
        fakeNative?.restore();
        fakeNative = null;
        resetAllStores();
        resetAndroidDocumentRootStyles();
        vi.restoreAllMocks();
    });

    it('notifies back-handler count subscribers idempotently on register and unregister', () => {
        const counts: number[] = [];
        const unsubscribe = subscribeAndroidBackHandlerCount(count => counts.push(count));
        try {
            expect(getAndroidBackHandlerCount()).toBe(0);
            const unregisterA = registerAndroidBackHandler(() => true);
            const unregisterB = registerAndroidBackHandler(() => true);
            expect(getAndroidBackHandlerCount()).toBe(2);

            unregisterB();
            // Calling unregister a second time must be a no-op.
            unregisterB();
            expect(getAndroidBackHandlerCount()).toBe(1);

            unregisterA();
            expect(getAndroidBackHandlerCount()).toBe(0);
            expect(counts).toEqual([1, 2, 1, 0]);
        } finally {
            unsubscribe();
        }
    });

    it('resolves interception disabled only on root home without handlers, overlays, or home sub-views', () => {
        expect(resolveAndroidBackInterceptionEnabled({
            currentView: 'home',
            isOverlayOpen: false,
            backHandlerCount: 0,
            hasHomeSubView: false,
        })).toBe(false);

        expect(resolveAndroidBackInterceptionEnabled({
            currentView: 'player',
            isOverlayOpen: false,
            backHandlerCount: 0,
            hasHomeSubView: false,
        })).toBe(true);

        expect(resolveAndroidBackInterceptionEnabled({
            currentView: 'lattice',
            isOverlayOpen: false,
            backHandlerCount: 0,
            hasHomeSubView: false,
        })).toBe(true);

        expect(resolveAndroidBackInterceptionEnabled({
            currentView: 'home',
            isOverlayOpen: true,
            backHandlerCount: 0,
            hasHomeSubView: false,
        })).toBe(true);

        expect(resolveAndroidBackInterceptionEnabled({
            currentView: 'home',
            isOverlayOpen: false,
            backHandlerCount: 1,
            hasHomeSubView: false,
        })).toBe(true);

        expect(resolveAndroidBackInterceptionEnabled({
            currentView: 'home',
            isOverlayOpen: false,
            backHandlerCount: 0,
            hasHomeSubView: true,
        })).toBe(true);
    });

    it('syncs setBackInterceptionEnabled across root home, back handlers, overlays, home sub-views, and views with deduplication', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const harness = mountBridge({ currentView: 'home' });
        await harness.render();

        // Root home starts with interception disabled (enables native predictive back preview).
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(1);
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });

        // Registering a nested back handler flips interception to true.
        let unregisterHandler: (() => void) | null = null;
        await act(async () => {
            unregisterHandler = registerAndroidBackHandler(() => true);
            await flushMicrotasks();
        });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(2);
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: true });

        // Opening an overlay while handler is still active is deduplicated (stays true).
        await act(async () => {
            useAndroidUiStore.setState({ isQueueSheetOpen: true });
            await flushMicrotasks();
        });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(2);

        // Removing the handler while overlay is still open stays true (deduplicated).
        await act(async () => {
            unregisterHandler?.();
            unregisterHandler = null;
            await flushMicrotasks();
        });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(2);

        // Closing the overlay returns to root home -> flips back to false.
        await act(async () => {
            useAndroidUiStore.setState({ isQueueSheetOpen: false });
            await flushMicrotasks();
        });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(3);
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });

        // Expanding a carousel section on home flips to true, collapsing restores false.
        await act(async () => {
            useAndroidUiStore.setState({ expandedCarouselSectionId: 'netease-playlists' });
            await flushMicrotasks();
        });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(4);
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: true });

        await act(async () => {
            useAndroidUiStore.setState({ expandedCarouselSectionId: null });
            await flushMicrotasks();
        });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(5);
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });

        // Navigating to player -> true, navigating to lattice -> deduplicated true, back to home -> false.
        await harness.render({ currentView: 'player' });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(6);
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: true });

        await harness.render({ currentView: 'lattice' });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(6);

        await harness.render({ currentView: 'home' });
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenCalledTimes(7);
        expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });
    });
});

describe('Android gesture exclusion rect collection and hook', () => {
    let container: HTMLDivElement;
    let root: Root;
    let fakeNative: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;

    beforeEach(() => {
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        Object.defineProperty(window, 'innerWidth', { value: 360, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        fakeNative?.restore();
        fakeNative = null;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('collects visible targets in priority order, expands scrubber to root width, and filters hidden/offscreen nodes', () => {
        const wall = document.createElement('div');
        wall.className = 'lattice-field';
        wall.getBoundingClientRect = () => makeDomRect(0, 0, 360, 800);

        const carousel = document.createElement('div');
        carousel.className = 'android-carousel-row';
        carousel.getBoundingClientRect = () => makeDomRect(0, 220, 360, 340);

        const hiddenCarousel = document.createElement('div');
        hiddenCarousel.className = 'android-carousel-row';
        hiddenCarousel.style.display = 'none';
        hiddenCarousel.getBoundingClientRect = () => makeDomRect(0, 360, 360, 480);

        const offscreenRadio = document.createElement('div');
        offscreenRadio.className = 'lattice-radio';
        offscreenRadio.getBoundingClientRect = () => makeDomRect(0, 900, 360, 1200);

        const scrubberRoot = document.createElement('div');
        scrubberRoot.className = 'android-scrubber-root';
        scrubberRoot.getBoundingClientRect = () => makeDomRect(12, 680, 348, 724);

        const scrubber = document.createElement('div');
        scrubber.className = 'android-scrubber';
        scrubber.getBoundingClientRect = () => makeDomRect(56, 680, 304, 724);
        scrubberRoot.appendChild(scrubber);

        container.append(wall, carousel, hiddenCarousel, offscreenRadio, scrubberRoot);

        const collected = collectAndroidGestureExclusionRects(document, 360, 800);
        expect(collected).toEqual([
            { left: 12, top: 680, right: 348, bottom: 724, priority: 100 },
            { left: 0, top: 220, right: 360, bottom: 340, priority: 50 },
            { left: 0, top: 0, right: 360, bottom: 800, priority: 20 },
        ]);
        expect(serializeGestureExclusionRects(collected)).toBe('12,680,348,724,100|0,220,360,340,50|0,0,360,800,20');
    });

    it('throttles rapid scroll updates, deduplicates unchanged rects, and clears on unmount', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        let scrubberTop = 640;
        const domHost = document.createElement('div');
        const scrubber = document.createElement('div');
        scrubber.className = 'android-scrubber';
        scrubber.getBoundingClientRect = () => makeDomRect(0, scrubberTop, 360, scrubberTop + 44);
        domHost.appendChild(scrubber);
        document.body.appendChild(domHost);

        const Host: React.FC<{ triggerKey: string }> = ({ triggerKey }) => {
            useAndroidGestureExclusion(triggerKey, 100);
            return null;
        };

        try {
            await act(async () => {
                root.render(React.createElement(Host, { triggerKey: 'player' }));
                await flushMicrotasks();
            });

            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 0, top: 640, right: 360, bottom: 684, priority: 100 }],
            });

            // Burst of scroll events within 100ms window coalesces into a single trailing sync.
            scrubberTop = 620;
            window.dispatchEvent(new Event('scroll'));
            scrubberTop = 600;
            window.dispatchEvent(new Event('scroll'));
            scrubberTop = 580;
            window.dispatchEvent(new Event('scroll'));
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(1);

            await act(async () => {
                vi.advanceTimersByTime(100);
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 0, top: 580, right: 360, bottom: 624, priority: 100 }],
            });

            // Another resize event with identical coordinates is deduplicated.
            await act(async () => {
                vi.advanceTimersByTime(150);
                window.dispatchEvent(new Event('resize'));
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);

            // Native resync event invalidates deduplication cache and resubmits identical coordinates.
            await act(async () => {
                vi.advanceTimersByTime(150);
                window.dispatchEvent(new CustomEvent(ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT));
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(3);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 0, top: 580, right: 360, bottom: 624, priority: 100 }],
            });

            // Ordinary resize with identical coordinates remains deduplicated after resync.
            await act(async () => {
                vi.advanceTimersByTime(150);
                window.dispatchEvent(new Event('resize'));
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(3);

            // Unmounting clears native exclusion rects.
            await act(async () => {
                root.unmount();
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(4);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            // Resync events dispatched after unmount are ignored.
            await act(async () => {
                vi.advanceTimersByTime(150);
                window.dispatchEvent(new CustomEvent(ANDROID_GESTURE_EXCLUSION_RESYNC_EVENT));
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(4);
        } finally {
            domHost.remove();
        }
    });
});
