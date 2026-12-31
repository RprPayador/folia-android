import type { AndroidAudioInterruptionEvent } from '../platform/runtime';

// Tracks passive Android audio interruptions (calls, external playback, becoming noisy) for playback coordination.

const BECOMING_NOISY_RETRY_BLOCK_WINDOW_MS = 10_000;
const EXTERNAL_MEDIA_CONFLICT_RETRY_BLOCK_WINDOW_MS = 10_000;
const NON_USER_PAUSE_RETROACTIVE_WINDOW_MS = 1_500;
const ATTEMPT_CLOCK_SKEW_TOLERANCE_MS = 1_000;
export const TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS = 30 * 60 * 1000;

let lastServiceGeneration = 0;
let lastEventSeq = 0;
let externalInterruptionActive = false;
let externalInterruptionKind: AndroidAudioInterruptionEvent['kind'] = 'none';
let lastBecomingNoisyAtMs = 0;
let lastExternalMediaConflictAtMs = 0;
let lastNonUserPauseAtMs = 0;
let transientInterruptionResumePending = false;
let transientInterruptionMarkedAtMs = 0;
const listeners = new Set<(event: AndroidAudioInterruptionEvent) => void>();

export interface RecordAndroidAudioInterruptionOptions {
    explicitPauseAtMs?: number;
}

const isTransientInterruptionKind = (kind: AndroidAudioInterruptionEvent['kind']): boolean => (
    kind === 'call' || kind === 'external_playback'
);

const resolvePulseEventTimestampMs = (
    eventTimestampMs: number | undefined,
    fallbackNowMs: number,
): number => (
    typeof eventTimestampMs === 'number'
    && Number.isFinite(eventTimestampMs)
    && eventTimestampMs > 0
        ? Math.trunc(eventTimestampMs)
        : fallbackNowMs
);

const isWithinRetryBlockWindow = (
    eventAtMs: number,
    windowMs: number,
    attemptStartedAtMs: number | undefined,
    nowMs: number,
): boolean => {
    if (eventAtMs <= 0) {
        return false;
    }
    if (typeof attemptStartedAtMs === 'number' && attemptStartedAtMs > 0) {
        if (eventAtMs >= attemptStartedAtMs - ATTEMPT_CLOCK_SKEW_TOLERANCE_MS) {
            return true;
        }
    }
    return nowMs - eventAtMs <= windowMs;
};

export const recordAndroidAudioInterruption = (
    event: AndroidAudioInterruptionEvent,
    nowMs = Date.now(),
    options?: RecordAndroidAudioInterruptionOptions,
): boolean => {
    const serviceGeneration = typeof event.serviceGeneration === 'number'
        && Number.isFinite(event.serviceGeneration)
        && event.serviceGeneration > 0
        ? Math.trunc(event.serviceGeneration)
        : 0;
    const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) && event.seq > 0
        ? Math.trunc(event.seq)
        : 0;

    if (serviceGeneration > 0) {
        if (serviceGeneration < lastServiceGeneration) {
            return false;
        }
        if (serviceGeneration > lastServiceGeneration) {
            lastServiceGeneration = serviceGeneration;
            lastEventSeq = 0;
        }
    }
    if (seq > 0 && seq <= lastEventSeq) {
        return false;
    }
    if (seq > 0) {
        lastEventSeq = seq;
    }

    if (event.phase === 'noisy' || event.kind === 'becoming_noisy') {
        const eventAtMs = resolvePulseEventTimestampMs(event.timestampMs, nowMs);
        if (nowMs - eventAtMs > BECOMING_NOISY_RETRY_BLOCK_WINDOW_MS) {
            return false;
        }
        lastBecomingNoisyAtMs = Math.max(lastBecomingNoisyAtMs, eventAtMs);
        transientInterruptionResumePending = false;
        transientInterruptionMarkedAtMs = 0;
        lastNonUserPauseAtMs = 0;
    } else if (event.phase === 'conflict' || event.kind === 'external_media_conflict') {
        const eventAtMs = resolvePulseEventTimestampMs(event.timestampMs, nowMs);
        if (nowMs - eventAtMs > EXTERNAL_MEDIA_CONFLICT_RETRY_BLOCK_WINDOW_MS) {
            return false;
        }
        lastExternalMediaConflictAtMs = Math.max(lastExternalMediaConflictAtMs, eventAtMs);
        transientInterruptionResumePending = false;
        transientInterruptionMarkedAtMs = 0;
        lastNonUserPauseAtMs = 0;
    } else {
        externalInterruptionActive = event.active;
        externalInterruptionKind = event.active ? event.kind : 'none';
        if (event.phase === 'began' && event.active && isTransientInterruptionKind(event.kind)) {
            if (lastNonUserPauseAtMs > 0) {
                const elapsedSincePauseMs = nowMs - lastNonUserPauseAtMs;
                const explicitPauseAtMs = options?.explicitPauseAtMs ?? 0;
                const explicitlyPausedAfter = explicitPauseAtMs > 0 && explicitPauseAtMs >= lastNonUserPauseAtMs;
                if (
                    !explicitlyPausedAfter
                    && elapsedSincePauseMs >= -ATTEMPT_CLOCK_SKEW_TOLERANCE_MS
                    && elapsedSincePauseMs <= NON_USER_PAUSE_RETROACTIVE_WINDOW_MS
                ) {
                    transientInterruptionResumePending = true;
                    transientInterruptionMarkedAtMs = nowMs > 0 ? nowMs : 0;
                }
                lastNonUserPauseAtMs = 0;
            }
        } else if (event.phase === 'ended' && !event.active && transientInterruptionResumePending) {
            const explicitPauseAtMs = options?.explicitPauseAtMs ?? 0;
            const explicitlyPausedAfter = explicitPauseAtMs > 0
                && transientInterruptionMarkedAtMs > 0
                && explicitPauseAtMs >= transientInterruptionMarkedAtMs;
            const resumeWindowExpired = transientInterruptionMarkedAtMs > 0
                && nowMs - transientInterruptionMarkedAtMs > TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS;
            if (explicitlyPausedAfter || resumeWindowExpired) {
                transientInterruptionResumePending = false;
                transientInterruptionMarkedAtMs = 0;
            }
            lastNonUserPauseAtMs = 0;
        }
    }

    for (const listener of listeners) {
        listener(event);
    }
    return true;
};

export const isExternalTransientInterruptionActive = (): boolean => externalInterruptionActive;

export const getExternalInterruptionKind = (): AndroidAudioInterruptionEvent['kind'] => externalInterruptionKind;

export const getLastBecomingNoisyAtMs = (): number => lastBecomingNoisyAtMs;

export const getLastExternalMediaConflictAtMs = (): number => lastExternalMediaConflictAtMs;

export const clearExternalMediaConflictBlock = (): void => {
    lastExternalMediaConflictAtMs = 0;
};

export const noteNonUserAudioPause = (nowMs = Date.now()): void => {
    lastNonUserPauseAtMs = nowMs > 0 ? nowMs : 0;
};

export const clearNonUserAudioPause = (): void => {
    lastNonUserPauseAtMs = 0;
};

export const getLastNonUserAudioPauseAtMs = (): number => lastNonUserPauseAtMs;

export const isNonTransientAutoRetryBlocked = (
    attemptStartedAtMs?: number,
    nowMs = Date.now(),
): boolean => (
    isWithinRetryBlockWindow(lastBecomingNoisyAtMs, BECOMING_NOISY_RETRY_BLOCK_WINDOW_MS, attemptStartedAtMs, nowMs)
    || isWithinRetryBlockWindow(
        lastExternalMediaConflictAtMs,
        EXTERNAL_MEDIA_CONFLICT_RETRY_BLOCK_WINDOW_MS,
        attemptStartedAtMs,
        nowMs,
    )
);

export const shouldBlockBackgroundAutoRetry = (
    attemptStartedAtMs?: number,
    nowMs = Date.now(),
): boolean => {
    if (externalInterruptionActive) {
        return true;
    }
    return isNonTransientAutoRetryBlocked(attemptStartedAtMs, nowMs);
};

export const markTransientInterruptionPause = (nowMs = Date.now()): void => {
    transientInterruptionResumePending = true;
    transientInterruptionMarkedAtMs = nowMs > 0 ? nowMs : 0;
    lastNonUserPauseAtMs = 0;
};

export const hasPendingTransientInterruptionResume = (): boolean => transientInterruptionResumePending;

export const consumeTransientInterruptionResume = (
    nowMs?: number,
    options?: RecordAndroidAudioInterruptionOptions,
): boolean => {
    if (!transientInterruptionResumePending) {
        return false;
    }
    const markedAtMs = transientInterruptionMarkedAtMs;
    transientInterruptionResumePending = false;
    transientInterruptionMarkedAtMs = 0;
    lastNonUserPauseAtMs = 0;
    const explicitPauseAtMs = options?.explicitPauseAtMs ?? 0;
    if (explicitPauseAtMs > 0 && markedAtMs > 0 && explicitPauseAtMs >= markedAtMs) {
        return false;
    }
    if (
        typeof nowMs === 'number'
        && Number.isFinite(nowMs)
        && markedAtMs > 0
        && nowMs - markedAtMs > TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS
    ) {
        return false;
    }
    return true;
};

export const clearTransientInterruptionResume = (): void => {
    transientInterruptionResumePending = false;
    transientInterruptionMarkedAtMs = 0;
    lastNonUserPauseAtMs = 0;
};

export const subscribeAndroidAudioInterruption = (
    listener: (event: AndroidAudioInterruptionEvent) => void,
): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const resetAndroidAudioInterruptionStateForTests = (): void => {
    lastServiceGeneration = 0;
    lastEventSeq = 0;
    externalInterruptionActive = false;
    externalInterruptionKind = 'none';
    lastBecomingNoisyAtMs = 0;
    lastExternalMediaConflictAtMs = 0;
    lastNonUserPauseAtMs = 0;
    transientInterruptionResumePending = false;
    transientInterruptionMarkedAtMs = 0;
    listeners.clear();
};
