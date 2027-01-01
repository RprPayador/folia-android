// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    resolveAndroidShouldImmerse,
    resolveNextAndroidManualImmersiveOverride,
    useAndroidNativeBridge,
    type UseAndroidNativeBridgeOptions,
} from '@/hooks/useAndroidNativeBridge';
import { useAndroidUiStore } from '@/components/android/androidUiStore';
import { useLocalFolderAccessStore } from '@/components/local-folder-access/localFolderAccessCheck';
import { useLoginWindowStore } from '@/components/login/loginWindowStore';
import {
    getOpenDialogCount,
    subscribeOpenDialogCount,
    useDialogA11y,
} from '@/components/shared/useDialogA11y';
import { useAddToPlaylistStore } from '@/stores/useAddToPlaylistStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { usePlaybackEntryViewStore } from '@/stores/usePlaybackEntryViewStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { usePonderStore } from '@/stores/usePonderStore';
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
        keepScreenOn: false,
        manualImmersiveOverride: null,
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

        it('sends setImmersiveMode(false) on multi-window Touch Home when native immersiveRequested is true', async () => {
            fakeNative = createFakeFoliaAndroidPlugin({
                initialImmersiveState: {
                    immersive: false,
                    immersiveRequested: true,
                    statusBarVisible: true,
                    navigationBarVisible: true,
                },
            });
            fakeNative.install();

            const harness = mountBridge({ currentView: 'home' });
            await harness.render();

            expect(fakeNative.plugin.getImmersiveMode).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledWith({ enabled: false });
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('false');
        });

        it('deduplicates multi-window immersive view when immersiveRequested is true and falls back when omitted', async () => {
            // 1) Multi-window player: effective immersive=false, immersiveRequested=true, shouldImmerse=true -> deduplicated.
            fakeNative = createFakeFoliaAndroidPlugin({
                initialImmersiveState: {
                    immersive: false,
                    immersiveRequested: true,
                    statusBarVisible: true,
                    navigationBarVisible: true,
                },
            });
            fakeNative.install();

            const playerHarness = mountBridge({ currentView: 'player' });
            await playerHarness.render();

            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('false');

            // Unmount and verify legacy native shell omitting immersiveRequested falls back to state.immersive.
            act(() => {
                root.unmount();
            });
            fakeNative.restore();
            resetAndroidDocumentRootStyles();
            root = createRoot(container);

            fakeNative = createFakeFoliaAndroidPlugin({
                getImmersiveMode: () => Promise.resolve({
                    immersive: false,
                    statusBarVisible: true,
                    navigationBarVisible: true,
                }),
            });
            fakeNative.install();

            const homeHarness = mountBridge({ currentView: 'home' });
            await homeHarness.render();

            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('false');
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

        it('synchronizes manual fullscreen override with native setImmersiveMode across overlays and view switches', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            // Pure decision contract: manual override flips default view policy while yielding to overlays/search.
            expect(resolveAndroidShouldImmerse({
                currentView: 'home',
                useClassicGrid: false,
                isOverlayOpen: false,
                manualImmersiveOverride: true,
            })).toBe(true);
            expect(resolveAndroidShouldImmerse({
                currentView: 'home',
                useClassicGrid: false,
                isOverlayOpen: true,
                manualImmersiveOverride: true,
            })).toBe(false);
            expect(resolveAndroidShouldImmerse({
                currentView: 'home',
                useClassicGrid: false,
                isOverlayOpen: false,
                isSearchOpen: true,
                manualImmersiveOverride: true,
            })).toBe(false);
            expect(resolveAndroidShouldImmerse({
                currentView: 'player',
                useClassicGrid: false,
                isOverlayOpen: false,
                manualImmersiveOverride: false,
            })).toBe(false);

            // Start on home (default immersive=false).
            const harness = mountBridge({ currentView: 'home' });
            await harness.render();
            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();

            // Simulate user opening command palette and triggering Fullscreen on home.
            act(() => {
                useAndroidUiStore.setState({ isCommandPaletteOpen: true });
            });
            await harness.render();

            const nextHomeOverride = resolveNextAndroidManualImmersiveOverride({
                currentView: 'home',
                useClassicGrid: false,
                manualImmersiveOverride: useAndroidUiStore.getState().manualImmersiveOverride,
            });
            expect(nextHomeOverride).toBe(true);

            act(() => {
                useAndroidUiStore.getState().setManualImmersiveOverride(nextHomeOverride);
            });
            await harness.render();
            // While command palette overlay is still open, immersive mode must remain off.
            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();

            // Closing command palette applies manual immersive=true via plugin.setImmersiveMode.
            act(() => {
                useAndroidUiStore.setState({ isCommandPaletteOpen: false });
            });
            await harness.render();
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('true');

            // Opening settings modal forces system bars back even with manualImmersiveOverride=true.
            act(() => {
                useSettingsModalStore.setState(prev => ({
                    settingsModalState: { ...prev.settingsModalState, isOpen: true },
                }));
            });
            await harness.render();
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(2);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('false');

            // Closing settings modal restores manual immersive=true.
            act(() => {
                useSettingsModalStore.setState(prev => ({
                    settingsModalState: { ...prev.settingsModalState, isOpen: false },
                }));
            });
            await harness.render();
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(3);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
            expect(document.documentElement.getAttribute('data-android-immersive')).toBe('true');

            // Toggling fullscreen again on home clears the override back to null and exits immersive mode.
            const clearedHomeOverride = resolveNextAndroidManualImmersiveOverride({
                currentView: 'home',
                useClassicGrid: false,
                manualImmersiveOverride: useAndroidUiStore.getState().manualImmersiveOverride,
            });
            expect(clearedHomeOverride).toBeNull();
            act(() => {
                useAndroidUiStore.getState().setManualImmersiveOverride(clearedHomeOverride);
            });
            await harness.render();
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(4);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });

            // Navigating to player automatically enters immersive mode (since override was cleared).
            await harness.render({ currentView: 'player' });
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(5);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });

            // Toggling fullscreen on player exits immersive mode via manualImmersiveOverride=false.
            const playerExitOverride = resolveNextAndroidManualImmersiveOverride({
                currentView: 'player',
                useClassicGrid: false,
                manualImmersiveOverride: useAndroidUiStore.getState().manualImmersiveOverride,
            });
            expect(playerExitOverride).toBe(false);
            act(() => {
                useAndroidUiStore.getState().setManualImmersiveOverride(playerExitOverride);
            });
            await harness.render();
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenCalledTimes(6);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });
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

    describe('global modal overlays and useDialogA11y count integration', () => {
        const DialogA11yProbe: React.FC<{ isOpen: boolean; label: string }> = ({ isOpen, label }) => {
            const panelRef = useRef<HTMLDivElement | null>(null);
            useDialogA11y({
                isOpen,
                panelRef,
                onClose: () => undefined,
            });
            return React.createElement('div', {
                ref: panelRef,
                tabIndex: -1,
                role: 'dialog',
                'aria-modal': isOpen ? 'true' : undefined,
                'aria-label': label,
            });
        };

        const modalStoreCases: Array<{
            name: string;
            open: () => void;
            close: () => void;
        }> = [
            {
                name: 'AddToPlaylistStore',
                open: () => useAddToPlaylistStore.getState().open([sampleSong]),
                close: () => useAddToPlaylistStore.getState().close(),
            },
            {
                name: 'UserGuideModal',
                open: () => useSettingsModalStore.getState().setIsUserGuideModalOpen(true),
                close: () => useSettingsModalStore.getState().setIsUserGuideModalOpen(false),
            },
            {
                name: 'PonderStore session',
                open: () => usePonderStore.setState({ session: { targetId: 'player-page', sceneIndex: 0 } }),
                close: () => usePonderStore.getState().closePonder(),
            },
            {
                name: 'PonderStore navigation',
                open: () => usePonderStore.getState().openNavigation(),
                close: () => usePonderStore.getState().closeNavigation(),
            },
            {
                name: 'PlaybackEntryViewPrompt',
                open: () => usePlaybackEntryViewStore.setState({ isPlaybackEntryViewPromptOpen: true }),
                close: () => usePlaybackEntryViewStore.setState({ isPlaybackEntryViewPromptOpen: false }),
            },
            {
                name: 'LocalFolderAccessPrompt',
                open: () => useLocalFolderAccessStore.setState({ isOpen: true }),
                close: () => useLocalFolderAccessStore.setState({ isOpen: false }),
            },
        ];

        for (const view of ['player', 'lattice'] as const) {
            for (const isDaylight of [true, false]) {
                const modeLabel = isDaylight ? 'daylight' : 'night';

                it(`exits immersive mode and syncs bar icons for all global modal stores in ${modeLabel} ${view} view`, async () => {
                    fakeNative = createFakeFoliaAndroidPlugin();
                    fakeNative.install();

                    const harness = mountBridge({
                        currentView: view,
                        isDaylight,
                    });
                    await harness.render();

                    // Initial state: immersive enabled; player uses light icons until an overlay opens.
                    const expectedClosedLightIcons = view === 'player' ? false : isDaylight;
                    const expectedOpenLightIcons = isDaylight;
                    expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
                    expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({
                        light: expectedClosedLightIcons,
                    });

                    for (const modalCase of modalStoreCases) {
                        const immersiveCallsBeforeOpen = fakeNative.plugin.setImmersiveMode.mock.calls.length;

                        await act(async () => {
                            modalCase.open();
                            await flushMicrotasks();
                        });

                        expect(
                            fakeNative.plugin.setImmersiveMode.mock.calls.length,
                            `${modalCase.name} should exit immersive mode on open`,
                        ).toBe(immersiveCallsBeforeOpen + 1);
                        expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });
                        expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({
                            light: expectedOpenLightIcons,
                        });

                        await act(async () => {
                            modalCase.close();
                            await flushMicrotasks();
                        });

                        expect(
                            fakeNative.plugin.setImmersiveMode.mock.calls.length,
                            `${modalCase.name} should restore immersive mode on close`,
                        ).toBe(immersiveCallsBeforeOpen + 2);
                        expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
                        expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({
                            light: expectedClosedLightIcons,
                        });
                    }
                });
            }
        }

        it('tracks useDialogA11y dialogs (such as LyricsTimelineModal) across daylight/night player and lattice views', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            const observedCounts: number[] = [];
            const unsubscribe = subscribeOpenDialogCount(count => observedCounts.push(count));

            const BridgeWithDialog: React.FC<{
                view: 'player' | 'lattice';
                isDaylight: boolean;
                timelineOpen: boolean;
            }> = ({ view, isDaylight, timelineOpen }) => {
                useAndroidNativeBridge({
                    currentSong: null,
                    cachedCoverUrl: null,
                    playerState: PlayerState.PAUSED,
                    duration: 0,
                    currentTime: motionValue(0),
                    unknownArtistLabel: 'Unknown',
                    currentView: view,
                    isDaylight,
                    onNavigateHome: vi.fn(),
                    onCloseOverlay: vi.fn(() => false),
                    onPlay: vi.fn(),
                    onPause: vi.fn(),
                    onPrev: vi.fn(),
                    onNext: vi.fn(),
                    onSeek: vi.fn(),
                });
                return React.createElement(DialogA11yProbe, {
                    isOpen: timelineOpen,
                    label: 'LyricsTimelineModal',
                });
            };

            try {
                expect(getOpenDialogCount()).toBe(0);

                // Daylight player view: opening timeline exits immersive and switches to dark bar icons (light: true).
                await act(async () => {
                    root.render(React.createElement(BridgeWithDialog, {
                        view: 'player',
                        isDaylight: true,
                        timelineOpen: false,
                    }));
                    await flushMicrotasks();
                });
                expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
                expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });

                await act(async () => {
                    root.render(React.createElement(BridgeWithDialog, {
                        view: 'player',
                        isDaylight: true,
                        timelineOpen: true,
                    }));
                    await flushMicrotasks();
                });
                expect(getOpenDialogCount()).toBe(1);
                expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });
                expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: true });

                await act(async () => {
                    root.render(React.createElement(BridgeWithDialog, {
                        view: 'player',
                        isDaylight: true,
                        timelineOpen: false,
                    }));
                    await flushMicrotasks();
                });
                expect(getOpenDialogCount()).toBe(0);
                expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
                expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });

                // Night lattice view: opening timeline exits immersive while keeping light bar icons (light: false).
                await act(async () => {
                    root.render(React.createElement(BridgeWithDialog, {
                        view: 'lattice',
                        isDaylight: false,
                        timelineOpen: false,
                    }));
                    await flushMicrotasks();
                });
                expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
                expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });

                await act(async () => {
                    root.render(React.createElement(BridgeWithDialog, {
                        view: 'lattice',
                        isDaylight: false,
                        timelineOpen: true,
                    }));
                    await flushMicrotasks();
                });
                expect(getOpenDialogCount()).toBe(1);
                expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });
                expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });

                await act(async () => {
                    root.render(React.createElement(BridgeWithDialog, {
                        view: 'lattice',
                        isDaylight: false,
                        timelineOpen: false,
                    }));
                    await flushMicrotasks();
                });
                expect(getOpenDialogCount()).toBe(0);
                expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
                expect(observedCounts).toEqual([1, 0, 1, 0]);
            } finally {
                unsubscribe();
            }
        });

        it('keeps system bars visible while nested useDialogA11y dialogs remain open and restores immersion only when all close', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();

            const NestedDialogsHarness: React.FC<{
                firstOpen: boolean;
                secondOpen: boolean;
            }> = ({ firstOpen, secondOpen }) => {
                useAndroidNativeBridge({
                    currentSong: null,
                    cachedCoverUrl: null,
                    playerState: PlayerState.PAUSED,
                    duration: 0,
                    currentTime: motionValue(0),
                    unknownArtistLabel: 'Unknown',
                    currentView: 'player',
                    isDaylight: true,
                    onNavigateHome: vi.fn(),
                    onCloseOverlay: vi.fn(() => false),
                    onPlay: vi.fn(),
                    onPause: vi.fn(),
                    onPrev: vi.fn(),
                    onNext: vi.fn(),
                    onSeek: vi.fn(),
                });
                return React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(DialogA11yProbe, { isOpen: firstOpen, label: 'OuterDialog' }),
                    React.createElement(DialogA11yProbe, { isOpen: secondOpen, label: 'InnerDialog' }),
                );
            };

            await act(async () => {
                root.render(React.createElement(NestedDialogsHarness, {
                    firstOpen: false,
                    secondOpen: false,
                }));
                await flushMicrotasks();
            });
            expect(getOpenDialogCount()).toBe(0);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });

            // Open outer dialog -> exits immersive mode.
            await act(async () => {
                root.render(React.createElement(NestedDialogsHarness, {
                    firstOpen: true,
                    secondOpen: false,
                }));
                await flushMicrotasks();
            });
            expect(getOpenDialogCount()).toBe(1);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: false });
            expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: true });

            const immersiveCallsWithOuterOpen = fakeNative.plugin.setImmersiveMode.mock.calls.length;

            // Open inner nested dialog -> count is 2, stays non-immersive (no extra setImmersiveMode call).
            await act(async () => {
                root.render(React.createElement(NestedDialogsHarness, {
                    firstOpen: true,
                    secondOpen: true,
                }));
                await flushMicrotasks();
            });
            expect(getOpenDialogCount()).toBe(2);
            expect(fakeNative.plugin.setImmersiveMode.mock.calls.length).toBe(immersiveCallsWithOuterOpen);

            // Close topmost (inner) dialog -> count is still 1, system bars MUST remain visible.
            await act(async () => {
                root.render(React.createElement(NestedDialogsHarness, {
                    firstOpen: true,
                    secondOpen: false,
                }));
                await flushMicrotasks();
            });
            expect(getOpenDialogCount()).toBe(1);
            expect(fakeNative.plugin.setImmersiveMode.mock.calls.length).toBe(immersiveCallsWithOuterOpen);
            expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: true });

            // Close outer dialog -> count reaches 0, immersive mode and player bar icons restore.
            await act(async () => {
                root.render(React.createElement(NestedDialogsHarness, {
                    firstOpen: false,
                    secondOpen: false,
                }));
                await flushMicrotasks();
            });
            expect(getOpenDialogCount()).toBe(0);
            expect(fakeNative.plugin.setImmersiveMode.mock.calls.length).toBe(immersiveCallsWithOuterOpen + 1);
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
            expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: false });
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
