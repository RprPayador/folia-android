import type { SongResult } from '../../../types';
import { isNetworkDefinitelyOffline } from '../../../services/androidNetworkState';
import { captureTransportIntentMark, type TransportIntentMark } from '../../../services/playbackFade';
import type { HlsFatalErrorDetail } from '../../../services/hlsAudioPlayback';
import {
    logOnlineFailure,
    mediaFailureOf,
    onlineFailureOf,
    type OnlineFailure,
} from '../../../services/onlineMusic/failure/onlineFailureCase';
import { getPlaybackSongKey } from '../../../utils/appPlaybackGuards';
import { logPlaybackFailure } from '../../../utils/playbackFailure';
import { startOfAskedSong } from './currentSong';
import type { NonOnlineRecovery, NonOnlineRecoveryOptions } from './restore/createNonOnlineRecoveryController';
import type { PlaybackFailureSkipOptions } from './start/usePlaybackQueueController';

// Coordinates Navidrome <audio> and HLS fatal media failures with non-online stream rebuild and network resume recovery.

// The load was stopped on purpose (a new source was set): not a failure.
const MEDIA_ERR_ABORTED = 1;

interface ImmediateRecoveryAttempt {
    attemptKey: string;
    resumeAt: number;
}

// Guards against infinite online reload loops when a rebuilt Navidrome stream immediately fails again at the same point.
let lastImmediateRecoveryAttempt: ImmediateRecoveryAttempt | null = null;

export const resetNavidromeMediaFailureStateForTests = (): void => {
    lastImmediateRecoveryAttempt = null;
};

const hasAlreadyAttemptedImmediateRecovery = (attemptKey: string, resumeAt: number): boolean => {
    if (!lastImmediateRecoveryAttempt || lastImmediateRecoveryAttempt.attemptKey !== attemptKey) {
        return false;
    }
    return resumeAt === 0 || Math.abs(resumeAt - lastImmediateRecoveryAttempt.resumeAt) < 1;
};

const mapNavidromeRecoveryFailure = (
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

export interface NavidromeMediaFailureInput {
    audioElement: HTMLAudioElement;
    song: SongResult;
    autoplay: boolean;
    hlsError?: HlsFatalErrorDetail;
    recoverNonOnlinePlaybackSource: (options: NonOnlineRecoveryOptions) => Promise<NonOnlineRecovery>;
    skipAfterPlaybackFailure: (shown?: OnlineFailure, options?: PlaybackFailureSkipOptions) => void;
    isOffline?: () => boolean;
}

export const handleNavidromeMediaFailure = async ({
    audioElement,
    song,
    autoplay,
    hlsError,
    recoverNonOnlinePlaybackSource,
    skipAfterPlaybackFailure,
    isOffline = isNetworkDefinitelyOffline,
}: NavidromeMediaFailureInput): Promise<void> => {
    // Capture all error and breakpoint context synchronously before any async wait.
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
        code: mediaFailure.facts.code ?? 'MEDIA_ERROR',
        reason: mediaFailure.facts.message ?? mediaFailure.case,
        mediaElement: audioElement,
    });

    const buildSkipOptions = (
        attemptFailedAtMs: number,
        attemptTransportIntent: TransportIntentMark,
        failure: OnlineFailure,
    ): PlaybackFailureSkipOptions => ({
        failedSongKey,
        failedStart,
        retry,
        failedAtMs: attemptFailedAtMs,
        originatedFromMediaNetworkError: originatedFromMediaNetworkError && failure.case === 'unreachable',
        transportIntent: attemptTransportIntent,
        ...(resumeAt > 0 ? { resumeTimeSec: resumeAt } : {}),
    });

    const retry = (): void => {
        const retriedAtMs = Date.now();
        const retriedTransportIntent = captureTransportIntentMark();
        void recoverNonOnlinePlaybackSource({ song, resumeAt, autoplay: true })
            .then(retried => {
                if (!retried.recovered && !retried.stale) {
                    const failure = mapNavidromeRecoveryFailure(retried, mediaFailure);
                    skipAfterPlaybackFailure(failure, buildSkipOptions(retriedAtMs, retriedTransportIntent, failure));
                }
            });
    };

    if (mediaFailure.case !== 'unreachable') {
        skipAfterPlaybackFailure(mediaFailure, buildSkipOptions(failedAtMs, transportIntent, mediaFailure));
        return;
    }

    if (isOffline()) {
        skipAfterPlaybackFailure(mediaFailure, buildSkipOptions(failedAtMs, transportIntent, mediaFailure));
        return;
    }

    const attemptKey = `${failedSongKey}#${failedStart}`;
    if (hasAlreadyAttemptedImmediateRecovery(attemptKey, resumeAt)) {
        skipAfterPlaybackFailure(mediaFailure, buildSkipOptions(failedAtMs, transportIntent, mediaFailure));
        return;
    }
    lastImmediateRecoveryAttempt = { attemptKey, resumeAt };

    const recovery = await recoverNonOnlinePlaybackSource({ song, resumeAt, autoplay });
    if (recovery.recovered || recovery.stale) return;

    const failure = mapNavidromeRecoveryFailure(recovery, mediaFailure);
    skipAfterPlaybackFailure(failure, buildSkipOptions(failedAtMs, transportIntent, failure));
};
