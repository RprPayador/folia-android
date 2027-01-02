import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { PlayerState } from '../../types';
import {
    ANDROID_AUDIO_INTERRUPTION_EVENT,
    ANDROID_BACKGROUND_EVENT,
    ANDROID_INSETS_CHANGED_EVENT,
    ANDROID_MEDIA_ACTION_EVENT,
    ANDROID_NETWORK_CHANGED_EVENT,
    type AndroidAudioInterruptionEvent,
    type AndroidMediaActionEvent,
    type AndroidNetworkStateEvent,
    type AndroidPluginListenerHandle,
    type AndroidSystemBarsState,
} from '../../platform/runtime';
import {
    consumeTransientInterruptionResume,
    recordAndroidAudioInterruption,
} from '../../services/androidAudioInterruption';
import { getLastExplicitPauseIntentAt } from '../../services/playbackFade';
import { recordAndroidNetworkState } from '../../services/androidNetworkState';
import i18n from '../../i18n/config';
import { useAndroidVersionStore } from '../../components/android/androidVersionStore';
import { useAudioSettingsStore } from '../../stores/useAudioSettingsStore';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { logPlaybackFailure } from '../../utils/playbackFailure';
import { shownLoopMode } from '../../utils/loopMode';
import {
    applySystemBarsState,
    isDuplicateAndroidEventSeq,
    runAsyncPlayAttempt,
    type AndroidBridgeRuntime,
    type AndroidBridgeSharedRefs,
} from './bridgeContext';
import {
    normalizeAndroidRepeatMode,
    normalizeAndroidShuffleMode,
    resolveSongByMediaId,
    resolveSongMediaId,
} from './mediaResolution';
import { resolveSongByVoiceSearch } from './externalIntentRouting';

// Manages root Android DOM attribute, native system/media/interruption/network event listeners, and cold-start readiness handshake.

export interface UseAndroidNativeEventsParams {
    runtime: AndroidBridgeRuntime;
    refs: AndroidBridgeSharedRefs;
    isPlaybackHydrated: boolean;
    setIsQueueShuffled: Dispatch<SetStateAction<boolean>>;
    setDismissalRecoveryTick: Dispatch<SetStateAction<number>>;
}

export const useAndroidNativeEvents = ({
    runtime,
    refs,
    isPlaybackHydrated,
    setIsQueueShuffled,
    setDismissalRecoveryTick,
}: UseAndroidNativeEventsParams): void => {
    const [mediaListenerRegistered, setMediaListenerRegistered] = useState(false);

    // Mark document root so Android-scoped safe-area, touch-target, and Lattice CSS rules activate deterministically.
    useEffect(() => {
        if (!runtime.isAndroidApp() || typeof document === 'undefined') return undefined;
        document.documentElement.setAttribute('data-android-app', 'true');
        return () => {
            document.documentElement.removeAttribute('data-android-app');
        };
    }, [runtime]);

    // Query native safe-area insets once and bind native MediaSession + background events.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;
        const plugin = runtime.getAndroidNativePlugin();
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
                    if (disposed || !info.versionName) return;
                    useAndroidVersionStore.getState().setNativeAppInfo(info);
                })
                .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read installed app info', error));
        }

        if (typeof plugin.getAudioInterruptionState === 'function') {
            void plugin.getAudioInterruptionState()
                .then(state => {
                    if (disposed) return;
                    recordAndroidAudioInterruption(state, Date.now());
                })
                .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read audio interruption state', error));
        }

        if (typeof plugin.getNetworkState === 'function') {
            void plugin.getNetworkState()
                .then(state => {
                    if (disposed) return;
                    recordAndroidNetworkState(state);
                })
                .catch((error: unknown) => console.warn('[AndroidBridge] Failed to read network state', error));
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
            if (isDuplicateAndroidEventSeq(refs.handledMediaSeqsRef.current, event.seq)) return;
            const live = refs.callbacksRef.current;
            console.info('[AndroidBridge] Native mediaAction:', event.action);
            switch (event.action) {
                case 'play':
                    refs.runPlayRef.current({ reconcileNativeOnFailure: true });
                    break;
                case 'playFromMediaId': {
                    if (refs.dismissalControllerRef.current?.onExplicitResume()) {
                        setDismissalRecoveryTick(tick => tick + 1);
                    }
                    const targetMediaId = typeof event.mediaId === 'string' ? event.mediaId.trim() : '';
                    if (!targetMediaId || !live.onPlaySong) {
                        refs.runPlayRef.current({ reconcileNativeOnFailure: true });
                        break;
                    }
                    if (live.currentSong && resolveSongMediaId(live.currentSong) === targetMediaId) {
                        refs.runPlayRef.current({ reconcileNativeOnFailure: true });
                        break;
                    }
                    void resolveSongByMediaId(targetMediaId, {
                        currentSong: live.currentSong,
                        playQueue: usePlaybackStore.getState().playQueue,
                    })
                        .then(matchedSong => {
                            if (disposed) return;
                            const latest = refs.callbacksRef.current;
                            if (matchedSong && latest.onPlaySong) {
                                if (latest.currentSong && resolveSongMediaId(latest.currentSong) === resolveSongMediaId(matchedSong)) {
                                    refs.runPlayRef.current({ reconcileNativeOnFailure: true });
                                    return;
                                }
                                runAsyncPlayAttempt(
                                    () => latest.onPlaySong?.(matchedSong),
                                    matchedSong,
                                    () => !disposed,
                                    runtime,
                                    refs,
                                );
                                return;
                            }
                            refs.runPlayRef.current({ reconcileNativeOnFailure: true });
                        })
                        .catch((error: unknown) => {
                            if (disposed) return;
                            logPlaybackFailure({
                                stage: 'native-action',
                                song: refs.callbacksRef.current.currentSong,
                                error,
                            });
                            refs.runPlayRef.current({ reconcileNativeOnFailure: true });
                        });
                    break;
                }
                case 'playFromSearch': {
                    if (refs.dismissalControllerRef.current?.onExplicitResume()) {
                        setDismissalRecoveryTick(tick => tick + 1);
                    }
                    void resolveSongByVoiceSearch(
                        {
                            query: event.query,
                            mediaFocus: event.mediaFocus,
                            title: event.title,
                            artist: event.artist,
                            album: event.album,
                        },
                        {
                            currentSong: live.currentSong,
                            playQueue: usePlaybackStore.getState().playQueue,
                        },
                    )
                        .then(result => {
                            if (disposed) return;
                            if (result.kind === 'empty') {
                                refs.runPlayRef.current();
                                return;
                            }
                            if (result.kind === 'matched') {
                                const latest = refs.callbacksRef.current;
                                const songTitle = result.song.name || result.query;
                                if (latest.currentSong && resolveSongMediaId(latest.currentSong) === resolveSongMediaId(result.song)) {
                                    refs.runPlayRef.current();
                                } else if (latest.onPlaySong) {
                                    void Promise.resolve(latest.onPlaySong(result.song)).catch((error: unknown) => {
                                        logPlaybackFailure({
                                            stage: 'native-action',
                                            song: result.song,
                                            error,
                                        });
                                    });
                                } else {
                                    refs.runPlayRef.current();
                                }
                                setStatusMessage({
                                    type: 'info',
                                    text: i18n.t('android.system.voiceSearchPlaying', { title: songTitle }),
                                });
                                return;
                            }
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.voiceSearchNoResults', { query: result.query }),
                            });
                        })
                        .catch((error: unknown) => {
                            if (disposed) return;
                            logPlaybackFailure({
                                stage: 'native-action',
                                song: refs.callbacksRef.current.currentSong,
                                error,
                            });
                        });
                    break;
                }
                case 'pause':
                    live.onPause();
                    break;
                case 'toggle':
                    if (live.playerState === PlayerState.PLAYING || usePlaybackStore.getState().isLoadingToPlay) {
                        live.onPause();
                    } else {
                        refs.runPlayRef.current({ reconcileNativeOnFailure: true });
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
                        refs.pushMediaStateRef.current?.(targetSec, { progressOnly: true });
                    }
                    break;
                case 'setRepeatMode': {
                    const requested = normalizeAndroidRepeatMode(event.repeatMode);
                    const targetMode = shownLoopMode(requested, live.isFmMode);
                    const setLoop = live.onSetLoopMode ?? useAudioSettingsStore.getState().handleSetLoopMode;
                    setLoop(targetMode);
                    if (targetMode === live.effectiveRepeatMode) {
                        refs.pushMediaStateRef.current?.();
                    }
                    break;
                }
                case 'setShuffleMode': {
                    const requested = normalizeAndroidShuffleMode(event.shuffleMode);
                    if (requested === 'all' && live.canShuffleQueue && live.onShuffleQueue) {
                        refs.shuffledQueueMembersKeyRef.current = live.queueMembersKey;
                        if (live.isQueueShuffled) {
                            refs.pushMediaStateRef.current?.();
                        } else {
                            setIsQueueShuffled(true);
                        }
                        live.onShuffleQueue();
                    } else {
                        refs.shuffledQueueMembersKeyRef.current = null;
                        if (live.isQueueShuffled) {
                            setIsQueueShuffled(false);
                        } else {
                            refs.pushMediaStateRef.current?.();
                        }
                    }
                    break;
                }
                case 'close':
                    if (
                        typeof event.closeGeneration === 'number'
                        && Number.isFinite(event.closeGeneration)
                        && event.closeGeneration > 0
                    ) {
                        refs.lastCloseGenerationRef.current = Math.max(
                            refs.lastCloseGenerationRef.current,
                            Math.trunc(event.closeGeneration),
                        );
                    }
                    refs.dismissalControllerRef.current?.onClose(live.effectiveIsPlaying, () => {
                        if (disposed) return;
                        const result = refs.dismissalControllerRef.current?.onClosingTimeout(
                            refs.callbacksRef.current.effectiveIsPlaying,
                        );
                        if (result?.recoveredToActive) {
                            setDismissalRecoveryTick(tick => tick + 1);
                        }
                    });
                    refs.stopPositionSyncTimerRef.current?.();
                    refs.pushMediaStateRef.current = null;
                    refs.lastSyncedMediaStructureRef.current = null;
                    live.onPause();
                    break;
                default:
                    break;
            }
        };

        const handleBackgroundChange = (isBackground: boolean, emitBrowserEvent: boolean) => {
            if (disposed) return;
            const prev = refs.lastBackgroundRef.current;
            if (prev === isBackground) return;
            refs.lastBackgroundRef.current = isBackground;
            if (emitBrowserEvent) {
                window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, {
                    detail: { background: isBackground },
                }));
            }
            if (prev === true && !isBackground) {
                refs.pushMediaStateRef.current?.(undefined, { forceFullSync: true });
                refs.syncSystemBarAppearanceRef.current?.();
            }
        };

        const handleAudioInterruption = (event: AndroidAudioInterruptionEvent | null | undefined) => {
            if (disposed || !event) return;
            if (!recordAndroidAudioInterruption(event, Date.now(), {
                explicitPauseAtMs: getLastExplicitPauseIntentAt(),
            })) return;
            const live = refs.callbacksRef.current;
            if (event.phase === 'noisy' || event.kind === 'becoming_noisy') {
                live.onPause({ immediate: true });
                return;
            }
            if (event.phase === 'conflict' || event.kind === 'external_media_conflict') {
                return;
            }
            if (event.phase === 'ended' && !event.active && consumeTransientInterruptionResume()) {
                void Promise.resolve(live.onPlay()).catch((error: unknown) => {
                    logPlaybackFailure({
                        stage: 'native-action',
                        song: live.currentSong,
                        error,
                    });
                });
            }
        };

        const handleNetworkStateChanged = (event: AndroidNetworkStateEvent | null | undefined) => {
            if (disposed || !event) return;
            recordAndroidNetworkState(event);
        };

        const onBrowserMediaAction = (event: Event) => {
            handleMediaAction((event as CustomEvent<AndroidMediaActionEvent>).detail);
        };
        const onBrowserAudioInterruption = (event: Event) => {
            handleAudioInterruption((event as CustomEvent<AndroidAudioInterruptionEvent>).detail);
        };
        const onBrowserNetworkChanged = (event: Event) => {
            handleNetworkStateChanged((event as CustomEvent<AndroidNetworkStateEvent>).detail);
        };
        const onBrowserBackgroundChanged = (event: Event) => {
            const detail = (event as CustomEvent<{ background?: boolean } | null>).detail;
            if (typeof detail?.background === 'boolean') {
                handleBackgroundChange(detail.background, false);
            }
        };
        window.addEventListener(ANDROID_MEDIA_ACTION_EVENT, onBrowserMediaAction);
        window.addEventListener(ANDROID_AUDIO_INTERRUPTION_EVENT, onBrowserAudioInterruption);
        window.addEventListener(ANDROID_NETWORK_CHANGED_EVENT, onBrowserNetworkChanged);
        window.addEventListener(ANDROID_BACKGROUND_EVENT, onBrowserBackgroundChanged);

        refs.handleMediaActionRef.current = handleMediaAction;

        const registerListener = async (
            eventName: string,
            attach: () => Promise<AndroidPluginListenerHandle> | AndroidPluginListenerHandle,
            onAttached?: () => void,
        ): Promise<void> => {
            try {
                const handle = await attach();
                if (disposed) {
                    void handle.remove();
                } else {
                    handles.push(handle);
                    onAttached?.();
                }
            } catch (error: unknown) {
                console.warn(`[AndroidBridge] Failed to attach ${eventName} listener`, error);
            }
        };

        const registerListeners = () => {
            void registerListener(
                'mediaAction',
                () => plugin.addListener('mediaAction', handleMediaAction),
                () => setMediaListenerRegistered(true),
            );
            void registerListener(
                'audioInterruption',
                () => plugin.addListener('audioInterruption', handleAudioInterruption),
            );
            void registerListener(
                'networkStateChanged',
                () => plugin.addListener('networkStateChanged', handleNetworkStateChanged),
            );
            void registerListener(
                'appBackgroundChanged',
                () => plugin.addListener('appBackgroundChanged', event => {
                    handleBackgroundChange(event.background, true);
                }),
            );
            void registerListener(
                'safeAreaInsetsChanged',
                () => plugin.addListener('safeAreaInsetsChanged', onSystemBarsChanged),
            );
        };

        registerListeners();

        return () => {
            disposed = true;
            refs.handleMediaActionRef.current = null;
            refs.bridgeReadyNotifiedRef.current = false;
            setMediaListenerRegistered(false);
            refs.dismissalControllerRef.current?.dispose();
            window.removeEventListener(ANDROID_INSETS_CHANGED_EVENT, onBrowserInsetsChanged);
            window.removeEventListener(ANDROID_MEDIA_ACTION_EVENT, onBrowserMediaAction);
            window.removeEventListener(ANDROID_AUDIO_INTERRUPTION_EVENT, onBrowserAudioInterruption);
            window.removeEventListener(ANDROID_NETWORK_CHANGED_EVENT, onBrowserNetworkChanged);
            window.removeEventListener(ANDROID_BACKGROUND_EVENT, onBrowserBackgroundChanged);
            for (const handle of handles) {
                void handle.remove();
            }
        };
    }, [refs, runtime, setDismissalRecoveryTick, setIsQueueShuffled]);

    // Explicit cold-start readiness handshake: notify native FoliaAndroidPlugin only after both the
    // mediaAction listener is attached and initial playback state hydration has settled, then consume
    // any buffered cold-start command (play / playFromMediaId) exactly once.
    useEffect(() => {
        if (!runtime.isAndroidApp() || !mediaListenerRegistered || !isPlaybackHydrated) return undefined;
        if (refs.bridgeReadyNotifiedRef.current) return undefined;
        const plugin = runtime.getAndroidNativePlugin();
        if (!plugin || typeof plugin.notifyMediaBridgeReady !== 'function') {
            refs.bridgeReadyNotifiedRef.current = true;
            return undefined;
        }
        refs.bridgeReadyNotifiedRef.current = true;
        let cancelled = false;
        void plugin.notifyMediaBridgeReady()
            .then(result => {
                if (cancelled) return;
                if (result.pendingAction) {
                    refs.handleMediaActionRef.current?.(result.pendingAction);
                }
            })
            .catch((error: unknown) => {
                if (!cancelled) {
                    refs.bridgeReadyNotifiedRef.current = false;
                    console.warn('[AndroidBridge] Failed to notify native media bridge readiness', error);
                }
            });
        return () => {
            cancelled = true;
        };
    }, [isPlaybackHydrated, mediaListenerRegistered, refs, runtime]);
};
