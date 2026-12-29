// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    useAndroidNativeBridge,
    type UseAndroidNativeBridgeOptions,
} from '@/hooks/useAndroidNativeBridge';
import { useAndroidUiStore } from '@/components/android/androidUiStore';
import { useLoginWindowStore } from '@/components/login/loginWindowStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { useSettingsModalStore } from '@/stores/useSettingsModalStore';
import { omni } from '@/services/onlineMusic/omni';
import { PlayerState, type SongResult } from '@/types';
import {
    ANDROID_BACK_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    registerAndroidBackHandler,
    type AndroidImmersiveModeState,
    type AndroidSourceAuthChangedEvent,
    type AndroidSystemBarsState,
} from '@/utils/androidRuntime';
import {
    createDeferred,
    createFakeFoliaAndroidPlugin,
    resetAndroidDocumentRootStyles,
} from './fakeFoliaAndroidPlugin';

// Behavioral tests for useAndroidNativeBridge state machines: back routing, two-stage immersive handshake,
// safe-area mirroring, keep-screen-on release, foreground appearance sync, and sourceAuthChanged guards.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sampleSong: SongResult = {
    id: 'track-1',
    name: 'Test Track',
    artists: [{ id: 1, name: 'Artist' }],
    album: { id: 2, name: 'Album' },
    durationMs: 180000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'track-1' },
};

const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
};

const resetAllStores = () => {
    useAndroidUiStore.setState({
        useClassicGrid: false,
        isQueueSheetOpen: false,
        isStylePickerOpen: false,
        isQualityPickerOpen: false,
        isCommandPaletteOpen: false,
        isCookieDialogOpen: false,
        isMobileStreamingMenuOpen: false,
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
    usePlaybackStore.setState({
        currentSong: null,
        audioSrc: null,
        playerState: PlayerState.PAUSED,
        isLoadingToPlay: false,
        duration: 0,
    });
};

describe('useAndroidNativeBridge state machines', () => {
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

        return {
            render,
            getProps: () => currentProps,
        };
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

    describe('ANDROID_BACK_EVENT 5-level routing priority', () => {
        it('short-circuits immediately when event is already defaultPrevented', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            const backHandler = vi.fn(() => true);
            unregisterBackHandlers.push(registerAndroidBackHandler(backHandler));
            const onCloseOverlay = vi.fn(() => true);
            const onNavigateHome = vi.fn();

            const harness = mountBridge({
                currentView: 'player',
                onCloseOverlay,
                onNavigateHome,
            });
            await harness.render();

            const event = new CustomEvent(ANDROID_BACK_EVENT, { cancelable: true });
            event.preventDefault();
            window.dispatchEvent(event);

            expect(backHandler).not.toHaveBeenCalled();
            expect(onCloseOverlay).not.toHaveBeenCalled();
            expect(onNavigateHome).not.toHaveBeenCalled();
        });

        it('runs registered back handlers LIFO before onCloseOverlay and view navigation', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            const order: string[] = [];
            unregisterBackHandlers.push(registerAndroidBackHandler(() => {
                order.push('older');
                return true;
            }));
            unregisterBackHandlers.push(registerAndroidBackHandler(() => {
                order.push('newer');
                return true;
            }));
            const onCloseOverlay = vi.fn(() => true);
            const onNavigateHome = vi.fn();

            const harness = mountBridge({
                currentView: 'player',
                onCloseOverlay,
                onNavigateHome,
            });
            await harness.render();

            const event = fakeNative.emitBrowserEvent(ANDROID_BACK_EVENT);
            expect(event.defaultPrevented).toBe(true);
            expect(order).toEqual(['newer']);
            expect(onCloseOverlay).not.toHaveBeenCalled();
            expect(onNavigateHome).not.toHaveBeenCalled();
        });

        it('falls through to onCloseOverlay, lattice back/fallback, non-home navigation, and leaves home unintercepted', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            unregisterBackHandlers.push(registerAndroidBackHandler(() => false));
            const onCloseOverlay = vi.fn(() => true);
            const onNavigateBackFromLattice = vi.fn();
            const onNavigateHome = vi.fn();

            const harness = mountBridge({
                currentView: 'lattice',
                onCloseOverlay,
                onNavigateBackFromLattice,
                onNavigateHome,
            });
            await harness.render();

            // Level 3: onCloseOverlay consumes press.
            const overlayEvent = fakeNative.emitBrowserEvent(ANDROID_BACK_EVENT);
            expect(overlayEvent.defaultPrevented).toBe(true);
            expect(onCloseOverlay).toHaveBeenCalledTimes(1);
            expect(onNavigateBackFromLattice).not.toHaveBeenCalled();
            expect(onNavigateHome).not.toHaveBeenCalled();

            // Level 4a: lattice view prefers onNavigateBackFromLattice.
            onCloseOverlay.mockReturnValue(false);
            const latticeEvent = fakeNative.emitBrowserEvent(ANDROID_BACK_EVENT);
            expect(latticeEvent.defaultPrevented).toBe(true);
            expect(onNavigateBackFromLattice).toHaveBeenCalledTimes(1);
            expect(onNavigateHome).not.toHaveBeenCalled();

            // Level 4b: lattice view falls back to onNavigateHome when onNavigateBackFromLattice is absent.
            await harness.render({ onNavigateBackFromLattice: undefined });
            const latticeFallbackEvent = fakeNative.emitBrowserEvent(ANDROID_BACK_EVENT);
            expect(latticeFallbackEvent.defaultPrevented).toBe(true);
            expect(onNavigateHome).toHaveBeenCalledTimes(1);

            // Level 5: non-home view ('player') navigates home and prevents default.
            await harness.render({ currentView: 'player' });
            const playerEvent = fakeNative.emitBrowserEvent(ANDROID_BACK_EVENT);
            expect(playerEvent.defaultPrevented).toBe(true);
            expect(onNavigateHome).toHaveBeenCalledTimes(2);

            // Home view does not preventDefault so native shell can moveTaskToBack.
            await harness.render({ currentView: 'home' });
            const homeEvent = fakeNative.emitBrowserEvent(ANDROID_BACK_EVENT);
            expect(homeEvent.defaultPrevented).toBe(false);
            expect(onNavigateHome).toHaveBeenCalledTimes(2);
        });
    });

    describe('two-stage immersive handshake and safe-area mirroring', () => {
        it('gates setImmersiveMode until initial getImmersiveMode resolves, deduplicates equal targets, and retries after failure', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const initialRead = createDeferred<AndroidImmersiveModeState>();
            const setImmersiveDeferred = createDeferred<AndroidSystemBarsState>();
            let setCallIndex = 0;

            fakeNative = createFakeFoliaAndroidPlugin({
                getImmersiveMode: () => initialRead.promise,
                setImmersiveMode: ({ enabled }) => {
                    setCallIndex += 1;
                    if (setCallIndex === 1) {
                        return setImmersiveDeferred.promise;
                    }
                    return Promise.resolve({
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                        immersive: enabled,
                        statusBarVisible: !enabled,
                        navigationBarVisible: !enabled,
                    });
                },
            });
            fakeNative.install();

            // On 'player' view, desired immersive state is true.
            const harness = mountBridge({ currentView: 'player' });
            await harness.render();

            // Must not call setImmersiveMode before getImmersiveMode finishes.
            expect(fakeNative.plugin.getImmersiveMode).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();

            // Resolve initial state as already immersive=true -> deduplicated, no setImmersiveMode call!
            await act(async () => {
                initialRead.resolve({
                    immersive: true,
                    statusBarVisible: false,
                    navigationBarVisible: false,
                });
                await flushMicrotasks();
            });
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('true');
            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();

            // Switch to 'home' (desired immersive=false) -> calls setImmersiveMode({ enabled: false }) once.
            await harness.render({ currentView: 'home' });
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });

            // Re-rendering with the same desired state does not re-send setImmersiveMode.
            await harness.render({ isDaylight: true });
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(1);

            // Reject the first setImmersiveMode call -> requestedImmersiveRef must reset so next change retries.
            await act(async () => {
                setImmersiveDeferred.reject(new Error('native window not ready'));
                await flushMicrotasks();
            });
            expect(warnSpy).toHaveBeenCalledWith(
                '[AndroidBridge] Failed to set immersive mode',
                expect.any(Error),
            );

            // Toggle to player (true) and back to home (false) -> retries cleanly and mirrors DOM attribute.
            await harness.render({ currentView: 'player' });
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(2);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('true');

            await harness.render({ currentView: 'home' });
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(3);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('false');
        });

        it('unblocks subsequent setImmersiveMode even when initial getImmersiveMode rejects', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            fakeNative = createFakeFoliaAndroidPlugin({
                getImmersiveMode: () => Promise.reject(new Error('plugin unavailable')),
            });
            fakeNative.install();

            const harness = mountBridge({ currentView: 'player' });
            await harness.render();

            expect(warnSpy).toHaveBeenCalledWith(
                '[AndroidBridge] Failed to read immersive mode',
                expect.any(Error),
            );
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledWith({ enabled: true });
        });

        it('clamps negative insets to 0px, ignores NaN/Infinity, and skips redundant DOM writes', async () => {
            fakeNative = createFakeFoliaAndroidPlugin({
                initialSafeAreaInsets: {
                    top: -12,
                    right: Number.NaN,
                    bottom: 24,
                    left: Number.POSITIVE_INFINITY,
                    immersive: false,
                },
            });
            fakeNative.install();

            const harness = mountBridge({ currentView: 'home' });
            await harness.render();

            const rootEl = document.documentElement;
            expect(rootEl.style.getPropertyValue('--android-safe-top')).toBe('0px');
            expect(rootEl.style.getPropertyValue('--android-safe-right')).toBe('');
            expect(rootEl.style.getPropertyValue('--android-safe-bottom')).toBe('24px');
            expect(rootEl.style.getPropertyValue('--android-safe-left')).toBe('');
            expect(rootEl.getAttribute('data-android-immersive')).toBe('false');

            const setPropertySpy = vi.spyOn(rootEl.style, 'setProperty');
            const setAttributeSpy = vi.spyOn(rootEl, 'setAttribute');

            // Identical snapshot via browser event must perform zero DOM writes.
            fakeNative.emitBrowserEvent<AndroidSystemBarsState>(ANDROID_INSETS_CHANGED_EVENT, {
                top: 0,
                right: Number.NEGATIVE_INFINITY,
                bottom: 24,
                left: Number.NaN,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            });
            expect(setPropertySpy).not.toHaveBeenCalled();
            expect(setAttributeSpy).not.toHaveBeenCalled();

            // Changed snapshot via plugin channel updates only changed properties.
            fakeNative.emitPluginEvent('safeAreaInsetsChanged', {
                top: 32,
                right: 8,
                bottom: 24,
                left: -5,
                immersive: true,
                statusBarVisible: false,
                navigationBarVisible: false,
            });
            expect(rootEl.style.getPropertyValue('--android-safe-top')).toBe('32px');
            expect(rootEl.style.getPropertyValue('--android-safe-right')).toBe('8px');
            expect(rootEl.style.getPropertyValue('--android-safe-left')).toBe('0px');
            expect(rootEl.getAttribute('data-android-immersive')).toBe('true');
            expect(setPropertySpy).toHaveBeenCalledTimes(3);
            expect(setAttributeSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('screen keep-awake lock and system bar icon brightness', () => {
        it('enables keepScreenOn on player toggle or playback sleep-prevention, and releases on unmount', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            const harness = mountBridge({
                currentView: 'home',
                playerState: PlayerState.PAUSED,
            });
            await harness.render();
            expect(fakeNative.plugin.setKeepScreenOn).toHaveBeenLastCalledWith({ enabled: false });

            // Trigger 1: currentView === 'player' && keepScreenOn === true.
            act(() => {
                useAndroidUiStore.setState({ keepScreenOn: true });
            });
            await harness.render({ currentView: 'player' });
            expect(fakeNative.plugin.setKeepScreenOn).toHaveBeenLastCalledWith({ enabled: true });

            // Leaving player disables it when playback sleep-prevention is off.
            await harness.render({ currentView: 'home' });
            expect(fakeNative.plugin.setKeepScreenOn).toHaveBeenLastCalledWith({ enabled: false });

            // Trigger 2: preventDisplaySleepDuringPlayback && playerState === PLAYING.
            act(() => {
                useDesktopSettingsStore.setState({ preventDisplaySleepDuringPlayback: true });
            });
            await harness.render({ currentView: 'home', playerState: PlayerState.PLAYING });
            expect(fakeNative.plugin.setKeepScreenOn).toHaveBeenLastCalledWith({ enabled: true });

            // Unmount must explicitly release keepScreenOn({ enabled: false }).
            act(() => {
                root.unmount();
            });
            expect(fakeNative.plugin.setKeepScreenOn).toHaveBeenLastCalledWith({ enabled: false });
        });

        it('re-syncs system bar appearance when returning from background to foreground', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            const harness = mountBridge({
                currentSong: sampleSong,
                currentView: 'home',
                isDaylight: true,
                playerState: PlayerState.PLAYING,
                duration: 180,
            });
            await harness.render();

            const initialCalls = fakeNative.plugin.setSystemBarAppearance.mock.calls.length;
            expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: true });

            // Move to background then return to foreground -> re-syncs appearance.
            await act(async () => {
                fakeNative!.emitPluginEvent('appBackgroundChanged', { background: true });
                fakeNative!.emitPluginEvent('appBackgroundChanged', { background: false });
                await flushMicrotasks();
            });

            expect(fakeNative.plugin.setSystemBarAppearance.mock.calls.length).toBe(initialCalls + 1);
            expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: true });
        });
    });

    describe('sourceAuthChanged boundary guards', () => {
        it('ignores unauthenticated or missing-sourceId events, evicts seqs past 64, warns on readAccount error, and ignores late unmount resolution', async () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            const refreshedEvents: AndroidSourceAuthChangedEvent[] = [];
            const onRefreshed = (event: Event) => {
                refreshedEvents.push((event as CustomEvent<AndroidSourceAuthChangedEvent>).detail);
            };
            window.addEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);

            try {
                const readAccountSpy = vi.spyOn(omni, 'readAccount').mockResolvedValue({
                    kind: 'signed-in',
                } as unknown as Awaited<ReturnType<typeof omni.readAccount>>);

                const harness = mountBridge();
                await harness.render();

                // 1. Ignore missing sourceId; authenticated=false triggers sync account re-verification.
                await act(async () => {
                    fakeNative!.emitBrowserEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                        sourceId: '',
                        authenticated: true,
                        seq: 901,
                    });
                    await flushMicrotasks();
                });
                expect(readAccountSpy).not.toHaveBeenCalled();
                expect(refreshedEvents).toHaveLength(0);

                readAccountSpy.mockResolvedValueOnce('ran out');
                await act(async () => {
                    fakeNative!.emitBrowserEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                        sourceId: 'soundcloud',
                        authenticated: false,
                        seq: 902,
                    });
                    await flushMicrotasks();
                });
                expect(readAccountSpy).toHaveBeenCalledTimes(1);
                expect(readAccountSpy).toHaveBeenCalledWith('soundcloud', 'sync');
                expect(refreshedEvents).toEqual([{
                    sourceId: 'soundcloud',
                    authenticated: false,
                    reason: 'expired',
                    readOutcome: 'ran out',
                    seq: 902,
                }]);
                readAccountSpy.mockClear();
                refreshedEvents.length = 0;

                // 2. Exceed MAX_TRACKED_MEDIA_ACTION_SEQS (64): seq 1 is evicted after 65 unique seqs (1..65).
                await act(async () => {
                    for (let seq = 1; seq <= 65; seq += 1) {
                        fakeNative!.emitBrowserEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                            sourceId: 'soundcloud',
                            authenticated: true,
                            seq,
                        });
                    }
                    await flushMicrotasks();
                });
                expect(readAccountSpy).toHaveBeenCalledTimes(65);

                // seq 2 is still tracked (deduplicated), whereas seq 1 was evicted and is accepted again.
                await act(async () => {
                    fakeNative!.emitBrowserEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                        sourceId: 'soundcloud',
                        authenticated: true,
                        seq: 2,
                    });
                    fakeNative!.emitBrowserEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                        sourceId: 'soundcloud',
                        authenticated: true,
                        seq: 1,
                    });
                    await flushMicrotasks();
                });
                expect(readAccountSpy).toHaveBeenCalledTimes(66);

                // 3. omni.readAccount rejection logs warning and does NOT dispatch refreshed event.
                const refreshedCountBeforeError = refreshedEvents.length;
                readAccountSpy.mockRejectedValueOnce(new Error('network timeout'));
                await act(async () => {
                    fakeNative!.emitBrowserEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                        sourceId: 'bandcamp',
                        authenticated: true,
                        seq: 200,
                    });
                    await flushMicrotasks();
                });
                expect(warnSpy).toHaveBeenCalledWith(
                    '[AndroidBridge] Failed to refresh account after native auth change',
                    expect.any(Error),
                );
                expect(refreshedEvents).toHaveLength(refreshedCountBeforeError);

                // 4. Late resolution after unmount does NOT dispatch refreshed event.
                const pendingRead = createDeferred<Awaited<ReturnType<typeof omni.readAccount>>>();
                readAccountSpy.mockImplementationOnce(() => pendingRead.promise);
                await act(async () => {
                    fakeNative!.emitBrowserEvent(ANDROID_SOURCE_AUTH_CHANGED_EVENT, {
                        sourceId: 'soundcloud',
                        authenticated: true,
                        seq: 201,
                    });
                });
                act(() => {
                    root.unmount();
                });
                await act(async () => {
                    pendingRead.resolve({ kind: 'signed-in' } as unknown as Awaited<ReturnType<typeof omni.readAccount>>);
                    await flushMicrotasks();
                });
                expect(refreshedEvents).toHaveLength(refreshedCountBeforeError);
            } finally {
                window.removeEventListener(ANDROID_SOURCE_AUTH_REFRESHED_EVENT, onRefreshed);
            }
        });
    });
});
