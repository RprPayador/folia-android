import type { AndroidAudioInterruptionEvent } from '../utils/androidRuntime';

// Tracks passive Android audio interruptions (calls, external playback, becoming noisy) for playback coordination.

const BECOMING_NOISY_RETRY_BLOCK_WINDOW_MS = 10_000;
const ATTEMPT_CLOCK_SKEW_TOLERANCE_MS = 1_000;

let lastEventSeq = 0;
let externalInterruptionActive = false;
let externalInterruptionKind: AndroidAudioInterruptionEvent['kind'] = 'none';
let lastBecomingNoisyAtMs = 0;
let transientInterruptionResumePending = false;
const listeners = new Set<(event: AndroidAudioInterruptionEvent) => void>();

export const recordAndroidAudioInterruption = (
    event: AndroidAudioInterruptionEvent,
    nowMs = Date.now(),
): boolean => {
    const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? event.seq : 0;
    if (seq > 0 && seq <= lastEventSeq) {
        return false;
    }
    if (seq > 0) {
        lastEventSeq = seq;
    }

    if (event.phase === 'noisy' || event.kind === 'becoming_noisy') {
        lastBecomingNoisyAtMs = nowMs;
        transientInterruptionResumePending = false;
    } else {
        externalInterruptionActive = event.active;
        externalInterruptionKind = event.active ? event.kind : 'none';
    }

    for (const listener of listeners) {
        listener(event);
    }
    return true;
};

export const isExternalTransientInterruptionActive = (): boolean => externalInterruptionActive;

export const getExternalInterruptionKind = (): AndroidAudioInterruptionEvent['kind'] => externalInterruptionKind;

export const getLastBecomingNoisyAtMs = (): number => lastBecomingNoisyAtMs;

export const shouldBlockBackgroundAutoRetry = (
    attemptStartedAtMs?: number,
    nowMs = Date.now(),
): boolean => {
    if (externalInterruptionActive) {
        return true;
    }
    if (lastBecomingNoisyAtMs > 0) {
        if (typeof attemptStartedAtMs === 'number' && attemptStartedAtMs > 0) {
            if (lastBecomingNoisyAtMs >= attemptStartedAtMs - ATTEMPT_CLOCK_SKEW_TOLERANCE_MS) {
                return true;
            }
        }
        if (nowMs - lastBecomingNoisyAtMs <= BECOMING_NOISY_RETRY_BLOCK_WINDOW_MS) {
            return true;
        }
    }
    return false;
};

export const markTransientInterruptionPause = (): void => {
    transientInterruptionResumePending = true;
};

export const hasPendingTransientInterruptionResume = (): boolean => transientInterruptionResumePending;

export const consumeTransientInterruptionResume = (): boolean => {
    if (!transientInterruptionResumePending) {
        return false;
    }
    transientInterruptionResumePending = false;
    return true;
};

export const clearTransientInterruptionResume = (): void => {
    transientInterruptionResumePending = false;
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
    lastEventSeq = 0;
    externalInterruptionActive = false;
    externalInterruptionKind = 'none';
    lastBecomingNoisyAtMs = 0;
    transientInterruptionResumePending = false;
    listeners.clear();
};
