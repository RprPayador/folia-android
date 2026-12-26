import type { MutableRefObject } from 'react';
import { AUDIO_EQUALIZER_BANDS, audioEqualizerBandShape, type AudioEqualizerSettings } from '../utils/audioEqualizer';
import type { AudioEqualizerChangeOrigin } from '../utils/audioEqualizerModCurve';

// src/services/audioEqualizerGraph.ts
// Owns the Web Audio filter chain without introducing React updates into the audio path.

type ConnectAudioEqualizerGraphParams = {
    context: AudioContext;
    input: AudioNode;
    output: AudioNode;
    nodesRef: MutableRefObject<BiquadFilterNode[]>;
    settings: AudioEqualizerSettings;
};

const resolveFilterFrequency = (context: AudioContext, frequency: number) => (
    Math.min(frequency, context.sampleRate * 0.475)
);

export type AudioEqualizerGraph = {
    apply: (settings: AudioEqualizerSettings, timeConstant?: number) => void;
    isBypassed: () => boolean;
    dispose: () => void;
};

const safeDisconnect = (from: AudioNode, to?: AudioNode) => {
    if (typeof from.disconnect !== 'function') return;
    try {
        if (to) from.disconnect(to);
        else from.disconnect();
    } catch {
        // Node may already be disconnected or torn down with the audio context.
    }
};

// Creates the ten-band filter chain with a true bypass path so disabled EQ does not process audio.
export const connectAudioEqualizerGraph = ({
    context,
    input,
    output,
    nodesRef,
    settings,
}: ConnectAudioEqualizerGraphParams): AudioEqualizerGraph => {
    const nodes = AUDIO_EQUALIZER_BANDS.map((band, index) => {
        const filter = context.createBiquadFilter();
        filter.type = audioEqualizerBandShape(index);
        filter.frequency.value = resolveFilterFrequency(context, band.frequency);
        filter.Q.value = 1.4;
        filter.gain.value = settings.enabled ? settings.gains[index] : 0;
        return filter;
    });

    nodesRef.current = nodes;
    let chainLinked = false;
    let active = false;
    let bypassedConnected = false;
    let disposed = false;

    const ensureChainLinked = () => {
        if (chainLinked || nodes.length === 0) return;
        for (let index = 0; index < nodes.length - 1; index += 1) {
            nodes[index].connect(nodes[index + 1]);
        }
        chainLinked = true;
    };

    const engage = () => {
        if (active || nodes.length === 0) return;
        ensureChainLinked();
        input.connect(nodes[0]);
        nodes[nodes.length - 1].connect(output);
        if (bypassedConnected) {
            safeDisconnect(input, output);
            bypassedConnected = false;
        }
        active = true;
    };

    const bypass = () => {
        if (!bypassedConnected) {
            input.connect(output);
            bypassedConnected = true;
        }
        if (active && nodes.length > 0) {
            safeDisconnect(input, nodes[0]);
            safeDisconnect(nodes[nodes.length - 1], output);
            active = false;
        }
    };

    if (settings.enabled) {
        engage();
    } else {
        bypass();
    }

    return {
        apply: (nextSettings, timeConstant) => {
            if (disposed) return;
            if (nextSettings.enabled) {
                applyAudioEqualizerSettings(context, nodes, nextSettings, timeConstant);
                engage();
            } else {
                bypass();
                applyAudioEqualizerSettings(context, nodes, nextSettings, timeConstant);
            }
        },
        isBypassed: () => !active,
        dispose: () => {
            if (disposed) return;
            disposed = true;
            if (bypassedConnected) {
                safeDisconnect(input, output);
                bypassedConnected = false;
            }
            if (active && nodes.length > 0) {
                safeDisconnect(input, nodes[0]);
                safeDisconnect(nodes[nodes.length - 1], output);
                active = false;
            }
            nodes.forEach((node) => safeDisconnect(node));
            chainLinked = false;
        },
    };
};

/** The time constant of a change that is not a mod's: a slider commit, a preset, the switch. */
const EQUALIZER_TIME_CONSTANT_SECONDS = 0.015;

/**
 * The time constant a mod's gains glide in with (Folium 1.7 `folium.equalizer`): about a second to arrive,
 * so a curve a mod puts in place between songs or after a blend does not jump.
 */
export const MOD_EQUALIZER_GLIDE_SECONDS = 0.25;

// Smoothly applies discrete slider commits while keeping React out of the audio processing loop.
export const applyAudioEqualizerSettings = (
    context: AudioContext,
    nodes: BiquadFilterNode[],
    settings: AudioEqualizerSettings,
    timeConstant = EQUALIZER_TIME_CONSTANT_SECONDS,
) => {
    nodes.forEach((filter, index) => {
        const nextGain = settings.enabled ? (settings.gains[index] ?? 0) : 0;
        filter.gain.cancelScheduledValues(context.currentTime);
        filter.gain.setTargetAtTime(nextGain, context.currentTime, timeConstant);
    });
};

/**
 * How a change of the equalizer reaches the sound. A mod's change waits while an automix blend can be heard
 * (the effect chain switches at once, and mid-blend it would change both songs' sound: the equalizer sits
 * after the mix point) and glides its gains in; every other change (the listener's, a command's, the host's)
 * is applied at once, as before. An origin that is not given reads as not a mod's.
 */
export const planAudioEqualizerApply = ({ origin, transitionAudible }: {
    origin: AudioEqualizerChangeOrigin | undefined;
    transitionAudible: boolean;
}): { defer: boolean; timeConstant: number } => (
    origin?.kind === 'mod'
        ? { defer: transitionAudible, timeConstant: MOD_EQUALIZER_GLIDE_SECONDS }
        : { defer: false, timeConstant: EQUALIZER_TIME_CONSTANT_SECONDS }
);
