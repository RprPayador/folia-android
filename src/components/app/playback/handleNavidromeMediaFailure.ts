import type { RefObject } from 'react';
import type { SongResult } from '../../../types';
import { isNetworkDefinitelyOffline } from '../../../services/androidNetworkState';
import { captureTransportIntentMark } from '../../../services/playbackFade';
import type { HlsFatalErrorDetail } from '../../../services/hlsAudioPlayback';
import {
    logOnlineFailure,
    mediaFailureOf,
    onlineFailureOf,
    type OnlineFailure,
} from '../../../services/onlineMusic/failure/onlineFailureCase';
import { getPlaybackSongKey } from '../../../utils/appPlaybackGuards';
import { logPlaybackFailure } from '../../../utils/playbackFailure';
import { askedSongKeyRef, startOfAskedSong } from './currentSong';
import type { NonOnlineRecovery, NonOnlineRecoveryOptions } from './restore/createNonOnlineRecoveryController';
import type { PlaybackFailureSkipOptions } from './start/usePlaybackQueueController';

// src/components/app/playback/handleNavidromeMediaFailure.ts
// Handles `<audio>` and HLS fatal media errors for Navidrome tracks by coordinating single-shot
// stream URL reconstruction (`recoverNonOnlinePlaybackSource`) with unified weak-network pause
// and automatic breakpoint resume (`skipAfterPlaybackFailure` -> `networkResumeController`).

// The load was stopped on purpose (a new source was set): not a failure.
const MEDIA_ERR_ABORTED = 1;

export interface NavidromeMediaFailureInput {
    audioElement: HTMLAudioElement;
    song: SongResult;
    autoplay: boolean;
    hlsError?: HlsFatalErrorDetail;
    recoverNonOnlinePlaybackSource: (options: NonOnlineRecoveryOptions) => Promise<NonOnlineRecovery>;
    skipAfterPlaybackFailure: (shown?: OnlineFailure, options?: PlaybackFailureSkipOptions) => void;
    lastAudioRecoverySourceRef?: RefObject<string | null>;
}

const failureFromNonOnlineRecovery = (
    recovery: Extract<NonOnlineRecovery, { recovered: false }>,
    fallback: OnlineFailure,
): OnlineFailure => {
    if (recovery.reason === 'navidrome-unconfigured') {
        return onlineFailureOf({ operation: 'audio' }, { detail: { case: 'not-configured' } });
    }
    if (recovery.reason === 'navidrome-invalid-song') {
        return onlineFailureOf({ operation: 'audio' }, { detail: { case: 'no-audio' } });
    }
    return fallback;
};

// Classifies a Navidrome media error, runs at most one immediate stream rebuild while online,
// and delegates offline / failed / non-network errors to `skipAfterPlaybackFailure`.
export const handleNavidromeMediaFailure = async ({
    audioElement,
    song,
    autoplay,
    hlsError,
    recoverNonOnlinePlaybackSource,
    skipAfterPlaybackFailure,
    lastAudioRecoverySourceRef,
}: NavidromeMediaFailureInput): Promise<void> => {
    // Read all element and playback identity state before the first await.
    const mediaError = audioElement.error;
    if (mediaError?.code === MEDIA_ERR_ABORTED) return;

    const preCapturedResumeAt = typeof hlsError?.resumeTimeSec === 'number'
        && Number.isFinite(hlsError.resumeTimeSec)
        && hlsError.resumeTimeSec > 0
        ? hlsError.resumeTimeSec
        : undefined;
    const elementCurrentTime = typeof audioElement.currentTime === 'number'
        && Number.isFinite(audioElement.currentTime)
        && audioElement.currentTime > 0
        ? audioElement.currentTime
        : 0;
    const resumeAt = preCapturedResumeAt ?? elementCurrentTime;
    const failedSongKey = getPlaybackSongKey(song);
    const failedStart = startOfAskedSong();
    const failedAtMs = Date.now();
    const transportIntent = captureTransportIntentMark();
    const mediaFailure = mediaFailureOf(mediaError, undefined, hlsError);
    const originatedFromMediaNetworkError = mediaFailure.case === 'unreachable';

    logOnlineFailure(mediaFailure);
    logPlaybackFailure({
        stage: 'media-error',
        song,
        providerId: mediaFailure.providerId,
        code: mediaFailure.facts.code ?? 'MEDIA_ERROR',
        reason: mediaFailure.facts.message ?? mediaFailure.case,
        mediaElement: audioElement,
    });

    const isStillCurrent = (): boolean => (
        askedSongKeyRef.current === failedSongKey && startOfAskedSong() === failedStart
    );

    const resumeTimeOption = resumeAt > 0 ? { resumeTimeSec: resumeAt } : {};

    const retry = (): void => {
        if (!isStillCurrent()) return;
        const retriedAtMs = Date.now();
        const retriedTransportIntent = captureTransportIntentMark();
        void recoverNonOnlinePlaybackSource({ song, resumeAt, autoplay: true })
            .then(retried => {
                if (!retried.recovered && !retried.stale && isStillCurrent()) {
                    const failure = failureFromNonOnlineRecovery(retried, mediaFailure);
                    skipAfterPlaybackFailure(failure, {
                        failedSongKey,
                        failedStart,
                        retry,
                        failedAtMs: retriedAtMs,
                        originatedFromMediaNetworkError: originatedFromMediaNetworkError && failure.case === 'unreachable',
                        transportIntent: retriedTransportIntent,
                        ...resumeTimeOption,
                    });
                }
            });
    };

    const handoffToQueue = (failure: OnlineFailure): void => {
        if (!isStillCurrent()) return;
        skipAfterPlaybackFailure(failure, {
            failedSongKey,
            failedStart,
            retry,
            failedAtMs,
            originatedFromMediaNetworkError: originatedFromMediaNetworkError && failure.case === 'unreachable',
            transportIntent,
            ...resumeTimeOption,
        });
    };

    // Definitely offline or non-network media error: skip immediate reload and delegate directly.
    if (!originatedFromMediaNetworkError || isNetworkDefinitelyOffline()) {
        handoffToQueue(mediaFailure);
        return;
    }

    // Online transient network error: attempt at most one immediate stream rebuild per playback start
    // (cleared again by `onPlaying` once playback actually resumes).
    const recoveryGuardKey = `navidrome::${failedSongKey}#${failedStart}`;
    if (lastAudioRecoverySourceRef?.current === recoveryGuardKey) {
        handoffToQueue(mediaFailure);
        return;
    }
    if (lastAudioRecoverySourceRef) {
        lastAudioRecoverySourceRef.current = recoveryGuardKey;
    }

    const recovery = await recoverNonOnlinePlaybackSource({ song, resumeAt, autoplay });
    if (recovery.recovered || recovery.stale) return;
    handoffToQueue(failureFromNonOnlineRecovery(recovery, mediaFailure));
};
