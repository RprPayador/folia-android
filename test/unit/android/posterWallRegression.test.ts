// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildLatticeEntranceKeyframes,
    trackPosterWaapiAnimation,
} from '../../../src/components/app/lattice/useLatticeReflowDriver';
import { getSizedCoverUrl, registerCoverUrlRule } from '../../../src/utils/coverUrl';
import {
    clearConsoleLog,
    getConsoleLogEntries,
    recordMainProcessLines,
} from '../../../src/utils/consoleLogBuffer';
import {
    isLatticeLyricHostMounted,
    registerLatticeLyricWallHost,
} from '../../../src/components/app/lattice/lyrics/prewarmLatticeLyrics';
import { handleWallHandoffViewChange } from '../../../src/components/app/presentation/wallHandoffDirector';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import {
    trimWallPosterArtworkCache,
    useWallPosterArtwork,
} from '../../../src/components/wall/useWallPosterArtwork';
import {
    formatWorldTransform,
    resolveWorldBackingRect,
    snapWorldTranslation,
} from '../../../src/components/wall/wallView';
import {
    ANDROID_BRAVAIS_CULL_EDGE_MARGIN,
    ANDROID_BRAVAIS_OVERSCAN,
    BRAVAIS_CULL_EDGE_MARGIN,
    BRAVAIS_OVERSCAN,
    resolveBravaisCullEdgeMargin,
    resolveBravaisOverscan,
} from '../../../src/library/suites/bravais/bravaisConstants';
import { useLibrarySuiteStore } from '../../../src/library/core/suite/useLibrarySuiteStore';
import {
    acquireAudioAnalysisDemand,
    hasAudioAnalysisDemand,
} from '../../../src/stores/motionSignals';
import {
    isLatticeWallScrolling,
    setLatticeWallScrolling,
    subscribeLatticeWallScrolling,
} from '../../../src/stores/useLatticeControlsStore';
import { useLibraryWallLookStore } from '../../../src/stores/useLibraryWallLookStore';
import { useWallHandoffStore } from '../../../src/stores/useWallHandoffStore';
import {
    cancelAndroidWebViewMemoryTrim,
    scheduleAndroidWebViewMemoryTrim,
} from '../../../src/utils/androidRuntime';

// Unit tests covering Android v0.0.6 poster wall regressions: wall handoff guard on Touch Home,
// consistent Bravais culling hysteresis, combined WAAPI entrance track, lyric host lifecycle,
// and Android resting artwork bucket reuse.

describe('poster wall regression fixes', () => {
    const originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;

    const enableAndroidRuntime = () => {
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        useWallHandoffStore.getState().abort();
        useWallHandoffStore.setState({ homePeer: null, latticePeer: null });
        useAndroidUiStore.setState({ useClassicGrid: false });
        useLibrarySuiteStore.setState({ suite: 'bravais' });
        trimWallPosterArtworkCache();
    });

    afterEach(() => {
        (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
        localStorage.removeItem('library_wall_seam_clear');
        useLibraryWallLookStore.getState().hydrate();
        useWallHandoffStore.getState().abort();
        useWallHandoffStore.setState({ homePeer: null, latticePeer: null });
        useAndroidUiStore.setState({ useClassicGrid: false });
        trimWallPosterArtworkCache();
    });

    it('skips orphaned from-lattice wall handoff when returning to Android Touch Home', () => {
        enableAndroidRuntime();
        useWallHandoffStore.setState({
            latticePeer: {
                canHandoff: () => true,
                reduced: () => false,
                seeThrough: () => false,
                snapshot: () => null,
                applyAlignment: () => undefined,
            } as unknown as NonNullable<ReturnType<typeof useWallHandoffStore.getState>['latticePeer']>,
        });

        // Touch Home (`useClassicGrid: false`) never mounts BravaisStage, so handoff must not start.
        handleWallHandoffViewChange('lattice', 'home');
        expect(useWallHandoffStore.getState().session).toBeNull();

        // Classic Bravais wall (`useClassicGrid: true`) still receives the flip handoff.
        useAndroidUiStore.setState({ useClassicGrid: true });
        handleWallHandoffViewChange('lattice', 'home');
        expect(useWallHandoffStore.getState().session?.direction).toBe('from-lattice');
    });

    it('keeps Bravais Android overscan and cull edge margin aligned with positive pan hysteresis', () => {
        expect(resolveBravaisOverscan(false)).toBe(BRAVAIS_OVERSCAN);
        expect(resolveBravaisCullEdgeMargin(false)).toBe(BRAVAIS_CULL_EDGE_MARGIN);
        expect(resolveBravaisOverscan(true)).toBe(ANDROID_BRAVAIS_OVERSCAN);
        expect(resolveBravaisCullEdgeMargin(true)).toBe(ANDROID_BRAVAIS_CULL_EDGE_MARGIN);
        expect(resolveBravaisOverscan(true) - resolveBravaisCullEdgeMargin(true)).toBeGreaterThanOrEqual(200);
    });

    it('combines opening-wave drop spring and 240ms fade into one single relative WAAPI keyframe track', () => {
        const { keyframes, durationMs } = buildLatticeEntranceKeyframes();
        expect(durationMs).toBeGreaterThanOrEqual(240);
        expect(keyframes.length).toBeGreaterThanOrEqual(20);
        expect(keyframes[0]).toMatchObject({
            transform: 'translateY(-90px) scale(0.88)',
            opacity: 0,
        });
        expect(keyframes.at(-1)).toMatchObject({
            transform: 'translateY(0px) scale(1)',
            opacity: 1,
        });
        const settledFadeFrame = keyframes.find((_frame, index) => (durationMs * index) / (keyframes.length - 1) >= 240);
        expect(settledFadeFrame?.opacity).toBe(1);
    });

    it('tracks Lattice lyric wall host mount count so closing the wall clears host state immediately', () => {
        expect(isLatticeLyricHostMounted()).toBe(false);
        const releaseA = registerLatticeLyricWallHost();
        expect(isLatticeLyricHostMounted()).toBe(true);
        const releaseB = registerLatticeLyricWallHost();
        releaseA();
        expect(isLatticeLyricHostMounted()).toBe(true);
        releaseB();
        expect(isLatticeLyricHostMounted()).toBe(false);
    });

    it('shares an already-requested sharper Android resting artwork bucket with sibling tiles', () => {
        enableAndroidRuntime();
        const cover = 'https://navidrome.test/rest/getCoverArt?id=42&size=256';
        const results: string[] = [];

        const Probe: React.FC<{ sizePx: number }> = ({ sizePx }) => {
            const resolved = useWallPosterArtwork(cover, sizePx);
            results.push(resolved);
            return null;
        };

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root: Root = createRoot(container);

        try {
            // First resting tile requests the 384px bucket; a smaller sibling tile (256px target)
            // immediately reuses the 384px URL instead of creating a second GPU texture for the same song.
            act(() => {
                root.render(
                    React.createElement(
                        React.Fragment,
                        null,
                        React.createElement(Probe, { sizePx: 600 }),
                        React.createElement(Probe, { sizePx: 350 }),
                    ),
                );
            });
            expect(results[0]).toContain('size=384');
            expect(results[1]).toBe(results[0]);

            // After trimming cache on wall close, a freshly mounted 350px tile requests its own 256px bucket.
            trimWallPosterArtworkCache();
            results.length = 0;
            act(() => {
                root.render(React.createElement(Probe, { key: 'fresh', sizePx: 350 }));
            });
            expect(results[0]).toContain('size=256');
        } finally {
            act(() => {
                root.unmount();
            });
            container.remove();
        }
    });

    it('snaps world translations to whole CSS pixels on integer DPR displays and keeps backing rects quantized', () => {
        expect(snapWorldTranslation(100.4, 2)).toBe(100);
        expect(snapWorldTranslation(100.6, 2)).toBe(101);
        expect(snapWorldTranslation(100.4, 3)).toBe(100);
        expect(formatWorldTransform(100.4, -50.6, 0.76, 2)).toBe('translate3d(100px, -51px, 0) scale(0.76)');
        // Fractional DPR keeps device-pixel snapping.
        expect(snapWorldTranslation(100.4, 1.5)).toBeCloseTo(100.6667, 3);

        const initial = resolveWorldBackingRect([{ x: 0, y: 0, width: 400, height: 400 }]);
        expect(initial).toEqual({ left: -2048, top: -2048, width: 4096, height: 4096 });
        // Moving within the padded interior preserves the exact backing object reference (no layer churn).
        const shifted = resolveWorldBackingRect([{ x: 600, y: 500, width: 400, height: 400 }], initial);
        expect(shifted).toBe(initial);
        // Panning past the hysteresis boundary cleanly re-quantizes forward.
        const far = resolveWorldBackingRect([{ x: 5200, y: 0, width: 400, height: 400 }], initial);
        expect(far).not.toBe(initial);
        expect(far!.left).toBeLessThanOrEqual(5200 - 1024);
        expect(far!.left + far!.width).toBeGreaterThanOrEqual(5600 + 1024);

        // Clamped Bravais halves stay strictly on their own side of the seam with zero cross-half overlap.
        const leftHalf = resolveWorldBackingRect([{ x: -600, y: 0, width: 400, height: 400 }], null, { maxX: 0 });
        const rightHalf = resolveWorldBackingRect([{ x: 100, y: 0, width: 400, height: 400 }], null, { minX: 0 });
        expect(leftHalf).not.toBeNull();
        expect(rightHalf).not.toBeNull();
        expect(leftHalf!.left + leftHalf!.width).toBe(0);
        expect(rightHalf!.left).toBe(0);
        expect(resolveWorldBackingRect([{ x: -500, y: 120, width: 400, height: 400 }], leftHalf, { maxX: 0 })).toBe(leftHalf);
        expect(resolveWorldBackingRect([{ x: 200, y: 120, width: 400, height: 400 }], rightHalf, { minX: 0 })).toBe(rightHalf);
    });

    it('defaults Bravais seamClear to false on Android when unset while respecting explicit opt-in', () => {
        localStorage.removeItem('library_wall_seam_clear');
        useLibraryWallLookStore.getState().hydrate();
        expect(useLibraryWallLookStore.getState().seamClear).toBe(true);

        enableAndroidRuntime();
        useLibraryWallLookStore.getState().hydrate();
        expect(useLibraryWallLookStore.getState().seamClear).toBe(false);

        localStorage.setItem('library_wall_seam_clear', 'true');
        useLibraryWallLookStore.getState().hydrate();
        expect(useLibraryWallLookStore.getState().seamClear).toBe(true);
        localStorage.removeItem('library_wall_seam_clear');
    });

    it('invokes native Android WebView RAM cache trim when scheduled on Capacitor Android', () => {
        vi.useFakeTimers();
        try {
            const trimWebViewMemory = vi.fn(() => Promise.resolve());
            (window as unknown as { Capacitor?: unknown }).Capacitor = {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: {
                    FoliaAndroid: {
                        trimWebViewMemory,
                    },
                },
            };
            scheduleAndroidWebViewMemoryTrim(120, 850);
            expect(trimWebViewMemory).not.toHaveBeenCalled();
            vi.advanceTimersByTime(120);
            expect(trimWebViewMemory).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(730);
            expect(trimWebViewMemory).toHaveBeenCalledTimes(2);

            // Re-opening a wall before timers fire cancels pending trim passes cleanly.
            trimWebViewMemory.mockClear();
            scheduleAndroidWebViewMemoryTrim(120, 850);
            cancelAndroidWebViewMemoryTrim();
            vi.advanceTimersByTime(1000);
            expect(trimWebViewMemory).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('tracks ref-counted audio analysis demand cleanly across mount and unmount', () => {
        expect(hasAudioAnalysisDemand()).toBe(false);
        const releaseA = acquireAudioAnalysisDemand();
        const releaseB = acquireAudioAnalysisDemand();
        expect(hasAudioAnalysisDemand()).toBe(true);
        releaseA();
        releaseA(); // idempotent release
        expect(hasAudioAnalysisDemand()).toBe(true);
        releaseB();
        expect(hasAudioAnalysisDemand()).toBe(false);
    });

    it('notifies Lattice scroll-motion subscribers only on state transitions', () => {
        const seen: boolean[] = [];
        const unsubscribe = subscribeLatticeWallScrolling(next => seen.push(next));
        try {
            expect(isLatticeWallScrolling()).toBe(false);
            setLatticeWallScrolling(false);
            setLatticeWallScrolling(true);
            setLatticeWallScrolling(true);
            setLatticeWallScrolling(false);
            expect(seen).toEqual([true, false]);
            expect(isLatticeWallScrolling()).toBe(false);
        } finally {
            setLatticeWallScrolling(false);
            unsubscribe();
        }
    });

    it('memoizes getSizedCoverUrl and invalidates cleanly when cover URL rules change', () => {
        const sample = 'https://example.com/getCoverArt?id=42';
        const first = getSizedCoverUrl(sample, 384);
        const second = getSizedCoverUrl(sample, 384);
        expect(first).toBe('https://example.com/getCoverArt?id=42&size=384');
        expect(second).toBe(first);

        const unregister = registerCoverUrlRule({
            provider: 'other',
            sized: (url, size) => (url.hostname === 'example.com' ? `${url.origin}${url.pathname}?custom=${size}` : null),
            identity: () => null,
            original: () => null,
            requestedSize: () => undefined,
        });
        try {
            expect(getSizedCoverUrl(sample, 384)).toBe('https://example.com/getCoverArt?custom=384');
        } finally {
            unregister();
        }
        expect(getSizedCoverUrl(sample, 384)).toBe('https://example.com/getCoverArt?id=42&size=384');
    });

    it('materializes consoleLogBuffer snapshots lazily while preserving snapshot identity changes', () => {
        clearConsoleLog();
        const emptySnap = getConsoleLogEntries();
        expect(emptySnap).toEqual([]);
        expect(getConsoleLogEntries()).toBe(emptySnap);

        recordMainProcessLines([
            { at: 1000, level: 'info', text: '[Test] first' },
            { at: 1001, level: 'warn', text: '[Test] second' },
        ]);
        const nextSnap = getConsoleLogEntries();
        expect(nextSnap).not.toBe(emptySnap);
        expect(getConsoleLogEntries()).toBe(nextSnap);
        expect(nextSnap.map(item => item.text)).toEqual(['[Test] first', '[Test] second']);
        clearConsoleLog();
    });

    it('registers and prunes poster WAAPI animations without requiring node.getAnimations()', () => {
        const el = document.createElement('article');
        const listeners: Record<string, Array<() => void>> = {};
        const fakeAnim = {
            cancel: vi.fn(),
            addEventListener: vi.fn((event: string, cb: () => void) => {
                (listeners[event] ??= []).push(cb);
            }),
        } as unknown as Animation;
        trackPosterWaapiAnimation(el, fakeAnim);
        expect(fakeAnim.addEventListener).toHaveBeenCalledWith('finish', expect.any(Function), { once: true });
        expect(fakeAnim.addEventListener).toHaveBeenCalledWith('cancel', expect.any(Function), { once: true });
        listeners.finish?.[0]?.();
        expect(fakeAnim.cancel).not.toHaveBeenCalled();
    });
});
