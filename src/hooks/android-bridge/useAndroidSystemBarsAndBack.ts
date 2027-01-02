import { useEffect, useRef, useState } from 'react';
import { PlayerState } from '../../types';
import {
    ANDROID_BACK_EVENT,
    isAndroidRestoredFromSavedState,
    readAndroidLaunchContextGlobal,
} from '../../platform/runtime';
import { getContrastRatio } from '../../utils/themeColorMath';
import { useAndroidGestureExclusion } from '../useAndroidGestureExclusion';
import {
    applySystemBarsState,
    type AndroidBridgeRuntime,
    type AndroidBridgeSharedRefs,
    type UseAndroidNativeBridgeOptions,
} from './bridgeContext';
import { warnAndroidBridge } from './bridgeLogging';

// Controls Android immersive mode handshake, system bar icon polarity, keep-screen-on, gesture exclusion, and predictive back routing.

export const shouldUseDarkAndroidBarIcons = ({
    currentView, backgroundColor, isDaylight, isOverlayOpen = false,
}: Pick<UseAndroidNativeBridgeOptions, 'currentView' | 'backgroundColor' | 'isDaylight'> & {
    isOverlayOpen?: boolean;
}): boolean => {
    if (currentView === 'player') {
        return isOverlayOpen ? isDaylight : false;
    }
    return backgroundColor
        ? getContrastRatio('#000', backgroundColor) >= getContrastRatio('#fff', backgroundColor)
        : isDaylight;
};

/**
 * Determines whether Android should hide system status and navigation bars.
 * Unified across Player (split & fullscreen), Lattice poster wall, and Bravais library poster wall;
 * restores system bars on Touch Home Library or whenever an overlay/dialog/sheet is open on top.
 * When `manualImmersiveOverride` is explicitly set (via the fullscreen command), it overrides the
 * view default while still yielding to `isOverlayOpen || isSearchOpen`.
 */
export const resolveAndroidShouldImmerse = ({
    currentView,
    useClassicGrid,
    isOverlayOpen,
    isSearchOpen = false,
    manualImmersiveOverride = null,
}: {
    currentView: 'home' | 'player' | 'lattice';
    useClassicGrid: boolean;
    isOverlayOpen: boolean;
    isSearchOpen?: boolean;
    manualImmersiveOverride?: boolean | null;
}): boolean => {
    if (isOverlayOpen || isSearchOpen) return false;
    if (typeof manualImmersiveOverride === 'boolean') {
        return manualImmersiveOverride;
    }
    return currentView === 'player'
        || currentView === 'lattice'
        || useClassicGrid;
};

/**
 * Computes the next manual immersive override when toggling fullscreen on Android.
 * Evaluates against the underlying view state (ignoring transient overlays such as the command palette)
 * and clears the override back to `null` once it matches the view's default immersive policy.
 */
export const resolveNextAndroidManualImmersiveOverride = ({
    currentView,
    useClassicGrid,
    manualImmersiveOverride = null,
}: {
    currentView: 'home' | 'player' | 'lattice';
    useClassicGrid: boolean;
    manualImmersiveOverride?: boolean | null;
}): boolean | null => {
    const defaultShouldImmerse = resolveAndroidShouldImmerse({
        currentView,
        useClassicGrid,
        isOverlayOpen: false,
        isSearchOpen: false,
    });
    const currentEffectiveImmerse = resolveAndroidShouldImmerse({
        currentView,
        useClassicGrid,
        isOverlayOpen: false,
        isSearchOpen: false,
        manualImmersiveOverride,
    });
    const nextImmersive = !currentEffectiveImmerse;
    return nextImmersive === defaultShouldImmerse ? null : nextImmersive;
};

/**
 * Determines whether native Android should intercept Back gestures (`OnBackPressedCallback.isEnabled`).
 * Returns `false` only on the root home screen with no registered back handlers, overlays, or home sub-views,
 * allowing Android 13–16 to display the native predictive back-to-home preview animation.
 */
export const resolveAndroidBackInterceptionEnabled = ({
    currentView,
    isOverlayOpen,
    backHandlerCount,
    hasHomeSubView = false,
}: {
    currentView: 'home' | 'player' | 'lattice';
    isOverlayOpen: boolean;
    backHandlerCount: number;
    hasHomeSubView?: boolean;
}): boolean => backHandlerCount > 0 || isOverlayOpen || currentView !== 'home' || hasHomeSubView;

export interface UseAndroidSystemBarsAndBackParams {
    runtime: AndroidBridgeRuntime;
    refs: AndroidBridgeSharedRefs;
    isInitialViewResolved?: boolean;
    currentView: 'home' | 'player' | 'lattice';
    backgroundColor?: string;
    isDaylight: boolean;
    playerState: PlayerState;
    useClassicGrid: boolean;
    isOverlayOpen: boolean;
    isSearchOpen: boolean;
    hasHomeSubView: boolean;
    backHandlerCount: number;
    keepScreenOn: boolean;
    preventDisplaySleepDuringPlayback: boolean;
    manualImmersiveOverride?: boolean | null;
    isInitialNavigationRestoring?: boolean;
}

export const useAndroidSystemBarsAndBack = ({
    runtime,
    refs,
    isInitialViewResolved = true,
    currentView,
    backgroundColor,
    isDaylight,
    playerState,
    useClassicGrid,
    isOverlayOpen,
    isSearchOpen,
    hasHomeSubView,
    backHandlerCount,
    keepScreenOn,
    preventDisplaySleepDuringPlayback,
    manualImmersiveOverride = null,
    isInitialNavigationRestoring = false,
}: UseAndroidSystemBarsAndBackParams): void => {
    const shouldInterceptBack = resolveAndroidBackInterceptionEnabled({
        currentView,
        isOverlayOpen,
        backHandlerCount,
        hasHomeSubView,
    });
    const shouldImmerse = resolveAndroidShouldImmerse({
        currentView,
        useClassicGrid,
        isOverlayOpen,
        isSearchOpen,
        manualImmersiveOverride,
    });
    const lastBackInterceptionRef = useRef<boolean | null>(null);
    // The last state asked of the native shell, not the last state it reported: a report can be stale
    // (an event from before a request that is still in flight), and trusting one would drop the next
    // request. Every change of the desired state is sent exactly once.
    const requestedImmersiveRef = useRef<boolean | null>(null);
    const lastSyncedAppearanceRef = useRef<{
        light: boolean;
        immersive: boolean;
        isOverlayOpen: boolean;
        isDaylight: boolean;
    } | null>(
        (() => {
            if (!isAndroidRestoredFromSavedState()) return null;
            const launchContext = readAndroidLaunchContextGlobal();
            if (
                !launchContext
                || typeof launchContext.lightSystemBarsRequested !== 'boolean'
                || typeof launchContext.immersiveRequested !== 'boolean'
            ) {
                return null;
            }
            return {
                light: launchContext.lightSystemBarsRequested,
                immersive: launchContext.immersiveRequested,
                isOverlayOpen: false,
                isDaylight,
            };
        })(),
    );
    const [isNativeStateRead, setIsNativeStateRead] = useState(false);

    // True Android immersive mode: player stage (split or fullscreen lyrics), Lattice poster wall, and
    // Bravais library poster wall all hide the status and navigation bars consistently; the touch library
    // home screen and any panel or dialog opened over the stage bring them back. Only the desired state is
    // sent - the native shell owns the transition, and its snapshot (returned here and pushed on both
    // channels) is what the page mirrors.
    //
    // Nothing is sent until the shell's own state has been read once: a page that reloads inside an
    // immersive stage (or with the bars already restored) then starts from what the shell shows, instead
    // of toggling it for nothing. A shell that cannot answer still gets the desired state applied.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;
        const plugin = runtime.getAndroidNativePlugin();
        if (!plugin) return undefined;
        let cancelled = false;
        void plugin.getImmersiveMode()
            .then(state => {
                if (cancelled) return;
                requestedImmersiveRef.current = typeof state.immersiveRequested === 'boolean'
                    ? state.immersiveRequested
                    : state.immersive;
                applySystemBarsState(state);
                setIsNativeStateRead(true);
            })
            .catch((error: unknown) => {
                if (cancelled) return;
                console.warn('[AndroidBridge] Failed to read immersive mode', error);
                setIsNativeStateRead(true);
            });
        return () => {
            cancelled = true;
        };
    }, [runtime]);

    const isInitialNavigationSettled = isInitialViewResolved && !isInitialNavigationRestoring;

    useEffect(() => {
        if (!runtime.isAndroidApp() || !isNativeStateRead || !isInitialNavigationSettled) return;
        const plugin = runtime.getAndroidNativePlugin();
        if (!plugin) return;
        if (requestedImmersiveRef.current === shouldImmerse) return;
        requestedImmersiveRef.current = shouldImmerse;
        void plugin.setImmersiveMode({ enabled: shouldImmerse })
            .then(state => applySystemBarsState(state))
            .catch((error: unknown) => {
                // Nothing was applied, so the next change of the desired state must be sent again.
                requestedImmersiveRef.current = null;
                console.warn('[AndroidBridge] Failed to set immersive mode', error);
            });
    }, [isInitialNavigationSettled, isNativeStateRead, runtime, shouldImmerse]);

    // Sync Android system status/navigation bar icon brightness with current surface polarity.
    // Re-syncs when overlays close or immersive mode toggles so system bar rebuilds keep dark icons in daylight.
    // Deferred until native state is read and initial Activity-recreation view restoration settles to avoid first-frame flicker.
    useEffect(() => {
        if (!runtime.isAndroidApp() || !isInitialNavigationSettled) {
            refs.syncSystemBarAppearanceRef.current = null;
            return undefined;
        }
        const plugin = runtime.getAndroidNativePlugin();
        if (!plugin) {
            refs.syncSystemBarAppearanceRef.current = null;
            return undefined;
        }
        const applyAppearance = (force: boolean) => {
            const darkIcons = shouldUseDarkAndroidBarIcons({
                currentView,
                backgroundColor,
                isDaylight,
                isOverlayOpen,
            });
            const lastSynced = lastSyncedAppearanceRef.current;
            if (
                !force
                && lastSynced
                && lastSynced.light === darkIcons
                && lastSynced.immersive === shouldImmerse
                && lastSynced.isOverlayOpen === isOverlayOpen
                && lastSynced.isDaylight === isDaylight
            ) {
                return;
            }
            lastSyncedAppearanceRef.current = {
                light: darkIcons,
                immersive: shouldImmerse,
                isOverlayOpen,
                isDaylight,
            };
            void plugin.setSystemBarAppearance({ light: darkIcons }).catch((error: unknown) => {
                lastSyncedAppearanceRef.current = null;
                warnAndroidBridge('setSystemBarAppearance', error, { light: darkIcons });
            });
        };
        const syncAppearance = () => applyAppearance(true);
        refs.syncSystemBarAppearanceRef.current = syncAppearance;
        if (isNativeStateRead) {
            applyAppearance(false);
        }
        return () => {
            if (refs.syncSystemBarAppearanceRef.current === syncAppearance) {
                refs.syncSystemBarAppearanceRef.current = null;
            }
        };
    }, [backgroundColor, currentView, isDaylight, isInitialNavigationSettled, isNativeStateRead, isOverlayOpen, refs, runtime, shouldImmerse]);

    // Keep screen awake whenever the Player toggle is on OR "Prevent display sleep during playback" is enabled while playing.
    const shouldKeepScreenOn = (currentView === 'player' && keepScreenOn)
        || (preventDisplaySleepDuringPlayback && playerState === PlayerState.PLAYING);
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;
        const plugin = runtime.getAndroidNativePlugin();
        if (!plugin) return undefined;
        void plugin.setKeepScreenOn({ enabled: shouldKeepScreenOn }).catch((error: unknown) => {
            warnAndroidBridge('setKeepScreenOn', error, { enabled: shouldKeepScreenOn });
        });
        return () => {
            void plugin.setKeepScreenOn({ enabled: false }).catch((error: unknown) => {
                warnAndroidBridge('setKeepScreenOn.cleanup', error, { enabled: false });
            });
        };
    }, [runtime, shouldKeepScreenOn]);

    // Dynamically report visible edge-interactive rects (scrubber, carousels, poster/radio walls) for API 29+ gesture exclusion.
    useAndroidGestureExclusion(
        `${currentView}:${isOverlayOpen ? '1' : '0'}:${useClassicGrid ? '1' : '0'}:${hasHomeSubView ? '1' : '0'}`,
    );

    // Sync consumable back-navigation state to native OnBackPressedCallback.isEnabled for Android 13+ predictive back.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return;
        const plugin = runtime.getAndroidNativePlugin();
        if (!plugin || typeof plugin.setBackInterceptionEnabled !== 'function') return;
        if (lastBackInterceptionRef.current === shouldInterceptBack) return;
        lastBackInterceptionRef.current = shouldInterceptBack;
        void plugin.setBackInterceptionEnabled({ enabled: shouldInterceptBack }).catch((error: unknown) => {
            warnAndroidBridge('setBackInterceptionEnabled', error, { enabled: shouldInterceptBack });
            if (lastBackInterceptionRef.current === shouldInterceptBack) {
                lastBackInterceptionRef.current = null;
            }
        });
    }, [runtime, shouldInterceptBack]);

    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;
        return () => {
            const plugin = runtime.getAndroidNativePlugin();
            if (!plugin || typeof plugin.setBackInterceptionEnabled !== 'function') return;
            if (lastBackInterceptionRef.current === true) {
                lastBackInterceptionRef.current = false;
                void plugin.setBackInterceptionEnabled({ enabled: false }).catch((error: unknown) => {
                    warnAndroidBridge('setBackInterceptionEnabled.cleanup', error, { enabled: false });
                });
            }
        };
    }, [runtime]);

    // Route Android hardware/gesture Back press cleanly: overlay -> lattice back -> player to home -> moveTaskToBack.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;
        const onBack = (event: Event) => {
            if (event.defaultPrevented) {
                return;
            }
            if (runtime.runAndroidBackHandlers()) {
                event.preventDefault();
                return;
            }
            const live = refs.callbacksRef.current;
            if (live.onCloseOverlay()) {
                event.preventDefault();
                return;
            }
            if (live.currentView === 'lattice') {
                event.preventDefault();
                if (live.onNavigateBackFromLattice) {
                    live.onNavigateBackFromLattice();
                } else {
                    live.onNavigateHome();
                }
                return;
            }
            if (live.currentView !== 'home') {
                event.preventDefault();
                live.onNavigateHome();
            }
        };
        window.addEventListener(ANDROID_BACK_EVENT, onBack);
        return () => window.removeEventListener(ANDROID_BACK_EVENT, onBack);
    }, [refs, runtime]);
};
