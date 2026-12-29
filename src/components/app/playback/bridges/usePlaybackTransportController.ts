import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import { PlayerState } from '../../../../types';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
import { setPlayerState } from '../../../../stores/usePlaybackStore';
import { useTranslation } from 'react-i18next';
import { usePlaybackStore } from '../../../../stores/usePlaybackStore';
import { omni } from '../../../../services/onlineMusic/omni';
import { currentTime } from '../../../../stores/motionSignals';
import { markProgrammaticPause, noteExplicitPauseIntent, noteExplicitResumeIntent, playbackFade, type PlaybackFadeSettleReason } from '../../../../services/playbackFade';
import { getPlaybackSongKey, getPlaybackSourceRef, isLocalPlaybackSong, isNavidromePlaybackSong } from '../../../../utils/appPlaybackGuards';
import type { OnlineRecovery, OnlineRecoveryOptions } from '../restore/createOnlineRecoveryController';
import type { NonOnlineRecovery, NonOnlineRecoveryOptions } from '../restore/createNonOnlineRecoveryController';
import type { OnlineFailure } from '../../../../services/onlineMusic/failure/onlineFailureCase';
import { onlineFailureToast } from '../source/onlineFailureToast';
import { hifiTransport, isHifiRoute } from '../../../../services/hifi/hifiPlayback';
import { resumeHifiPlayback } from '../../../hifi/hifiRouteTransport';
import { isExternalRoute, pauseExternalPlayback, resumeExternalPlayback } from '../../../../services/onlineMusic/externalPlayback';
import { isCapacitorNativeAndroid } from '../../../../platform/runtime';
import { clearTransientInterruptionResume } from '../../../../services/androidAudioInterruption';
import { hasActiveHlsBinding, isHlsAudioUrl } from '../../../../services/hlsAudioPlayback';
import {
    hasMediaElementSource,
    isPlaybackAbortError,
    isPlaybackNotAllowedError,
    logPlaybackFailure,
} from '../../../../utils/playbackFailure';

// src/components/app/playback/bridges/usePlaybackTransportController.ts

const ANDROID_BACKGROUND_CONTEXT_RESUME_TIMEOUT_MS = 250;

const isAndroidHiddenDocument = (): boolean => (
    isCapacitorNativeAndroid()
    && typeof document !== 'undefined'
    && document.visibilityState === 'hidden'
);

const getPositiveResumeTime = (time: number): number | undefined => (
    Number.isFinite(time) && time > 0 ? time : undefined
);

export interface PausePlaybackOptions {
    /** Skip the foreground fade-out ramp and pause synchronously (used for BECOMING_NOISY headset unplugs). */
    immediate?: boolean;
}

type UsePlaybackTransportControllerParams = {
    stageActiveEntryKind: string | null;
    isNowPlayingStageActive: boolean;
    audioRef: RefObject<HTMLAudioElement | null>;
    audioContextRef: MutableRefObject<AudioContext | null>;
    /** Autoplay intent shared with the queue and audio bridges; cleared immediately on pause. */
    shouldAutoPlayRef?: MutableRefObject<boolean>;
    stageLyricsClockRef: MutableRefObject<{
        startTimeSec: number;
        endTimeSec: number;
        baseTimeSec: number;
        startedAtMs: number | null;
    }>;
    setupAudioAnalyzer: () => void;
    syncOutputGain: (targetVolume: number, smoothing?: number) => void;
    getTargetPlaybackVolume: () => number;
    shouldRefreshCurrentOnlineAudioSource: () => boolean;
    recoverOnlinePlaybackSource: (options: OnlineRecoveryOptions) => Promise<OnlineRecovery>;
    recoverNonOnlinePlaybackSource?: (options: NonOnlineRecoveryOptions) => Promise<NonOnlineRecovery>;
    getSyntheticStageLyricsTime: () => number;
    syncStageLyricsClock: (timeSec: number, endTimeSec: number, nextPlayerState: PlayerState, startTimeSec?: number) => void;
    /**
     * Handles a pause that lands during an automix blend, returning true when it did.
     *
     * Mid-blend `audioRef` names the deck the next track is ARRIVING on, so the pause below would
     * stop a deck the listener cannot hear and leave the one they can hear playing on into the
     * next song - "I pressed pause and it jumped to the next track". This cancels the blend back
     * onto the deck still sounding the displayed track and pauses that, the same cancel a mid-blend
     * seek uses. Returns false (and the ordinary pause runs) when no blend is in flight.
     */
    pauseDuringTransition?: () => boolean;
    /** True while a blend is audible on the deck no control points at. Such a pause still needs the fade. */
    isTransitionAudible?: () => boolean;
    /**
     * Starts the song on screen in the provider's own player (the external route). Given where the
     * player has no track yet: a session restore leaves the song there, paused and unloaded.
     */
    startExternalSong?: () => void;
};

// Owns play and pause transport behavior across main playback and Stage lyric-only playback.
export function usePlaybackTransportController({
    stageActiveEntryKind,
    isNowPlayingStageActive,
    audioRef,
    audioContextRef,
    shouldAutoPlayRef,
    stageLyricsClockRef,
    setupAudioAnalyzer,
    syncOutputGain,
    getTargetPlaybackVolume,
    shouldRefreshCurrentOnlineAudioSource,
    recoverOnlinePlaybackSource,
    recoverNonOnlinePlaybackSource,
    getSyntheticStageLyricsTime,
    syncStageLyricsClock,
    pauseDuringTransition,
    isTransitionAudible,
    startExternalSong,
}: UsePlaybackTransportControllerParams) {
    // Read here rather than passed in: store fields, a module-level motion signal, or i18n.
    const { t } = useTranslation();
    const activePlaybackContext = usePlaybackStore(state => state.activePlaybackContext);
    const audioSrc = usePlaybackStore(state => state.audioSrc);
    const duration = usePlaybackStore(state => state.duration);
    const transportRevision = useRef(0);
    const wantsPlayback = useRef(false);
    useEffect(() => () => {
        transportRevision.current++;
        wantsPlayback.current = false;
    }, []);

    const resumePlayback = useCallback(async () => {
        if (isNowPlayingStageActive) {
            return;
        }
        // A song of a source switched to "used only for matching" or off does not play (Folium 2.0 plan §5.3), not
        // even from the address or the player it had loaded before the switch: it plays again once it is enabled.
        const heldSong = usePlaybackStore.getState().currentSong;
        const heldSource = heldSong ? getPlaybackSourceRef(heldSong) : null;
        if (heldSource?.kind === 'online' && !omni.isSourceSwitchedOn(heldSource.providerId)) {
            console.info(`[Playback] not resumed: the source ${heldSource.providerId} is not enabled`);
            setStatusMsg({ type: 'info', text: t('status.songSourceNotEnabled') });
            return;
        }
        const revision = ++transportRevision.current;
        wantsPlayback.current = true;
        noteExplicitResumeIntent();
        clearTransientInterruptionResume();

        // mpv plays this song: no AudioContext, fade or analyser on that route. A replay after the
        // queue ended (mpv was stopped) goes through playSong, which writes the state itself.
        if (isHifiRoute()) {
            if (resumeHifiPlayback()) setPlayerState(PlayerState.PLAYING);
            return;
        }

        // The provider's own player sounds this song: no deck is involved.
        if (isExternalRoute()) {
            if (resumeExternalPlayback()) setPlayerState(PlayerState.PLAYING);
            return;
        }

        // The song on screen is the external player's but nothing is loaded there yet (a session
        // restore leaves it paused): start it through the play path, which knows the queue.
        const shownSong = usePlaybackStore.getState().currentSong;
        if (shownSong && omni.canPlayExternally(shownSong)) {
            startExternalSong?.();
            return;
        }

        if (activePlaybackContext === 'stage' && stageActiveEntryKind === 'lyrics' && !audioSrc) {
            const currentSyntheticTime = getSyntheticStageLyricsTime();
            syncStageLyricsClock(currentSyntheticTime, duration, PlayerState.PLAYING, stageLyricsClockRef.current.startTimeSec);
            currentTime.set(currentSyntheticTime);
            setPlayerState(PlayerState.PLAYING);
            return;
        }

        // A pause still fading out never reached the element, so there is nothing to start: turn
        // the fade around from the current gain instead of pressing play. A deck the export
        // controller already paused by hand takes the normal path below, which also retires the
        // pending pause.
        if (
            playbackFade.isFadingOut()
            && (!audioRef.current?.paused || isTransitionAudible?.())
            && playbackFade.cancelPendingPause()
        ) {
            setPlayerState(PlayerState.PLAYING);
            return;
        }

        const audio = audioRef.current;
        if (!audio) {
            return;
        }
        // A pause does not cancel source loading, but it must cancel an older
        // asynchronous resume. Store notifications alone cannot identify that
        // stale PLAYING event once a caller has already observed PAUSED.
        const source = usePlaybackStore.getState().audioSrc;
        const isSameSource = () => audioRef.current === audio && usePlaybackStore.getState().audioSrc === source;
        const isCurrent = () => revision === transportRevision.current && isSameSource();
        // A pending refresh can still supply the source after a pause. Its autoplay
        // decision follows the latest transport intent, including a later resume.
        const shouldAutoplay = () => wantsPlayback.current && isSameSource();

        setupAudioAnalyzer();
        const hiddenAndroid = isAndroidHiddenDocument();
        if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
            const ctx = audioContextRef.current;
            if (hiddenAndroid) {
                // In a backgrounded Android WebView, AudioContext.resume() can stall until <audio>.play()
                // wakes the media pipeline; bound the pre-play wait so lockscreen Play never deadlocks.
                let timeoutId: ReturnType<typeof setTimeout> | undefined;
                try {
                    await Promise.race([
                        ctx.resume().catch((error: unknown) => {
                            console.warn('[AudioContext] Background resume before play failed', error);
                        }),
                        new Promise<void>(resolve => {
                            timeoutId = setTimeout(resolve, ANDROID_BACKGROUND_CONTEXT_RESUME_TIMEOUT_MS);
                        }),
                    ]);
                } finally {
                    if (timeoutId !== undefined) clearTimeout(timeoutId);
                }
            } else {
                try {
                    await ctx.resume();
                } catch (error) {
                    if (!isCurrent()) return;
                    throw error;
                }
            }
        }
        if (!isCurrent()) return;

        const isNonOnlineRecoverableSong = Boolean(
            shownSong && (isLocalPlaybackSong(shownSong) || isNavidromePlaybackSong(shownSong)),
        );
        const showNonOnlineRecoveryFailure = (
            stage: 'resume-no-source' | 'resume',
            recovery: Extract<NonOnlineRecovery, { recovered: false }> | null,
            fallbackKey: string,
            fallbackError?: unknown,
        ) => {
            logPlaybackFailure({
                stage,
                song: shownSong,
                code: recovery?.reason ?? (stage === 'resume-no-source' ? 'NO_SOURCE' : undefined),
                reason: recovery?.reason ?? (stage === 'resume-no-source' ? 'no-audio-source' : 'non-online-recovery-failed'),
                error: recovery?.error ?? fallbackError,
                mediaElement: audio,
            });
            const messageText = t(recovery?.messageKey ?? fallbackKey);
            setStatusMsg(prev => (prev?.persistent ? prev : { type: 'error', text: messageText }));
            setPlayerState(PlayerState.PAUSED);
        };

        syncOutputGain(getTargetPlaybackVolume(), 0);
        // If the deck has no source URL (e.g. a restored track whose URL failed to load),
        // resolve a playable source before calling play() so we never enter PLAYING or
        // throw NotSupportedError against an empty <audio> element.
        if (!hasMediaElementSource(audio, source)) {
            if (isNonOnlineRecoverableSong && shownSong) {
                if (recoverNonOnlinePlaybackSource) {
                    const recovery = await recoverNonOnlinePlaybackSource({
                        song: shownSong,
                        resumeAt: undefined,
                        autoplay: true,
                        shouldAutoplay,
                    });
                    if (!isCurrent() || recovery.recovered || recovery.stale) {
                        return;
                    }
                    showNonOnlineRecoveryFailure('resume-no-source', recovery, 'status.noAudioSourceAvailable');
                    return;
                }
                showNonOnlineRecoveryFailure('resume-no-source', null, 'status.noAudioSourceAvailable');
                return;
            }
            const recovery = await recoverOnlinePlaybackSource({
                failedSrc: null,
                resumeAt: undefined,
                autoplay: true,
                shouldAutoplay,
                force: true,
            });
            if (!isCurrent() || recovery.recovered || recovery.stale) {
                return;
            }
            const shown = recovery.failure;
            logPlaybackFailure({
                stage: 'resume-no-source',
                song: shownSong,
                providerId: shown?.providerId,
                code: shown?.facts.code ?? shown?.facts.errorCode ?? shown?.case ?? 'NO_SOURCE',
                reason: shown?.case ?? 'no-audio-source',
                mediaElement: audio,
            });
            const said = shown ? onlineFailureToast(shown, t) : { type: 'error' as const, text: t('status.noAudioSourceAvailable') };
            setStatusMsg(prev => (prev?.persistent ? prev : said));
            setPlayerState(PlayerState.PAUSED);
            return;
        }
        const hasDetachedHls = Boolean(source && isHlsAudioUrl(source) && !hasActiveHlsBinding(audio));
        if (audio.error || hasDetachedHls) {
            const errorResumeAt = hasDetachedHls ? undefined : getPositiveResumeTime(audio.currentTime);
            if (isNonOnlineRecoverableSong && shownSong) {
                const defaultKey = isLocalPlaybackSong(shownSong)
                    ? 'status.localFilePlaybackError'
                    : 'status.playbackError';
                if (recoverNonOnlinePlaybackSource) {
                    const recovery = await recoverNonOnlinePlaybackSource({
                        song: shownSong,
                        resumeAt: errorResumeAt,
                        autoplay: true,
                        shouldAutoplay,
                    });
                    if (!isCurrent() || recovery.recovered || recovery.stale) {
                        return;
                    }
                    showNonOnlineRecoveryFailure('resume', recovery, defaultKey);
                    return;
                }
                showNonOnlineRecoveryFailure('resume', null, defaultKey);
                return;
            }
            const recovery = await recoverOnlinePlaybackSource({
                failedSrc: audio.currentSrc || source || null,
                resumeAt: errorResumeAt,
                autoplay: true,
                shouldAutoplay,
                force: true,
            });
            if (!isCurrent() || recovery.recovered || recovery.stale) {
                return;
            }
            if (recovery.failure) {
                const shown = recovery.failure;
                logPlaybackFailure({
                    stage: 'resume',
                    song: shownSong,
                    providerId: shown.providerId,
                    code: shown.facts.code ?? shown.facts.errorCode ?? shown.case,
                    reason: shown.case,
                    mediaElement: audio,
                });
                setStatusMsg(prev => (prev?.persistent ? prev : onlineFailureToast(shown, t)));
                setPlayerState(PlayerState.PAUSED);
                return;
            }
        }
        // A failed refresh of an address that ran out still falls back to the old one below, as before.
        // Its reason is kept so that, should that play fail too, the message names it.
        let refreshFailure: OnlineFailure | undefined;
        if (shouldRefreshCurrentOnlineAudioSource()) {
            const refreshed = await recoverOnlinePlaybackSource({
                failedSrc: audio.currentSrc || audioSrc,
                resumeAt: getPositiveResumeTime(audio.currentTime),
                autoplay: true,
                shouldAutoplay,
            });

            if (!isCurrent() || refreshed.recovered || refreshed.stale) {
                return;
            }
            refreshFailure = refreshed.failure;
        }

        // Silent first, ramped up once play() has really started. Null when the fade is off or
        // there is no Web Audio graph, and the two calls below are then no-ops. Only for an element
        // that is actually stopped: pressing play on one that is already sounding must not dip it.
        // Skip fade-in on backgrounded Android where throttled Web Audio/timers can leave gain at 0.
        const fadeToken = (!hiddenAndroid && (audio.paused || audio.ended))
            ? playbackFade.prepareFadeIn()
            : null;
        try {
            await audio.play();
            if (!isCurrent()) { playbackFade.abortFadeIn(fadeToken); return; }
            playbackFade.runFadeIn(fadeToken);
            if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
                void audioContextRef.current.resume().catch((error: unknown) => {
                    console.warn('[AudioContext] Failed to resume after play', error);
                });
            }
            setPlayerState(PlayerState.PLAYING);
        } catch (error) {
            playbackFade.abortFadeIn(fadeToken);
            if (!isCurrent()) return;
            if (isPlaybackAbortError(error)) {
                if (!audio.paused && !audio.ended) {
                    setPlayerState(PlayerState.PLAYING);
                    return;
                }
                logPlaybackFailure({
                    stage: 'resume',
                    song: shownSong,
                    code: 'AbortError',
                    error,
                    mediaElement: audio,
                });
                setStatusMsg(prev => (prev?.persistent ? prev : { type: 'info', text: t('status.playbackInterrupted') }));
                setPlayerState(PlayerState.PAUSED);
                return;
            }
            if (isNonOnlineRecoverableSong && shownSong) {
                if (!isPlaybackNotAllowedError(error)) {
                    const defaultKey = isLocalPlaybackSong(shownSong)
                        ? 'status.localFilePlaybackError'
                        : 'status.playbackError';
                    if (recoverNonOnlinePlaybackSource) {
                        const recovery = await recoverNonOnlinePlaybackSource({
                            song: shownSong,
                            resumeAt: getPositiveResumeTime(audio.currentTime),
                            autoplay: true,
                            shouldAutoplay,
                        });
                        if (!isCurrent() || recovery.recovered || recovery.stale) {
                            return;
                        }
                        if (!audio.paused && !audio.ended) {
                            setPlayerState(PlayerState.PLAYING);
                            return;
                        }
                        showNonOnlineRecoveryFailure('resume', recovery, defaultKey, error);
                        return;
                    }
                    showNonOnlineRecoveryFailure('resume', null, defaultKey, error);
                    return;
                }
            }
            const recovery: OnlineRecovery = isNonOnlineRecoverableSong
                ? { recovered: false }
                : await recoverOnlinePlaybackSource({
                    failedSrc: audio.currentSrc || audioSrc,
                    resumeAt: getPositiveResumeTime(audio.currentTime),
                    autoplay: true,
                    shouldAutoplay,
                    force: !isPlaybackNotAllowedError(error),
                });

            if (!isCurrent() || recovery.recovered || recovery.stale) {
                return;
            }

            if (!audio.paused && !audio.ended) {
                setPlayerState(PlayerState.PLAYING);
                return;
            }

            if (isPlaybackNotAllowedError(error)) {
                logPlaybackFailure({
                    stage: 'resume',
                    song: shownSong,
                    code: 'NotAllowedError',
                    error,
                    mediaElement: audio,
                });
                setStatusMsg({ type: 'info', text: t('status.clickToPlay') });
                setPlayerState(PlayerState.PAUSED);
                return;
            }

            // An online song whose address was asked for again and refused says why; so does one whose
            // address ran out and could not be had again, where the old one failed to play too. A toast
            // that stays (a countdown to the next song) is not covered by this one.
            const shown = recovery.failure ?? refreshFailure;
            logPlaybackFailure({
                stage: 'resume',
                song: shownSong,
                providerId: shown?.providerId,
                code: shown?.facts.code ?? shown?.facts.errorCode ?? shown?.case,
                reason: shown?.case,
                error,
                mediaElement: audio,
            });
            const said = shown ? onlineFailureToast(shown, t) : { type: 'error' as const, text: t('status.playbackError') };
            setStatusMsg(prev => (prev?.persistent ? prev : said));
            setPlayerState(PlayerState.PAUSED);
            throw error;
        }
    }, [activePlaybackContext, audioContextRef, audioRef, audioSrc, currentTime, duration, getSyntheticStageLyricsTime, getTargetPlaybackVolume, isNowPlayingStageActive, isTransitionAudible, recoverNonOnlinePlaybackSource, recoverOnlinePlaybackSource, setPlayerState, setStatusMsg, setupAudioAnalyzer, shouldRefreshCurrentOnlineAudioSource, stageActiveEntryKind, stageLyricsClockRef, startExternalSong, syncOutputGain, syncStageLyricsClock, t]);

    const pausePlayback = useCallback((options?: PausePlaybackOptions) => {
        if (isNowPlayingStageActive) {
            return;
        }
        noteExplicitPauseIntent();
        clearTransientInterruptionResume();
        transportRevision.current++;
        wantsPlayback.current = false;
        if (shouldAutoPlayRef) {
            shouldAutoPlayRef.current = false;
        }

        // Before the fade logic: the fade graph belongs to the Web Audio route, and mpv pauses at once.
        if (isHifiRoute()) {
            void hifiTransport.pause();
            setPlayerState(PlayerState.PAUSED);
            return;
        }

        // The external player pauses at once too, and has no fade graph of ours.
        if (isExternalRoute()) {
            pauseExternalPlayback();
            setPlayerState(PlayerState.PAUSED);
            return;
        }

        if (activePlaybackContext === 'stage' && stageActiveEntryKind === 'lyrics' && !audioSrc) {
            const currentSyntheticTime = getSyntheticStageLyricsTime();
            syncStageLyricsClock(currentSyntheticTime, duration, PlayerState.PAUSED, stageLyricsClockRef.current.startTimeSec);
            currentTime.set(currentSyntheticTime);
            setPlayerState(PlayerState.PAUSED);
            return;
        }

        const readCurrentSongKey = () => {
            const song = usePlaybackStore.getState().currentSong;
            return song ? getPlaybackSongKey(song) : null;
        };
        const songKeyAtPress = readCurrentSongKey();

        // Before the element is touched, because mid-blend `audioRef` is the wrong element to touch:
        // it names the deck the next track is arriving on. The cancel pauses the deck that is
        // actually sounding, so there is nothing left here but to settle the transport.
        // Returns whether a pause happened, so the caller knows to settle the transport.
        const settlePause = (reason: PlaybackFadeSettleReason = 'elapsed'): boolean => {
            if (pauseDuringTransition?.()) {
                // The cancel left the audio ref on the deck it just paused, and that deck's pause
                // event is as much a flush's as the plain path's below.
                if (reason === 'flushed' && audioRef.current) {
                    markProgrammaticPause(audioRef.current);
                }
                syncOutputGain(getTargetPlaybackVolume(), 0);
                return true;
            }

            if (!audioRef.current) {
                return false;
            }

            // A flush happens while a track change is in flight: its pause event arrives after the
            // new song has set its play intent, so it is marked and ignored by the pause handler.
            if (reason === 'flushed' && !audioRef.current.paused && !audioRef.current.ended) {
                markProgrammaticPause(audioRef.current);
            }
            audioRef.current.pause();
            syncOutputGain(getTargetPlaybackVolume(), 0);
            return true;
        };

        // Fade first, pause when the ramp is done. The whole of settlePause is deferred, so a
        // blend that is armed or running at that moment is still cancelled onto the right deck.
        // The transport reads PAUSED straight away; the element follows ~200ms later. Nothing to
        // fade (already paused, feature off, no Web Audio) pauses directly as before.
        const transitionAtPress = Boolean(isTransitionAudible?.());
        const isSounding = Boolean(audioRef.current && !audioRef.current.paused) || transitionAtPress;
        // Backstop for song changes that bypass playSong's own flush: a different song by the time
        // the fade ends means the pause was meant for the old one, and the new one must keep playing.
        // Not applied during a blend: an armed blend has already asked for the next song, so
        // `currentSong` moves to it a moment after the press without that being a change of mind -
        // and the pause still has to cancel the blend back onto the song the listener was hearing.
        const settleDeferredPause = (reason: PlaybackFadeSettleReason) => {
            const duringBlend = transitionAtPress || Boolean(isTransitionAudible?.());
            if (!duringBlend && readCurrentSongKey() !== songKeyAtPress) return;
            settlePause(reason);
        };
        if (options?.immediate || isAndroidHiddenDocument()) {
            // Becoming-noisy output switches (e.g. headset unplug) and backgrounded Android WebViews
            // skip the timer-driven fade-out and pause immediately to prevent speaker leakage or stuck gain=0.
            playbackFade.cancel();
        } else if (isSounding && playbackFade.fadeOutThen(settleDeferredPause)) {
            setPlayerState(PlayerState.PAUSED);
            return;
        }

        if (settlePause()) {
            clearTransientInterruptionResume();
            setPlayerState(PlayerState.PAUSED);
        } else {
            clearTransientInterruptionResume();
            setPlayerState(PlayerState.PAUSED);
        }
    }, [activePlaybackContext, audioRef, audioSrc, currentTime, duration, getSyntheticStageLyricsTime, getTargetPlaybackVolume, isNowPlayingStageActive, isTransitionAudible, pauseDuringTransition, setPlayerState, shouldAutoPlayRef, stageActiveEntryKind, stageLyricsClockRef, syncOutputGain, syncStageLyricsClock]);

    return {
        resumePlayback,
        pausePlayback,
    };
}
