import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    clearTransientInterruptionResume,
    consumeTransientInterruptionResume,
    getExternalInterruptionKind,
    hasPendingTransientInterruptionResume,
    isExternalTransientInterruptionActive,
    markTransientInterruptionPause,
    recordAndroidAudioInterruption,
    resetAndroidAudioInterruptionStateForTests,
    shouldBlockBackgroundAutoRetry,
} from '@/services/androidAudioInterruption';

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

    it('consumes transient interruption resume once and cancels on explicit pause', () => {
        markTransientInterruptionPause();
        expect(consumeTransientInterruptionResume()).toBe(true);
        expect(consumeTransientInterruptionResume()).toBe(false);

        markTransientInterruptionPause();
        clearTransientInterruptionResume();
        expect(consumeTransientInterruptionResume()).toBe(false);
    });
});
