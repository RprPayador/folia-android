import { useEffect } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
    ANDROID_EXTERNAL_INTENT_EVENT,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    ANDROID_PENDING_SHARED_CONTENT_GLOBAL,
    ANDROID_SHARED_CONTENT_EVENT,
    type AndroidExternalIntentEvent,
    type AndroidPluginListenerHandle,
    type AndroidSharedContentEvent,
} from '../../platform/runtime';
import i18n from '../../i18n/config';
import { registerExternalAudioSongs } from '../../services/externalAudioRegistry';
import { usePlaybackStore } from '../../stores/usePlaybackStore';
import { useSearchNavigationStore } from '../../stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../../stores/useSettingsModalStore';
import { setStatusMessage } from '../../stores/useStatusMessageStore';
import { logPlaybackFailure } from '../../utils/playbackFailure';
import {
    isDuplicateAndroidEventSeq,
    type AndroidBridgeRuntime,
    type AndroidBridgeSharedRefs,
} from './bridgeContext';
import { resolveSongMediaId } from './mediaResolution';
import {
    buildExternalAudioLocalSongs,
    EXTERNAL_AUDIO_FAILURE_REASONS,
    extractExternalPlayUrl,
    normalizePositiveInt,
    requiresPlaybackHydration,
    resolvePlayDeepLinkSong,
    resolveSongByVoiceSearch,
} from './externalIntentRouting';

// Bridges Android ACTION_SEND shared content, unified external intents, folia:// deep links, and hydration-gated replay.

export interface UseAndroidExternalIntentsParams {
    runtime: AndroidBridgeRuntime;
    refs: AndroidBridgeSharedRefs;
    isPlaybackHydrated: boolean;
    setDismissalRecoveryTick: Dispatch<SetStateAction<number>>;
}

export const useAndroidExternalIntents = ({
    runtime,
    refs,
    isPlaybackHydrated,
    setDismissalRecoveryTick,
}: UseAndroidExternalIntentsParams): void => {
    // Receive non-verification ACTION_SEND shared links/text from MainActivity and route them into search.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;

        const clearPendingSharedContent = () => {
            const host = window as unknown as Record<string, unknown>;
            if (ANDROID_PENDING_SHARED_CONTENT_GLOBAL in host) {
                host[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] = null;
            }
        };

        const handleSharedContent = (payload: AndroidSharedContentEvent | null | undefined) => {
            if (!payload) return;
            if (isDuplicateAndroidEventSeq(refs.handledSharedContentSeqsRef.current, payload.seq)) return;
            clearPendingSharedContent();

            const queryCandidate = (
                payload.queryHint?.trim()
                || payload.subject?.trim()
                || payload.url?.trim()
                || payload.text.trim()
            );
            if (!queryCandidate) return;

            const searchStore = useSearchNavigationStore.getState();
            searchStore.setSearchQuery(queryCandidate);
            if (refs.callbacksRef.current.currentView !== 'home') {
                refs.callbacksRef.current.onNavigateHome();
            }
            searchStore.openSearchOverlay();

            const hasUrl = Boolean(payload.url?.trim());
            setStatusMessage({
                type: 'info',
                text: i18n.t(hasUrl ? 'android.system.sharedLinkReceived' : 'android.system.sharedTextReceived'),
            });
        };

        const onBrowserSharedContent = (event: Event) => {
            handleSharedContent((event as CustomEvent<AndroidSharedContentEvent | null>).detail);
        };
        window.addEventListener(ANDROID_SHARED_CONTENT_EVENT, onBrowserSharedContent);

        const host = window as unknown as Record<string, unknown>;
        const pending = host[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] as AndroidSharedContentEvent | null | undefined;
        if (pending && typeof pending === 'object') {
            handleSharedContent(pending);
        }

        return () => {
            window.removeEventListener(ANDROID_SHARED_CONTENT_EVENT, onBrowserSharedContent);
        };
    }, [refs, runtime]);

    // Unified Android external intent bridge: handles share, folia:// Deep Links, external audio files,
    // and unsupported intents from both warm events and cold-start pending handoff.
    useEffect(() => {
        if (!runtime.isAndroidApp()) return undefined;

        let disposed = false;
        let pluginHandle: AndroidPluginListenerHandle | null = null;
        let playDeepLinkRequestSeq = 0;

        const clearPendingExternalIntent = () => {
            const host = window as unknown as Record<string, unknown>;
            if (ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL in host) {
                host[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = null;
            }
        };

        const openSearchWithQuery = (query: string) => {
            const searchStore = useSearchNavigationStore.getState();
            if (query) {
                searchStore.setSearchQuery(query);
            }
            if (refs.callbacksRef.current.currentView !== 'home') {
                refs.callbacksRef.current.onNavigateHome();
            }
            searchStore.openSearchOverlay();
        };

        const executeExternalIntent = (payload: AndroidExternalIntentEvent) => {
            if (disposed) return;

            if (payload.kind === 'share') {
                const queryCandidate = (
                    payload.queryHint?.trim()
                    || payload.subject?.trim()
                    || payload.url?.trim()
                    || payload.text?.trim()
                    || ''
                );
                if (!queryCandidate) {
                    setStatusMessage({
                        type: 'info',
                        text: i18n.t('android.system.externalIntentUnsupported'),
                    });
                    return;
                }
                openSearchWithQuery(queryCandidate);
                const hasUrl = Boolean(payload.url?.trim());
                setStatusMessage({
                    type: 'info',
                    text: i18n.t(hasUrl ? 'android.system.sharedLinkReceived' : 'android.system.sharedTextReceived'),
                });
                return;
            }

            if (payload.kind === 'deeplink') {
                const route = payload.route?.trim().toLowerCase() || '';
                if (route === 'search') {
                    const query = payload.query?.trim() || payload.queryHint?.trim() || '';
                    openSearchWithQuery(query);
                    setStatusMessage({
                        type: 'info',
                        text: query
                            ? i18n.t('android.system.deepLinkSearchOpened', { query })
                            : i18n.t('android.system.deepLinkViewOpened'),
                    });
                    return;
                }
                if (route === 'play') {
                    const requestSeq = ++playDeepLinkRequestSeq;
                    const hasSourceId = Boolean(payload.sourceId?.trim());
                    const hasTrackId = Boolean(payload.trackId?.trim());
                    const hasExternalUrl = Boolean(extractExternalPlayUrl(payload.url));
                    const hasQuery = Boolean(payload.query?.trim());

                    if (!hasSourceId && !hasTrackId && !hasExternalUrl && !hasQuery) {
                        const activeSong = refs.callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong;
                        if (activeSong) {
                            refs.callbacksRef.current.onNavigateToPlayer?.();
                            refs.runPlayRef.current();
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkPlayOpened'),
                            });
                        } else {
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkPlayNoTrack'),
                            });
                        }
                        return;
                    }

                    const playbackState = usePlaybackStore.getState();
                    void resolvePlayDeepLinkSong(payload, {
                        currentSong: refs.callbacksRef.current.currentSong ?? playbackState.currentSong,
                        playQueue: playbackState.playQueue,
                    })
                        .then(result => {
                            if (disposed || requestSeq !== playDeepLinkRequestSeq) return;
                            const latest = refs.callbacksRef.current;
                            const activeSong = latest.currentSong ?? usePlaybackStore.getState().currentSong;

                            if (result.kind === 'matched') {
                                latest.onNavigateToPlayer?.();
                                if (activeSong && resolveSongMediaId(activeSong) === resolveSongMediaId(result.song)) {
                                    refs.runPlayRef.current();
                                } else if (latest.onPlaySong) {
                                    if (refs.dismissalControllerRef.current?.onExplicitResume()) {
                                        setDismissalRecoveryTick(tick => tick + 1);
                                    }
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
                                const songTitle = result.song.name || result.query;
                                setStatusMessage({
                                    type: 'info',
                                    text: songTitle
                                        ? i18n.t('android.system.voiceSearchPlaying', { title: songTitle })
                                        : i18n.t('android.system.deepLinkPlayOpened'),
                                });
                                return;
                            }

                            if (result.kind === 'fallback_search') {
                                openSearchWithQuery(result.query);
                                setStatusMessage({
                                    type: 'info',
                                    text: i18n.t('android.system.deepLinkSearchOpened', { query: result.query }),
                                });
                                return;
                            }

                            if (result.kind === 'not_found') {
                                if (result.openSearch && result.query) {
                                    openSearchWithQuery(result.query);
                                }
                                setStatusMessage({
                                    type: 'info',
                                    text: i18n.t('android.system.voiceSearchNoResults', { query: result.query }),
                                });
                            }
                        })
                        .catch((error: unknown) => {
                            if (disposed || requestSeq !== playDeepLinkRequestSeq) return;
                            logPlaybackFailure({
                                stage: 'native-action',
                                song: refs.callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong,
                                error,
                            });
                        });
                    return;
                }
                if (route === 'open') {
                    const target = payload.target?.trim().toLowerCase() || '';
                    if (target === 'player') {
                        const activeSong = refs.callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong;
                        if (activeSong) {
                            refs.callbacksRef.current.onNavigateToPlayer?.();
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkViewOpened'),
                            });
                        } else {
                            if (refs.callbacksRef.current.currentView !== 'home') {
                                refs.callbacksRef.current.onNavigateHome();
                            }
                            setStatusMessage({
                                type: 'info',
                                text: i18n.t('android.system.deepLinkPlayNoTrack'),
                            });
                        }
                        return;
                    }
                    if (target === 'settings') {
                        useSettingsModalStore.getState().openSettings();
                        setStatusMessage({
                            type: 'info',
                            text: i18n.t('android.system.deepLinkViewOpened'),
                        });
                        return;
                    }
                    if (target === 'search') {
                        openSearchWithQuery('');
                        setStatusMessage({
                            type: 'info',
                            text: i18n.t('android.system.deepLinkViewOpened'),
                        });
                        return;
                    }
                    if (refs.callbacksRef.current.currentView !== 'home') {
                        refs.callbacksRef.current.onNavigateHome();
                    }
                    setStatusMessage({
                        type: 'info',
                        text: i18n.t('android.system.deepLinkViewOpened'),
                    });
                    return;
                }
                setStatusMessage({
                    type: 'info',
                    text: i18n.t('android.system.externalIntentUnsupported'),
                });
                return;
            }

            if (payload.kind === 'voice_search') {
                const playbackState = usePlaybackStore.getState();
                void resolveSongByVoiceSearch(
                    {
                        query: payload.query,
                        mediaFocus: payload.mediaFocus,
                        title: payload.title,
                        artist: payload.artist,
                        album: payload.album,
                    },
                    {
                        currentSong: refs.callbacksRef.current.currentSong ?? playbackState.currentSong,
                        playQueue: playbackState.playQueue,
                    },
                )
                    .then(result => {
                        if (disposed) return;
                        const latest = refs.callbacksRef.current;
                        const activeSong = latest.currentSong ?? usePlaybackStore.getState().currentSong;
                        if (result.kind === 'empty') {
                            if (activeSong) {
                                refs.runPlayRef.current();
                            }
                            return;
                        }
                        if (result.kind === 'matched') {
                            const songTitle = result.song.name || result.query;
                            if (activeSong && resolveSongMediaId(activeSong) === resolveSongMediaId(result.song)) {
                                refs.runPlayRef.current();
                            } else if (latest.onPlaySong) {
                                if (refs.dismissalControllerRef.current?.onExplicitResume()) {
                                    setDismissalRecoveryTick(tick => tick + 1);
                                }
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
                            song: refs.callbacksRef.current.currentSong ?? usePlaybackStore.getState().currentSong,
                            error,
                        });
                    });
                return;
            }

            if (payload.kind === 'audio') {
                const songs = buildExternalAudioLocalSongs(payload);
                const playExternalAudio = refs.callbacksRef.current.onPlayExternalAudio;
                if (songs.length === 0 || !playExternalAudio) {
                    setStatusMessage({
                        type: 'error',
                        text: i18n.t('android.system.externalAudioOpenFailed'),
                    });
                    return;
                }
                const firstSong = songs[0];
                const skippedCount = normalizePositiveInt(payload.skippedCount);
                registerExternalAudioSongs(songs);
                void Promise.resolve(playExternalAudio(firstSong, songs))
                    .then(() => {
                        if (disposed) return;
                        setStatusMessage({
                            type: 'info',
                            text: skippedCount > 0
                                ? i18n.t('android.system.externalAudioOpenedWithSkipped', {
                                    title: firstSong.title,
                                    count: skippedCount,
                                })
                                : i18n.t('android.system.externalAudioOpened', { title: firstSong.title }),
                        });
                    })
                    .catch((error: unknown) => {
                        console.warn('[AndroidBridge] Failed to play external audio intent', error);
                        if (disposed) return;
                        setStatusMessage({
                            type: 'error',
                            text: i18n.t('android.system.externalAudioOpenFailed'),
                        });
                    });
                return;
            }

            if (payload.reason && EXTERNAL_AUDIO_FAILURE_REASONS.has(payload.reason)) {
                setStatusMessage({
                    type: 'error',
                    text: i18n.t('android.system.externalAudioOpenFailed'),
                });
                return;
            }

            setStatusMessage({
                type: 'info',
                text: i18n.t('android.system.externalIntentUnsupported'),
            });
        };

        refs.executeExternalIntentRef.current = executeExternalIntent;

        const handleExternalIntent = (payload: AndroidExternalIntentEvent | null | undefined) => {
            if (disposed || !payload) return;
            if (isDuplicateAndroidEventSeq(refs.handledExternalIntentSeqsRef.current, payload.seq)) return;
            clearPendingExternalIntent();
            if (requiresPlaybackHydration(payload) && !refs.isPlaybackHydratedRef.current) {
                refs.pendingHydrationExternalIntentRef.current = payload;
                return;
            }
            executeExternalIntent(payload);
        };

        const onBrowserExternalIntent = (event: Event) => {
            handleExternalIntent((event as CustomEvent<AndroidExternalIntentEvent | null>).detail);
        };
        window.addEventListener(ANDROID_EXTERNAL_INTENT_EVENT, onBrowserExternalIntent);

        const host = window as unknown as Record<string, unknown>;
        const pending = host[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] as AndroidExternalIntentEvent | null | undefined;
        if (pending && typeof pending === 'object') {
            handleExternalIntent(pending);
        }

        const plugin = runtime.getAndroidNativePlugin();
        if (plugin) {
            void Promise.resolve(plugin.addListener('externalIntent', handleExternalIntent))
                .then(handle => {
                    if (disposed) {
                        void handle.remove();
                    } else {
                        pluginHandle = handle;
                    }
                })
                .catch((error: unknown) => {
                    console.warn('[AndroidBridge] Failed to attach externalIntent listener', error);
                });

            if (typeof plugin.consumePendingExternalIntent === 'function') {
                void plugin.consumePendingExternalIntent()
                    .then(result => {
                        if (disposed || !result.intent) return;
                        handleExternalIntent(result.intent);
                    })
                    .catch((error: unknown) => {
                        console.warn('[AndroidBridge] Failed to consume pending external intent', error);
                    });
            }
        }

        return () => {
            disposed = true;
            refs.executeExternalIntentRef.current = null;
            refs.pendingHydrationExternalIntentRef.current = null;
            window.removeEventListener(ANDROID_EXTERNAL_INTENT_EVENT, onBrowserExternalIntent);
            if (pluginHandle) {
                void pluginHandle.remove();
            }
        };
    }, [refs, runtime, setDismissalRecoveryTick]);

    // Replay any playback-dependent external intent (voice_search, folia://play, folia://open/player)
    // once initial IndexedDB playback session hydration has settled.
    useEffect(() => {
        if (!runtime.isAndroidApp() || !isPlaybackHydrated) return;
        const pending = refs.pendingHydrationExternalIntentRef.current;
        if (!pending) return;
        refs.pendingHydrationExternalIntentRef.current = null;
        refs.executeExternalIntentRef.current?.(pending);
    }, [isPlaybackHydrated, refs, runtime]);
};
