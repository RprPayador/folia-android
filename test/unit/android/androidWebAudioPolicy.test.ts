import { describe, expect, it } from 'vitest';
import { shouldAttachWebAudioOnAndroid } from '@/services/androidWebAudioPolicy';
import type { ReplayGainMode } from '@/types';

// test/unit/android/androidWebAudioPolicy.test.ts
// Covers the full platform × DSP switch matrix for Android on-demand Web Audio attachment.

describe('shouldAttachWebAudioOnAndroid', () => {
    const replayGainModes: ReplayGainMode[] = ['off', 'track', 'album', 'auto'];

    it('always attaches Web Audio on non-Android platforms regardless of DSP switches', () => {
        for (const equalizerEnabled of [false, true]) {
            for (const replayGainMode of replayGainModes) {
                for (const automixEnabled of [false, true]) {
                    for (const stemMixerEnabled of [false, true]) {
                        expect(shouldAttachWebAudioOnAndroid({
                            isAndroid: false,
                            equalizerEnabled,
                            replayGainMode,
                            automixEnabled,
                            stemMixerEnabled,
                        })).toBe(true);
                    }
                }
            }
        }
    });

    it('skips Web Audio on Android when all four DSP features are off', () => {
        expect(shouldAttachWebAudioOnAndroid({
            isAndroid: true,
            equalizerEnabled: false,
            replayGainMode: 'off',
            automixEnabled: false,
            stemMixerEnabled: false,
        })).toBe(false);
    });

    it('attaches Web Audio on Android whenever any single DSP feature is enabled', () => {
        expect(shouldAttachWebAudioOnAndroid({
            isAndroid: true,
            equalizerEnabled: true,
            replayGainMode: 'off',
            automixEnabled: false,
            stemMixerEnabled: false,
        })).toBe(true);

        for (const replayGainMode of ['track', 'album', 'auto'] as const) {
            expect(shouldAttachWebAudioOnAndroid({
                isAndroid: true,
                equalizerEnabled: false,
                replayGainMode,
                automixEnabled: false,
                stemMixerEnabled: false,
            }), `replayGainMode=${replayGainMode}`).toBe(true);
        }

        expect(shouldAttachWebAudioOnAndroid({
            isAndroid: true,
            equalizerEnabled: false,
            replayGainMode: 'off',
            automixEnabled: true,
            stemMixerEnabled: false,
        })).toBe(true);

        expect(shouldAttachWebAudioOnAndroid({
            isAndroid: true,
            equalizerEnabled: false,
            replayGainMode: 'off',
            automixEnabled: false,
            stemMixerEnabled: true,
        })).toBe(true);
    });
});
