import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { clearExternalMediaConflictBlock } from '../../../../services/androidAudioInterruption';
import { isNetworkDefinitelyOffline, subscribeNetworkRecovery } from '../../../../services/androidNetworkState';
import { getLocalSong } from '../../../../services/db';
import { getExternalAudioSong } from '../../../../services/externalAudioRegistry';
import { hasBeforePlayHook, notifyPlaybackFailed, runBeforePlayHook } from '../../../../services/hostExtensionHooks';
import {
    announceExternalPlayback,
    beginExternalPlayback,
    isExternalRoute,
    yieldExternalPlayback,
} from '../../../../services/onlineMusic/externalPlayback';
import {
    offersRetry,
    onlineFailureOf,
    shouldPauseForNetworkRecovery,
    stopsPlayback,
    type OnlineFailure,
} from '../../../../services/onlineMusic/failure/onlineFailureCase';
import { itemTraits } from '../../../../services/onlineMusic/itemTraits';
import { omni } from '../../../../services/onlineMusic/omni';
import { getCachedSongCoverUrl, hasCachedSongAudio } from '../../../../services/onlineMusic/resourceCache';
import { askPlayedSong, isSongUnavailable } from '../../../../services/onlineMusic/songAvailability';
import { applyOnlineAudioSourceMetadata, loadOnlineSongLyrics } from '../../../../services/onlinePlayback';
import { retireBlobUrl } from '../../../../services/playbackBlobUrls';
import {
    captureTransportIntentMark,
    markProgrammaticPause,
    playbackFade,
    subscribeExplicitPauseIntent,
    wasExplicitlyPausedSince,
    wasExplicitlyResumedAfterPauseSince,
} from '../../../../services/playbackFade';
import { getPrefetchedData, prefetchNearbySongs } from '../../../../services/prefetchService';
import type { ThemeCacheSongKey } from '../../../../services/themeCache';
import { wholeQueueWritesSoFar } from '../../../../services/wholeQueueWrites';
import { currentTime } from '../../../../stores/motionSignals';
import { setIsPanelOpen, setPanelTab } from '../../../../stores/useAppViewStore';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import {
    getPersonalFmSelection,
    getStationRequestOptions,
    usePersonalFmModeStore,
} from '../../../../stores/usePersonalFmModeStore';
import {
    setAudioSrc,
    setCachedCoverUrl,
    setCurrentLineIndex,
    setCurrentSong,
    setDuration,
    setIsFmMode,
    setPlayQueue,
    setPlayerState,
    startLoadingToPlay,
    usePlaybackStore,
} from '../../../../stores/usePlaybackStore';
import {
    beginStatusLoading,
    cancelStatusLoading,
    completeStatusLoading,
    failStatusLoading,
    reviseStatusLoading,
    setStatusMessage as setStatusMsg,
    withStatusLoadingResult,
} from '../../../../stores/useStatusMessageStore';
import { PlayerState, type LocalSong, type LyricData, type SongResult, type StatusMessage } from '../../../../types';
import type {
    NextTrackOptions,
    PlaybackNavigationOptions,
    PlaybackSnapshot,
    UnavailableReplacementRequest,
} from '../../../../types/appPlayback';
import type { NavidromeSong } from '../../../../types/navidrome';
import type { MediaId } from '../../../../types/onlineMusic';
import {
    getOnlineProviderIdForSong,
    getPlaybackSongKey,
    isLocalPlaybackSong,
    isNavidromePlaybackSong,
    isSamePlaybackSong,
    replacePlaybackSongInQueue,
    replacePlaybackSongWhereQueued,
    resolveNavidromePlaybackCarrier,
    samePlaybackKeySequence,
} from '../../../../utils/appPlaybackGuards';
import { freshFmSongs } from '../../../../utils/fmQueue';
import { loadOnlineLyricsState } from '../../../../utils/onlineLyricsState';
import { logPlaybackFailure } from '../../../../utils/playbackFailure';
import {
    fmNeedsTopUpAt,
    hasTrackToSkipTo,
    nextPlayableQueueIndex,
    nextPlayableQueueSong,
    nextQueueIndex,
    prevPlayableQueueIndex,
    queueIndexOf,
    queueLoopMode,
} from '../../../../utils/playbackNeighbors';
import { announceQueueEnd } from '../../../scenes/engine/queueEnd';
import { supplyLyricsAfterEmptyLoad } from '../createLyricsSetter';
import {
    askedSongKeyRef,
    askForSong,
    keepSongsOfProvidersStanding,
    playsDroppedSoFar,
    providerDropsSoFar,
    providerPlaysDroppedSoFar,
    showSong,
    startOfAskedSong,
    startPlay,
    subscribeAskedSongChange,
    withdrawAsk,
} from '../currentSong';
import { personalFmEndingsSoFar } from '../personalFmEndings';
import { isQueueSongPlayable } from '../playableSong';
import { onlineFailureToast } from '../source/onlineFailureToast';
import { loadOnlineSongAudio } from '../source/songAudioSource';
import { createNetworkResumeController, type NetworkResumeController } from './networkResumeBuffer';
import { registerPersonalFmLanding, takePersonalFmLanding } from './personalFmLanding';
import { noteQueueStart } from './queueStarts';
import {
    buildDeferredPlayOptions,
    buildLocalDelegatedQueue,
    buildNavidromeDelegatedQueue,
    buildStartOptions,
    getPlayableOnlineQueue,
    isExplicitPlaybackStart,
    isPassingFailure,
    isSameSongsReordered,
    MAX_UNAVAILABLE_AUTO_SKIP_COUNT,
    nextSkipPromptNonce,
    pauseWhatIsSounding,
    readAutoSkipUnplayable,
    UNAVAILABLE_SKIP_CONFIRM_INTERVAL_MS,
    UNAVAILABLE_SKIP_CONFIRM_TIMEOUT_MS,
    withSignInAction,
    type PlaybackFailureSkipOptions,
} from './singleTrackPlaybackHelpers';
import { buildQueueWithReplacementSong } from './usePlaybackQueueOperations';
import type { AutoPlaySource } from '../usePlaybackRuntimeRefs';

// Single-track playback orchestration, track navigation, failure fallback, and Android network resume.

type SetState<T> = Dispatch<SetStateAction<T>>;

export type UseSingleTrackPlaybackParams = {
    isNowPlayingStageActive: boolean;
    shouldNavigateToPlayerOnTrackChange: boolean;
    localSongs: LocalSong[];
    userId?: MediaId;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
    navigateToPlaybackView: () => void;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    restoreCachedThemeForSong: (songOrId: ThemeCacheSongKey | SongResult, options?: {
        allowLastUsedFallback?: boolean;
        preserveCurrentOnMiss?: boolean;
    }) => Promise<unknown>;
    interruptStagePlaybackForMainTransition: () => unknown;
    onPlayLocalSong: (localSong: LocalSong, queue?: LocalSong[], options?: PlaybackNavigationOptions) => Promise<void>;
    onPlayNavidromeSong: (
        navidromeSong: NavidromeSong,
        queue?: NavidromeSong[],
        options?: PlaybackNavigationOptions,
    ) => Promise<void>;
    audioRef: RefObject<HTMLAudioElement | null>;
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    autoPlaySourceRef?: RefObject<AutoPlaySource>;
    clearSuppressedAutoplay?: () => void;
    mainPlaybackSnapshotRef: RefObject<PlaybackSnapshot | null>;
    playbackAutoSkipCountRef: RefObject<number>;
    pendingResumeTimeRef: RefObject<number | null>;
    currentOnlineAudioUrlFetchedAtRef: RefObject<number | null>;
    lastAudioRecoverySourceRef: RefObject<string | null>;
    getDisplaySong?: () => SongResult | null;
    endHeldTransition?: () => void;
};

type OnlineAudioLoadResult = Awaited<ReturnType<typeof loadOnlineSongAudio>>;
type OnlineAudioOkResult = Extract<OnlineAudioLoadResult, { kind: 'ok' }>;

export function useSingleTrackPlayback({
    isNowPlayingStageActive,
    shouldNavigateToPlayerOnTrackChange,
    localSongs,
    userId,
    setLyrics,
    setIsLyricsLoading,
    navigateToPlaybackView,
    persistLastPlaybackCache,
    restoreCachedThemeForSong,
    interruptStagePlaybackForMainTransition,
    onPlayLocalSong,
    onPlayNavidromeSong,
    audioRef,
    blobUrlRef,
    shouldAutoPlayRef,
    autoPlaySourceRef,
    clearSuppressedAutoplay,
    mainPlaybackSnapshotRef,
    playbackAutoSkipCountRef,
    pendingResumeTimeRef,
    currentOnlineAudioUrlFetchedAtRef,
    lastAudioRecoverySourceRef,
    getDisplaySong,
    endHeldTransition,
}: UseSingleTrackPlaybackParams) {
    /** Rising id per playSong call: a newer call supersedes an older one still awaiting `beforePlay`. */
    const playSongCallIdRef = useRef(0);
    /** FM state from before the oldest play that has not shown its song yet; a play that does not land puts it back. */
    // `queueWrites`: the whole-queue writes when it was kept. One that came since (a mod's replaceQueue ended FM)
    // makes it stale: no later play puts FM back to it.
    const fmModeBeforePendingPlayRef = useRef<{ isFm: boolean; queueWrites: number; fmEndings: number } | null>(null);
    const pendingUnavailableSkipTimerRef = useRef<number | null>(null);
    const pendingUnavailableSkipIntervalRef = useRef<number | null>(null);

    // The stage takes the same audio element and drops the plays in flight (`dropPlaysInFlight`): a dropped
    // play never puts back the FM state it wrote, and openStagePlayer has just kept that state in the main
    // snapshot. It goes back to what it was before that play.
    useEffect(() => usePlaybackStore.subscribe((state, previous) => {
        if (state.activePlaybackContext !== 'stage' || previous.activePlaybackContext === 'stage') return;
        const kept = fmModeBeforePendingPlayRef.current;
        const fmModeBeforeRequest = kept && kept.queueWrites === wholeQueueWritesSoFar() ? kept.isFm : null;
        fmModeBeforePendingPlayRef.current = null;
        const mainSnapshot = mainPlaybackSnapshotRef.current;
        if (fmModeBeforeRequest !== null && mainSnapshot && mainSnapshot.isFmMode !== fmModeBeforeRequest) {
            mainPlaybackSnapshotRef.current = { ...mainSnapshot, isFmMode: fmModeBeforeRequest };
        }
    }), [mainPlaybackSnapshotRef]);

    const { t } = useTranslation();
    const audioQuality = useAudioSettingsStore(state => state.audioQuality);
    const loopMode = useAudioSettingsStore(state => state.loopMode);
    const currentSong = usePlaybackStore(state => state.currentSong);
    const playQueue = usePlaybackStore(state => state.playQueue);
    const isFmMode = usePlaybackStore(state => state.isFmMode);

    const [pendingUnavailableReplacement, setPendingUnavailableReplacement] = useState<UnavailableReplacementRequest | null>(null);

    const clearPendingUnavailableSkip = useCallback(() => {
        if (pendingUnavailableSkipTimerRef.current !== null) {
            window.clearTimeout(pendingUnavailableSkipTimerRef.current);
            pendingUnavailableSkipTimerRef.current = null;
        }

        if (pendingUnavailableSkipIntervalRef.current !== null) {
            window.clearInterval(pendingUnavailableSkipIntervalRef.current);
            pendingUnavailableSkipIntervalRef.current = null;
        }
    }, []);

    const networkResumeControllerRef = useRef<NetworkResumeController | null>(null);
    const getNetworkResumeController = useCallback((): NetworkResumeController => {
        if (networkResumeControllerRef.current === null) {
            networkResumeControllerRef.current = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume: () => setStatusMsg(null),
            });
        }
        return networkResumeControllerRef.current;
    }, []);

    const getNextPlayableQueueSong = useCallback((queue: SongResult[], song: SongResult, isFm: boolean) => {
        const currentIndex = queueIndexOf(queue, song);
        return nextPlayableQueueSong(queue, currentIndex, queueLoopMode(loopMode, isFm), isQueueSongPlayable);
    }, [loopMode]);

    // `said`: what the toast says while it counts down (the failure's title, note and quote).
    const showTimedSkipPrompt = useCallback((
        said: StatusMessage,
        onSkip: () => void,
        onCancel?: () => void,
    ) => {
        clearPendingUnavailableSkip();

        let remainingSeconds = Math.ceil(UNAVAILABLE_SKIP_CONFIRM_TIMEOUT_MS / 1000);
        const nonce = nextSkipPromptNonce();
        const skip = () => {
            clearPendingUnavailableSkip();
            setStatusMsg(null);
            onSkip();
        };
        const cancel = () => {
            clearPendingUnavailableSkip();
            setStatusMsg(null);
            onCancel?.();
        };
        const resultMessage = withStatusLoadingResult(said);
        const buildMessage = (seconds: number): StatusMessage => ({
            ...resultMessage,
            nonce,
            countdown: { text: t('failure.skipCountdown', { seconds }), seconds, totalMs: UNAVAILABLE_SKIP_CONFIRM_TIMEOUT_MS },
            persistent: true,
            actionLabel: t('status.skipUnavailableAction'),
            cancelLabel: t('status.cancel'),
            onAction: skip,
            onCancel: cancel,
        });

        let lastBuilt = buildMessage(remainingSeconds);
        setStatusMsg(lastBuilt);
        pendingUnavailableSkipTimerRef.current = window.setTimeout(skip, UNAVAILABLE_SKIP_CONFIRM_TIMEOUT_MS);
        pendingUnavailableSkipIntervalRef.current = window.setInterval(() => {
            remainingSeconds -= 1;
            if (remainingSeconds <= 0) {
                if (pendingUnavailableSkipIntervalRef.current !== null) {
                    window.clearInterval(pendingUnavailableSkipIntervalRef.current);
                    pendingUnavailableSkipIntervalRef.current = null;
                }
                return;
            }

            // Only the toast this count put up is counted down; another one that came meanwhile stays.
            setStatusMsg(current => {
                if (current !== lastBuilt) {
                    return current;
                }
                lastBuilt = buildMessage(remainingSeconds);
                return lastBuilt;
            });
        }, UNAVAILABLE_SKIP_CONFIRM_INTERVAL_MS);
    }, [clearPendingUnavailableSkip, t]);

    /** Stage 1 helper: redirects an MV row to its resolved song while preserving queue order and FM landing state. */
    const redirectPlayedSong = useCallback(async (
        allowedSong: SongResult,
        playedSong: SongResult,
        queue: SongResult[],
        options: PlaybackNavigationOptions,
        onFmLanding: (() => void) | undefined,
        asFm: () => boolean,
    ): Promise<void> => {
        const shownQueue = queue.length > 0 ? queue : usePlaybackStore.getState().playQueue;
        const shownKey = getPlaybackSongKey(allowedSong);
        const playedQueue = shownQueue.length > 0
            ? shownQueue.map(queued => (getPlaybackSongKey(queued) === shownKey ? playedSong : queued))
            : [playedSong];
        if (onFmLanding) registerPersonalFmLanding(playedQueue, onFmLanding);
        await latestQueueActionsRef.current.playSong(playedSong, playedQueue, asFm(), options);
    }, []);

    /** Stage 2: delegates local and Navidrome songs to the library playback controller. */
    const delegateLibrarySongPlayback = useCallback(async (args: {
        song: SongResult;
        isLocal: boolean;
        queueContext: SongResult[];
        newQueue: SongResult[];
        startOptions: Pick<PlaybackNavigationOptions, 'startAtSec' | 'autoplay' | 'quietLoadedToast'>;
        manualQueueStep?: boolean;
        isAutomixAdvance?: boolean;
        unavailableSkipCount?: number;
        shouldNavigateToPlayer: boolean;
        queueRewritten: () => boolean;
        playSongCallId: number;
        droppedMeanwhile: () => boolean;
        isLatestPlaybackRequest: ReturnType<typeof startPlay>;
        loadingMessage: StatusMessage | null;
        restoreFmModeIfNotLanded: () => void;
        tellFailure: (shown: OnlineFailure | null, willAutoSkip: boolean) => void;
    }): Promise<void> => {
        const {
            song,
            isLocal,
            queueContext,
            newQueue,
            startOptions,
            manualQueueStep,
            isAutomixAdvance,
            unavailableSkipCount,
            shouldNavigateToPlayer,
            queueRewritten,
            playSongCallId,
            droppedMeanwhile,
            isLatestPlaybackRequest,
            loadingMessage,
            restoreFmModeIfNotLanded,
            tellFailure,
        } = args;

        if (isLocal && isLocalPlaybackSong(song)) {
            // The newest record of this song from the library, not only the one in `localSongs`: the warm-up
            // of the songs nearby and a match writing back land in the store first, and an older copy here
            // would extract the cover again before the sound, and match again after it. The state's record
            // where the library has none.
            const localData = (await getLocalSong(song.localRef.songId))
                ?? localSongs.find(ls => ls.id === song.localRef.songId)
                ?? getExternalAudioSong(song.localRef.songId)
                ?? null;
            if (!isLatestPlaybackRequest()) {
                cancelStatusLoading(loadingMessage);
                isLatestPlaybackRequest.abandon();
                return;
            }

            if (!localData) {
                restoreFmModeIfNotLanded();
                isLatestPlaybackRequest.abandon();
                setStatusMsg({ type: 'error', text: t('status.localFilePlaybackError') });
                tellFailure(null, false);
                return;
            }

            const localQueue = buildLocalDelegatedQueue(queueContext, localSongs);
            fmModeBeforePendingPlayRef.current = null;
            // Handed over: onPlayLocalSong takes a play of its own, and whether the song before it is
            // overtaken is that play's to say now.
            isLatestPlaybackRequest.abandon();
            await onPlayLocalSong(localData, localQueue, {
                ...startOptions,
                manualQueueStep,
                isAutomixAdvance,
                unavailableSkipCount,
                shouldNavigateToPlayer,
                unifiedQueue: newQueue,
                queueRewritten,
            });
            if (droppedMeanwhile() || playSongCallIdRef.current !== playSongCallId
                || !isSamePlaybackSong(usePlaybackStore.getState().currentSong, song)) {
                cancelStatusLoading(loadingMessage);
            } else {
                completeStatusLoading(loadingMessage, t('status.loadingComplete'));
            }
            return;
        }

        const navidromeSong = resolveNavidromePlaybackCarrier(song);
        if (!navidromeSong) {
            restoreFmModeIfNotLanded();
            isLatestPlaybackRequest.abandon();
            setStatusMsg({ type: 'error', text: t('status.playbackError') });
            tellFailure(null, false);
            return;
        }

        const navidromeQueue = buildNavidromeDelegatedQueue(queueContext);
        fmModeBeforePendingPlayRef.current = null;
        // Handed over, as to onPlayLocalSong above.
        isLatestPlaybackRequest.abandon();
        await onPlayNavidromeSong(navidromeSong, navidromeQueue, {
            ...startOptions,
            manualQueueStep,
            isAutomixAdvance,
            unavailableSkipCount,
            shouldNavigateToPlayer,
            unifiedQueue: newQueue,
            queueRewritten,
        });
        if (droppedMeanwhile() || playSongCallIdRef.current !== playSongCallId
            || !isSamePlaybackSong(usePlaybackStore.getState().currentSong, song)) {
            cancelStatusLoading(loadingMessage);
        } else {
            completeStatusLoading(loadingMessage, t('status.loadingComplete'));
        }
    }, [localSongs, onPlayLocalSong, onPlayNavidromeSong, t]);

    /** Stage 5: runs online lyrics loading, theme restoration, and nearby song prefetching after audio is attached. */
    const runPostShowMediaSideEffects = useCallback(async (args: {
        song: SongResult;
        songKey: string;
        askedStart: number;
        resolvedSong: SongResult;
        prefetched: ReturnType<typeof getPrefetchedData>;
        onlineLyricsState: Awaited<ReturnType<typeof loadOnlineLyricsState>>;
        isExternal: boolean;
        audioResult: OnlineAudioOkResult | null;
        isLatestPlaybackRequest: ReturnType<typeof startPlay>;
        loadingMessage: StatusMessage | null;
        queueRewritten: () => boolean;
        newQueue: SongResult[];
        ownQueue: () => SongResult[];
    }): Promise<void> => {
        const {
            song,
            songKey,
            askedStart,
            resolvedSong,
            prefetched,
            onlineLyricsState,
            isExternal,
            audioResult,
            isLatestPlaybackRequest,
            queueRewritten,
            newQueue,
            ownQueue,
        } = args;
        let { loadingMessage } = args;

        // Start prefetching adjacent songs as soon as initial lyrics report done instead of waiting
        // behind background auto-matching, with a fallback call after theme restore if `onDone` was
        // skipped by an error or stub.
        let didSchedulePrefetch = false;
        const schedulePrefetch = () => {
            if (didSchedulePrefetch || askedSongKeyRef.current !== songKey || startOfAskedSong() !== askedStart) return;
            didSchedulePrefetch = true;
            // Asked again after the waits above: after a whole-queue write during them, the songs fetched ahead
            // are those around this one in the new queue.
            if (queueRewritten()) {
                const live = usePlaybackStore.getState().playQueue;
                if (live.length > 0) {
                    void prefetchNearbySongs(resolvedSong, live, audioQuality, userId);
                }
            } else if (newQueue.length > 0) {
                // The queue was reordered in place during the waits (a finished shuffle round reshuffled the
                // moment this song became current, a drag): the same songs, so fetch ahead in the order they
                // are now in, or this would undo the prefetch that reorder started.
                const landed = ownQueue();
                const live = usePlaybackStore.getState().playQueue;
                void prefetchNearbySongs(resolvedSong, isSameSongsReordered(live, landed) ? live : landed, audioQuality, userId);
            }
        };

        const isCurrentLyricsRequest = () => askedSongKeyRef.current === songKey && startOfAskedSong() === askedStart;
        const lyricAbortController = new AbortController();
        const syncLyricAbort = () => {
            if (!isCurrentLyricsRequest()) {
                lyricAbortController.abort();
            }
        };
        const unsubscribeAskedSong = subscribeAskedSongChange(syncLyricAbort);
        syncLyricAbort();
        try {
            await loadOnlineSongLyrics(song, prefetched, userId, {
                initialOnlineLyricsState: onlineLyricsState,
                isCurrent: isCurrentLyricsRequest,
                signal: lyricAbortController.signal,
                onLyrics: resolvedLyrics => setLyrics(resolvedLyrics),
                onPureMusicChange: isPureMusic => {
                    setCurrentSong(prev => {
                        if (!prev || !isSamePlaybackSong(prev, song)) return prev;
                        if (Boolean(prev.isPureMusic) === isPureMusic) return prev;
                        return { ...prev, isPureMusic };
                    });
                },
                onStateChange: state => {
                    setCurrentSong(prev => {
                        if (!prev || !isSamePlaybackSong(prev, song)) return prev;
                        const nextState = state ?? undefined;
                        if (prev.onlineLyricsState === nextState) return prev;
                        return { ...prev, onlineLyricsState: nextState };
                    });
                },
                onAutoMatchError: () => failStatusLoading(loadingMessage, t('status.bestLyricsMatchFailed')),
                onAutoMatchStart: () => {
                    // A preview clip plays as it comes and is told of as it starts (previewNotice.ts),
                    // which is when this search starts too: its notice would take the preview's place.
                    if (!isExternal && !audioResult?.preview) loadingMessage = beginStatusLoading(t('status.matchingBestLyrics'), isLatestPlaybackRequest);
                },
                onDone: () => {
                    setIsLyricsLoading(false);
                    completeStatusLoading(loadingMessage, t('status.loadingComplete'));
                    schedulePrefetch();
                },
            });
            if (!isCurrentLyricsRequest()) {
                cancelStatusLoading(loadingMessage);
            } else if (itemTraits(song).lyrics !== 'none') {
                // The load has ended; a song still asked for that it left without lyrics may get some from a mod
                // (not an item of a kind with no lyrics, plan §4.4).
                supplyLyricsAfterEmptyLoad();
            }
        } catch (error) {
            if (!isCurrentLyricsRequest()) {
                cancelStatusLoading(loadingMessage);
                return;
            }
            console.warn('[App] Lyric fetch failed', error);
            failStatusLoading(loadingMessage, t('status.bestLyricsMatchFailed'));
            setLyrics(null);
            setIsLyricsLoading(false);
            if (itemTraits(song).lyrics !== 'none') supplyLyricsAfterEmptyLoad();
        } finally {
            unsubscribeAskedSong();
        }

        try {
            await restoreCachedThemeForSong(song);
            if (askedSongKeyRef.current !== songKey) return;
        } catch (error) {
            console.warn('[Playback] Theme load error', error);
        }

        schedulePrefetch();
    }, [audioQuality, restoreCachedThemeForSong, setIsLyricsLoading, setLyrics, t, userId]);

    // Loads one requested song and normalizes queue behavior across sources.
    const playSong = useCallback(async (
        requestedSong: SongResult,
        queue: SongResult[] = [],
        isFmCall: boolean = false,
        options: PlaybackNavigationOptions = {},
    ) => {
        // Extension layers (Folium `playback.beforePlay`) may cancel or redirect this play.
        // Without an installed hook this is skipped entirely, so the common path stays synchronous.
        // The hook is async, so a later playSong may finish its hook first; this call then drops
        // out instead of replacing the song the user picked last.
        // An automix advance skips the hook (see `isAutomixAdvance`).
        const onFmLanding = takePersonalFmLanding(queue);
        const playSongCallId = ++playSongCallIdRef.current;
        const transportIntentAtStart = captureTransportIntentMark();
        // A route that empties the player while this play waits drops it too (`dropPlaysInFlight`), and so
        // does a sign-out of the requested song's platform (`dropPlaysOfProvider`).
        const droppedAtStart = playsDroppedSoFar();
        const requestedProviderId = getOnlineProviderIdForSong(requestedSong);
        const providerDroppedAtStart = providerPlaysDroppedSoFar(requestedProviderId);
        const droppedMeanwhile = () => playsDroppedSoFar() !== droppedAtStart
            || providerPlaysDroppedSoFar(requestedProviderId) !== providerDroppedAtStart;
        // A sign-out of another platform while this play waits takes that platform's songs out of the queue
        // this play writes as well (keepSongsOfProvidersStanding).
        const providerDropsAtStart = providerDropsSoFar();
        // Personal FM ended from outside since this call (a switch to another platform): every FM state this
        // play writes, now or after a failure, is off from then on. See personalFmEndings.ts.
        const fmEndingsAtStart = personalFmEndingsSoFar();
        const fmEndedMeanwhile = () => personalFmEndingsSoFar() !== fmEndingsAtStart;
        const asFm = () => isFmCall && !fmEndedMeanwhile();
        // Read before the hook's wait, as the caller saw it.
        const storeAtCall = usePlaybackStore.getState();
        const storeQueueAtStart = storeAtCall.playQueue;
        // No queue given, or the store's own (next / previous, a mod's playQueueItem, the FM top-up): the
        // buttons of a failure play from the queue as it is when they are pressed. Only a queue not yet in
        // the store (a playlist's song) is kept as it was given. The queue panel hands a copy with the local
        // library's display (playerDisplayQueue, a new array each time), so it is kept too.
        const queueFollowsStore = queue.length === 0 || queue === storeQueueAtStart;
        // A play of a queue of its own, or one that turns Personal FM on or off, starts something new: the FM
        // batches still on their way (a mode switch, a home card) are dropped for it. See queueStarts.ts.
        if (isFmCall !== storeAtCall.isFmMode
            || !(queueFollowsStore || samePlaybackKeySequence(queue, storeQueueAtStart))) {
            noteQueueStart();
        }
        // Read before the hook's wait too: the whole-queue writes this play must not write over.
        const queueWritesAtStart = wholeQueueWritesSoFar();
        // The queue this play was given is the store's, or a copy of it (the queue panel's display copy, the Stage API's select).
        const yieldsToStore = () => queue.length === 0 || queue === storeQueueAtStart || samePlaybackKeySequence(queue, storeQueueAtStart);
        // A whole-queue write (a mod's replaceQueue, its undo) came while this play waited, and this play's queue was the store's.
        const queueRewritten = () => wholeQueueWritesSoFar() !== queueWritesAtStart && yieldsToStore();

        const allowedSong = !options.isAutomixAdvance && hasBeforePlayHook()
            ? await runBeforePlayHook(requestedSong)
            : requestedSong;
        if (!allowedSong || playSongCallIdRef.current !== playSongCallId || droppedMeanwhile()) {
            return;
        }
        // A music video a list showed as itself (its song was not known in time) plays as its song:
        // the song takes its place in the queue, with its own name, picture, length and lyrics, as
        // another version of a song taken down does. Asked only where the platform has such songs;
        // the blend's advance plays what it readied.
        const playedAs = options.isAutomixAdvance ? null : askPlayedSong(allowedSong);
        const playedSong = playedAs ? await playedAs : null;
        if (playSongCallIdRef.current !== playSongCallId || droppedMeanwhile()) {
            return;
        }
        if (playedSong) {
            await redirectPlayedSong(allowedSong, playedSong, queue, options, onFmLanding, asFm);
            return;
        }
        const song = allowedSong;
        // A pause still fading out belongs to the song being replaced. Run it now instead of
        // dropping it: the old song is still sounding and the new one can take seconds to load, so
        // dropping it would leave the old song at full volume under a PAUSED player. The fade node
        // is back at unity afterwards, so the new song does not start silent. The automix advance is
        // left alone: that is the blend's own handover, and a pause pressed during it is still meant.
        const isExplicitStart = isExplicitPlaybackStart(options);
        if (!options.isAutomixAdvance) {
            playbackFade.flush();
            clearSuppressedAutoplay?.();
        }
        if (isExplicitStart && (options.autoplay ?? true)) {
            clearExternalMediaConflictBlock();
        }
        interruptStagePlaybackForMainTransition();

        console.log('[App] playSong initiated:', song.name, song.id, 'isFm:', isFmCall);
        // A new play takes the place of the previous song's dialog of another version.
        setPendingUnavailableReplacement(null);
        clearPendingUnavailableSkip();
        getNetworkResumeController().clear();
        setStatusMsg(prev => prev?.persistent || prev?.activity === 'loading' || prev?.activity === 'success' ? null : prev);
        const shouldNavigateToPlayer = options.shouldNavigateToPlayer ?? true;
        const wasFmMode = usePlaybackStore.getState().isFmMode;
        // With an earlier play still not landed, the FM state it kept stands: the one it wrote never
        // went with a song that played.
        const keptFmMode = fmModeBeforePendingPlayRef.current;
        const fmModeToRestore = keptFmMode && keptFmMode.queueWrites === wholeQueueWritesSoFar()
            && keptFmMode.fmEndings === personalFmEndingsSoFar() ? keptFmMode.isFm : wasFmMode;
        fmModeBeforePendingPlayRef.current = { isFm: fmModeToRestore, queueWrites: wholeQueueWritesSoFar(), fmEndings: personalFmEndingsSoFar() };
        // A whole-queue write during the hook's wait has set Personal FM for the store's queue (a replacement
        // ends it): a play from that queue keeps it so, instead of the FM state it was called with.
        const playsAsFm = queueRewritten() ? wasFmMode : asFm();
        setIsFmMode(playsAsFm);
        // The whole-queue writes when this play wrote FM: one after it ended FM again (see restoreFmModeIfNotLanded).
        const queueWritesAtFmWrite = wholeQueueWritesSoFar();
        if (playsAsFm && !wasFmMode) {
            setPanelTab('queue');
            setIsPanelOpen(true);
        }

        // The play starts here: from now on a newer play, or a drop of the plays in flight, ends it.
        const isLatestPlaybackRequest = startPlay(getOnlineProviderIdForSong(song));
        // A play that does not land puts the FM state back as it was before it: left as it wrote it, it
        // would not go with the song that still plays and its queue, and the next track would be picked in
        // the wrong mode. A retry, a skip or another version calls playSong with `isFmCall` again; a newer
        // play has written its own state, which stays.
        const restoreFmModeIfNotLanded = () => {
            if (!isLatestPlaybackRequest()) return;
            fmModeBeforePendingPlayRef.current = null;
            // A whole-queue write while this play waited has ended Personal FM already: put back, the radio's
            // songs would be added after that queue. This holds whatever queue the play was given.
            // Counted from this play's own FM write: one during the hook's wait came before it, and
            // `fmModeToRestore` was read after it, so putting that back is right.
            if (wholeQueueWritesSoFar() !== queueWritesAtFmWrite) return;
            // Ended from outside meanwhile (a platform switch): FM stays off, as that switch left it.
            if (fmEndedMeanwhile()) return;
            if (usePlaybackStore.getState().isFmMode !== fmModeToRestore) setIsFmMode(fmModeToRestore);
        };
        const isLocal = isLocalPlaybackSong(song);
        const isNavidrome = isNavidromePlaybackSong(song);
        // A song its provider plays in a player of its own outside the app: no address
        // is fetched and no deck plays it; the external route is begun below.
        const isExternal = omni.canPlayExternally(song);
        // Capture readiness before beginning the new attempt resets its preparation context.
        const isPreparedExternal = isExternal && isExternalRoute() && omni.isExternalPlaybackPrepared(song);
        let loadingMessage: StatusMessage | null = null;
        if (options.manualQueueStep && !options.isAutomixAdvance) {
            loadingMessage = beginStatusLoading(t(isExternal && !isPreparedExternal ? 'status.preparingExternalPlayback' : 'status.loadingSong'), isLatestPlaybackRequest);
        }
        // Another song is starting: the external player must not keep sounding while this one loads.
        if (!isExternal && isExternalRoute()) yieldExternalPlayback('another song started');
        let preloadedOnlineAudioResult: OnlineAudioLoadResult | null = null;
        // A copy from the media cache is this play's own until its address is written: a play that
        // stops before that gives the blob URL back.
        const giveBackUnusedCopy = () => {
            if (preloadedOnlineAudioResult?.kind === 'ok' && preloadedOnlineAudioResult.blobUrl) {
                URL.revokeObjectURL(preloadedOnlineAudioResult.blobUrl);
            }
        };
        const queueContext = queue.length > 0 ? queue : playQueue.length === 0 ? [song] : playQueue;
        const newQueue = getPlayableOnlineQueue(queueContext);
        const skipCount = options.unavailableSkipCount ?? 0;
        playbackAutoSkipCountRef.current = skipCount;
        // For the plays this one defers (the replacement dialog, the timed skip): they start after a
        // prompt or a countdown, so they are not the blend's advance even when this call was.
        // Nor do they carry a judgement of the queue made for another play (`queueRewritten`), nor where
        // this song was to start, paused or quiet: those are about this song only (see `startOptions`).
        const deferredPlayOptions = buildDeferredPlayOptions(options);
        // Where a local or Navidrome song starts, whether it plays and whether it shows its own toasts:
        // the HiFi bridge asks for them when it moves the song it was playing to the other engine.
        const startOptions = buildStartOptions(options);
        const providerId = getOnlineProviderIdForSong(song) ?? undefined;

        // A button of a failure may be pressed long after: where the queue follows the store, the main
        // queue as it is then (the stage keeps it in mainPlaybackSnapshotRef while it plays).
        const readLiveQueue = (): SongResult[] | null => {
            const live = usePlaybackStore.getState();
            const liveQueue = live.activePlaybackContext === 'stage' ? mainPlaybackSnapshotRef.current?.playQueue ?? [] : live.playQueue;
            return liveQueue.length > 0 ? liveQueue : null;
        };
        const readClickTimeQueue = (): SongResult[] | null => (queueFollowsStore ? readLiveQueue() : null);
        const tellFailure = (shown: OnlineFailure | null, willAutoSkip: boolean) => {
            logPlaybackFailure({
                stage: 'resolve-url',
                song,
                providerId: shown?.providerId ?? providerId,
                code: shown?.facts.code ?? shown?.facts.errorCode ?? shown?.case ?? 'unknown',
                reason: shown?.case ?? 'unknown',
                willAutoSkip,
            });
            notifyPlaybackFailed({ song, reason: shown?.case ?? null, phase: 'play', willAutoSkip });
        };

        // How a failure of this play is shown. The refusals the listener can act on (sign in, a
        // membership, a purchase, a region) stop here; with 「无法播放时自动跳过」 on, those of only this
        // song count down like the rest, and a cancel of that count stops as they would have. The others
        // count down to the next playable song, or, where there is none or the skips are used up, say what
        // happened, with a retry where asking again may help. The buttons call the newest playSong (the
        // quality, the stage and the queue of the moment they are pressed).
        const presentOnlineFailure = (shown: OnlineFailure) => {
            restoreFmModeIfNotLanded();
            // Whatever is shown below, this play gave up: the song before it, still playing, is no longer
            // overtaken (`onceShown` in currentSong.ts). Its own answer stays, for the countdown's skip and its cancel.
            isLatestPlaybackRequest.abandon();
            setIsLyricsLoading(false);
            const said = onlineFailureToast(shown, t);
            const stopHere = () => {
                shouldAutoPlayRef.current = false;
                if (autoPlaySourceRef) autoPlaySourceRef.current = 'auto';
                pauseWhatIsSounding(audioRef.current);
                setPlayerState(PlayerState.IDLE);
                setStatusMsg(withSignInAction(shown, said, t));
            };
            if (stopsPlayback(shown, readAutoSkipUnplayable())) {
                stopHere();
                tellFailure(shown, false);
                return;
            }
            if (shouldPauseForNetworkRecovery(shown, isNetworkDefinitelyOffline())) {
                shouldAutoPlayRef.current = false;
                if (autoPlaySourceRef) autoPlaySourceRef.current = 'auto';
                pauseWhatIsSounding(audioRef.current);
                setPlayerState(PlayerState.PAUSED);
                const retryPlay = () => {
                    const rewritten = queueRewritten();
                    const retryQueue = queue.length > 0 && (queueFollowsStore || rewritten) ? readLiveQueue() ?? [] : queue;
                    const retryFm = rewritten ? usePlaybackStore.getState().isFmMode : asFm();
                    if (onFmLanding && !rewritten && retryFm && isLatestPlaybackRequest() && playSongCallIdRef.current === playSongCallId) registerPersonalFmLanding(retryQueue, onFmLanding);
                    void latestQueueActionsRef.current.playSong(song, retryQueue, retryFm, { ...deferredPlayOptions, unavailableSkipCount: 0 });
                };
                getNetworkResumeController().registerPending({
                    songKey: askedSongKeyRef.current,
                    failedStart: startOfAskedSong(),
                    transportIntent: captureTransportIntentMark(),
                    resume: retryPlay,
                });
                setStatusMsg({
                    ...said,
                    actionLabel: t('ui.retry'),
                    onAction: () => {
                        getNetworkResumeController().clear();
                        setStatusMsg(null);
                        retryPlay();
                    },
                });
                tellFailure(shown, false);
                return;
            }
            const nextSong = getNextPlayableQueueSong(queueContext, song, asFm());
            if (nextSong && skipCount < MAX_UNAVAILABLE_AUTO_SKIP_COUNT) {
                showTimedSkipPrompt(said, () => {
                    if (!isLatestPlaybackRequest()) return;
                    // The queue was replaced whole meanwhile: the skip steps through the queue and FM of now
                    // from this song (from the first entry when the new queue does not hold it), as a skip
                    // after a failure mid-song does.
                    if (queueRewritten()) {
                        void latestQueueActionsRef.current.handleNextTrack({
                            fromSong: song,
                            allowStopOnMissing: true,
                            unavailableSkipCount: skipCount + 1,
                            shouldNavigateToPlayer: deferredPlayOptions.shouldNavigateToPlayer,
                        });
                        return;
                    }
                    // A queue given here and not yet in the store is the one kept; else the queue of now,
                    // so that edits made meanwhile are not undone.
                    const targetQueue = readClickTimeQueue() ?? newQueue;
                    if (onFmLanding && asFm() && playSongCallIdRef.current === playSongCallId) registerPersonalFmLanding(targetQueue, onFmLanding);
                    void latestQueueActionsRef.current.playSong(getNextPlayableQueueSong(targetQueue, song, asFm()) ?? nextSong, targetQueue, asFm(), {
                        ...deferredPlayOptions,
                        unavailableSkipCount: skipCount + 1,
                    });
                }, stopsPlayback(shown) ? () => { if (isLatestPlaybackRequest()) stopHere(); } : undefined);
                tellFailure(shown, true);
                return;
            }
            if (stopsPlayback(shown)) {
                stopHere();
            } else {
                setStatusMsg(offersRetry(shown) ? {
                    ...said,
                    actionLabel: t('ui.retry'),
                    onAction: () => {
                        setStatusMsg(null);
                        // After a whole-queue write the retry plays within the queue and FM of now (the song
                        // goes back in front of a queue that no longer holds it, as any replay of it does).
                        const rewritten = queueRewritten();
                        // Where no queue was given, none is given again: the store's queue is not rewritten.
                        const retryQueue = queue.length > 0 && (queueFollowsStore || rewritten) ? readLiveQueue() ?? [] : queue;
                        const retryFm = rewritten ? usePlaybackStore.getState().isFmMode : asFm();
                        if (onFmLanding && !rewritten && retryFm && isLatestPlaybackRequest() && playSongCallIdRef.current === playSongCallId) registerPersonalFmLanding(retryQueue, onFmLanding);
                        void latestQueueActionsRef.current.playSong(song, retryQueue, retryFm, { ...deferredPlayOptions, unavailableSkipCount: 0 });
                    },
                } : said);
            }
            tellFailure(shown, false);
        };

        // A song taken down (the platform's record says so) looks for another version first: found, the
        // dialog offers it. A lookup that could not reach the platform is told as that; one that found
        // none counts down to the next song.
        const presentTakenDown = async (shown: OnlineFailure) => {
            setIsLyricsLoading(false);
            // A manual step's loader, still waiting or shown, goes on for the lookup.
            loadingMessage ??= beginStatusLoading(t('status.loadingSong'), isLatestPlaybackRequest);
            let replacement: Awaited<ReturnType<typeof omni.getSongReplacement>> = null;
            let lookupFailure: OnlineFailure | null = null;
            try {
                replacement = await omni.getSongReplacement(song);
            } catch (error) {
                console.error('[App] Failed to load replacement song before dialog:', error);
                lookupFailure = onlineFailureOf({ operation: 'audio', providerId }, { error });
            }
            if (!isLatestPlaybackRequest()) {
                cancelStatusLoading(loadingMessage);
                isLatestPlaybackRequest.abandon();
                return;
            }

            if (replacement?.song && !isSongUnavailable(replacement.song)) {
                restoreFmModeIfNotLanded();
                // The other version, if the listener takes it, is a play of its own: this one ends here,
                // and the dialog closed leaves the song before it playing.
                isLatestPlaybackRequest.abandon();
                cancelStatusLoading(loadingMessage);
                setStatusMsg(null);
                setPendingUnavailableReplacement({
                    originalSong: song,
                    replacementSong: replacement.song,
                    replacementSongId: replacement.song.id,
                    typeDesc: replacement.label,
                    queue: queueContext,
                    isFmCall,
                    options: deferredPlayOptions,
                    liveQueue: () => {
                        if (!queueRewritten()) return null;
                        const live = usePlaybackStore.getState();
                        return { queue: live.playQueue, isFmCall: live.isFmMode };
                    },
                    fmEnded: fmEndedMeanwhile,
                });
                // A dialog shows instead of a failure, but this song itself cannot play: told once, with no countdown.
                tellFailure(shown, false);
                return;
            }
            presentOnlineFailure(lookupFailure && isPassingFailure(lookupFailure) ? lookupFailure : shown);
        };

        if (!isLocal && !isNavidrome && isSongUnavailable(song)) {
            await presentTakenDown(onlineFailureOf({ operation: 'audio', providerId }, { detail: { case: 'taken-down' } }));
            return;
        }

        if (isExternal && !omni.canPlaySong(song)) {
            // Reject a known unstreamable row before replacing/pausing the external song that still sounds.
            presentOnlineFailure(onlineFailureOf({ operation: 'audio', providerId }, { detail: { case: 'no-audio' } }));
            return;
        }

        if (isLocal || isNavidrome) {
            await delegateLibrarySongPlayback({
                song,
                isLocal,
                queueContext,
                newQueue,
                startOptions,
                manualQueueStep: options.manualQueueStep,
                isAutomixAdvance: options.isAutomixAdvance,
                unavailableSkipCount: options.unavailableSkipCount,
                shouldNavigateToPlayer,
                queueRewritten,
                playSongCallId,
                droppedMeanwhile,
                isLatestPlaybackRequest,
                loadingMessage,
                restoreFmModeIfNotLanded,
                tellFailure,
            });
            return;
        }

        // External playback still reuses prefetched lyrics and artwork; only its audio URL is excluded.
        const prefetched = getPrefetchedData(song, audioQuality);

        const hasImmediatePrefetchedAudio = Boolean(
            !isExternal &&
            !isNetworkDefinitelyOffline() &&
            prefetched?.audioUrl &&
            prefetched.audioUrl !== 'CACHED_IN_DB',
        );
        const hasCachedAudioBlob = isExternal || hasImmediatePrefetchedAudio
            ? null
            : await hasCachedSongAudio(song);

        if (!isLatestPlaybackRequest()) {
            cancelStatusLoading(loadingMessage);
            isLatestPlaybackRequest.abandon();
            return;
        }

        if (!loadingMessage && isExternal && !isPreparedExternal) {
            loadingMessage = beginStatusLoading(t('status.preparingExternalPlayback'), isLatestPlaybackRequest);
        } else if (!loadingMessage && !isExternal && !hasImmediatePrefetchedAudio && !hasCachedAudioBlob) {
            loadingMessage = beginStatusLoading(t('status.loadingSong'), isLatestPlaybackRequest);
        }

        // Stage 3: external player handover or online audio fetch with retry.
        try {
            if (isExternal) {
                // Another engine must stop before the companion starts, or both sound at once. The
                // companion itself is not paused first: its next play replaces the track in one
                // call, and pausing it here would race that play in the companion's queue. A song of
                // another provider plays in another player: `beginExternalPlayback` stops the old one.
                if (!isExternalRoute()) pauseWhatIsSounding(audioRef.current);
                await beginExternalPlayback(song, options.startAtSec ?? 0);
            } else {
                // Where the platform could not be reached the load asks again by itself while this play is
                // wanted, and says so. When `hasCachedSongAudio` already confirmed no cached blob exists,
                // skip repeating the media-cache IndexedDB lookups inside `loadOnlineSongAudio`.
                preloadedOnlineAudioResult = await loadOnlineSongAudio(song, audioQuality, prefetched, {
                    ...(hasCachedAudioBlob === false ? { bypassMediaCache: true } : null),
                    retry: {
                        isCurrent: isLatestPlaybackRequest,
                        onRetrying: shown => {
                            if (isLatestPlaybackRequest()) {
                                // A play that began without a loader (its audio looked ready) still tells of the retry.
                                loadingMessage ??= beginStatusLoading(t('status.loadingSong'), isLatestPlaybackRequest);
                                reviseStatusLoading(loadingMessage, { text: t('status.songRetrying'), ...(shown.providerId ? { providerId: shown.providerId } : {}) });
                            }
                        },
                    },
                });
            }
            if (!isLatestPlaybackRequest()) {
                cancelStatusLoading(loadingMessage);
                giveBackUnusedCopy();
                isLatestPlaybackRequest.abandon();
                return;
            }

            if (preloadedOnlineAudioResult?.kind === 'unavailable') {
                const shown = preloadedOnlineAudioResult.failure;
                if (shown.case === 'taken-down') await presentTakenDown(shown);
                else presentOnlineFailure(shown);
                return;
            }
        } catch (error) {
            if (!isLatestPlaybackRequest()) {
                cancelStatusLoading(loadingMessage);
                isLatestPlaybackRequest.abandon();
                return;
            }
            console.error('[App] Failed to fetch song URL:', error);
            presentOnlineFailure(onlineFailureOf({ operation: 'audio', providerId }, { error }));
            return;
        }

        const audioOkResult: OnlineAudioOkResult | null = preloadedOnlineAudioResult;

        // Stage 4: commit song selection, queue landing, cover, and audio source.
        const songKey = getPlaybackSongKey(song);
        const resolvedSong = audioOkResult
            ? applyOnlineAudioSourceMetadata(song, audioOkResult.replayGain)
            : song;
        const resolvedQueue = replacePlaybackSongInQueue(newQueue, resolvedSong);
        // The queue as it lands: without the songs of a platform signed out of while this play waited.
        const ownQueue = () => keepSongsOfProvidersStanding(resolvedQueue, providerDropsAtStart);
        askForSong(song);
        // Which start of the song this is: a newer play of this same song asks again under the same key.
        const askedStart = startOfAskedSong();

        const onlineLyricsState = await loadOnlineLyricsState(song);
        // Overtaken during that wait: nothing of this song is shown, and the queue stays as it is.
        if (!isLatestPlaybackRequest()) {
            cancelStatusLoading(loadingMessage);
            // The play that overtook this one may end without asking for a song of its own.
            withdrawAsk(song);
            giveBackUnusedCopy();
            isLatestPlaybackRequest.abandon();
            return;
        }
        // The song before may have failed while this one loaded (its countdown, its toast that stays):
        // that is no longer about what plays, as at the start of this play.
        clearPendingUnavailableSkip();
        completeStatusLoading(loadingMessage, t('status.loadingComplete'));
        setStatusMsg(prev => prev?.persistent ? null : prev);
        fmModeBeforePendingPlayRef.current = null;

        // Written only now: a play that gave up above leaves the intent to play, the time to resume
        // at and the address's fetch time to the song the key went back to.
        const pausedBeforeShow = wasExplicitlyPausedSince(transportIntentAtStart);
        const wantsAutoPlayBeforeShow = (options.autoplay ?? true) && !pausedBeforeShow;
        shouldAutoPlayRef.current = wantsAutoPlayBeforeShow;
        if (autoPlaySourceRef) {
            autoPlaySourceRef.current = wantsAutoPlayBeforeShow && isExplicitStart ? 'explicit' : 'auto';
        }
        pendingResumeTimeRef.current = null;
        lastAudioRecoverySourceRef.current = null;
        currentOnlineAudioUrlFetchedAtRef.current = null;
        setLyrics(null);
        setCurrentLineIndex(-1);
        currentTime.set(0);
        setDuration(0);
        showSong({ ...resolvedSong, onlineLyricsState: onlineLyricsState ?? undefined });
        setCachedCoverUrl(null);
        const activeAudio = audioRef.current;
        if (activeAudio && !activeAudio.paused && !activeAudio.ended) {
            markProgrammaticPause(activeAudio);
        }
        setAudioSrc(null);
        setIsLyricsLoading(true);

        // Handed over rather than revoked here: during a blend the song this replaces is still
        // sounding on the other deck, and taking its URL away leaves that deck unable to seek. See
        // `retireBlobUrl` - the failure is silent and permanent, with no error event to notice it by.
        retireBlobUrl(blobUrlRef.current);
        blobUrlRef.current = null;

        // A whole-queue write came while this play waited: the new queue stays, with this song swapped in
        // where it holds it and left as it is where it does not.
        let landedQueue = ownQueue();
        if (queueRewritten()) {
            const live = usePlaybackStore.getState().playQueue;
            const swapped = replacePlaybackSongWhereQueued(live, resolvedSong);
            if ((queue.length > 0 || playQueue.length === 0) && swapped) {
                setPlayQueue(swapped);
            }
            landedQueue = swapped ?? live;
        } else if (queue.length > 0 || playQueue.length === 0) {
            setPlayQueue(landedQueue);
        }

        if (isLatestPlaybackRequest() && playSongCallIdRef.current === playSongCallId) {
            if (usePlaybackStore.getState().isFmMode && !queueRewritten()) onFmLanding?.();
            else if (fmModeToRestore && !usePlaybackStore.getState().isFmMode) usePersonalFmModeStore.getState().resetStationSelections();
        }

        void persistLastPlaybackCache({ ...resolvedSong, onlineLyricsState: onlineLyricsState ?? undefined }, landedQueue);

        if (shouldNavigateToPlayer) {
            navigateToPlaybackView();
        }
        if (wantsAutoPlayBeforeShow) {
            startLoadingToPlay();
        } else {
            setPlayerState(PlayerState.PAUSED);
        }
        // The song is on screen: the external player may now drive the transport and the shim.
        if (isExternal) announceExternalPlayback();

        const cachedCoverUrl = await getCachedSongCoverUrl(song);
        if (askedSongKeyRef.current !== songKey || startOfAskedSong() !== askedStart) {
            giveBackUnusedCopy();
            return;
        }
        if (cachedCoverUrl) {
            setCachedCoverUrl(cachedCoverUrl);
        } else if (prefetched?.coverUrl) {
            setCachedCoverUrl(prefetched.coverUrl);
        }

        if (isExternal) {
            // The companion plays this song; no address belongs to the decks.
            currentOnlineAudioUrlFetchedAtRef.current = null;
        } else if (!audioOkResult) {
            logPlaybackFailure({
                stage: 'resolve-url',
                song,
                providerId,
                code: 'NO_AUDIO_RESULT',
                reason: 'no-audio-source',
            });
            setStatusMsg({ type: 'error', text: t('status.noAudioSourceAvailable') });
            setPlayerState(PlayerState.IDLE);
            setIsLyricsLoading(false);
            return;
        } else {
            if (audioOkResult.blobUrl) {
                blobUrlRef.current = audioOkResult.blobUrl;
            }
            // Here only an http address keeps its fetch time (the restore and the recovery keep it for
            // every address that is not a blob).
            currentOnlineAudioUrlFetchedAtRef.current = audioOkResult.audioSrc.startsWith('http') ? audioOkResult.fetchedAt : null;
            if (wasExplicitlyResumedAfterPauseSince(transportIntentAtStart)) {
                shouldAutoPlayRef.current = true;
                if (autoPlaySourceRef) {
                    autoPlaySourceRef.current = 'explicit';
                }
                startLoadingToPlay();
            } else if (wasExplicitlyPausedSince(transportIntentAtStart)) {
                shouldAutoPlayRef.current = false;
                if (autoPlaySourceRef) {
                    autoPlaySourceRef.current = 'auto';
                }
                setPlayerState(PlayerState.PAUSED);
            }
            setAudioSrc(audioOkResult.audioSrc);
        }

        await runPostShowMediaSideEffects({
            song,
            songKey,
            askedStart,
            resolvedSong,
            prefetched,
            onlineLyricsState,
            isExternal,
            audioResult: audioOkResult,
            isLatestPlaybackRequest,
            loadingMessage,
            queueRewritten,
            newQueue,
            ownQueue,
        });
    }, [
        audioQuality,
        audioRef,
        autoPlaySourceRef,
        blobUrlRef,
        clearPendingUnavailableSkip,
        clearSuppressedAutoplay,
        currentOnlineAudioUrlFetchedAtRef,
        delegateLibrarySongPlayback,
        getNetworkResumeController,
        getNextPlayableQueueSong,
        interruptStagePlaybackForMainTransition,
        lastAudioRecoverySourceRef,
        mainPlaybackSnapshotRef,
        navigateToPlaybackView,
        pendingResumeTimeRef,
        persistLastPlaybackCache,
        playQueue,
        playbackAutoSkipCountRef,
        redirectPlayedSong,
        runPostShowMediaSideEffects,
        setIsLyricsLoading,
        setLyrics,
        shouldAutoPlayRef,
        showTimedSkipPrompt,
        t,
    ]);

    const handleUnavailableReplacementConfirm = useCallback(async () => {
        if (!pendingUnavailableReplacement) {
            return;
        }

        const { originalSong, replacementSong, replacementSongId, queue, options, liveQueue, fmEnded } = pendingUnavailableReplacement;
        const isFmCall = pendingUnavailableReplacement.isFmCall && !fmEnded?.();
        setPendingUnavailableReplacement(null);

        // playSong takes its call id before its first wait; a throw after a newer play took the id is
        // that of a version the listener has left.
        let replacementCallId: number | null = null;
        try {
            if (String(replacementSong.id) !== String(replacementSongId) || isSongUnavailable(replacementSong)) {
                setStatusMsg({ type: 'error', text: t('status.songUnavailable') });
                return;
            }

            // The queue was replaced whole since the dialog opened: the other version takes the original's
            // place in the queue of now, and where that queue does not hold the original it plays without
            // touching the queue.
            const live = liveQueue?.() ?? null;
            const replacementPlay = live
                ? playSong(
                    replacementSong,
                    queueIndexOf(live.queue, originalSong) >= 0 ? buildQueueWithReplacementSong(live.queue, originalSong, replacementSong) : [],
                    live.isFmCall,
                    options,
                )
                : playSong(replacementSong, buildQueueWithReplacementSong(queue, originalSong, replacementSong), isFmCall, options);
            replacementCallId = playSongCallIdRef.current;
            await replacementPlay;
        } catch (error) {
            // Overtaken: dropped like any late result, not said over the new song, nor told.
            if (replacementCallId !== null && playSongCallIdRef.current !== replacementCallId) return;
            console.error('[App] Failed to load replacement song:', error);
            setStatusMsg({ type: 'error', text: t('status.playbackError') });
            // playSong shows and tells the failures it knows of itself; this is a throw it did not catch
            // (the desktop cache, a cache entry moved). The listener sees the other version fail: told once.
            notifyPlaybackFailed({ song: replacementSong, reason: null, phase: 'play', willAutoSkip: false });
        }
    }, [pendingUnavailableReplacement, playSong, t]);

    const handleNextTrack = useCallback(async (options?: NextTrackOptions) => {
        if (isNowPlayingStageActive) return;
        // The FM top-up below waits for the radio: a whole-queue write during that wait has ended FM.
        const queueWritesAtStart = wholeQueueWritesSoFar();

        const stopAtQueueEnd = () => {
            pauseWhatIsSounding(audioRef.current);
            setPlayerState(PlayerState.IDLE);
            // A scene on the player page gets its queueEnd (the hall's lights come up), only when the
            // last track played to its end: a failed one stopping the queue is no end of the show.
            if (options?.playedToEnd) announceQueueEnd();
        };

        // An emptied queue still has to stop playback at the end of the current track; returning
        // early here left the audio element `ended` while playerState stayed PLAYING.
        // A step from a song that never became current (the skip after a first play failed, once the
        // queue was replaced whole) names it in `fromSong`, and needs no current song to step from.
        if ((!currentSong && !options?.fromSong) || playQueue.length === 0) {
            if (options?.allowStopOnMissing) {
                stopAtQueueEnd();
            }
            return;
        }

        const shouldNavigateToPlayer = options?.shouldNavigateToPlayer ?? shouldNavigateToPlayerOnTrackChange;
        // UI callbacks may receive a click event at runtime; automatic steps identify their intent.
        const manualQueueStep = options?.manualQueueStep ?? !(options?.allowStopOnMissing
            || options?.fromSong || options?.isAutomixAdvance || options?.unavailableSkipCount !== undefined);
        // Which track to step from. During a blend the queue has already advanced, so `currentSong`
        // is the one ARRIVING while the listener is still hearing - and pressing next about - the
        // one that is finishing. Stepping from the internal one is off by a song: "next" jumps over
        // the track being blended in. Non-null only while a blend holds the picture, and skipped
        // entirely for the callers that really do mean the internal track (see `fromSong`).
        const heldSong = options?.fromSong ? null : getDisplaySong?.() ?? null;
        // A skip the listener asked for overtakes the blend, and the blend has to be told. Without
        // this, "next" targets the very track being blended in - which `handleSongChanged` waves
        // through as the transition's own doing - leaving the fade running against a deck that is
        // reloading underneath it.
        if (heldSong) endHeldTransition?.();
        const currentIndex = queueIndexOf(playQueue, heldSong ?? options?.fromSong ?? currentSong);
        // Personal FM never goes round to the queue's first track: when the fetch below fails or
        // comes back empty on the last track, there is no next track.
        const indexLoopMode = queueLoopMode(loopMode, isFmMode);

        if (isFmMode && fmNeedsTopUpAt(playQueue.length, currentIndex)) {
            let batch: SongResult[] = [];
            const stepFrom = heldSong ?? options?.fromSong ?? currentSong;
            const providerId = stepFrom ? getOnlineProviderIdForSong(stepFrom) : undefined;
            const selection = getPersonalFmSelection(providerId || undefined);
            // The extra radio on air, if there is one (undefined on every platform without a station): its next
            // batch is asked for by its options, and dropped when they changed while it came.
            const station = providerId ? getStationRequestOptions(providerId) : undefined;
            // The main player's plays start in playSong and take a new call id there, before any wait of their
            // own (a mode switch, a home card, a next pressed meanwhile, a search result): one that came while
            // the batch did has the say over what plays next, even before it shows its song. The stage takes
            // over without playSong, and ends FM as it does.
            const playCallAtStart = playSongCallIdRef.current;
            try {
                batch = await omni.getPersonalFm(station);
            } catch (error) {
                console.error('[Playback] Failed to fetch FM tracks', error);
            }
            if (wholeQueueWritesSoFar() !== queueWritesAtStart) {
                // The queue was replaced whole while the batch came (which ended FM): no radio songs are
                // added after it, and the newest handleNextTrack steps through the new queue instead.
                // A batch that failed comes here too: the step below would play this render's FM queue
                // (a list the store no longer holds) and write it back, FM and all.
                void latestQueueActionsRef.current.handleNextTrack(options);
                return;
            }
            const live = usePlaybackStore.getState();
            const selectedNow = getPersonalFmSelection(providerId || undefined);
            // A mode switch or a newly started queue overtakes a top-up already in flight. The queue itself
            // is not asked: an add, a removal, a library refresh or a recovery write it anew in place while
            // FM stays on air, and those are steps on through, not reasons to stop at the end of this song.
            if (playSongCallIdRef.current !== playCallAtStart
                || (currentSong && !isSamePlaybackSong(live.currentSong, currentSong))) return;
            if (!live.isFmMode) {
                // FM ended while the batch came with the queue and the song left as they were (a switch to
                // another platform keeps both): the batch is that radio's and is dropped, and this step goes on
                // through the queue as a plain one.
                const plainIndex = nextQueueIndex(live.playQueue.length, queueIndexOf(live.playQueue, stepFrom), queueLoopMode(loopMode, false));
                if (plainIndex >= 0) {
                    void playSong(live.playQueue[plainIndex], live.playQueue, false, {
                        shouldNavigateToPlayer,
                        unavailableSkipCount: options?.unavailableSkipCount,
                        isAutomixAdvance: options?.isAutomixAdvance,
                        manualQueueStep,
                    });
                } else if (options?.allowStopOnMissing) {
                    stopAtQueueEnd();
                }
                return;
            }
            if (selection.mode !== selectedNow.mode || selection.scene !== selectedNow.scene) return;
            const stationNow = providerId ? getStationRequestOptions(providerId) : undefined;
            if (station?.station !== stationNow?.station || station?.mode !== stationNow?.mode || station?.submode !== stationNow?.submode) return;
            // The queue as the store holds it now, with whatever was added or edited during the wait: this
            // render's may already be an older copy of it.
            const base = live.playQueue;
            // Only songs not in the queue yet: a song twice would make finding the current one by its
            // key jump back to the earlier place. A batch of nothing new is a top-up that did not come;
            // the next track tops up again.
            const fmSongs = freshFmSongs(base, batch);
            const nextQueue = fmSongs.length > 0 ? [...base, ...fmSongs] : base;
            if (fmSongs.length > 0) setPlayQueue(nextQueue);
            // A batch that failed or brought nothing new steps on through the queue there is, and on its last
            // song stops (Personal FM does not go round).
            const nextIndex = nextPlayableQueueIndex(nextQueue, queueIndexOf(base, stepFrom), indexLoopMode, isQueueSongPlayable);
            if (nextIndex >= 0) {
                void playSong(nextQueue[nextIndex], nextQueue, true, {
                    shouldNavigateToPlayer,
                    unavailableSkipCount: options?.unavailableSkipCount,
                    isAutomixAdvance: options?.isAutomixAdvance,
                    manualQueueStep,
                });
            } else if (options?.allowStopOnMissing) {
                stopAtQueueEnd();
            }
            return;
        }

        const nextIndex = nextPlayableQueueIndex(playQueue, currentIndex, indexLoopMode, isQueueSongPlayable);

        if (nextIndex >= 0) {
            void playSong(playQueue[nextIndex], playQueue, isFmMode, {
                shouldNavigateToPlayer,
                unavailableSkipCount: options?.unavailableSkipCount,
                isAutomixAdvance: options?.isAutomixAdvance,
                manualQueueStep,
            });
        } else if (options?.allowStopOnMissing) {
            stopAtQueueEnd();
        }
    }, [audioRef, currentSong, endHeldTransition, getDisplaySong, isFmMode, isNowPlayingStageActive, loopMode, playQueue, playSong, shouldNavigateToPlayerOnTrackChange]);

    const handlePrevTrack = useCallback(() => {
        if (isNowPlayingStageActive) return;
        if (!currentSong || playQueue.length === 0) return;

        // Same as handleNextTrack, and more visibly wrong without it: stepping back from the track
        // a blend has already advanced to lands on the one the listener is hearing, so "previous"
        // replays the current song instead of going past it.
        const heldSong = getDisplaySong?.() ?? null;
        if (heldSong) endHeldTransition?.();
        const currentIndex = queueIndexOf(playQueue, heldSong ?? currentSong);
        // Nor does Personal FM jump back from its first track to the newest one at the queue's end.
        const prevIndex = prevPlayableQueueIndex(playQueue, currentIndex, queueLoopMode(loopMode, isFmMode), isQueueSongPlayable);

        if (prevIndex >= 0) {
            void playSong(playQueue[prevIndex], playQueue, isFmMode, {
                shouldNavigateToPlayer: shouldNavigateToPlayerOnTrackChange,
                manualQueueStep: true,
            });
        }
    }, [currentSong, endHeldTransition, getDisplaySong, isFmMode, isNowPlayingStageActive, loopMode, playQueue, playSong, shouldNavigateToPlayerOnTrackChange]);

    // A failure's buttons may be pressed long after: they call the newest handleNextTrack / playSong, with
    // the queue of that moment. The failures of playSong use it too; their closures read `.current` only
    // when pressed, after this line.
    const latestQueueActionsRef = useRef({ handleNextTrack, playSong });
    latestQueueActionsRef.current = { handleNextTrack, playSong };

    useEffect(() => {
        const controller = getNetworkResumeController();
        const unsubscribe = subscribeNetworkRecovery(() => {
            controller.handleNetworkRecovery();
        });
        const unsubscribePause = subscribeExplicitPauseIntent(() => {
            controller.clear();
        });
        const unsubscribeAskedSong = subscribeAskedSongChange(() => {
            controller.clear();
        });
        return () => {
            unsubscribe();
            unsubscribePause();
            unsubscribeAskedSong();
            controller.clear();
        };
    }, [getNetworkResumeController]);

    // `shown`: why an online song could not be played. A local or Navidrome song has none, and says
    // only that it could not be played. See PlaybackFailureSkipOptions for `options`.
    const skipAfterPlaybackFailure = useCallback((shown?: OnlineFailure, options: PlaybackFailureSkipOptions = {}) => {
        const {
            failedSongKey,
            failedStart,
            retry,
            failedAtMs,
            originatedFromMediaNetworkError,
            transportIntent,
            resumeTimeSec,
        } = options;
        // Whether the play that failed still plays: the same song, and not started again since.
        const isFailedPlaybackCurrent = () => (!failedSongKey || askedSongKeyRef.current === failedSongKey)
            && (failedStart === undefined || startOfAskedSong() === failedStart);
        if (!isFailedPlaybackCurrent()) return;
        clearPendingUnavailableSkip();
        getNetworkResumeController().clear();
        const skipCount = playbackAutoSkipCountRef.current;
        const currentIndex = queueIndexOf(playQueue, currentSong);
        const hasNextTrack = hasTrackToSkipTo(playQueue.length, currentIndex, loopMode, isFmMode);
        const said: StatusMessage = shown ? onlineFailureToast(shown, t) : { type: 'error', text: t('status.playbackError') };
        const tell = (willAutoSkip: boolean) => {
            notifyPlaybackFailed({ song: currentSong, reason: shown?.case ?? null, phase: 'mid-playback', willAutoSkip });
        };
        // A refusal the listener can act on stops the song where it is: it was playing, so PAUSED.
        const stopHere = (stopped: OnlineFailure) => {
            shouldAutoPlayRef.current = false;
            pauseWhatIsSounding(audioRef.current);
            setPlayerState(PlayerState.PAUSED);
            setStatusMsg(withSignInAction(stopped, said, t));
        };

        if (shown && stopsPlayback(shown, readAutoSkipUnplayable())) {
            stopHere(shown);
            tell(false);
            return;
        }

        const isOffline = isNetworkDefinitelyOffline();
        if (shouldPauseForNetworkRecovery(shown, isOffline, { originatedFromMediaNetworkError })) {
            const retryPlay = retry ?? (currentSong ? () => {
                const live = usePlaybackStore.getState();
                void latestQueueActionsRef.current.playSong(currentSong, live.playQueue, live.isFmMode, { shouldNavigateToPlayer: false });
            } : undefined);
            const hasWakeSource = retryPlay ? getNetworkResumeController().registerPending({
                songKey: failedSongKey ?? (currentSong ? getPlaybackSongKey(currentSong) : null),
                failedStart: failedStart ?? startOfAskedSong(),
                transportIntent: transportIntent ?? captureTransportIntentMark(),
                resume: retryPlay,
                failedAtMs,
            }) : false;
            if (isOffline || hasWakeSource) {
                shouldAutoPlayRef.current = false;
                const audioEl = audioRef.current;
                if (pendingResumeTimeRef.current === null) {
                    const liveCurrentTime = audioEl && Number.isFinite(audioEl.currentTime) && audioEl.currentTime > 0
                        ? audioEl.currentTime
                        : null;
                    const fallbackResumeTime = typeof resumeTimeSec === 'number' && Number.isFinite(resumeTimeSec) && resumeTimeSec > 0
                        ? resumeTimeSec
                        : null;
                    const capturedResumeTime = liveCurrentTime ?? fallbackResumeTime;
                    if (capturedResumeTime !== null) {
                        pendingResumeTimeRef.current = capturedResumeTime;
                    }
                }
                pauseWhatIsSounding(audioEl);
                setPlayerState(PlayerState.PAUSED);
                setStatusMsg(retryPlay ? {
                    ...said,
                    actionLabel: t('ui.retry'),
                    onAction: () => {
                        getNetworkResumeController().clear();
                        setStatusMsg(null);
                        if (isFailedPlaybackCurrent()) retryPlay();
                    },
                } : said);
                tell(false);
                return;
            }
            getNetworkResumeController().clear();
        }

        if (!hasNextTrack || skipCount >= MAX_UNAVAILABLE_AUTO_SKIP_COUNT) {
            if (shown && stopsPlayback(shown)) {
                stopHere(shown);
                tell(false);
                return;
            }
            setPlayerState(PlayerState.IDLE);
            // Where asking again may help: the caller's retry (the same address once more, where it
            // played), else the song from its start.
            const retryPlay = shown && offersRetry(shown)
                ? retry ?? (currentSong ? () => {
                    const live = usePlaybackStore.getState();
                    void latestQueueActionsRef.current.playSong(currentSong, live.playQueue, live.isFmMode, { shouldNavigateToPlayer: false });
                } : undefined)
                : undefined;
            setStatusMsg(retryPlay ? {
                ...said,
                actionLabel: t('ui.retry'),
                onAction: () => {
                    setStatusMsg(null);
                    if (isFailedPlaybackCurrent()) retryPlay();
                },
            } : said);
            tell(false);
            return;
        }

        const nextSkipCount = skipCount + 1;
        showTimedSkipPrompt(said, () => {
            playbackAutoSkipCountRef.current = nextSkipCount;
            // The newest handleNextTrack: the queue as it is when the skip comes, edits made meanwhile kept.
            void latestQueueActionsRef.current.handleNextTrack({
                allowStopOnMissing: true,
                shouldNavigateToPlayer: false,
                unavailableSkipCount: nextSkipCount,
                // The track that failed is the one on the active deck, which mid-blend is NOT the
                // one on screen. Skipping from the displayed track would step onto the broken one.
                fromSong: currentSong ?? undefined,
            });
        }, shown && stopsPlayback(shown) ? () => { if (isFailedPlaybackCurrent()) stopHere(shown); } : undefined);
        tell(true);
    }, [
        audioRef,
        clearPendingUnavailableSkip,
        currentSong,
        getNetworkResumeController,
        isFmMode,
        loopMode,
        pendingResumeTimeRef,
        playQueue,
        playbackAutoSkipCountRef,
        shouldAutoPlayRef,
        showTimedSkipPrompt,
        t,
    ]);

    return {
        pendingUnavailableReplacement,
        setPendingUnavailableReplacement,
        clearPendingUnavailableSkip,
        playSong,
        handleUnavailableReplacementConfirm,
        handleNextTrack,
        handlePrevTrack,
        skipAfterPlaybackFailure,
    };
}
