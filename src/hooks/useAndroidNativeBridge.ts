import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { MotionValue } from 'framer-motion';
import { PlayerState, type SongResult } from '../types';
import { omni } from '../services/onlineMusic/omni';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl } from '../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../utils/coverUrl';
import {
    ANDROID_BACK_EVENT,
    ANDROID_BACKGROUND_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    ANDROID_MEDIA_ACTION_EVENT,
    ANDROID_SOURCE_AUTH_CHANGED_EVENT,
    ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
    getAndroidNativePlugin,
    isAndroidApp,
    runAndroidBackHandlers,
    type AndroidMediaActionEvent,
    type AndroidPluginListenerHandle,
    type AndroidSourceAuthChangedEvent,
    type AndroidSystemBarsState,
} from '../utils/androidRuntime';
import { useAndroidUiStore } from '../components/android/androidUiStore';
import { useAndroidVersionStore } from '../components/android/androidVersionStore';
import { useLoginWindowStore } from '../components/login/loginWindowStore';
import { useDesktopSettingsStore } from '../stores/useDesktopSettingsStore';
import { usePlaybackStore } from '../stores/usePlaybackStore';
import { useSearchNavigationStore } from '../stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../stores/useSettingsModalStore';
import { logPlaybackFailure } from '../utils/playbackFailure';
import { getContrastRatio } from '../utils/themeColorMath';

// Bridges Folia playback, safe areas, background lifecycle, and hardware back presses with native Android.

export interface UseAndroidNativeBridgeOptions {
    currentSong: SongResult | null;
    cachedCoverUrl: string | null;
    playerState: PlayerState;
    duration: number;
    currentTime: MotionValue<number>;
    audioRef?: RefObject<HTMLAudioElement | null>;
    unknownArtistLabel: string;
    currentView: 'home' | 'player' | 'lattice';
    isDaylight: boolean;
    backgroundColor?: string;
    onNavigateHome: () => void;
    onNavigateBackFromLattice?: () => void;
    onCloseOverlay: () => boolean;
    onPlay: () => Promise<void> | void;
    onPause: () => void;
    onPrev: () => void;
    onNext: () => Promise<void> | void;
    onSeek: (timeSec: number) => void;
}

const POSITION_SYNC_INTERVAL_MS = 10000;
const MAX_TRACKED_MEDIA_ACTION_SEQS = 64;

export const shouldUseDarkAndroidBarIcons = ({
    currentView, backgroundColor, isDaylight,
}: Pick<UseAndroidNativeBridgeOptions, 'currentView' | 'backgroundColor' | 'isDaylight'>): boolean => (
    currentView !== 'player' && (backgroundColor
        ? getContrastRatio('#000', backgroundColor) >= getContrastRatio('#fff', backgroundColor)
        : isDaylight)
);

/**
 * Mirrors a native system-bar snapshot onto the document root: the four `--android-safe-*` insets and
 * `data-android-immersive`. The native shell runs the same writes from its own WebView script, so every
 * write here is guarded by a comparison: an equal value never touches the style, and the page never
 * reflows twice for the same snapshot. Fields the snapshot does not carry (`getImmersiveMode` answers
 * without insets) are left alone rather than zeroed.
 */
const applySystemBarsState = (state: Partial<AndroidSystemBarsState> | null | undefined): void => {
    if (typeof document === 'undefined' || !state) return;
    const root = document.documentElement;
    const inset = (name: string, value: unknown) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return;
        const next = `${Math.max(0, value)}px`;
        if (root.style.getPropertyValue(name) !== next) {
            root.style.setProperty(name, next);
        }
    };
    inset('--android-safe-top', state.top);
    inset('--android-safe-right', state.right);
    inset('--android-safe-bottom', state.bottom);
    inset('--android-safe-left', state.left);
    if (typeof state.immersive === 'boolean') {
        const next = state.immersive ? 'true' : 'false';
        if (root.getAttribute('data-android-immersive') !== next) {
            root.setAttribute('data-android-immersive', next);
        }
    }
};

/**
 * Determines whether Android should hide system status and navigation bars.
 * Unified across Player (split & fullscreen), Lattice poster wall, and Bravais library poster wall;
 * restores system bars on Touch Home Library or whenever an overlay/dialog/sheet is open on top.
 */
export const resolveAndroidShouldImmerse = ({
    currentView,
    useClassicGrid,
    isOverlayOpen,
    isSearchOpen = false,
}: {
    currentView: 'home' | 'player' | 'lattice';
    useClassicGrid: boolean;
    isOverlayOpen: boolean;
    isSearchOpen?: boolean;
}): boolean => {
    if (isOverlayOpen || isSearchOpen) return false;
    return currentView === 'player'
        || currentView === 'lattice'
        || (currentView === 'home' && useClassicGrid);
};

export const useAndroidNativeBridge = ({
    currentSong,
    cachedCoverUrl,
    playerState,
    duration,
    currentTime,
    audioRef,
    unknownArtistLabel,
    currentView,
    isDaylight,
    backgroundColor,
    onNavigateHome,
    onNavigateBackFromLattice,
    onCloseOverlay,
    onPlay,
    onPause,
    onPrev,
    onNext,
    onSeek,
}: UseAndroidNativeBridgeOptions) => {
    // Panels and dialogs that sit on top of the stage: while any of them is up the system bars come
    // back, so their own close buttons and back gestures stay clear of the status bar.
    const useClassicGrid = useAndroidUiStore(state => state.useClassicGrid);
    const isQueueSheetOpen = useAndroidUiStore(state => state.isQueueSheetOpen);
    const isStylePickerOpen = useAndroidUiStore(state => state.isStylePickerOpen);
    const isQualityPickerOpen = useAndroidUiStore(state => state.isQualityPickerOpen);
    const isCommandPaletteOpen = useAndroidUiStore(state => state.isCommandPaletteOpen);
    const isCookieDialogOpen = useAndroidUiStore(state => state.isCookieDialogOpen);
    const isMobileStreamingMenuOpen = useAndroidUiStore(state => state.isMobileStreamingMenuOpen);
    const keepScreenOn = useAndroidUiStore(state => state.keepScreenOn);
    const preventDisplaySleepDuringPlayback = useDesktopSettingsStore(state => state.preventDisplaySleepDuringPlayback);
    const isLoginWindowOpen = useLoginWindowStore(state => state.isOpen);
    const isSettingsModalOpen = useSettingsModalStore(state => state.settingsModalState.isOpen);
    const isSearchOpen = useSearchNavigationStore(state => state.isSearchOpen);
    const isOverlayOpen = isQueueSheetOpen || isStylePickerOpen || isQualityPickerOpen || isCommandPaletteOpen
        || isCookieDialogOpen || isMobileStreamingMenuOpen || isLoginWindowOpen || isSettingsModalOpen || isSearchOpen;
    const shouldImmerse = resolveAndroidShouldImmerse({ currentView, useClassicGrid, isOverlayOpen, isSearchOpen });
    // The last state asked of the native shell, not the last state it reported: a report can be stale
    // (an event from before a request that is still in flight), and trusting one would drop the next
    // request. Every change of the desired state is sent exactly once.
    const requestedImmersiveRef = useRef<boolean | null>(null);
    const [isNativeStateRead, setIsNativeStateRead] = useState(false);

    const pushMediaStateRef = useRef<((overridePositionSec?: number) => void) | null>(null);
    const syncSystemBarAppearanceRef = useRef<(() => void) | null>(null);
    const handledMediaSeqsRef = useRef<Set<number>>(new Set());
    const handledSourceAuthSeqsRef = useRef<Set<number>>(new Set());
    const lastBackgroundRef = useRef<boolean | null>(null);

    const callbacksRef = useRef({
        onNavigateHome,
        onNavigateBackFromLattice,
        onCloseOverlay,
        onPlay,
        onPause,
        onPrev,
        onNext,
        onSeek,
        currentSong,
        currentView,
        playerState,
    });
    callbacksRef.current = {
        onNavigateHome,
        onNavigateBackFromLattice,
        onCloseOverlay,
        onPlay,
        onPause,
        onPrev,
        onNext,
        onSeek,
        currentSong,
        currentView,
        playerState,
    };

    // Mark document root so Android-scoped safe-area, touch-target, and Lattice CSS rules activate deterministically.
    useEffect(() => {
        if (!isAndroidApp() || typeof document === 'undefined') return undefined;
        document.documentElement.setAttribute('data-android-app', 'true');
        return () => {
            document.documentElement.removeAttribute('data-android-app');
        };
    }, []);

    // Query native safe-area insets once and bind native MediaSession + background events.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;

        let disposed = false;
        const handles: AndroidPluginListenerHandle[] = [];

        void plugin.getSafeAreaInsets()
            .then(insets => {
                if (disposed) return;
                applySystemBarsState(insets);
            })
            .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read safe-area insets', error));

        if (typeof plugin.getAppInfo === 'function') {
            void plugin.getAppInfo()
                .then(info => {
                    if (disposed || !info?.versionName) return;
                    useAndroidVersionStore.getState().setNativeAppInfo(info);
                })
                .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read installed app info', error));
        }

        // Live system-bar changes arrive on two channels: the Capacitor plugin event and a plain browser
        // event the native shell dispatches itself. Both carry the same snapshot; the mirrored writes
        // are idempotent, so whichever lands first wins and the second is a no-op.
        const onSystemBarsChanged = (state: AndroidSystemBarsState) => {
            if (disposed) return;
            applySystemBarsState(state);
        };
        const onBrowserInsetsChanged = (event: Event) => {
            onSystemBarsChanged((event as CustomEvent<AndroidSystemBarsState>).detail);
        };
        window.addEventListener(ANDROID_INSETS_CHANGED_EVENT, onBrowserInsetsChanged);

        const handleMediaAction = (event: AndroidMediaActionEvent | null | undefined) => {
            if (disposed || !event || typeof event.action !== 'string') return;
            if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
                const seen = handledMediaSeqsRef.current;
                if (seen.has(event.seq)) return;
                seen.add(event.seq);
                if (seen.size > MAX_TRACKED_MEDIA_ACTION_SEQS) {
                    const oldest = seen.values().next().value;
                    if (typeof oldest === 'number') seen.delete(oldest);
                }
            }
            const live = callbacksRef.current;
            console.info('[AndroidBridge] Native mediaAction:', event.action);
            const runPlay = () => {
                void Promise.resolve(live.onPlay()).catch((error: unknown) => {
                    logPlaybackFailure({
                        stage: 'native-action',
                        song: live.currentSong,
                        error,
                    });
                });
            };
            switch (event.action) {
                case 'play':
                    runPlay();
                    break;
                case 'pause':
                    live.onPause();
                    break;
                case 'toggle':
                    if (live.playerState === PlayerState.PLAYING) {
                        live.onPause();
                    } else {
                        runPlay();
                    }
                    break;
                case 'next':
                    void Promise.resolve(live.onNext()).catch((error: unknown) => {
                        logPlaybackFailure({
                            stage: 'native-action',
                            song: live.currentSong,
                            error,
                        });
                    });
                    break;
                case 'previous':
                    void Promise.resolve(live.onPrev()).catch((error: unknown) => {
                        logPlaybackFailure({
                            stage: 'native-action',
                            song: live.currentSong,
                            error,
                        });
                    });
                    break;
                case 'seekTo':
                    if (typeof event.positionMs === 'number' && Number.isFinite(event.positionMs)) {
                        const targetSec = Math.max(0, event.positionMs / 1000);
                        live.onSeek(targetSec);
                        pushMediaStateRef.current?.(targetSec);
                    }
                    break;
                default:
                    break;
            }
        };

        const handleBackgroundChange = (isBackground: boolean, emitBrowserEvent: boolean) => {
            if (disposed) return;
            const prev = lastBackgroundRef.current;
            if (prev === isBackground) return;
            lastBackgroundRef.current = isBackground;
            if (emitBrowserEvent) {
                window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, {
                    detail: { background: isBackground },
                }));
            }
            if (prev === true && !isBackground) {
                pushMediaStateRef.current?.();
                syncSystemBarAppearanceRef.current?.();
            }
        };

        const onBrowserMediaAction = (event: Event) => {
            handleMediaAction((event as CustomEvent<AndroidMediaActionEvent>).detail);
        };
        const onBrowserBackgroundChanged = (event: Event) => {
            const detail = (event as CustomEvent<{ background?: boolean } | null>).detail;
            if (typeof detail?.background === 'boolean') {
                handleBackgroundChange(detail.background, false);
            }
        };
        window.addEventListener(ANDROID_MEDIA_ACTION_EVENT, onBrowserMediaAction);
        window.addEventListener(ANDROID_BACKGROUND_EVENT, onBrowserBackgroundChanged);

        const registerListeners = async () => {
            try {
                const mediaHandle = await plugin.addListener('mediaAction', handleMediaAction);
                if (disposed) {
                    void mediaHandle.remove();
                } else {
                    handles.push(mediaHandle);
                }

                const bgHandle = await plugin.addListener('appBackgroundChanged', event => {
                    handleBackgroundChange(event.background, true);
                });
                if (disposed) {
                    void bgHandle.remove();
                } else {
                    handles.push(bgHandle);
                }

                const insetsHandle = await plugin.addListener('safeAreaInsetsChanged', onSystemBarsChanged);
                if (disposed) {
                    void insetsHandle.remove();
                } else {
                    handles.push(insetsHandle);
                }
            } catch (error) {
                console.warn('[AndroidBridge] Failed to attach native listeners', error);
            }
        };

        void registerListeners();

        return () => {
            disposed = true;
            window.removeEventListener(ANDROID_INSETS_CHANGED_EVENT, onBrowserInsetsChanged);
            window.removeEventListener(ANDROID_MEDIA_ACTION_EVENT, onBrowserMediaAction);
            window.removeEventListener(ANDROID_BACKGROUND_EVENT, onBrowserBackgroundChanged);
            for (const handle of handles) {
                void handle.remove();
            }
        };
    }, []);

    // Persistent source auth listener mounted above Home so OAuth redirects and shared verification links
    // refresh account state even during cold start, when Home is hidden, or when Classic Grid is active.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;

        let disposed = false;
        let pluginHandle: AndroidPluginListenerHandle | null = null;

        const handleSourceAuthChanged = (event: AndroidSourceAuthChangedEvent | null | undefined) => {
            if (disposed || !event?.authenticated || !event.sourceId) return;
            if (typeof event.seq === 'number' && Number.isFinite(event.seq)) {
                const seen = handledSourceAuthSeqsRef.current;
                if (seen.has(event.seq)) return;
                seen.add(event.seq);
                if (seen.size > MAX_TRACKED_MEDIA_ACTION_SEQS) {
                    const oldest = seen.values().next().value;
                    if (typeof oldest === 'number') seen.delete(oldest);
                }
            }
            void omni.readAccount(event.sourceId, 'sign-in')
                .then(() => {
                    if (disposed) return;
                    window.dispatchEvent(new CustomEvent<AndroidSourceAuthChangedEvent>(
                        ANDROID_SOURCE_AUTH_REFRESHED_EVENT,
                        { detail: event },
                    ));
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to refresh account after native auth change', error);
                });
        };

        const onBrowserSourceAuthChanged = (event: Event) => {
            handleSourceAuthChanged((event as CustomEvent<AndroidSourceAuthChangedEvent | null>).detail);
        };
        window.addEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onBrowserSourceAuthChanged);

        const plugin = getAndroidNativePlugin();
        if (plugin) {
            void Promise.resolve(plugin.addListener('sourceAuthChanged', handleSourceAuthChanged))
                .then(handle => {
                    if (disposed) {
                        void handle.remove();
                    } else {
                        pluginHandle = handle;
                    }
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to attach sourceAuthChanged listener', error);
                });
        }

        return () => {
            disposed = true;
            window.removeEventListener(ANDROID_SOURCE_AUTH_CHANGED_EVENT, onBrowserSourceAuthChanged);
            if (pluginHandle) {
                void pluginHandle.remove();
            }
        };
    }, []);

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
        if (!isAndroidApp()) return;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return;
        let cancelled = false;
        void plugin.getImmersiveMode()
            .then(state => {
                if (cancelled) return;
                requestedImmersiveRef.current = state.immersive;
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
    }, []);

    useEffect(() => {
        if (!isAndroidApp() || !isNativeStateRead) return;
        const plugin = getAndroidNativePlugin();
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
    }, [isNativeStateRead, shouldImmerse]);

    // Sync Android system status/navigation bar icon brightness with current surface polarity.
    // Re-syncs when overlays close or immersive mode toggles so system bar rebuilds keep dark icons in daylight.
    useEffect(() => {
        if (!isAndroidApp()) {
            syncSystemBarAppearanceRef.current = null;
            return undefined;
        }
        const plugin = getAndroidNativePlugin();
        if (!plugin) {
            syncSystemBarAppearanceRef.current = null;
            return undefined;
        }
        const syncAppearance = () => {
            const darkIcons = shouldUseDarkAndroidBarIcons({ currentView, backgroundColor, isDaylight });
            void plugin.setSystemBarAppearance({ light: darkIcons }).catch(() => undefined);
        };
        syncSystemBarAppearanceRef.current = syncAppearance;
        syncAppearance();
        return () => {
            if (syncSystemBarAppearanceRef.current === syncAppearance) {
                syncSystemBarAppearanceRef.current = null;
            }
        };
    }, [currentView, backgroundColor, isDaylight, isOverlayOpen, shouldImmerse]);

    // Keep screen awake whenever the Player toggle is on OR "Prevent display sleep during playback" is enabled while playing.
    const shouldKeepScreenOn = (currentView === 'player' && keepScreenOn)
        || (preventDisplaySleepDuringPlayback && playerState === PlayerState.PLAYING);
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;
        void plugin.setKeepScreenOn({ enabled: shouldKeepScreenOn }).catch(() => undefined);
        return () => {
            void plugin.setKeepScreenOn({ enabled: false }).catch(() => undefined);
        };
    }, [shouldKeepScreenOn]);

    // Route Android hardware/gesture Back press cleanly: overlay -> lattice back -> player to home -> moveTaskToBack.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const onBack = (event: Event) => {
            if (event.defaultPrevented) {
                return;
            }
            if (runAndroidBackHandlers()) {
                event.preventDefault();
                return;
            }
            const live = callbacksRef.current;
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
    }, []);

    // Push track metadata and playback state to Android 14 MediaPlaybackService.
    // Mirror live playback state and artwork to native MediaPlaybackService.
    // Treat `isLoadingToPlay` as actively playing so track handoffs never drop foreground ongoing status or locks.
    const isLoadingToPlay = usePlaybackStore(state => state.isLoadingToPlay);
    const effectiveIsPlaying = playerState === PlayerState.PLAYING || isLoadingToPlay;

    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;

        if (!currentSong) {
            pushMediaStateRef.current = null;
            void plugin.clearMediaState().catch((error: unknown) => console.warn('[AndroidBridge] Failed to clear media state', error));
            return undefined;
        }

        const rawCover = cachedCoverUrl || getSongCoverUrl(currentSong) || '';
        // Share the 600px player/Monet/expanded-poster bucket so song switches avoid an extra 512px fetch/decode.
        const coverUrl = rawCover && rawCover.startsWith('https://')
            ? getSizedCoverUrl(rawCover, 600)
            : '';

        const pushState = (overridePositionSec?: number) => {
            const signalPos = currentTime.get();
            const audioPos = audioRef?.current?.currentTime;
            const posSec = typeof overridePositionSec === 'number' && Number.isFinite(overridePositionSec)
                ? overridePositionSec
                : (Number.isFinite(signalPos) && signalPos > 0)
                    ? signalPos
                    : (typeof audioPos === 'number' && Number.isFinite(audioPos) && audioPos > 0 ? audioPos : signalPos);
            const safePosMs = Number.isFinite(posSec) && posSec > 0 ? Math.round(posSec * 1000) : 0;
            const fallbackDurMs = typeof currentSong.durationMs === 'number' && Number.isFinite(currentSong.durationMs)
                ? currentSong.durationMs
                : 0;
            const safeDurMs = Number.isFinite(duration) && duration > 0
                ? Math.round(duration * 1000)
                : Math.max(0, Math.round(fallbackDurMs));
            void plugin.updateMediaState({
                title: currentSong.name || 'Folia',
                artist: getSongArtistLabel(currentSong) || unknownArtistLabel,
                album: getSongAlbumLabel(currentSong) || '',
                coverUrl,
                isPlaying: effectiveIsPlaying,
                durationMs: safeDurMs,
                positionMs: safePosMs,
            }).catch((error: unknown) => console.warn('[AndroidBridge] Failed to sync media state', error));
        };

        pushMediaStateRef.current = pushState;
        pushState();

        if (!effectiveIsPlaying) {
            return () => {
                if (pushMediaStateRef.current === pushState) {
                    pushMediaStateRef.current = null;
                }
            };
        }
        const timer = window.setInterval(() => pushState(), POSITION_SYNC_INTERVAL_MS);
        return () => {
            window.clearInterval(timer);
            if (pushMediaStateRef.current === pushState) {
                pushMediaStateRef.current = null;
            }
        };
    }, [audioRef, cachedCoverUrl, currentSong, currentTime, duration, effectiveIsPlaying, unknownArtistLabel]);
};
