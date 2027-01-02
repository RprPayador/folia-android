// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState } from '../../../src/types';
import {
    ANDROID_BACK_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    type AndroidPluginListenerHandle,
    type AndroidSourceAuthRefreshedEvent,
    type FoliaAndroidNativePlugin,
} from '../../../src/platform/runtime';
import {
    useAndroidSourceAuthAndLinks,
    type UseAndroidSourceAuthAndLinksParams,
} from '../../../src/hooks/android-bridge/useAndroidSourceAuthAndLinks';
import {
    useAndroidSystemBarsAndBack,
    type UseAndroidSystemBarsAndBackParams,
} from '../../../src/hooks/android-bridge/useAndroidSystemBarsAndBack';
import { omni } from '../../../src/services/onlineMusic/omni';
import { resetAndroidAudioInterruptionStateForTests } from '../../../src/services/androidAudioInterruption';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';
import { OUTSIDE_LINK_FAILURE_EVENT } from '../../../src/utils/system/outsideLink';
import {
    createDeferred,
    createFakeFoliaAndroidPlugin,
    resetAndroidDocumentRootStyles,
} from './fakeFoliaAndroidPlugin';
import {
    createAndroidBridgeRuntime,
    createAndroidBridgeSharedRefs,
    createSubhookMountHarness,
    flushMicrotasks,
    type SubhookMountHarness,
} from './androidBridgeSubhookHarness';

// Direct deterministic unit tests for useAndroidSourceAuthAndLinks and useAndroidSystemBarsAndBack
// covering listener/account error paths, outside-link toasts, immersive/bar/keep-screen/back fallbacks.

let authHarness: SubhookMountHarness<UseAndroidSourceAuthAndLinksParams> | null = null;
let barsHarness: SubhookMountHarness<UseAndroidSystemBarsAndBackParams> | null = null;

const createBaseSystemBarsParams = (
    overrides: Partial<UseAndroidSystemBarsAndBackParams>,
): UseAndroidSystemBarsAndBackParams => ({
    runtime: createAndroidBridgeRuntime(null),
    refs: createAndroidBridgeSharedRefs(),
    currentView: 'home',
    backgroundColor: '#ffffff',
    isDaylight: true,
    playerState: PlayerState.IDLE,
    useClassicGrid: false,
    isOverlayOpen: false,
    isSearchOpen: false,
    hasHomeSubView: false,
    backHandlerCount: 0,
    keepScreenOn: false,
    preventDisplaySleepDuringPlayback: false,
    manualImmersiveOverride: null,
    ...overrides,
});

const resetSharedState = () => {
    vi.useRealTimers();
    resetAndroidAudioInterruptionStateForTests();
    resetAndroidDocumentRootStyles();
    useStatusMessageStore.setState({ message: null, held: false });
};

beforeEach(() => {
    resetSharedState();
});

afterEach(async () => {
    if (authHarness) {
        await authHarness.unmount();
        authHarness = null;
    }
    if (barsHarness) {
        await barsHarness.unmount();
        barsHarness = null;
    }
    resetSharedState();
    vi.restoreAllMocks();
});

describe('useAndroidSourceAuthAndLinks', () => {
    it('logs sourceAuthChanged listener failures and cleans up late handles after unmount', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const attachErr = new Error('sourceAuthChanged attach failed');

        const failingFake = createFakeFoliaAndroidPlugin({
            addListener: () => Promise.reject(attachErr),
        });
        const failingRuntime = createAndroidBridgeRuntime(failingFake.plugin as unknown as FoliaAndroidNativePlugin);
        const failingRefs = createAndroidBridgeSharedRefs();

        authHarness = createSubhookMountHarness(useAndroidSourceAuthAndLinks);
        await authHarness.mount({ runtime: failingRuntime, refs: failingRefs });
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to attach sourceAuthChanged listener', attachErr);

        await authHarness.unmount();
        authHarness = null;

        // Unmount race: addListener resolves after unmount -> handle.remove() called immediately.
        const deferredHandle = createDeferred<AndroidPluginListenerHandle>();
        const lateRemove = vi.fn(async () => undefined);
        const raceFake = createFakeFoliaAndroidPlugin({
            addListener: () => deferredHandle.promise,
        });
        const raceRuntime = createAndroidBridgeRuntime(raceFake.plugin as unknown as FoliaAndroidNativePlugin);
        const raceRefs = createAndroidBridgeSharedRefs();

        authHarness = createSubhookMountHarness(useAndroidSourceAuthAndLinks);
        await authHarness.mount({ runtime: raceRuntime, refs: raceRefs });
        await authHarness.unmount();
        authHarness = null;

        await act(async () => {
            deferredHandle.resolve({ remove: lateRemove });
            await flushMicrotasks();
        });
        expect(lateRemove).toHaveBeenCalledTimes(1);
    });

    it('handles omni.readAccount rejection, unverified sign-in warning, sign-out refresh, and outside-link toasts', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const readErr = new Error('readAccount failed');
        const readAccountSpy = vi.spyOn(omni, 'readAccount')
            .mockRejectedValueOnce(readErr)
            .mockResolvedValueOnce('nobody')
            .mockResolvedValueOnce('nobody');

        const refreshedEvents: AndroidSourceAuthRefreshedEvent[] = [];
        const onRefreshed = (event: Event) => {
            refreshedEvents.push((event as CustomEvent<AndroidSourceAuthRefreshedEvent>).detail);
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);

        try {
            const fake = createFakeFoliaAndroidPlugin();
            const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
            const refs = createAndroidBridgeSharedRefs();

            authHarness = createSubhookMountHarness(useAndroidSourceAuthAndLinks);
            await authHarness.mount({ runtime, refs });

            // 1. omni.readAccount rejects -> logs warning and does not dispatch refreshed event.
            await act(async () => {
                fake.emitPluginEvent('sourceAuthChanged', {
                    sourceId: 'bandcamp',
                    authenticated: true,
                    seq: 1,
                });
                await flushMicrotasks();
            });
            expect(readAccountSpy).toHaveBeenCalledWith('bandcamp', 'sign-in');
            expect(warnSpy).toHaveBeenCalledWith(
                '[AndroidBridge] Failed to refresh account after native auth change',
                readErr,
            );
            expect(refreshedEvents).toHaveLength(0);

            // 2. Unverified sign-in outcome -> warns and dispatches authenticated: false, verified: false.
            await act(async () => {
                fake.emitPluginEvent('sourceAuthChanged', {
                    sourceId: 'soundcloud',
                    authenticated: true,
                    seq: 2,
                });
                await flushMicrotasks();
            });
            expect(warnSpy).toHaveBeenCalledWith(
                '[AndroidBridge] Account verification did not succeed after native auth change',
                { sourceId: 'soundcloud', outcome: 'nobody' },
            );
            expect(refreshedEvents).toHaveLength(1);
            expect(refreshedEvents[0]).toMatchObject({
                sourceId: 'soundcloud',
                authenticated: false,
                verified: false,
                readOutcome: 'nobody',
            });

            // 3. Sign-out event -> calls readAccount with 'sync' and dispatches reason: 'expired'.
            await act(async () => {
                fake.emitPluginEvent('sourceAuthChanged', {
                    sourceId: 'bandcamp',
                    authenticated: false,
                    seq: 3,
                });
                await flushMicrotasks();
            });
            expect(readAccountSpy).toHaveBeenLastCalledWith('bandcamp', 'sync');
            expect(refreshedEvents).toHaveLength(2);
            expect(refreshedEvents[1]).toMatchObject({
                sourceId: 'bandcamp',
                authenticated: false,
                reason: 'expired',
                readOutcome: 'nobody',
            });

            // 4. OUTSIDE_LINK_FAILURE_EVENT copied=true -> info toast; copied=false -> error toast.
            await act(async () => {
                window.dispatchEvent(new CustomEvent(OUTSIDE_LINK_FAILURE_EVENT, {
                    detail: { url: 'https://example.com', errorCode: 'no_browser', copied: true },
                }));
                await flushMicrotasks();
            });
            expect(useStatusMessageStore.getState().message?.type).toBe('info');

            await act(async () => {
                window.dispatchEvent(new CustomEvent(OUTSIDE_LINK_FAILURE_EVENT, {
                    detail: { url: 'https://example.com', errorCode: 'no_browser', copied: false },
                }));
                await flushMicrotasks();
            });
            expect(useStatusMessageStore.getState().message?.type).toBe('error');
        } finally {
            window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);
        }
    });
});

describe('useAndroidSystemBarsAndBack', () => {
    it('falls back cleanly when getImmersiveMode and setImmersiveMode reject and retries after failure', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const readImmersiveErr = new Error('getImmersiveMode failed');
        const setImmersiveErr = new Error('setImmersiveMode failed');

        const setImmersiveMock = vi.fn()
            .mockRejectedValueOnce(setImmersiveErr)
            .mockResolvedValue({
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            });

        const fake = createFakeFoliaAndroidPlugin({
            getImmersiveMode: () => Promise.reject(readImmersiveErr),
            setImmersiveMode: setImmersiveMock,
        });
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();

        barsHarness = createSubhookMountHarness(useAndroidSystemBarsAndBack);
        await barsHarness.mount(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'player',
        }));

        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to read immersive mode', readImmersiveErr);
        expect(setImmersiveMock).toHaveBeenCalledWith({ enabled: true });
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to set immersive mode', setImmersiveErr);

        // Because setImmersiveMode rejection reset requestedImmersiveRef, toggling overlay forces a retry.
        await barsHarness.rerender(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'player',
            isOverlayOpen: true,
        }));
        expect(setImmersiveMock).toHaveBeenCalledWith({ enabled: false });

        await barsHarness.rerender(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'player',
            isOverlayOpen: false,
        }));
        expect(setImmersiveMock).toHaveBeenLastCalledWith({ enabled: true });
        expect(setImmersiveMock).toHaveBeenCalledTimes(3);
    });

    it('clears stale native immersiveRequested on multi-window Touch Home while keeping effective DOM attribute false', async () => {
        const fake = createFakeFoliaAndroidPlugin({
            initialImmersiveState: {
                immersive: false,
                immersiveRequested: true,
                statusBarVisible: true,
                navigationBarVisible: true,
            },
        });
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();

        barsHarness = createSubhookMountHarness(useAndroidSystemBarsAndBack);
        await barsHarness.mount(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'home',
            useClassicGrid: false,
        }));

        expect(fake.plugin.getImmersiveMode).toHaveBeenCalledTimes(1);
        expect(fake.plugin.setImmersiveMode).toHaveBeenCalledTimes(1);
        expect(fake.plugin.setImmersiveMode).toHaveBeenCalledWith({ enabled: false });
        expect(document.documentElement.getAttribute('data-android-immersive')).toBe('false');
    });

    it('deduplicates multi-window immersive views and falls back to state.immersive when immersiveRequested is omitted', async () => {
        // 1) Multi-window immersive view (player): immersive=false, immersiveRequested=true, shouldImmerse=true -> no redundant call.
        const multiWindowPlayerFake = createFakeFoliaAndroidPlugin({
            initialImmersiveState: {
                immersive: false,
                immersiveRequested: true,
                statusBarVisible: true,
                navigationBarVisible: true,
            },
        });
        barsHarness = createSubhookMountHarness(useAndroidSystemBarsAndBack);
        await barsHarness.mount(createBaseSystemBarsParams({
            runtime: createAndroidBridgeRuntime(multiWindowPlayerFake.plugin as unknown as FoliaAndroidNativePlugin),
            refs: createAndroidBridgeSharedRefs(),
            currentView: 'player',
        }));

        expect(multiWindowPlayerFake.plugin.setImmersiveMode).not.toHaveBeenCalled();
        expect(document.documentElement.getAttribute('data-android-immersive')).toBe('false');

        await barsHarness.unmount();
        barsHarness = null;
        resetAndroidDocumentRootStyles();

        // 2) Legacy native payload without immersiveRequested -> falls back to state.immersive.
        const legacyFake = createFakeFoliaAndroidPlugin({
            getImmersiveMode: () => Promise.resolve({
                immersive: true,
                statusBarVisible: false,
                navigationBarVisible: false,
            }),
        });
        barsHarness = createSubhookMountHarness(useAndroidSystemBarsAndBack);
        await barsHarness.mount(createBaseSystemBarsParams({
            runtime: createAndroidBridgeRuntime(legacyFake.plugin as unknown as FoliaAndroidNativePlugin),
            refs: createAndroidBridgeSharedRefs(),
            currentView: 'player',
        }));

        expect(legacyFake.plugin.setImmersiveMode).not.toHaveBeenCalled();
        expect(document.documentElement.getAttribute('data-android-immersive')).toBe('true');
    });

    it('logs structured warnings for system bar, keep-screen-on, and back interception rejections and routes back fallbacks', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const barErr = new Error('bar appearance failed');
        const keepErr = new Error('keep screen failed');
        const backErr = new Error('back interception failed');

        const fake = createFakeFoliaAndroidPlugin({
            setSystemBarAppearance: () => Promise.reject(barErr),
            setKeepScreenOn: () => Promise.reject(keepErr),
            setBackInterceptionEnabled: () => Promise.reject(backErr),
        });
        const runBackHandlers = vi.fn(() => false);
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin, {
            runAndroidBackHandlers: runBackHandlers,
        });
        const onNavigateHome = vi.fn();
        const onCloseOverlay = vi.fn(() => false);
        const refs = createAndroidBridgeSharedRefs({
            currentView: 'lattice',
            onNavigateHome,
            onNavigateBackFromLattice: undefined,
            onCloseOverlay,
        });

        barsHarness = createSubhookMountHarness(useAndroidSystemBarsAndBack);
        await barsHarness.mount(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'lattice',
            isDaylight: true,
            keepScreenOn: true,
            playerState: PlayerState.PLAYING,
            preventDisplaySleepDuringPlayback: true,
        }));

        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setSystemBarAppearance failed',
            { light: true },
            barErr,
        );
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setKeepScreenOn failed',
            { enabled: true },
            keepErr,
        );
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setBackInterceptionEnabled failed',
            { enabled: true },
            backErr,
        );

        // 1. Lattice without onNavigateBackFromLattice falls back to onNavigateHome and prevents default.
        const latticeBack = fake.emitBrowserEvent(ANDROID_BACK_EVENT);
        expect(latticeBack.defaultPrevented).toBe(true);
        expect(onNavigateHome).toHaveBeenCalledTimes(1);

        // 2. Overlay close handler consumes back before view routing.
        onCloseOverlay.mockReturnValueOnce(true);
        const overlayBack = fake.emitBrowserEvent(ANDROID_BACK_EVENT);
        expect(overlayBack.defaultPrevented).toBe(true);
        expect(onNavigateHome).toHaveBeenCalledTimes(1);

        // 3. Registered runtime back handler consumes back first without invoking onCloseOverlay again.
        runBackHandlers.mockReturnValueOnce(true);
        const handlerBack = fake.emitBrowserEvent(ANDROID_BACK_EVENT);
        expect(handlerBack.defaultPrevented).toBe(true);
        expect(onCloseOverlay).toHaveBeenCalledTimes(2);

        // 4. Root home view leaves event unprevented so native predictive back can proceed.
        refs.callbacksRef.current = {
            ...refs.callbacksRef.current,
            currentView: 'home',
        };
        const homeBack = fake.emitBrowserEvent(ANDROID_BACK_EVENT);
        expect(homeBack.defaultPrevented).toBe(false);

        await barsHarness.unmount();
        barsHarness = null;
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] setKeepScreenOn.cleanup failed',
            { enabled: false },
            keepErr,
        );
    });

    it('forces setSystemBarAppearance({ light: false }) when isDaylight flips from false to true on dark-canvas views', async () => {
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();

        barsHarness = createSubhookMountHarness(useAndroidSystemBarsAndBack);
        await barsHarness.mount(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'player',
            isOverlayOpen: false,
            isDaylight: false,
        }));

        expect(fake.plugin.setSystemBarAppearance).toHaveBeenCalledTimes(1);
        expect(fake.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });

        // Unchanged isDaylight stays deduplicated.
        await barsHarness.rerender(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'player',
            isOverlayOpen: false,
            isDaylight: false,
        }));
        expect(fake.plugin.setSystemBarAppearance).toHaveBeenCalledTimes(1);

        // System theme switches to daylight while on unoverlaid player -> forces light: false resync.
        await barsHarness.rerender(createBaseSystemBarsParams({
            runtime,
            refs,
            currentView: 'player',
            isOverlayOpen: false,
            isDaylight: true,
        }));
        expect(fake.plugin.setSystemBarAppearance).toHaveBeenCalledTimes(2);
        expect(fake.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });

        await barsHarness.unmount();
        barsHarness = null;

        // Dark-background home / poster wall also forces light: false resync when isDaylight flips false -> true.
        const darkWallFake = createFakeFoliaAndroidPlugin();
        const darkWallRuntime = createAndroidBridgeRuntime(darkWallFake.plugin as unknown as FoliaAndroidNativePlugin);
        const darkWallRefs = createAndroidBridgeSharedRefs();

        barsHarness = createSubhookMountHarness(useAndroidSystemBarsAndBack);
        await barsHarness.mount(createBaseSystemBarsParams({
            runtime: darkWallRuntime,
            refs: darkWallRefs,
            currentView: 'lattice',
            backgroundColor: '#121212',
            isOverlayOpen: false,
            isDaylight: false,
        }));
        expect(darkWallFake.plugin.setSystemBarAppearance).toHaveBeenCalledTimes(1);
        expect(darkWallFake.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });

        await barsHarness.rerender(createBaseSystemBarsParams({
            runtime: darkWallRuntime,
            refs: darkWallRefs,
            currentView: 'lattice',
            backgroundColor: '#121212',
            isOverlayOpen: false,
            isDaylight: true,
        }));
        expect(darkWallFake.plugin.setSystemBarAppearance).toHaveBeenCalledTimes(2);
        expect(darkWallFake.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });
    });
});
