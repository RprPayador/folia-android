import {
    getLastAndroidNetworkRecovery,
    isNetworkDefinitelyOffline,
    type AndroidNetworkRecoveryRecord,
} from '../../../../services/androidNetworkState';
import { wasExplicitlyPausedSince, type TransportIntentMark } from '../../../../services/playbackFade';

// Coordinates pending playback network recovery with a short-window transition race buffer and generation deduplication.

export const RECENT_NETWORK_TRANSITION_WINDOW_MS = 3_000;
export const BUFFERED_NETWORK_RESUME_DELAY_MS = 250;

export interface PendingNetworkResume {
    songKey: string | null;
    failedStart: number;
    transportIntent: TransportIntentMark;
    resume: () => void;
    failedAtMs?: number;
}

export interface NetworkResumeControllerDeps {
    getAskedSongKey: () => string | null;
    getStartOfAskedSong: () => number;
    onBeforeResume: () => void;
    now?: () => number;
    getLastRecovery?: () => AndroidNetworkRecoveryRecord | null;
    isOffline?: () => boolean;
    wasPausedSince?: (mark: TransportIntentMark) => boolean;
    recentWindowMs?: number;
    bufferedDelayMs?: number;
}

export interface NetworkResumeController {
    registerPending: (pending: PendingNetworkResume) => boolean;
    handleNetworkRecovery: () => void;
    clear: () => void;
    hasPending: () => boolean;
}

/**
 * Manages pending network-recovery playback resumes, bridging the race where native
 * `networkStateChanged` arrives slightly before `<audio>` emits `MEDIA_ERR_NETWORK`.
 * Ensures each network generation triggers at most one auto-resume per song and
 * immediately aborts if the user explicitly paused or switched tracks.
 */
export const createNetworkResumeController = (
    deps: NetworkResumeControllerDeps,
): NetworkResumeController => {
    const now = deps.now ?? (() => Date.now());
    const getLastRecovery = deps.getLastRecovery ?? getLastAndroidNetworkRecovery;
    const isOffline = deps.isOffline ?? isNetworkDefinitelyOffline;
    const wasPausedSince = deps.wasPausedSince ?? wasExplicitlyPausedSince;
    const recentWindowMs = deps.recentWindowMs ?? RECENT_NETWORK_TRANSITION_WINDOW_MS;
    const bufferedDelayMs = deps.bufferedDelayMs ?? BUFFERED_NETWORK_RESUME_DELAY_MS;

    let pending: PendingNetworkResume | null = null;
    let bufferedTimer: ReturnType<typeof setTimeout> | null = null;
    const consumedGenerationBySong = new Map<string, number>();

    const songBucketKey = (songKey: string | null): string => songKey ?? '__unknown__';

    const cancelBufferedTimer = (): void => {
        if (bufferedTimer !== null) {
            clearTimeout(bufferedTimer);
            bufferedTimer = null;
        }
    };

    const isPendingStillValid = (candidate: PendingNetworkResume): boolean => {
        if (candidate.songKey && deps.getAskedSongKey() !== candidate.songKey) {
            return false;
        }
        if (deps.getStartOfAskedSong() !== candidate.failedStart) {
            return false;
        }
        if (wasPausedSince(candidate.transportIntent)) {
            return false;
        }
        return true;
    };

    const isGenerationConsumed = (songKey: string | null, generation: number): boolean => {
        const consumed = consumedGenerationBySong.get(songBucketKey(songKey)) ?? 0;
        return generation <= consumed;
    };

    const markGenerationConsumed = (songKey: string | null, generation: number): void => {
        const key = songBucketKey(songKey);
        const prev = consumedGenerationBySong.get(key) ?? 0;
        if (generation > prev) {
            consumedGenerationBySong.set(key, generation);
        }
    };

    const executePendingResume = (generation: number | null): void => {
        const current = pending;
        if (!current) return;
        if (!isPendingStillValid(current)) {
            pending = null;
            return;
        }
        if (generation !== null && generation > 0) {
            if (isGenerationConsumed(current.songKey, generation)) {
                return;
            }
            markGenerationConsumed(current.songKey, generation);
        }
        pending = null;
        deps.onBeforeResume();
        current.resume();
    };

    const clear = (): void => {
        cancelBufferedTimer();
        pending = null;
    };

    const registerPending = (nextPending: PendingNetworkResume): boolean => {
        cancelBufferedTimer();
        pending = nextPending;

        if (isOffline()) {
            return true;
        }
        const recent = getLastRecovery();
        if (!recent || recent.generation <= 0) {
            return false;
        }
        const currentNowMs = now();
        if (recent.timestampMs > currentNowMs) {
            return false;
        }
        const referenceTimeMs = nextPending.failedAtMs !== undefined && Number.isFinite(nextPending.failedAtMs)
            ? Math.min(nextPending.failedAtMs, currentNowMs)
            : currentNowMs;
        const occurredBeforeFailureWithinWindow =
            recent.timestampMs <= referenceTimeMs
            && referenceTimeMs - recent.timestampMs <= recentWindowMs;
        const occurredDuringRecovery =
            recent.timestampMs >= referenceTimeMs
            && recent.timestampMs <= currentNowMs;
        if (!occurredBeforeFailureWithinWindow && !occurredDuringRecovery) {
            return false;
        }
        if (isGenerationConsumed(nextPending.songKey, recent.generation)) {
            return false;
        }

        const targetGeneration = recent.generation;
        bufferedTimer = setTimeout(() => {
            bufferedTimer = null;
            if (pending !== nextPending) {
                return;
            }
            if (isOffline()) {
                // Keep `pending` registered so a later online transition can still wake it up.
                return;
            }
            executePendingResume(targetGeneration);
        }, bufferedDelayMs);
        return true;
    };

    const handleNetworkRecovery = (): void => {
        cancelBufferedTimer();
        if (!pending || isOffline()) {
            return;
        }
        const recent = getLastRecovery();
        executePendingResume(recent ? recent.generation : null);
    };

    return {
        registerPending,
        handleNetworkRecovery,
        clear,
        hasPending: () => pending !== null,
    };
};
