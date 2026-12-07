import { afterEach, describe, expect, it } from 'vitest';
import {
    classifyAndroidViewport,
    computeAndroidCollectionRowHeight,
    isCapacitorNativeAndroid,
    resolveAndroidGridColumns,
    resolveAndroidNativeSourceApiBase,
} from '../../../src/utils/androidRuntime';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';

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
});
