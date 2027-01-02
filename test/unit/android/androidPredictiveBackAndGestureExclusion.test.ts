// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { Volume2 } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FastColorPicker from '@/components/shared/FastColorPicker';
import LatticePosterTintControls from '@/components/shared/LatticePosterTintControls';
import { TemperaRangeControl } from '@/components/visualizer/tempera/TemperaSettingsControls';
import { WallToolsRow, type WallToolsEntry } from '@/components/wall/WallToolsRows';
import { FoliumParamFields, type FoliumParamFieldToken } from '@/mods/params/FoliumParamFields';
import type { FoliumSetting } from '@/mods/folium/contract';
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
import { useLocalFolderAccessStore } from '@/components/local-folder-access/localFolderAccessCheck';
import { useLoginWindowStore } from '@/components/login/loginWindowStore';
import { useAddToPlaylistStore } from '@/stores/useAddToPlaylistStore';
import { useCollectionNavigationStore } from '@/stores/useCollectionNavigationStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { usePlaybackEntryViewStore } from '@/stores/usePlaybackEntryViewStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { usePonderStore } from '@/stores/usePonderStore';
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
        isUserGuideModalOpen: false,
    }));
    useAddToPlaylistStore.setState({ isOpen: false, songs: null, origin: null });
    usePonderStore.setState({ session: null, isNavigationOpen: false });
    usePlaybackEntryViewStore.setState({ isPlaybackEntryViewPromptOpen: false, promptPages: [] });
    useLocalFolderAccessStore.setState({ isOpen: false });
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

    it('excludes controls when any ancestor is hidden via opacity, display, visibility, hidden, inert, or aria-hidden', () => {
        const makeScrubberInAncestor = (top: number, setupAncestor: (ancestor: HTMLDivElement) => void) => {
            const ancestor = document.createElement('div');
            setupAncestor(ancestor);
            const scrubber = document.createElement('div');
            scrubber.className = 'android-scrubber';
            scrubber.getBoundingClientRect = () => makeDomRect(16, top, 344, top + 44);
            ancestor.appendChild(scrubber);
            container.appendChild(ancestor);
            return scrubber;
        };

        // Hidden via ancestor opacity: 0 (immersive HUD fade-out / split idle hidden).
        makeScrubberInAncestor(500, ancestor => {
            ancestor.style.opacity = '0';
        });
        // Hidden via ancestor display: none.
        makeScrubberInAncestor(550, ancestor => {
            ancestor.style.display = 'none';
        });
        // Hidden via ancestor visibility: collapse.
        makeScrubberInAncestor(600, ancestor => {
            ancestor.style.visibility = 'collapse';
        });
        // Hidden via ancestor hidden attribute.
        makeScrubberInAncestor(650, ancestor => {
            ancestor.hidden = true;
        });
        // Hidden via ancestor inert attribute.
        makeScrubberInAncestor(700, ancestor => {
            ancestor.setAttribute('inert', '');
        });
        // Hidden via ancestor HTMLElement.inert property.
        makeScrubberInAncestor(720, ancestor => {
            Object.defineProperty(ancestor, 'inert', { value: true, configurable: true });
        });
        // Hidden via ancestor aria-hidden="true".
        makeScrubberInAncestor(740, ancestor => {
            ancestor.setAttribute('aria-hidden', 'true');
        });

        // Visible active scrubber should still be collected.
        const visibleScrubber = document.createElement('div');
        visibleScrubber.className = 'android-scrubber';
        visibleScrubber.getBoundingClientRect = () => makeDomRect(12, 680, 348, 724);
        container.appendChild(visibleScrubber);

        const collected = collectAndroidGestureExclusionRects(document, 360, 800);
        expect(collected).toEqual([
            { left: 12, top: 680, right: 348, bottom: 724, priority: 100 },
        ]);
    });

    it('excludes targets with computed pointer-events: none while keeping pointer-events: auto children inside pointer-events: none wrappers', () => {
        const disabledScrubber = document.createElement('div');
        disabledScrubber.className = 'android-scrubber';
        disabledScrubber.style.pointerEvents = 'none';
        disabledScrubber.getBoundingClientRect = () => makeDomRect(0, 620, 360, 664);

        const transparentHudWrapper = document.createElement('div');
        transparentHudWrapper.style.pointerEvents = 'none';
        const interactiveScrubber = document.createElement('div');
        interactiveScrubber.className = 'android-scrubber';
        interactiveScrubber.style.pointerEvents = 'auto';
        interactiveScrubber.getBoundingClientRect = () => makeDomRect(16, 680, 344, 724);
        transparentHudWrapper.appendChild(interactiveScrubber);

        container.append(disabledScrubber, transparentHudWrapper);

        const collected = collectAndroidGestureExclusionRects(document, 360, 800);
        expect(collected).toEqual([
            { left: 16, top: 680, right: 344, bottom: 724, priority: 100 },
        ]);
    });

    it('scopes exclusion rects to the topmost active aria-modal overlay and ignores exiting modals', () => {
        const underlyingScrubber = document.createElement('div');
        underlyingScrubber.className = 'android-scrubber';
        underlyingScrubber.getBoundingClientRect = () => makeDomRect(0, 680, 360, 724);

        const underlyingCarousel = document.createElement('div');
        underlyingCarousel.className = 'android-carousel-row';
        underlyingCarousel.getBoundingClientRect = () => makeDomRect(0, 220, 360, 340);

        const firstModal = document.createElement('div');
        firstModal.setAttribute('role', 'dialog');
        firstModal.setAttribute('aria-modal', 'true');
        const firstModalCarousel = document.createElement('div');
        firstModalCarousel.className = 'android-carousel-row';
        firstModalCarousel.getBoundingClientRect = () => makeDomRect(12, 300, 348, 420);
        firstModal.appendChild(firstModalCarousel);

        const topModal = document.createElement('div');
        topModal.setAttribute('role', 'dialog');
        topModal.setAttribute('aria-modal', 'true');
        const topModalCarousel = document.createElement('div');
        topModalCarousel.className = 'android-carousel-row';
        topModalCarousel.getBoundingClientRect = () => makeDomRect(20, 440, 340, 540);
        topModal.appendChild(topModalCarousel);

        // Exiting modal with opacity: 0 should not suppress the active modal below it.
        const exitingModal = document.createElement('div');
        exitingModal.setAttribute('role', 'dialog');
        exitingModal.setAttribute('aria-modal', 'true');
        exitingModal.style.opacity = '0';

        container.append(underlyingScrubber, underlyingCarousel, firstModal, topModal, exitingModal);

        expect(collectAndroidGestureExclusionRects(document, 360, 800)).toEqual([
            { left: 20, top: 440, right: 340, bottom: 540, priority: 50 },
        ]);

        // When the top modal starts exiting via pointer-events: none, scope falls back to firstModal.
        topModal.style.pointerEvents = 'none';
        expect(collectAndroidGestureExclusionRects(document, 360, 800)).toEqual([
            { left: 12, top: 300, right: 348, bottom: 420, priority: 50 },
        ]);

        // When no modal is active, underlying player and home controls are collected again.
        firstModal.setAttribute('inert', '');
        expect(collectAndroidGestureExclusionRects(document, 360, 800)).toEqual([
            { left: 0, top: 680, right: 360, bottom: 724, priority: 100 },
            { left: 0, top: 220, right: 360, bottom: 340, priority: 50 },
        ]);
    });

    it('still enforces hidden, inert, and aria-hidden checks when window.getComputedStyle is unavailable', () => {
        const inertAncestor = document.createElement('div');
        inertAncestor.setAttribute('inert', '');
        const inertScrubber = document.createElement('div');
        inertScrubber.className = 'android-scrubber';
        inertScrubber.getBoundingClientRect = () => makeDomRect(0, 620, 360, 664);
        inertAncestor.appendChild(inertScrubber);

        const ariaHiddenAncestor = document.createElement('div');
        ariaHiddenAncestor.setAttribute('aria-hidden', 'true');
        const ariaHiddenScrubber = document.createElement('div');
        ariaHiddenScrubber.className = 'android-scrubber';
        ariaHiddenScrubber.getBoundingClientRect = () => makeDomRect(0, 680, 360, 724);
        ariaHiddenAncestor.appendChild(ariaHiddenScrubber);

        const visibleScrubber = document.createElement('div');
        visibleScrubber.className = 'android-scrubber';
        visibleScrubber.getBoundingClientRect = () => makeDomRect(10, 730, 350, 774);

        container.append(inertAncestor, ariaHiddenAncestor, visibleScrubber);

        const originalGetComputedStyle = window.getComputedStyle;
        Object.defineProperty(window, 'getComputedStyle', { value: undefined, configurable: true });
        try {
            expect(collectAndroidGestureExclusionRects(document, 360, 800)).toEqual([
                { left: 10, top: 730, right: 350, bottom: 774, priority: 100 },
            ]);
        } finally {
            Object.defineProperty(window, 'getComputedStyle', { value: originalGetComputedStyle, configurable: true });
        }
    });

    it('syncs exclusion rects when MutationObserver observes inert, aria-hidden, and aria-modal attribute changes', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const domHost = document.createElement('div');
        const footer = document.createElement('footer');
        const scrubber = document.createElement('div');
        scrubber.className = 'android-scrubber';
        scrubber.getBoundingClientRect = () => makeDomRect(0, 680, 360, 724);
        footer.appendChild(scrubber);

        const modal = document.createElement('div');
        modal.setAttribute('role', 'dialog');

        domHost.append(footer, modal);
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
                rects: [{ left: 0, top: 680, right: 360, bottom: 724, priority: 100 }],
            });

            // Setting inert on ancestor footer clears exclusion rects.
            await act(async () => {
                vi.advanceTimersByTime(150);
                footer.setAttribute('inert', '');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            // Removing inert restores exclusion rects.
            await act(async () => {
                vi.advanceTimersByTime(150);
                footer.removeAttribute('inert');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(3);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 0, top: 680, right: 360, bottom: 724, priority: 100 }],
            });

            // Toggling aria-hidden="true" on ancestor footer clears exclusion rects.
            await act(async () => {
                vi.advanceTimersByTime(150);
                footer.setAttribute('aria-hidden', 'true');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(4);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            await act(async () => {
                vi.advanceTimersByTime(150);
                footer.removeAttribute('aria-hidden');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(5);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 0, top: 680, right: 360, bottom: 724, priority: 100 }],
            });

            // Activating aria-modal="true" on overlay clears underlying scrubber exclusion rects.
            await act(async () => {
                vi.advanceTimersByTime(150);
                modal.setAttribute('aria-modal', 'true');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(6);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            // Deactivating aria-modal restores underlying scrubber exclusion rects.
            await act(async () => {
                vi.advanceTimersByTime(150);
                modal.removeAttribute('aria-modal');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(7);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 0, top: 680, right: 360, bottom: 724, priority: 100 }],
            });
        } finally {
            domHost.remove();
        }
    });

    it('collects modal sliders ahead of 2D color surfaces inside topmost aria-modal and suppresses background controls', () => {
        const backgroundScrubber = document.createElement('div');
        backgroundScrubber.className = 'android-scrubber';
        backgroundScrubber.getBoundingClientRect = () => makeDomRect(0, 680, 360, 724);

        const backgroundStrip = document.createElement('div');
        backgroundStrip.className = 'android-landscape-actions-strip';
        backgroundStrip.getBoundingClientRect = () => makeDomRect(0, 730, 360, 774);

        const modal = document.createElement('div');
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');

        // Place the 2D color surface before the hue bar and range slider in DOM order to verify priority ordering.
        const colorSurface = document.createElement('div');
        colorSurface.setAttribute('role', 'slider');
        colorSurface.setAttribute('data-android-gesture-exclusion', 'surface');
        colorSurface.getBoundingClientRect = () => makeDomRect(16, 120, 344, 308);

        const hueSlider = document.createElement('div');
        hueSlider.setAttribute('role', 'slider');
        hueSlider.setAttribute('data-android-gesture-exclusion', 'slider');
        hueSlider.getBoundingClientRect = () => makeDomRect(16, 320, 344, 332);

        const volumeInput = document.createElement('input');
        volumeInput.type = 'range';
        volumeInput.setAttribute('data-android-gesture-exclusion', 'slider');
        volumeInput.getBoundingClientRect = () => makeDomRect(24, 400, 336, 408);

        modal.append(colorSurface, hueSlider, volumeInput);
        container.append(backgroundScrubber, backgroundStrip, modal);

        expect(collectAndroidGestureExclusionRects(document, 360, 800)).toEqual([
            { left: 16, top: 320, right: 344, bottom: 332, priority: 80 },
            { left: 24, top: 400, right: 336, bottom: 408, priority: 80 },
            { left: 16, top: 120, right: 344, bottom: 308, priority: 60 },
        ]);
    });

    it('collects landscape scrubber ahead of android-landscape-actions-strip in non-modal player mode', () => {
        Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 360, configurable: true });

        const actionsStrip = document.createElement('div');
        actionsStrip.className = 'android-landscape-actions-strip';
        actionsStrip.getBoundingClientRect = () => makeDomRect(24, 300, 776, 344);

        const scrubber = document.createElement('div');
        scrubber.className = 'android-scrubber';
        scrubber.getBoundingClientRect = () => makeDomRect(16, 240, 784, 284);

        container.append(actionsStrip, scrubber);

        expect(collectAndroidGestureExclusionRects(document, 800, 360)).toEqual([
            { left: 16, top: 240, right: 784, bottom: 284, priority: 100 },
            { left: 24, top: 300, right: 776, bottom: 344, priority: 50 },
        ]);
    });

    it('skips disabled and aria-disabled sliders and deduplicates elements matching multiple rules', () => {
        const disabledRange = document.createElement('input');
        disabledRange.type = 'range';
        disabledRange.disabled = true;
        disabledRange.setAttribute('data-android-gesture-exclusion', 'slider');
        disabledRange.getBoundingClientRect = () => makeDomRect(16, 120, 344, 140);

        const ariaDisabledRuler = document.createElement('div');
        ariaDisabledRuler.setAttribute('role', 'slider');
        ariaDisabledRuler.setAttribute('aria-disabled', 'true');
        ariaDisabledRuler.setAttribute('data-android-gesture-exclusion', 'slider');
        ariaDisabledRuler.getBoundingClientRect = () => makeDomRect(16, 180, 344, 236);

        const enabledRange = document.createElement('input');
        enabledRange.type = 'range';
        enabledRange.setAttribute('data-android-gesture-exclusion', 'slider');
        enabledRange.getBoundingClientRect = () => makeDomRect(16, 260, 344, 280);

        // Matches both .android-scrubber (100) and [data-android-gesture-exclusion="slider"] (80).
        const dualRuleScrubber = document.createElement('div');
        dualRuleScrubber.className = 'android-scrubber';
        dualRuleScrubber.setAttribute('data-android-gesture-exclusion', 'slider');
        dualRuleScrubber.getBoundingClientRect = () => makeDomRect(12, 680, 348, 724);

        // Matches both [data-android-gesture-exclusion="slider"] (80) and .android-landscape-actions-strip (50).
        const dualRuleStrip = document.createElement('div');
        dualRuleStrip.className = 'android-landscape-actions-strip';
        dualRuleStrip.setAttribute('data-android-gesture-exclusion', 'slider');
        dualRuleStrip.getBoundingClientRect = () => makeDomRect(12, 730, 348, 774);

        container.append(disabledRange, ariaDisabledRuler, enabledRange, dualRuleScrubber, dualRuleStrip);

        expect(collectAndroidGestureExclusionRects(document, 360, 800)).toEqual([
            { left: 12, top: 680, right: 348, bottom: 724, priority: 100 },
            { left: 16, top: 260, right: 344, bottom: 280, priority: 80 },
            { left: 12, top: 730, right: 348, bottom: 774, priority: 80 },
        ]);
    });

    it('syncs exclusion rects when MutationObserver observes data-android-gesture-exclusion, disabled, and aria-disabled changes', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const domHost = document.createElement('div');
        const modal = document.createElement('div');
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.getBoundingClientRect = () => makeDomRect(20, 300, 340, 320);
        modal.appendChild(slider);
        domHost.appendChild(modal);
        document.body.appendChild(domHost);

        const Host: React.FC<{ triggerKey: string }> = ({ triggerKey }) => {
            useAndroidGestureExclusion(triggerKey, 100);
            return null;
        };

        try {
            await act(async () => {
                root.render(React.createElement(Host, { triggerKey: 'settings' }));
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            // Adding data-android-gesture-exclusion="slider" triggers collection and sync.
            await act(async () => {
                vi.advanceTimersByTime(150);
                slider.setAttribute('data-android-gesture-exclusion', 'slider');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 20, top: 300, right: 340, bottom: 320, priority: 80 }],
            });

            // Disabling the range slider (e.g. fixed-volume HiFi) removes it from exclusion rects.
            await act(async () => {
                vi.advanceTimersByTime(150);
                slider.setAttribute('disabled', '');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(3);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            // Re-enabling restores the exclusion rect.
            await act(async () => {
                vi.advanceTimersByTime(150);
                slider.removeAttribute('disabled');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(4);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 20, top: 300, right: 340, bottom: 320, priority: 80 }],
            });

            // Setting aria-disabled="true" removes it from exclusion rects.
            await act(async () => {
                vi.advanceTimersByTime(150);
                slider.setAttribute('aria-disabled', 'true');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(5);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            // Clearing aria-disabled restores it and switching to "surface" updates priority to 60.
            await act(async () => {
                vi.advanceTimersByTime(150);
                slider.removeAttribute('aria-disabled');
                slider.setAttribute('data-android-gesture-exclusion', 'surface');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(6);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 20, top: 300, right: 340, bottom: 320, priority: 60 }],
            });
        } finally {
            domHost.remove();
        }
    });

    it('re-syncs exclusion rects on transitionend, transitioncancel, animationend, and animationcancel for relevant subtrees', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const dispatchMotionEvent = (
            target: EventTarget,
            type: 'transitionend' | 'transitioncancel' | 'animationend' | 'animationcancel',
            propertyName?: string,
        ) => {
            const event = new Event(type, { bubbles: true });
            if (propertyName !== undefined) {
                Object.defineProperty(event, 'propertyName', { value: propertyName, configurable: true });
            }
            target.dispatchEvent(event);
        };

        let panelRect = makeDomRect(-360, 660, 0, 704);
        let controlOpacity = '0';
        const domHost = document.createElement('div');
        const splitPanel = document.createElement('div');
        splitPanel.className = 'android-split-panel';

        const idleControl = document.createElement('div');
        idleControl.className = 'android-split-idle-control';

        const scrubber = document.createElement('div');
        scrubber.className = 'android-scrubber';
        scrubber.getBoundingClientRect = () => panelRect;
        idleControl.appendChild(scrubber);
        splitPanel.appendChild(idleControl);

        const unrelatedLyricLine = document.createElement('div');
        unrelatedLyricLine.className = 'lyric-line';
        domHost.append(splitPanel, unrelatedLyricLine);
        document.body.appendChild(domHost);

        const originalGetComputedStyle = window.getComputedStyle.bind(window);
        vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudoElt) => {
            const style = originalGetComputedStyle(element, pseudoElt);
            if (element === idleControl) {
                return new Proxy(style, {
                    get(target, prop, receiver) {
                        if (prop === 'opacity') {
                            return controlOpacity;
                        }
                        return Reflect.get(target, prop, receiver);
                    },
                });
            }
            return style;
        });

        const Host: React.FC<{ triggerKey: string }> = ({ triggerKey }) => {
            useAndroidGestureExclusion(triggerKey, 100);
            return null;
        };

        try {
            await act(async () => {
                root.render(React.createElement(Host, { triggerKey: 'player-split' }));
                await flushMicrotasks();
            });
            // Initial frame: offscreen and opacity: 0 -> empty exclusion rects.
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            // Panel slides into viewport and fades in; transform transitionend on ancestor panel triggers resync.
            panelRect = makeDomRect(16, 660, 344, 704);
            controlOpacity = '1';
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(splitPanel, 'transitionend', 'transform');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 16, top: 660, right: 344, bottom: 704, priority: 100 }],
            });

            // Unrelated property (background-color) on relevant container does NOT trigger sync even when geometry changed.
            panelRect = makeDomRect(16, 620, 344, 664);
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(idleControl, 'transitionend', 'background-color');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);

            // Unrelated element (lyric line) transitioning transform or ending animation does NOT trigger sync.
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(unrelatedLyricLine, 'transitionend', 'transform');
                dispatchMotionEvent(unrelatedLyricLine, 'animationend');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);

            // Non-Element target (window) does not throw and does not trigger sync.
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(window, 'transitionend', 'transform');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);

            // Opacity transitionend on idle control container triggers resync with updated rect.
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(idleControl, 'transitionend', 'opacity');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(3);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 16, top: 620, right: 344, bottom: 664, priority: 100 }],
            });

            // animationend (e.g. .android-hud-in) on ancestor container triggers resync.
            panelRect = makeDomRect(16, 600, 344, 644);
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(idleControl, 'animationend');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(4);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 16, top: 600, right: 344, bottom: 644, priority: 100 }],
            });

            // transitioncancel and animationcancel also re-sync final state when animations are interrupted.
            panelRect = makeDomRect(16, 580, 344, 624);
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(splitPanel, 'transitioncancel', 'transform');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(5);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 16, top: 580, right: 344, bottom: 624, priority: 100 }],
            });

            panelRect = makeDomRect(16, 560, 344, 604);
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(idleControl, 'animationcancel');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(6);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [{ left: 16, top: 560, right: 344, bottom: 604, priority: 100 }],
            });

            // Unmounting removes all four motion listeners and clears rects.
            await act(async () => {
                root.unmount();
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(7);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({ rects: [] });

            panelRect = makeDomRect(16, 540, 344, 584);
            await act(async () => {
                vi.advanceTimersByTime(150);
                dispatchMotionEvent(splitPanel, 'transitionend', 'transform');
                dispatchMotionEvent(splitPanel, 'transitioncancel', 'opacity');
                dispatchMotionEvent(idleControl, 'animationend');
                dispatchMotionEvent(idleControl, 'animationcancel');
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(7);
        } finally {
            domHost.remove();
        }
    });

    it('skips querySelectorAll, getComputedStyle, and layout reads during 60Hz steady-state playback style mutations', async () => {
        fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const domHost = document.createElement('div');
        const scrubberWrapper = document.createElement('div');
        const scrubberRoot = document.createElement('div');
        scrubberRoot.className = 'android-scrubber-root';
        const scrubberRootRectSpy = vi.fn(() => makeDomRect(12, 680, 348, 724));
        scrubberRoot.getBoundingClientRect = scrubberRootRectSpy;

        const scrubber = document.createElement('div');
        scrubber.className = 'android-scrubber';
        const scrubberRectSpy = vi.fn(() => makeDomRect(24, 680, 336, 724));
        scrubber.getBoundingClientRect = scrubberRectSpy;
        scrubberRoot.appendChild(scrubber);
        scrubberWrapper.appendChild(scrubberRoot);

        const carouselA = document.createElement('div');
        carouselA.className = 'android-carousel-row';
        const carouselARectSpy = vi.fn(() => makeDomRect(0, 220, 360, 340));
        carouselA.getBoundingClientRect = carouselARectSpy;

        const carouselB = document.createElement('div');
        carouselB.className = 'android-carousel-row';
        const carouselBRectSpy = vi.fn(() => makeDomRect(0, 380, 360, 500));
        carouselB.getBoundingClientRect = carouselBRectSpy;

        const miniPlayerBar = document.createElement('div');
        miniPlayerBar.className = 'mini-player-progress-bar';

        const explorePlaying = document.createElement('div');
        explorePlaying.className = 'explore-playing';

        domHost.append(scrubberWrapper, carouselA, carouselB, miniPlayerBar, explorePlaying);
        document.body.appendChild(domHost);

        const Host: React.FC<{ triggerKey: string }> = ({ triggerKey }) => {
            useAndroidGestureExclusion(triggerKey, 100);
            return null;
        };

        try {
            await act(async () => {
                root.render(React.createElement(Host, { triggerKey: 'home-playing' }));
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(1);

            const querySelectorAllSpy = vi.spyOn(document, 'querySelectorAll');
            const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle');
            scrubberRootRectSpy.mockClear();
            scrubberRectSpy.mockClear();
            carouselARectSpy.mockClear();
            carouselBRectSpy.mockClear();
            fakeNative.plugin.setGestureExclusionRects.mockClear();

            // Simulate 1 second of 60Hz steady-state audio playback style & CSS variable writes.
            await act(async () => {
                for (let frame = 1; frame <= 60; frame += 1) {
                    const progress = (frame / 60).toFixed(4);
                    miniPlayerBar.style.transform = `scaleX(${progress})`;
                    explorePlaying.style.setProperty('--ex-beat', progress);
                    explorePlaying.style.setProperty('--ex-low', progress);
                    explorePlaying.style.setProperty('--ex-mid', progress);
                    explorePlaying.style.setProperty('--ex-high', progress);
                    scrubber.style.setProperty('--android-scrubber-progress', progress);
                    explorePlaying.classList.toggle('is-pulse', frame % 2 === 0);
                    await flushMicrotasks();
                    vi.advanceTimersByTime(17);
                }
                await flushMicrotasks();
            });

            expect(querySelectorAllSpy).toHaveBeenCalledTimes(0);
            expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);
            expect(scrubberRootRectSpy).toHaveBeenCalledTimes(0);
            expect(scrubberRectSpy).toHaveBeenCalledTimes(0);
            expect(carouselARectSpy).toHaveBeenCalledTimes(0);
            expect(carouselBRectSpy).toHaveBeenCalledTimes(0);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(0);

            // Relevant non-custom style change on an ancestor still triggers exclusion sync.
            await act(async () => {
                vi.advanceTimersByTime(150);
                scrubberWrapper.style.opacity = '0';
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [
                    { left: 0, top: 220, right: 360, bottom: 340, priority: 50 },
                    { left: 0, top: 380, right: 360, bottom: 500, priority: 50 },
                ],
            });

            // Restoring ancestor opacity re-includes the scrubber.
            await act(async () => {
                vi.advanceTimersByTime(150);
                scrubberWrapper.style.opacity = '1';
                await flushMicrotasks();
            });
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenCalledTimes(2);
            expect(fakeNative.plugin.setGestureExclusionRects).toHaveBeenLastCalledWith({
                rects: [
                    { left: 12, top: 680, right: 348, bottom: 724, priority: 100 },
                    { left: 0, top: 220, right: 360, bottom: 340, priority: 50 },
                    { left: 0, top: 380, right: 360, bottom: 500, priority: 50 },
                ],
            });
        } finally {
            domHost.remove();
        }
    });

    it('renders gesture exclusion attributes on FastColorPicker, LatticePosterTintControls, TemperaRangeControl, FoliumParamFields, and WallToolsSliderRow and collects them in priority order while filtering disabled sliders', async () => {
        const paramToken: FoliumParamFieldToken = {
            label: 'text-xs',
            readonlyLabel: 'text-xs',
            input: 'text-xs',
            toggleOn: 'bg-white',
            toggleOff: 'bg-black',
            dotOn: 'bg-black',
            dotOff: 'bg-white',
        };
        const enabledNumberParam: FoliumSetting = {
            key: 'speed',
            type: 'number',
            label: { en: 'Speed' },
            min: 0,
            max: 10,
            step: 0.5,
            defaultValue: 5,
        };
        const disabledNumberParam: FoliumSetting = {
            key: 'lockedDepth',
            type: 'number',
            label: { en: 'Locked Depth' },
            min: 0,
            max: 100,
            step: 1,
            defaultValue: 50,
        };
        const wallSliderEntry: WallToolsEntry = {
            kind: 'slider',
            id: 'wall-volume',
            label: 'Wall Volume',
            value: 0.65,
            icon: Volume2,
            formatValue: value => `${Math.round(value * 100)}%`,
            onCommit: vi.fn(),
        };

        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(
                        'div',
                        { 'data-testid': 'standalone-picker' },
                        React.createElement(FastColorPicker, {
                            color: '#336699',
                            height: 160,
                            onChange: vi.fn(),
                        }),
                    ),
                    React.createElement(
                        'div',
                        { 'data-testid': 'poster-tint' },
                        React.createElement(LatticePosterTintControls, {
                            enabled: true,
                            useCustomColor: true,
                            color: '#cc5533',
                            intensity: 0.45,
                            isDaylight: false,
                            onEnabledChange: vi.fn(),
                            onUseCustomColorChange: vi.fn(),
                            onColorChange: vi.fn(),
                            onIntensityChange: vi.fn(),
                        }),
                    ),
                    React.createElement(
                        'div',
                        { 'data-testid': 'tempera-range' },
                        React.createElement(TemperaRangeControl, {
                            label: 'Tempera Scale',
                            value: 1.2,
                            rangeInputClass: 'w-full',
                            onChange: vi.fn(),
                        }),
                    ),
                    React.createElement(
                        'div',
                        { 'data-testid': 'folium-enabled' },
                        React.createElement(FoliumParamFields, {
                            params: [enabledNumberParam],
                            values: { speed: 5 },
                            token: paramToken,
                            onChange: vi.fn(),
                        }),
                    ),
                    React.createElement(
                        'div',
                        { 'data-testid': 'folium-disabled' },
                        React.createElement(FoliumParamFields, {
                            params: [disabledNumberParam],
                            values: { lockedDepth: 50 },
                            disabled: true,
                            token: paramToken,
                            onChange: vi.fn(),
                        }),
                    ),
                    React.createElement(
                        'div',
                        { 'data-testid': 'wall-tools-slider' },
                        React.createElement(WallToolsRow, {
                            entry: wallSliderEntry,
                            onDone: vi.fn(),
                        }),
                    ),
                ),
            );
            await flushMicrotasks();
        });

        const standaloneSurface = container.querySelector<HTMLElement>(
            '[data-testid="standalone-picker"] [data-android-gesture-exclusion="surface"]',
        );
        const posterTintSurface = container.querySelector<HTMLElement>(
            '[data-testid="poster-tint"] [data-android-gesture-exclusion="surface"]',
        );
        const posterTintSlider = container.querySelector<HTMLInputElement>(
            '[data-testid="poster-tint"] input[type="range"]',
        );
        const temperaSlider = container.querySelector<HTMLInputElement>(
            '[data-testid="tempera-range"] input[type="range"]',
        );
        const foliumEnabledSlider = container.querySelector<HTMLInputElement>(
            '[data-testid="folium-enabled"] input[type="range"]',
        );
        const foliumDisabledSlider = container.querySelector<HTMLInputElement>(
            '[data-testid="folium-disabled"] input[type="range"]',
        );
        const wallToolsSlider = container.querySelector<HTMLInputElement>(
            '[data-testid="wall-tools-slider"] input[type="range"]',
        );

        expect(standaloneSurface).not.toBeNull();
        expect(posterTintSurface).not.toBeNull();
        expect(posterTintSlider?.getAttribute('data-android-gesture-exclusion')).toBe('slider');
        expect(temperaSlider?.getAttribute('data-android-gesture-exclusion')).toBe('slider');
        expect(foliumEnabledSlider?.getAttribute('data-android-gesture-exclusion')).toBe('slider');
        expect(foliumDisabledSlider?.getAttribute('data-android-gesture-exclusion')).toBe('slider');
        expect(foliumDisabledSlider?.disabled).toBe(true);
        expect(wallToolsSlider?.getAttribute('data-android-gesture-exclusion')).toBe('slider');
        expect(wallToolsSlider?.style.getPropertyValue('--wall-tools-slider-fill')).toBe('65%');

        if (
            !standaloneSurface
            || !posterTintSurface
            || !posterTintSlider
            || !temperaSlider
            || !foliumEnabledSlider
            || !foliumDisabledSlider
            || !wallToolsSlider
        ) {
            throw new Error('Expected all gesture exclusion target elements to be rendered');
        }

        // Assign distinct bounding boxes; surfaces appear earlier in DOM than sliders to verify priority sorting (80 > 60).
        standaloneSurface.getBoundingClientRect = () => makeDomRect(16, 40, 344, 200);
        posterTintSurface.getBoundingClientRect = () => makeDomRect(16, 220, 344, 348);
        posterTintSlider.getBoundingClientRect = () => makeDomRect(16, 360, 344, 384);
        temperaSlider.getBoundingClientRect = () => makeDomRect(16, 400, 344, 424);
        foliumEnabledSlider.getBoundingClientRect = () => makeDomRect(16, 440, 344, 464);
        foliumDisabledSlider.getBoundingClientRect = () => makeDomRect(16, 480, 344, 504);
        wallToolsSlider.getBoundingClientRect = () => makeDomRect(16, 520, 344, 544);

        const collected = collectAndroidGestureExclusionRects(document, 360, 800);
        expect(collected).toEqual([
            { left: 16, top: 360, right: 344, bottom: 384, priority: 80 },
            { left: 16, top: 400, right: 344, bottom: 424, priority: 80 },
            { left: 16, top: 440, right: 344, bottom: 464, priority: 80 },
            { left: 16, top: 520, right: 344, bottom: 544, priority: 80 },
            { left: 16, top: 40, right: 344, bottom: 200, priority: 60 },
            { left: 16, top: 220, right: 344, bottom: 348, priority: 60 },
        ]);
    });
});
