import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    clearExternalMediaConflictBlock,
    clearTransientInterruptionResume,
    consumeTransientInterruptionResume,
    getExternalInterruptionKind,
    getLastBecomingNoisyAtMs,
    getLastExternalMediaConflictAtMs,
    getLastNonUserAudioPauseAtMs,
    hasPendingTransientInterruptionResume,
    isExternalTransientInterruptionActive,
    isNonTransientAutoRetryBlocked,
    markTransientInterruptionPause,
    noteNonUserAudioPause,
    recordAndroidAudioInterruption,
    resetAndroidAudioInterruptionStateForTests,
    shouldBlockBackgroundAutoRetry,
    TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS,
} from '@/services/androidAudioInterruption';
import { noteExplicitResumeIntent } from '@/services/playbackFade';

// test/unit/android/androidAudioInterruption.test.ts

describe('androidAudioInterruption service', () => {
    beforeEach(() => {
        resetAndroidAudioInterruptionStateForTests();
    });

    afterEach(() => {
        resetAndroidAudioInterruptionStateForTests();
    });

    it('deduplicates events by seq and tracks external transient interruptions', () => {
        expect(isExternalTransientInterruptionActive()).toBe(false);
        expect(shouldBlockBackgroundAutoRetry(1000, 1500)).toBe(false);

        expect(recordAndroidAudioInterruption({
            seq: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 2000)).toBe(true);

        expect(isExternalTransientInterruptionActive()).toBe(true);
        expect(getExternalInterruptionKind()).toBe('call');
        expect(shouldBlockBackgroundAutoRetry(1000, 2500)).toBe(true);

        // Duplicate seq is ignored
        expect(recordAndroidAudioInterruption({
            seq: 1,
            active: false,
            phase: 'ended',
            kind: 'call',
        }, 2600)).toBe(false);
        expect(isExternalTransientInterruptionActive()).toBe(true);

        // Next seq ends interruption
        expect(recordAndroidAudioInterruption({
            seq: 2,
            active: false,
            phase: 'ended',
            kind: 'call',
        }, 3000)).toBe(true);
        expect(isExternalTransientInterruptionActive()).toBe(false);
        expect(shouldBlockBackgroundAutoRetry(1000, 3500)).toBe(false);
    });

    it('advances serviceGeneration watermark across service restarts while rejecting stale generations', () => {
        expect(recordAndroidAudioInterruption({
            seq: 10,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 1000)).toBe(true);

        // Duplicate from second channel in same generation is deduplicated.
        expect(recordAndroidAudioInterruption({
            seq: 10,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 1010)).toBe(false);

        // Newer serviceGeneration resets seq watermark so even a smaller seq is accepted.
        expect(recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 2,
            active: false,
            phase: 'noisy',
            kind: 'becoming_noisy',
        }, 2000)).toBe(true);
        expect(shouldBlockBackgroundAutoRetry(1800, 2100)).toBe(true);

        // Duplicate in generation 2 is still deduplicated.
        expect(recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 2,
            active: false,
            phase: 'noisy',
            kind: 'becoming_noisy',
        }, 2010)).toBe(false);

        // Delayed event from older generation 1 is ignored even with a higher seq.
        expect(recordAndroidAudioInterruption({
            seq: 99,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 2020)).toBe(false);

        // Initial idle snapshot (seq=0, serviceGeneration=0) is accepted without overwriting watermarks.
        expect(recordAndroidAudioInterruption({
            seq: 0,
            serviceGeneration: 0,
            active: false,
            phase: 'idle',
            kind: 'none',
        }, 2030)).toBe(true);
        expect(recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 2,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 2040)).toBe(false);
    });

    it('blocks background auto-retry after becoming_noisy and clears pending transient resume', () => {
        markTransientInterruptionPause();
        expect(hasPendingTransientInterruptionResume()).toBe(true);

        recordAndroidAudioInterruption({
            seq: 5,
            active: false,
            phase: 'noisy',
            kind: 'becoming_noisy',
        }, 5000);

        expect(hasPendingTransientInterruptionResume()).toBe(false);
        expect(shouldBlockBackgroundAutoRetry(4500, 5200)).toBe(true);
        // Outside the noisy guard window and for a newer attempt
        expect(shouldBlockBackgroundAutoRetry(20_000, 20_500)).toBe(false);
    });

    it('retroactively marks transient interruption resume when non-user pause precedes phase began', () => {
        noteNonUserAudioPause(1000);
        expect(getLastNonUserAudioPauseAtMs()).toBe(1000);

        // Native phase: 'began' arrives 300ms after <audio> onPause.
        expect(recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 1300, { explicitPauseAtMs: 0 })).toBe(true);
        expect(hasPendingTransientInterruptionResume()).toBe(true);
        expect(getLastNonUserAudioPauseAtMs()).toBe(0);

        // When call ends, auto-resume triggers once.
        expect(recordAndroidAudioInterruption({
            seq: 2,
            serviceGeneration: 1,
            active: false,
            phase: 'ended',
            kind: 'call',
        }, 5000)).toBe(true);
        expect(consumeTransientInterruptionResume()).toBe(true);
        expect(consumeTransientInterruptionResume()).toBe(false);
    });

    it('does not retroactively mark resume if explicit pause, becoming_noisy, or window expiry occurred', () => {
        // Explicit pause after non-user pause suppresses retroactive resume.
        noteNonUserAudioPause(1000);
        recordAndroidAudioInterruption({
            seq: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 1300, { explicitPauseAtMs: 1100 });
        expect(hasPendingTransientInterruptionResume()).toBe(false);

        // becoming_noisy clears non-user pause before late phase: 'began'.
        noteNonUserAudioPause(2000);
        recordAndroidAudioInterruption({
            seq: 2,
            active: false,
            phase: 'noisy',
            kind: 'becoming_noisy',
        }, 2100);
        recordAndroidAudioInterruption({
            seq: 3,
            active: true,
            phase: 'began',
            kind: 'external_playback',
        }, 2300);
        expect(hasPendingTransientInterruptionResume()).toBe(false);

        // Outside the 1500ms retroactive window does not mark resume.
        noteNonUserAudioPause(3000);
        recordAndroidAudioInterruption({
            seq: 4,
            active: true,
            phase: 'began',
            kind: 'call',
        }, 5000);
        expect(hasPendingTransientInterruptionResume()).toBe(false);
    });

    it('blocks background auto-retry on external_media_conflict without enabling transient auto-resume', () => {
        markTransientInterruptionPause();
        noteNonUserAudioPause(4000);

        expect(recordAndroidAudioInterruption({
            seq: 10,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
        }, 4200)).toBe(true);

        expect(isExternalTransientInterruptionActive()).toBe(false);
        expect(hasPendingTransientInterruptionResume()).toBe(false);
        expect(getLastNonUserAudioPauseAtMs()).toBe(0);
        expect(getLastExternalMediaConflictAtMs()).toBe(4200);
        expect(shouldBlockBackgroundAutoRetry(4000, 4400)).toBe(true);
        expect(shouldBlockBackgroundAutoRetry(20_000, 20_500)).toBe(false);
    });

    it('consumes transient interruption resume once and cancels on explicit pause', () => {
        markTransientInterruptionPause();
        expect(consumeTransientInterruptionResume()).toBe(true);
        expect(consumeTransientInterruptionResume()).toBe(false);

        markTransientInterruptionPause();
        clearTransientInterruptionResume();
        expect(consumeTransientInterruptionResume()).toBe(false);
    });

    it('separates non-transient retry blocking from active transient interruptions', () => {
        expect(isNonTransientAutoRetryBlocked(1000, 1500)).toBe(false);

        // Active transient interruption blocks background auto-retry, but is NOT a non-transient block.
        recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'external_playback',
        }, 2000);
        expect(isExternalTransientInterruptionActive()).toBe(true);
        expect(isNonTransientAutoRetryBlocked(1500, 2100)).toBe(false);
        expect(shouldBlockBackgroundAutoRetry(1500, 2100)).toBe(true);

        // markTransientInterruptionPause stays pending until becoming_noisy clears it.
        markTransientInterruptionPause();
        expect(hasPendingTransientInterruptionResume()).toBe(true);

        recordAndroidAudioInterruption({
            seq: 2,
            serviceGeneration: 1,
            active: true,
            phase: 'noisy',
            kind: 'becoming_noisy',
            timestampMs: 2500,
        }, 2600);
        expect(hasPendingTransientInterruptionResume()).toBe(false);
        expect(isNonTransientAutoRetryBlocked(2000, 2700)).toBe(true);
        expect(shouldBlockBackgroundAutoRetry(2000, 2700)).toBe(true);
        // After 10s window expires for a newer attempt, non-transient block clears while transient interruption remains.
        expect(isNonTransientAutoRetryBlocked(15_000, 15_500)).toBe(false);
        expect(shouldBlockBackgroundAutoRetry(15_000, 15_500)).toBe(true);
    });

    it('uses original event.timestampMs and ignores expired noisy/conflict pulses older than 10s', () => {
        markTransientInterruptionPause();
        expect(hasPendingTransientInterruptionResume()).toBe(true);

        // Historical conflict pulse from 15s ago (e.g., stale snapshot on remount) must not block or clear resume.
        expect(recordAndroidAudioInterruption({
            seq: 10,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: 5_000,
        }, 20_000)).toBe(false);
        expect(getLastExternalMediaConflictAtMs()).toBe(0);
        expect(hasPendingTransientInterruptionResume()).toBe(true);
        expect(isNonTransientAutoRetryBlocked(19_500, 20_000)).toBe(false);
        expect(shouldBlockBackgroundAutoRetry(19_500, 20_000)).toBe(false);

        // Historical becoming_noisy pulse from 12s ago also must not block or clear resume.
        expect(recordAndroidAudioInterruption({
            seq: 11,
            serviceGeneration: 1,
            active: false,
            phase: 'noisy',
            kind: 'becoming_noisy',
            timestampMs: 8_000,
        }, 20_001)).toBe(false);
        expect(hasPendingTransientInterruptionResume()).toBe(true);
        expect(isNonTransientAutoRetryBlocked(19_500, 20_001)).toBe(false);

        // Fresh conflict pulse within 10s records its original timestampMs (not nowMs) so the 10s window expires on schedule.
        expect(recordAndroidAudioInterruption({
            seq: 12,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: 18_000,
        }, 22_000)).toBe(true);
        expect(getLastExternalMediaConflictAtMs()).toBe(18_000);
        expect(hasPendingTransientInterruptionResume()).toBe(false);
        expect(isNonTransientAutoRetryBlocked(22_500, 27_500)).toBe(true);
        // At 28_500ms, 10.5s have elapsed since original timestampMs=18_000 (even though only 6.5s since nowMs=22_000).
        expect(isNonTransientAutoRetryBlocked(28_200, 28_500)).toBe(false);
    });

    it('supports long transient interruptions within max resume window and expires stale ones or explicit pauses', () => {
        // 1. Long call (> 120s, e.g., 5 minutes) within TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS still resumes.
        const startMs = 10_000;
        recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, startMs);
        markTransientInterruptionPause(startMs + 50);
        expect(hasPendingTransientInterruptionResume()).toBe(true);

        const fiveMinutesLater = startMs + 5 * 60 * 1000;
        recordAndroidAudioInterruption({
            seq: 2,
            serviceGeneration: 1,
            active: false,
            phase: 'ended',
            kind: 'call',
        }, fiveMinutesLater);
        expect(hasPendingTransientInterruptionResume()).toBe(true);
        expect(consumeTransientInterruptionResume(fiveMinutesLater + 100)).toBe(true);
        expect(consumeTransientInterruptionResume(fiveMinutesLater + 200)).toBe(false);

        // 2. Interruption exceeding TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS expires on ended and does not resume.
        const longStartMs = 1_000_000;
        recordAndroidAudioInterruption({
            seq: 3,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, longStartMs);
        markTransientInterruptionPause(longStartMs + 50);

        const pastWindowMs = longStartMs + TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS + 1_000;
        recordAndroidAudioInterruption({
            seq: 4,
            serviceGeneration: 1,
            active: false,
            phase: 'ended',
            kind: 'call',
        }, pastWindowMs);
        expect(hasPendingTransientInterruptionResume()).toBe(false);
        expect(consumeTransientInterruptionResume(pastWindowMs)).toBe(false);

        // 3. Direct consumeTransientInterruptionResume(nowMs) also rejects expired marks.
        markTransientInterruptionPause(2_000_000);
        expect(consumeTransientInterruptionResume(2_000_000 + TRANSIENT_INTERRUPTION_MAX_RESUME_WINDOW_MS + 1)).toBe(false);

        // 4. Explicit pause after mark suppresses resume on ended.
        const pauseTestStart = 3_000_000;
        recordAndroidAudioInterruption({
            seq: 5,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
        }, pauseTestStart);
        markTransientInterruptionPause(pauseTestStart + 50);
        recordAndroidAudioInterruption({
            seq: 6,
            serviceGeneration: 1,
            active: false,
            phase: 'ended',
            kind: 'call',
        }, pauseTestStart + 30_000, { explicitPauseAtMs: pauseTestStart + 10_000 });
        expect(hasPendingTransientInterruptionResume()).toBe(false);
        expect(consumeTransientInterruptionResume(pauseTestStart + 30_000)).toBe(false);
    });

    it('clears external_media_conflict block via clearExternalMediaConflictBlock without clearing becoming_noisy or seq watermarks', () => {
        expect(recordAndroidAudioInterruption({
            seq: 10,
            serviceGeneration: 2,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: 5_000,
        }, 5_100)).toBe(true);
        expect(getLastExternalMediaConflictAtMs()).toBe(5_000);
        expect(isNonTransientAutoRetryBlocked(5_200, 6_000)).toBe(true);

        clearExternalMediaConflictBlock();
        expect(getLastExternalMediaConflictAtMs()).toBe(0);
        expect(isNonTransientAutoRetryBlocked(5_200, 6_000)).toBe(false);
        expect(shouldBlockBackgroundAutoRetry(5_200, 6_000)).toBe(false);

        // Watermarks are preserved: duplicate seq=10 in generation 2 and stale generation 1 are still rejected.
        expect(recordAndroidAudioInterruption({
            seq: 10,
            serviceGeneration: 2,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: 6_100,
        }, 6_100)).toBe(false);
        expect(recordAndroidAudioInterruption({
            seq: 99,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: 6_200,
        }, 6_200)).toBe(false);

        // becoming_noisy timestamp is preserved when clearing external_media_conflict.
        expect(recordAndroidAudioInterruption({
            seq: 11,
            serviceGeneration: 2,
            active: false,
            phase: 'noisy',
            kind: 'becoming_noisy',
            timestampMs: 7_000,
        }, 7_100)).toBe(true);
        expect(recordAndroidAudioInterruption({
            seq: 12,
            serviceGeneration: 2,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: 7_200,
        }, 7_200)).toBe(true);

        clearExternalMediaConflictBlock();
        expect(getLastExternalMediaConflictAtMs()).toBe(0);
        expect(getLastBecomingNoisyAtMs()).toBe(7_000);
        expect(isNonTransientAutoRetryBlocked(7_100, 7_500)).toBe(true);
    });

    it('clears external_media_conflict block when noteExplicitResumeIntent is called', () => {
        expect(recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: 10_000,
        }, 10_100)).toBe(true);
        expect(isNonTransientAutoRetryBlocked(10_200, 10_500)).toBe(true);

        noteExplicitResumeIntent();
        expect(getLastExternalMediaConflictAtMs()).toBe(0);
        expect(isNonTransientAutoRetryBlocked(10_200, 10_500)).toBe(false);
    });
});
