import { useEffect, useRef } from 'react';
import type { MotionValue } from 'framer-motion';
import { PlayerState, type SongResult } from '../types';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl } from '../services/onlineMusic/songMetadata';
import { getSizedCoverUrl } from '../utils/coverUrl';
import {
    ANDROID_BACK_EVENT,
    ANDROID_BACKGROUND_EVENT,
    getAndroidNativePlugin,
    isAndroidApp,
    type AndroidPluginListenerHandle,
} from '../utils/androidRuntime';

// Bridges Folia playback, safe areas, background lifecycle, and hardware back presses with native Android.

export interface UseAndroidNativeBridgeOptions {
    currentSong: SongResult | null;
    cachedCoverUrl: string | null;
    playerState: PlayerState;
    duration: number;
    currentTime: MotionValue<number>;
    unknownArtistLabel: string;
    currentView: 'home' | 'player' | 'lattice';
    isDaylight: boolean;
    onNavigateHome: () => void;
    onNavigateBackFromLattice?: () => void;
    onCloseOverlay: () => boolean;
    onPlay: () => Promise<void> | void;
    onPause: () => void;
    onPrev: () => void;
    onNext: () => Promise<void> | void;
    onSeek: (timeSec: number) => void;
}

const POSITION_SYNC_INTERVAL_MS = 2500;

export const useAndroidNativeBridge = ({
    currentSong,
    cachedCoverUrl,
    playerState,
    duration,
    currentTime,
    unknownArtistLabel,
    currentView,
    isDaylight,
    onNavigateHome,
    onNavigateBackFromLattice,
    onCloseOverlay,
    onPlay,
    onPause,
    onPrev,
    onNext,
    onSeek,
}: UseAndroidNativeBridgeOptions) => {
    const callbacksRef = useRef({
        onNavigateHome,
        onNavigateBackFromLattice,
        onCloseOverlay,
        onPlay,
        onPause,
        onPrev,
        onNext,
        onSeek,
        currentView,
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
        currentView,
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
                if (disposed || typeof document === 'undefined') return;
                const root = document.documentElement;
                root.style.setProperty('--android-safe-top', `${insets.top}px`);
                root.style.setProperty('--android-safe-right', `${insets.right}px`);
                root.style.setProperty('--android-safe-bottom', `${insets.bottom}px`);
                root.style.setProperty('--android-safe-left', `${insets.left}px`);
            })
            .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read safe-area insets', error));

        const registerListeners = async () => {
            try {
                const mediaHandle = await plugin.addListener('mediaAction', event => {
                    const live = callbacksRef.current;
                    switch (event.action) {
                        case 'play':
                            void live.onPlay();
                            break;
                        case 'pause':
                            live.onPause();
                            break;
                        case 'next':
                            void live.onNext();
                            break;
                        case 'previous':
                            live.onPrev();
                            break;
                        case 'seekTo':
                            if (typeof event.positionMs === 'number' && Number.isFinite(event.positionMs)) {
                                live.onSeek(Math.max(0, event.positionMs / 1000));
                            }
                            break;
                        default:
                            break;
                    }
                });
                if (disposed) {
                    void mediaHandle.remove();
                } else {
                    handles.push(mediaHandle);
                }

                const bgHandle = await plugin.addListener('appBackgroundChanged', event => {
                    window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, {
                        detail: { background: event.background },
                    }));
                });
                if (disposed) {
                    void bgHandle.remove();
                } else {
                    handles.push(bgHandle);
                }
            } catch (error) {
                console.warn('[AndroidBridge] Failed to attach native listeners', error);
            }
        };

        void registerListeners();

        return () => {
            disposed = true;
            for (const handle of handles) {
                void handle.remove();
            }
        };
    }, []);

    // Sync Android system status/navigation bar icon brightness with current surface polarity.
    // Home and Lattice follow user daylight theme; Player stage is always dark so system icons stay light.
    useEffect(() => {
        if (!isAndroidApp()) return;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return;
        const isLightPage = (currentView === 'home' || currentView === 'lattice') && isDaylight;
        void plugin.setSystemBarAppearance({ light: isLightPage }).catch(() => undefined);
    }, [currentView, isDaylight]);

    // Route Android hardware/gesture Back press cleanly: overlay -> lattice back -> player to home -> moveTaskToBack.
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const onBack = (event: Event) => {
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
    useEffect(() => {
        if (!isAndroidApp()) return undefined;
        const plugin = getAndroidNativePlugin();
        if (!plugin) return undefined;

        if (!currentSong) {
            void plugin.clearMediaState().catch((error: unknown) => console.warn('[AndroidBridge] Failed to clear media state', error));
            return undefined;
        }

        const rawCover = cachedCoverUrl || getSongCoverUrl(currentSong) || '';
        const coverUrl = rawCover && rawCover.startsWith('https://')
            ? getSizedCoverUrl(rawCover, 512)
            : '';

        const pushState = () => {
            const posSec = currentTime.get();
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
                isPlaying: playerState === PlayerState.PLAYING,
                durationMs: safeDurMs,
                positionMs: safePosMs,
            }).catch((error: unknown) => console.warn('[AndroidBridge] Failed to sync media state', error));
        };

        pushState();

        if (playerState !== PlayerState.PLAYING) {
            return undefined;
        }
        const timer = window.setInterval(pushState, POSITION_SYNC_INTERVAL_MS);
        return () => window.clearInterval(timer);
    }, [cachedCoverUrl, currentSong, currentTime, duration, playerState, unknownArtistLabel]);
};
