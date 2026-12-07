// @vitest-environment jsdom
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildLatticeEntranceKeyframes } from '../../../src/components/app/lattice/useLatticeReflowDriver';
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
    ANDROID_BRAVAIS_CULL_EDGE_MARGIN,
    ANDROID_BRAVAIS_OVERSCAN,
    BRAVAIS_CULL_EDGE_MARGIN,
    BRAVAIS_OVERSCAN,
    resolveBravaisCullEdgeMargin,
    resolveBravaisOverscan,
} from '../../../src/library/suites/bravais/bravaisConstants';
import { useLibrarySuiteStore } from '../../../src/library/core/suite/useLibrarySuiteStore';
import { useWallHandoffStore } from '../../../src/stores/useWallHandoffStore';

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

    it('combines opening-wave drop spring and 240ms fade into one single WAAPI keyframe track', () => {
        const { keyframes, durationMs } = buildLatticeEntranceKeyframes(120, 340);
        expect(durationMs).toBeGreaterThanOrEqual(240);
        expect(keyframes.length).toBeGreaterThanOrEqual(20);
        expect(keyframes[0]).toMatchObject({
            transform: 'translateX(120px) translateY(250px) scale(0.88)',
            opacity: 0,
        });
        expect(keyframes.at(-1)).toMatchObject({
            transform: 'translateX(120px) translateY(340px) scale(1)',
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
            // First resting tile requests the 512px bucket; a smaller sibling tile (384px target)
            // immediately reuses the 512px URL instead of creating a second GPU texture for the same song.
            act(() => {
                root.render(
                    React.createElement(
                        React.Fragment,
                        null,
                        React.createElement(Probe, { sizePx: 500 }),
                        React.createElement(Probe, { sizePx: 350 }),
                    ),
                );
            });
            expect(results[0]).toContain('size=512');
            expect(results[1]).toBe(results[0]);

            // After trimming cache on wall close, a freshly mounted 350px tile requests its own 384px bucket.
            trimWallPosterArtworkCache();
            results.length = 0;
            act(() => {
                root.render(React.createElement(Probe, { key: 'fresh', sizePx: 350 }));
            });
            expect(results[0]).toContain('size=384');
        } finally {
            act(() => {
                root.unmount();
            });
            container.remove();
        }
    });
});
