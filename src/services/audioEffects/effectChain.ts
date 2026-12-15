import {
    DEFAULT_AUDIO_EFFECT_SETTINGS,
    isNeutralAudioEffects,
    normalizeAudioEffects,
    type AudioEffectSettings,
} from '../../utils/audioEffects';
import { createBitCrushCurve, createSaturationCurve } from './effectSources';
import { createNoiseBranch } from './noiseBranch';
import { createReverbBranch } from './reverbBranch';
import { createWowBranch } from './wowBranch';
import { dbToLinear, rampParam } from './effectParams';
import { connectAudioEffectNodes, createAudioEffectNodes, disconnectAudioEffectNodes } from './effectNodes';

// src/services/audioEffects/effectChain.ts
// Owns the post-EQ effect chain: cutoff filters, saturation, bit crush, wow/flutter,
// vinyl noise, stereo width, dynamics and reverb, without routing audio through React.

type CreateAudioEffectChainParams = {
    context: AudioContext;
    input: AudioNode;
    output: AudioNode;
    effects: AudioEffectSettings;
    enabled: boolean;
};

export type AudioEffectChain = {
    apply: (effects: AudioEffectSettings, enabled: boolean) => void;
    dispose: () => void;
};

// Creates the effect chain between two existing nodes and returns a handle for later updates.
export const createAudioEffectChain = ({
    context,
    input,
    output,
    effects,
    enabled,
}: CreateAudioEffectChainParams): AudioEffectChain => {
    let engine: {
        nodes: ReturnType<typeof createAudioEffectNodes>;
        reverb: ReturnType<typeof createReverbBranch>;
        noise: ReturnType<typeof createNoiseBranch>;
        wow: ReturnType<typeof createWowBranch>;
    } | null = null;
    let releaseTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let lastDrive = -1;
    let lastCrush = -1;

    const bypass = context.createGain();
    const activeOutput = context.createGain();
    activeOutput.gain.value = 0;
    input.connect(bypass);
    bypass.connect(output);
    activeOutput.connect(output);

    const teardownEngine = () => {
        if (!engine) return;
        engine.wow.dispose();
        engine.noise.dispose();
        engine.reverb.dispose();
        disconnectAudioEffectNodes(engine.nodes, input);
        engine = null;
        lastDrive = -1;
        lastCrush = -1;
    };

    const cancelRelease = () => {
        if (releaseTimer === null) return;
        clearTimeout(releaseTimer);
        releaseTimer = null;
    };

    const ensureEngine = () => {
        cancelRelease();
        if (engine) return engine;
        const nodes = createAudioEffectNodes(context);
        connectAudioEffectNodes(nodes, input, activeOutput);
        engine = {
            nodes,
            reverb: createReverbBranch(context, nodes),
            noise: createNoiseBranch(context, nodes),
            wow: createWowBranch(context, nodes),
        };
        return engine;
    };

    const applyEngine = (active: AudioEffectSettings) => {
        const { nodes, reverb, noise, wow } = ensureEngine();
        rampParam(context, nodes.highpass.frequency, active.highpass);
        rampParam(context, nodes.lowpass.frequency, Math.min(active.lowpass, context.sampleRate * 0.475));
        const filtersNeutral = active.highpass <= DEFAULT_AUDIO_EFFECT_SETTINGS.highpass
            && active.lowpass >= DEFAULT_AUDIO_EFFECT_SETTINGS.lowpass;
        rampParam(context, nodes.filterBypass.gain, filtersNeutral ? 1 : 0);
        rampParam(context, nodes.filterReturn.gain, filtersNeutral ? 0 : 1);

        if (active.drive !== lastDrive) {
            lastDrive = active.drive;
            nodes.drive.curve = createSaturationCurve(active.drive);
            nodes.drive.oversample = active.drive > 0 ? '4x' : 'none';
        }
        if (active.crush !== lastCrush) {
            lastCrush = active.crush;
            nodes.crush.curve = createBitCrushCurve(active.crush);
        }

        wow.set(active.wow);
        noise.set(active.noise);
        reverb.set(active.space);

        const direct = (1 + active.width) / 2;
        const cross = (1 - active.width) / 2;
        rampParam(context, nodes.leftDirect.gain, direct);
        rampParam(context, nodes.rightDirect.gain, direct);
        rampParam(context, nodes.leftCross.gain, cross);
        rampParam(context, nodes.rightCross.gain, cross);

        rampParam(context, nodes.compressor.threshold, -6 - active.punch * 26);
        rampParam(context, nodes.compressor.ratio, 1 + active.punch * 7);
        rampParam(context, nodes.compressor.knee, 30 - active.punch * 18);
        // Compression pulls peaks down, so the makeup stage gives that headroom back.
        // Saturation needs no term here: its transfer curve is already loudness matched.
        rampParam(context, nodes.makeup.gain, dbToLinear(active.punch * 3));
    };

    let hasApplied = false;

    // Maps normalized settings onto every stage; neutral or disabled playback bypasses the graph.
    const apply = (nextEffects: AudioEffectSettings, nextEnabled: boolean) => {
        if (disposed) return;
        const active = nextEnabled ? normalizeAudioEffects(nextEffects) : DEFAULT_AUDIO_EFFECT_SETTINGS;
        const bypassed = isNeutralAudioEffects(active);

        if (bypassed) {
            if (engine) {
                applyEngine(active);
            }
            if (hasApplied) {
                rampParam(context, bypass.gain, 1, 0.02);
                rampParam(context, activeOutput.gain, 0, 0.02);
            } else {
                bypass.gain.value = 1;
                activeOutput.gain.value = 0;
            }
            if (engine) {
                cancelRelease();
                releaseTimer = setTimeout(() => {
                    releaseTimer = null;
                    teardownEngine();
                }, 80);
            }
            hasApplied = true;
            return;
        }

        applyEngine(active);
        if (hasApplied) {
            rampParam(context, bypass.gain, 0, 0.02);
            rampParam(context, activeOutput.gain, 1, 0.02);
        } else {
            bypass.gain.value = 0;
            activeOutput.gain.value = 1;
        }
        hasApplied = true;
    };

    apply(effects, enabled);

    return {
        apply,
        dispose: () => {
            disposed = true;
            cancelRelease();
            teardownEngine();
            try {
                input.disconnect(bypass);
            } catch {
                // The source may already be torn down with the audio context.
            }
            bypass.disconnect();
            activeOutput.disconnect();
        },
    };
};
