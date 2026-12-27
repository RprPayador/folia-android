import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    classifyAndroidViewport,
    computeAndroidCollectionRowHeight,
    computeAndroidQueueListHeight,
    isCapacitorNativeAndroid,
    registerAndroidBackHandler,
    resolveAndroidGridColumns,
    resolveAndroidNativeSourceApiBase,
    resolveAndroidScreenOrientation,
    runAndroidBackHandlers,
} from '../../../src/utils/androidRuntime';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { useCollectionNavigationStore } from '../../../src/stores/useCollectionNavigationStore';

// Unit tests for Android viewport classification, adaptive grid layout, native source URL routing, and overlay back-cascade.

describe('androidRuntime', () => {
    const originalCapacitor = (globalThis as { window?: { Capacitor?: unknown } }).window?.Capacitor;

    afterEach(() => {
        if (typeof window !== 'undefined') {
            (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
        }
        useAndroidUiStore.setState({
            activeTab: 'playlists',
            selectedCollection: null,
            stageStyle: 'split',
            useClassicGrid: false,
            isCookieDialogOpen: false,
            isQueueSheetOpen: false,
            isStylePickerOpen: false,
            isQualityPickerOpen: false,
            keepScreenOn: false,
        });
        useCollectionNavigationStore.getState().clear();
    });

    it('classifies Samsung Galaxy Tab S8 Ultra and common phones accurately', () => {
        // Tab S8 Ultra: 2960x1848 @ 320dpi => 1480x924 dp landscape / 924x1480 dp portrait
        expect(classifyAndroidViewport(1480, 924)).toBe('tablet-landscape');
        expect(classifyAndroidViewport(924, 1480)).toBe('tablet-portrait');

        // Common Android phones (portrait & landscape)
        expect(classifyAndroidViewport(390, 844)).toBe('phone-portrait');
        expect(classifyAndroidViewport(844, 390)).toBe('phone-landscape');
    });

    it('computes adaptive grid column counts with and without split detail pane', () => {
        expect(resolveAndroidGridColumns(1480, 924, false)).toBe(6);
        expect(resolveAndroidGridColumns(1480, 924, true)).toBe(4);
        expect(resolveAndroidGridColumns(924, 1480, false)).toBe(4);
        expect(resolveAndroidGridColumns(390, 844, false)).toBe(2);
        expect(resolveAndroidGridColumns(844, 390, false)).toBe(4);
    });

    it('computes consistent virtualized collection row heights across split-pane and phone widths', () => {
        // Tab S8 Ultra landscape: 1480 - 132 left rail = 1348 (6 cols); with 436px split pane = 912 (4 cols).
        const fullHeight = computeAndroidCollectionRowHeight(1348, 6, true);
        const splitHeight = computeAndroidCollectionRowHeight(912, 4, true);
        const phoneHeight = computeAndroidCollectionRowHeight(390, 2, false);

        expect(fullHeight).toBeGreaterThanOrEqual(290);
        expect(Math.abs(fullHeight - splitHeight)).toBeLessThanOrEqual(4);
        expect(phoneHeight).toBeGreaterThanOrEqual(250);
    });

    it('resolves same-origin source API path only when native Android Capacitor runtime is present', () => {
        expect(isCapacitorNativeAndroid()).toBe(false);
        expect(resolveAndroidNativeSourceApiBase('sample')).toBe('');

        if (typeof window !== 'undefined') {
            (window as unknown as { Capacitor?: unknown }).Capacitor = {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
            };
            expect(isCapacitorNativeAndroid()).toBe(true);
            expect(resolveAndroidNativeSourceApiBase('sample')).toBe('/__folia_source_api/sample');
        }
    });

    it('closes Android overlays in strict top-down priority on hardware back press', () => {
        useAndroidUiStore.setState({
            selectedCollection: { id: '1', name: 'Liked', type: 'playlist', providerId: 'sample' },
            isQueueSheetOpen: true,
            isStylePickerOpen: true,
            isQualityPickerOpen: true,
            isCookieDialogOpen: true,
        });

        expect(useAndroidUiStore.getState().closeTopOverlay()).toBe(true);
        expect(useAndroidUiStore.getState().isCookieDialogOpen).toBe(false);

        expect(useAndroidUiStore.getState().closeTopOverlay()).toBe(true);
        expect(useAndroidUiStore.getState().isQualityPickerOpen).toBe(false);

        expect(useAndroidUiStore.getState().closeTopOverlay()).toBe(true);
        expect(useAndroidUiStore.getState().isStylePickerOpen).toBe(false);

        expect(useAndroidUiStore.getState().closeTopOverlay()).toBe(true);
        expect(useAndroidUiStore.getState().isQueueSheetOpen).toBe(false);

        expect(useAndroidUiStore.getState().closeTopOverlay()).toBe(true);
        expect(useAndroidUiStore.getState().selectedCollection).toBeNull();

        expect(useAndroidUiStore.getState().closeTopOverlay()).toBe(false);
    });

    it('keeps portrait phones and tablets in portrait profile when IME shrinks viewport height', () => {
        // Explicit orientation guard keeps portrait layout even when width > height during keyboard resize.
        expect(classifyAndroidViewport(390, 300, 'portrait')).toBe('phone-portrait');
        expect(classifyAndroidViewport(924, 520, 'portrait')).toBe('tablet-portrait');
        expect(classifyAndroidViewport(844, 390, 'landscape')).toBe('phone-landscape');
        expect(classifyAndroidViewport(1480, 924, 'landscape')).toBe('tablet-landscape');

        // Verify native Android screen.orientation integration and multi-window fallback.
        const prevWindow = (globalThis as { window?: unknown }).window;
        try {
            const mockWindow = {
                Capacitor: {
                    isNativePlatform: () => true,
                    getPlatform: () => 'android',
                },
                devicePixelRatio: 1,
                screen: {
                    width: 390,
                    height: 844,
                    orientation: { type: 'portrait-primary' },
                },
            };
            (globalThis as { window?: unknown }).window = mockWindow;

            expect(resolveAndroidScreenOrientation(390, 300)).toBe('portrait');
            expect(classifyAndroidViewport(390, 300)).toBe('phone-portrait');

            // Rotating to landscape updates the profile.
            mockWindow.screen = {
                width: 844,
                height: 390,
                orientation: { type: 'landscape-primary' },
            };
            expect(resolveAndroidScreenOrientation(844, 390)).toBe('landscape');
            expect(classifyAndroidViewport(844, 390)).toBe('phone-landscape');

            // Portrait tablet with IME shrinking height below 600dp stays tablet-portrait.
            mockWindow.screen = {
                width: 924,
                height: 1480,
                orientation: { type: 'portrait-primary' },
            };
            expect(classifyAndroidViewport(924, 520)).toBe('tablet-portrait');

            // Narrow multi-window pane on a landscape tablet falls back to aspect ratio.
            mockWindow.screen = {
                width: 1480,
                height: 924,
                orientation: { type: 'landscape-primary' },
            };
            expect(resolveAndroidScreenOrientation(680, 924)).toBeNull();
            expect(classifyAndroidViewport(680, 924)).toBe('tablet-portrait');

            // Desktop browser preview (non-native) falls back to aspect ratio even on landscape monitor.
            mockWindow.Capacitor = {
                isNativePlatform: () => false,
                getPlatform: () => 'web',
            };
            expect(resolveAndroidScreenOrientation(390, 844)).toBeNull();
            expect(classifyAndroidViewport(390, 844)).toBe('phone-portrait');
        } finally {
            (globalThis as { window?: unknown }).window = prevWindow;
        }
    });

    it('uses window aspect ratio in portrait top-bottom multi-window and restores portrait lock on exit', () => {
        const prevWindow = (globalThis as { window?: unknown }).window;
        const prevDocument = (globalThis as { document?: unknown }).document;
        try {
            let multiWindowAttr: string | null = null;
            const mockWindow = {
                Capacitor: {
                    isNativePlatform: () => true,
                    getPlatform: () => 'android',
                },
                devicePixelRatio: 1,
                screen: {
                    width: 924,
                    height: 1480,
                    orientation: { type: 'portrait-primary' },
                },
            };
            (globalThis as { window?: unknown }).window = mockWindow;
            (globalThis as { document?: unknown }).document = {
                documentElement: {
                    getAttribute: (name: string) => (name === 'data-android-multi-window' ? multiWindowAttr : null),
                },
            };

            // Full-screen portrait tablet with IME shrinking height below width stays locked to portrait.
            expect(resolveAndroidScreenOrientation(924, 620)).toBe('portrait');
            expect(classifyAndroidViewport(924, 620)).toBe('tablet-portrait');

            // Entering top-bottom split-screen (width == full screen width, width > height): native flag unlocks aspect ratio.
            multiWindowAttr = 'true';
            expect(resolveAndroidScreenOrientation(924, 620)).toBeNull();
            expect(classifyAndroidViewport(924, 620)).toBe('tablet-landscape');

            // Top-bottom split-screen on a portrait phone (390x320) also classifies by aspect ratio -> phone-landscape.
            mockWindow.screen = {
                width: 390,
                height: 844,
                orientation: { type: 'portrait-primary' },
            };
            expect(resolveAndroidScreenOrientation(390, 320)).toBeNull();
            expect(classifyAndroidViewport(390, 320)).toBe('phone-landscape');

            // Exiting multi-window (data-android-multi-window="false") restores portrait lock for soft-keyboard anti-jitter.
            multiWindowAttr = 'false';
            expect(resolveAndroidScreenOrientation(390, 320)).toBe('portrait');
            expect(classifyAndroidViewport(390, 320)).toBe('phone-portrait');

            // When document is unavailable, falls back safely without throwing.
            (globalThis as { document?: unknown }).document = undefined;
            expect(resolveAndroidScreenOrientation(390, 320)).toBe('portrait');
        } finally {
            (globalThis as { window?: unknown }).window = prevWindow;
            (globalThis as { document?: unknown }).document = prevDocument;
        }
    });

    it('bounds virtualized queue list height inside the 78vh sheet on short landscape viewports', () => {
        // 360px-tall phone landscape: floor(360 * 0.78) - 96 = 184px (no 240px clipping floor).
        expect(computeAndroidQueueListHeight(360, 20, 62)).toBe(184);
        // Short queue shrinks to exact content height.
        expect(computeAndroidQueueListHeight(360, 2, 62)).toBe(124);
        // Empty queue returns 0.
        expect(computeAndroidQueueListHeight(360, 0, 62)).toBe(0);
        // Very small landscape heights (<320px) keep at least one visible row without negative values.
        expect(computeAndroidQueueListHeight(200, 10, 62)).toBe(62);
        // Tall portrait/tablet viewports preserve the 56% cap.
        expect(computeAndroidQueueListHeight(844, 20, 62)).toBe(Math.round(844 * 0.56));
        // Landscape 844x390 with gesture-bar safe-bottom deducts safeBottomPx so the sheet never clips.
        const maxSheet390 = Math.floor(390 * 0.78);
        expect(computeAndroidQueueListHeight(390, 20, 62, 0)).toBe(maxSheet390 - 96);
        expect(computeAndroidQueueListHeight(390, 20, 62, 24)).toBe(maxSheet390 - 96 - 24);
        expect(computeAndroidQueueListHeight(390, 20, 62, 34)).toBe(maxSheet390 - 96 - 34);
        // Invalid or negative safeBottomPx safely clamps to 0.
        expect(computeAndroidQueueListHeight(390, 20, 62, -12)).toBe(maxSheet390 - 96);
        expect(computeAndroidQueueListHeight(390, 20, 62, Number.NaN)).toBe(maxSheet390 - 96);
        // Compact landscape aligns with AndroidPlayerBottomSheet 88dvh cap (min(floor(h*0.88), h-16)) and reclaims height.
        const compactSheet390 = Math.min(Math.floor(390 * 0.88), 390 - 16);
        expect(computeAndroidQueueListHeight(390, 20, 62, 0, true)).toBe(compactSheet390 - 96);
        expect(computeAndroidQueueListHeight(390, 20, 62, 24, true)).toBe(compactSheet390 - 96 - 24);
        expect(computeAndroidQueueListHeight(390, 20, 62, 34, true)).toBe(compactSheet390 - 96 - 34);
        expect(computeAndroidQueueListHeight(390, 2, 62, 0, true)).toBe(124);
        expect(computeAndroidQueueListHeight(180, 10, 62, 34, true)).toBe(62);
    });

    it('runs registered Android Back handlers in strict LIFO order across nested overlays', () => {
        const events: string[] = [];
        let studioPickerOpen = true;
        let sheetOpen = true;

        const unregisterCollection = registerAndroidBackHandler(() => {
            events.push('collection-back');
            return true;
        });
        const unregisterSettings = registerAndroidBackHandler(() => {
            events.push('settings-subview-close');
            return true;
        });
        const unregisterStudioPicker = registerAndroidBackHandler(() => {
            if (!studioPickerOpen) return false;
            studioPickerOpen = false;
            events.push('studio-picker-close');
            return true;
        });
        const unregisterSheet = registerAndroidBackHandler(() => {
            if (!sheetOpen) return false;
            sheetOpen = false;
            events.push('sheet-close');
            return true;
        });

        try {
            expect(runAndroidBackHandlers()).toBe(true);
            expect(events).toEqual(['sheet-close']);

            expect(runAndroidBackHandlers()).toBe(true);
            expect(events).toEqual(['sheet-close', 'studio-picker-close']);

            unregisterSheet();
            unregisterStudioPicker();

            expect(runAndroidBackHandlers()).toBe(true);
            expect(events).toEqual(['sheet-close', 'studio-picker-close', 'settings-subview-close']);

            unregisterSettings();

            expect(runAndroidBackHandlers()).toBe(true);
            expect(events).toEqual(['sheet-close', 'studio-picker-close', 'settings-subview-close', 'collection-back']);
        } finally {
            unregisterSheet();
            unregisterStudioPicker();
            unregisterSettings();
            unregisterCollection();
        }

        expect(runAndroidBackHandlers()).toBe(false);
    });

    it('consumes Android Back for a closeDisabled Sheet without closing underlying overlays', () => {
        const closeUnderlying = vi.fn(() => true);
        const closeSheet = vi.fn();
        const closeDisabled = true;

        const unregisterParent = registerAndroidBackHandler(closeUnderlying);
        const unregisterSheet = registerAndroidBackHandler(() => {
            if (!closeDisabled) {
                closeSheet();
            }
            return true;
        });

        try {
            expect(runAndroidBackHandlers()).toBe(true);
            expect(closeSheet).not.toHaveBeenCalled();
            expect(closeUnderlying).not.toHaveBeenCalled();
        } finally {
            unregisterSheet();
            unregisterParent();
        }
    });

    it('falls back to popping Classic Grid collection stack when no higher-priority handler consumes Back', () => {
        useAndroidUiStore.setState({ useClassicGrid: true });
        useCollectionNavigationStore.getState().openRoot({
            source: 'online',
            providerId: 'netease',
            id: 'album-1',
            name: 'Album 1',
            type: 'album',
        }, 'home');

        const backCollection = vi.fn(() => {
            useCollectionNavigationStore.getState().clear();
        });

        const runFallbackOverlayClose = (currentView: 'home' | 'player' | 'lattice'): boolean => {
            if (
                currentView === 'home'
                && useAndroidUiStore.getState().useClassicGrid
                && useCollectionNavigationStore.getState().snapshot?.stack.length
            ) {
                backCollection();
                return true;
            }
            return useAndroidUiStore.getState().closeTopOverlay(currentView);
        };

        // On Player view, do not pop the hidden Home collection stack.
        expect(runFallbackOverlayClose('player')).toBe(false);
        expect(backCollection).not.toHaveBeenCalled();
        expect(useCollectionNavigationStore.getState().snapshot?.stack).toHaveLength(1);

        // On Home view in Classic Grid, pop the active collection stack.
        expect(runFallbackOverlayClose('home')).toBe(true);
        expect(backCollection).toHaveBeenCalledTimes(1);
        expect(useCollectionNavigationStore.getState().snapshot).toBeNull();
    });
});
