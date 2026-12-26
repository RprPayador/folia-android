import type { ReplayGainMode } from '../types';

// src/services/androidWebAudioPolicy.ts
// Pure policy deciding whether Web Audio should attach to the playback <audio> elements on Android.

export type AndroidWebAudioPolicyInput = {
    isAndroid: boolean;
    equalizerEnabled: boolean;
    replayGainMode: ReplayGainMode;
    automixEnabled: boolean;
    stemMixerEnabled: boolean;
};

/**
 * On Android, keep native <audio> passthrough (hardware offload & larger OS buffers) unless at
 * least one DSP feature requiring Web Audio processing is enabled. Non-Android platforms always
 * attach Web Audio as before.
 */
export const shouldAttachWebAudioOnAndroid = ({
    isAndroid,
    equalizerEnabled,
    replayGainMode,
    automixEnabled,
    stemMixerEnabled,
}: AndroidWebAudioPolicyInput): boolean => {
    if (!isAndroid) return true;
    return equalizerEnabled
        || replayGainMode !== 'off'
        || automixEnabled
        || stemMixerEnabled;
};
