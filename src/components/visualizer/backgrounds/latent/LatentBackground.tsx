import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getShaderColorFromString, type PaperShaderElement } from '@paper-design/shaders';
import { Dithering, MeshGradient } from '@paper-design/shaders-react';
import type { MotionValue } from 'framer-motion';
import {
    DEFAULT_LATENT_BACKGROUND_TUNING,
    type AudioBands,
    type LatentBackgroundColorSource,
    type LatentBackgroundDisplayMode,
    type LatentBackgroundTuning,
    type Theme,
} from '../../../../types';
import { isAndroidRuntime } from '../../../../platform/runtime';
import { hasExplicitStoredLatentDisplayMode } from './tuning';
import { extractRepresentativeColors } from '../../../../utils/colorExtractor';
import { getSizedCoverUrl } from '../../../../utils/coverUrl';
import { updatePaperShaderUniforms } from '../../../../utils/paperShaderUniforms';
import { createPaperShaderReleaseRef, PAPER_SHADER_CONTEXT_ATTRIBUTES } from '../../../../utils/paperShaderContext';
import { useFirstFrameDrawn } from '../../styleTransition/firstFrame';
import { createColorBlender, type ColorBlender } from '../useBlendedColors';
import { beatImpact, downbeatImpact } from '../../../../stores/motionSignals';
import { getBeatEffectStrength, isBeatFxReady } from '../../../../services/beatFx/beatFxLive';
import { BEAT_EFFECT_IDS } from '../../../../services/beatFx/beatEffects';

// src/components/visualizer/backgrounds/latent/LatentBackground.tsx
// Layers two cover-colored Paper shaders and drives their uniforms without React frame updates.
//
// 智能动感模式: once the playing track's beats are in (beatFxLive's `isBeatFxReady`, which is only
// ever true while the switch is on), the speed pulse follows beat_this' beats instead of the band
// onset guess - the larger of the beat and downbeat envelopes, already scaled by the 轻拍 / 重拍
// strengths - on top of the same broadband energy. Until then, and with the switch off, the frame is
// the original one.

interface LatentBackgroundProps {
    theme: Theme;
    coverUrl?: string | null;
    audioPower: MotionValue<number>;
    audioBands: AudioBands;
    staticMode: boolean;
    paused: boolean;
    tuning?: LatentBackgroundTuning;
    /** How long new colours take to blend in (useBlendedColors); 0 or left out, at once. */
    blendMs?: number;
    /** Where given, the blend plays along this instead (useBlendedColors). */
    blendProgress?: MotionValue<number>;
}

const MAX_SHADER_PIXELS = 1280 * 720;
const FILL_SHADER_STYLE: React.CSSProperties = { width: '100%', height: '100%' };
// How fast the speed goes from playing to paused or back, as a time constant: settled in about a second.
const PAUSE_EASE_MS = 300;
const SETTLE_EPSILON = 1e-3;
const SPEED_EPSILON = 1e-4;
const UNIFORM_EPSILON = 1e-4;
const normalizeAudio = (value: number) => Math.min(1, Math.max(0, value / 255));
const clampShaderSpeed = (value: number) => Math.min(2, Math.max(0, value));
const clampAudioAmount = (value: number) => Math.min(1, Math.max(0, value));
const easeTowards = (current: number, target: number, amount: number) => (
    current + (target - current) * amount
);
export const resolveLatentBroadbandEnergy = (
    bass: number,
    lowMid: number,
    mid: number,
    vocal: number,
    treble: number,
) => {
    const broadbandEnergy = (
        normalizeAudio(bass) * 0.22
        + normalizeAudio(lowMid) * 0.18
        + normalizeAudio(mid) * 0.22
        + normalizeAudio(vocal) * 0.28
        + normalizeAudio(treble) * 0.1
    );
    return Math.pow(broadbandEnergy, 0.55);
};
// Accents broadband energy rises so shader speed lands on musical onsets instead of following loudness alone.
export const resolveLatentOnsetPulse = (
    currentEnergy: number,
    previousEnergy: number,
    previousPulse: number,
) => Math.max(
    previousPulse * 0.84,
    clampAudioAmount((currentEnergy - previousEnergy) * 7),
);
export const resolveLatentBeatSpeedTarget = (
    broadbandEnergy: number,
    onsetPulse: number,
) => clampAudioAmount(broadbandEnergy * 0.42 + onsetPulse * 0.85);
/** The beat FX onset: the larger of the two envelopes the beat clock writes, each 0..2 once scaled. */
export const resolveLatentBeatFxPulse = (beat: number, downbeat: number) => Math.max(beat, downbeat);
export const resolveLatentAudioSpeedTarget = (
    broadbandEnergy: number,
    onsetPulse: number,
    enhancedBeatResponse: boolean,
) => enhancedBeatResponse
    ? resolveLatentBeatSpeedTarget(broadbandEnergy, onsetPulse)
    : clampAudioAmount(broadbandEnergy);
export const resolveLatentShaderSpeed = (
    baseSpeed: number,
    audioSpeed: number,
    audioAmount: number,
    paused: boolean,
) => clampShaderSpeed(
    paused
        ? 0
        : easeTowards(baseSpeed, audioSpeed, audioAmount),
);
export const resolveLatentShaderColors = (
    coverColors: string[],
    theme: Theme,
    colorSource: LatentBackgroundColorSource,
) => {
    const primary = coverColors[0] ?? theme.secondaryColor;
    if (colorSource === 'cover-only') {
        const secondary = coverColors[1] ?? primary;
        const tertiary = coverColors[2] ?? secondary;
        const quaternary = coverColors[3] ?? primary;
        const quinary = coverColors[4] ?? secondary;
        const senary = coverColors[5] ?? tertiary;
        return {
            ditheringBack: tertiary,
            ditheringFront: primary,
            mesh: [primary, secondary, tertiary, quaternary, quinary, senary],
        };
    }
    const secondary = coverColors[1] ?? theme.primaryColor;
    const tertiary = coverColors[2] ?? primary;
    const quaternary = coverColors[3] ?? secondary;
    return {
        ditheringBack: theme.backgroundColor,
        ditheringFront: primary,
        mesh: [primary, secondary, tertiary, quaternary, theme.backgroundColor, theme.accentColor],
    };
};

/**
 * On Android, suppress the default 4x4 halftone dithering shader pass so high-DPI tablet/phone
 * screens render a smooth, grain-free MeshGradient unless the user explicitly enabled dithering.
 */
export const resolveEffectiveLatentDisplayMode = (
    displayMode: LatentBackgroundDisplayMode,
    isAndroid: boolean,
    hasExplicitStoredDisplayMode: boolean,
): LatentBackgroundDisplayMode => {
    if (isAndroid && displayMode === 'both' && !hasExplicitStoredDisplayMode) {
        return 'mesh';
    }
    return displayMode;
};

const LatentBackground: React.FC<LatentBackgroundProps> = ({
    theme,
    coverUrl,
    audioPower,
    audioBands,
    staticMode,
    paused,
    tuning: tuningOverride,
    blendMs = 0,
    blendProgress,
}) => {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const ditheringRef = useRef<PaperShaderElement | null>(null);
    const meshRef = useRef<PaperShaderElement | null>(null);
    // Stable callback refs: they also lose each shader's WebGL context when it unmounts.
    const ditheringShaderRef = useMemo(() => createPaperShaderReleaseRef(ditheringRef), []);
    const meshShaderRef = useMemo(() => createPaperShaderReleaseRef(meshRef), []);
    const ditheringLayerRef = useRef<HTMLDivElement | null>(null);
    const meshLayerRef = useRef<HTMLDivElement | null>(null);
    const pausedRef = useRef(paused);
    const staticModeRef = useRef(staticMode);
    const lastBgCssRef = useRef('');
    const meshAnimatingRef = useRef(!staticMode && !paused && tuningOverride?.meshSpeed !== 0);
    const ditheringAnimatingRef = useRef(!staticMode && !paused && tuningOverride?.ditheringSpeed !== 0);
    const wakeLoopRef = useRef<(() => void) | null>(null);
    // How far the loop below has eased between paused (0) and playing (1). Outside the loop's effect,
    // so a re-run of it (a setting changed mid-ease) goes on from there.
    const playingRef = useRef(paused ? 0 : 1);
    const [coverColors, setCoverColors] = useState<string[]>([]);
    const tuning = tuningOverride ?? DEFAULT_LATENT_BACKGROUND_TUNING;
    const effectiveDisplayMode = resolveEffectiveLatentDisplayMode(
        tuning.displayMode,
        isAndroidRuntime(),
        hasExplicitStoredLatentDisplayMode(),
    );
    const showDithering = effectiveDisplayMode !== 'mesh';
    const showMesh = effectiveDisplayMode !== 'dithering';
    pausedRef.current = paused;
    staticModeRef.current = staticMode;
    // A copy mounted for a change of type is ready once the cover's colours are read.
    const colorsDrawn = useFirstFrameDrawn();

    useEffect(() => {
        let active = true;

        if (!coverUrl) {
            setCoverColors([]);
            colorsDrawn();
            return () => {
                active = false;
            };
        }

        const sampleUrl = getSizedCoverUrl(coverUrl, 128) || coverUrl;
        void extractRepresentativeColors(sampleUrl, 6).then(colors => {
            if (active) {
                setCoverColors(colors);
                colorsDrawn();
            }
        });

        return () => {
            active = false;
        };
    }, [coverUrl, colorsDrawn]);

    // A new song's colours blend in imperatively via shader uniforms + direct DOM styles: driving
    // them through React state caused 60fps re-renders of both Paper ShaderMounts, and ShaderMount's
    // setUniforms() synchronously ran an extra full-screen WebGL render pass on top of each shader's
    // own rAF loop during every song switch.
    const resolvedColors = useMemo(
        () => resolveLatentShaderColors(coverColors, theme, tuning.colorSource),
        [coverColors, theme, tuning.colorSource],
    );
    const targetColorKey = [
        theme.backgroundColor,
        resolvedColors.ditheringBack,
        resolvedColors.ditheringFront,
        ...resolvedColors.mesh,
    ].join('|');
    const targetColors = useMemo(() => targetColorKey.split('|'), [targetColorKey]);
    const blenderRef = useRef<ColorBlender | null>(null);
    if (!blenderRef.current) {
        blenderRef.current = createColorBlender(targetColors);
    }

    const applyBlendedColors = useCallback((
        colors: readonly string[],
        meshAnimating: boolean,
        ditheringAnimating: boolean,
    ) => {
        const bg = colors[0] ?? '';
        if (bg !== lastBgCssRef.current) {
            lastBgCssRef.current = bg;
            if (rootRef.current) rootRef.current.style.backgroundColor = bg;
            if (overlayRef.current) overlayRef.current.style.backgroundColor = bg;
        }
        const currentMeshMount = meshRef.current?.paperShaderMount;
        if (currentMeshMount && colors.length > 3) {
            updatePaperShaderUniforms(currentMeshMount, {
                u_colors: colors.slice(3).map(getShaderColorFromString),
                u_colorsCount: colors.length - 3,
            }, meshAnimating);
        }
        const currentDitheringMount = ditheringRef.current?.paperShaderMount;
        if (currentDitheringMount && colors.length >= 3) {
            updatePaperShaderUniforms(currentDitheringMount, {
                u_colorBack: getShaderColorFromString(colors[1]),
                u_colorFront: getShaderColorFromString(colors[2]),
            }, ditheringAnimating);
        }
    }, []);

    // Keep React props on <MeshGradient> and <Dithering> stable across song/theme palette changes so
    // ShaderMount does not re-invoke setUniforms(); refresh only when the layer mounts or tuning changes.
    const meshInitialColors = useMemo(
        () => blenderRef.current!.getDrawn().slice(3),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [showMesh, tuning],
    );
    const ditheringInitialColors = useMemo(
        () => blenderRef.current!.getDrawn().slice(1, 3),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [showDithering, tuning],
    );
    const initialBgColor = useMemo(
        () => blenderRef.current!.getDrawn()[0],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [tuning.overlayEnabled, tuning.overlayOpacity > 0],
    );

    useEffect(() => {
        const blender = blenderRef.current!;
        const start = blendProgress?.get() ?? 1;
        if (blendProgress && start < 1 && blendMs > 0 && blender.getDrawn().length === targetColors.length) {
            blender.setTarget(targetColors, blendMs, performance.now());
            const follow = (value: number) => {
                const step = blender.sampleProgress(value, start);
                applyBlendedColors(
                    step.colors,
                    !staticModeRef.current && meshAnimatingRef.current,
                    !staticModeRef.current && ditheringAnimatingRef.current,
                );
            };
            return blendProgress.on('change', follow);
        }

        const res = blender.setTarget(targetColors, blendMs, performance.now());
        if (res.changed) {
            applyBlendedColors(
                res.colors,
                !staticModeRef.current && meshAnimatingRef.current,
                !staticModeRef.current && ditheringAnimatingRef.current,
            );
            return undefined;
        }
        // In dynamic mode the audio-response rAF loop below steps the active blend ahead of both
        // shader mounts' own renders; only static mode needs a temporary blend rAF.
        if (!res.active) return undefined;
        if (!staticMode) {
            wakeLoopRef.current?.();
            return undefined;
        }
        let frame = 0;
        const step = (now: number) => {
            const next = blender.sample(now);
            if (next.changed) applyBlendedColors(next.colors, false, false);
            if (next.active) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [applyBlendedColors, blendMs, blendProgress, staticMode, targetColors]);

    useEffect(() => {
        if (!paused && !staticMode) {
            wakeLoopRef.current?.();
        }
    }, [paused, staticMode]);

    useEffect(() => {
        const ditheringMount = ditheringRef.current?.paperShaderMount;
        const meshMount = meshRef.current?.paperShaderMount;

        if (staticMode) {
            wakeLoopRef.current = null;
            meshAnimatingRef.current = false;
            ditheringAnimatingRef.current = false;
            ditheringMount?.setSpeed(0);
            meshMount?.setSpeed(0);
            applyBlendedColors(blenderRef.current!.getDrawn(), false, false);
            return;
        }

        let animationFrame = 0;
        let cancelled = false;
        const isAndroid = isAndroidRuntime();
        // The full-screen layers' last written styles: once the smoothed audio settles (paused,
        // silence) the strings stop changing, and the layers are left alone instead of being
        // handed the same filter every frame.
        const writtenStyles = new WeakMap<HTMLElement, Partial<Record<'opacity' | 'transform' | 'filter', string>>>();
        const writeLayerStyle = (element: HTMLElement, property: 'opacity' | 'transform' | 'filter', value: string) => {
            let written = writtenStyles.get(element);
            if (!written) {
                written = {};
                writtenStyles.set(element, written);
            }
            if (written[property] === value) return;
            written[property] = value;
            element.style[property] = value;
        };
        let smoothedPower = 0;
        let smoothedBass = 0;
        let smoothedMid = 0;
        let smoothedBeatSpeed = 0;
        let previousBeatEnergy = 0;
        let latentOnsetPulse = 0;
        // Cache last written shader speeds and scalar uniforms per mount so unchanged frames
        // (especially when baseSpeed === 0) do not trigger redundant setSpeed / setUniforms redraws.
        let lastDitheringMount: typeof ditheringMount = undefined;
        let lastDitheringSpeed: number | null = null;
        let lastPxSize: number | null = tuning.ditheringSize;
        let lastMeshMount: typeof meshMount = undefined;
        let lastMeshSpeed: number | null = null;
        let lastDistortion: number | null = tuning.meshDistortion;
        let lastSwirl: number | null = tuning.meshSwirl;
        // A pause slows the fluid over about a second and play speeds it up the same way, as the sound
        // does: a pause of a moment (the player reads paused while the next track loads) is not a
        // stop and a lurch.
        let lastFrameAt: number | null = null;
        const speedOf = (baseSpeed: number, audioSpeed: number) => easeTowards(
            resolveLatentShaderSpeed(baseSpeed, audioSpeed, smoothedBeatSpeed, true),
            resolveLatentShaderSpeed(baseSpeed, audioSpeed, smoothedBeatSpeed, false),
            playingRef.current,
        );

        // Keep both audio-rate and palette-blend updates inside the shader/DOM layer with zero React rerenders.
        const updateAudioResponse = (frameAt: number) => {
            animationFrame = 0;
            if (cancelled || staticModeRef.current) return;

            const isPaused = pausedRef.current;
            // By the time since the last frame: as fast at any frame rate.
            const pauseStep = lastFrameAt === null
                ? 0
                : 1 - Math.exp(-Math.max(0, frameAt - lastFrameAt) / PAUSE_EASE_MS);
            lastFrameAt = frameAt;
            playingRef.current = easeTowards(playingRef.current, isPaused ? 0 : 1, pauseStep);
            const targetPower = isPaused ? 0 : normalizeAudio(audioPower.get());
            const targetBass = isPaused ? 0 : normalizeAudio(audioBands.bass.get());
            const targetBeatEnergy = isPaused
                ? 0
                : resolveLatentBroadbandEnergy(
                    audioBands.bass.get(),
                    audioBands.lowMid.get(),
                    audioBands.mid.get(),
                    audioBands.vocal.get(),
                    audioBands.treble.get(),
                );
            const targetMid = isPaused
                ? 0
                : normalizeAudio(Math.max(audioBands.mid.get(), audioBands.vocal.get()));
            smoothedPower = easeTowards(smoothedPower, targetPower, 0.12);
            smoothedBass = easeTowards(smoothedBass, targetBass, 0.16);
            smoothedMid = easeTowards(
                smoothedMid,
                targetMid,
                0.13,
            );
            // The band onset keeps tracking while the beats drive the pulse, so falling back (a track
            // with no beats) picks up from the current state rather than from a stale one.
            latentOnsetPulse = tuning.enhancedBeatResponse
                ? resolveLatentOnsetPulse(
                    targetBeatEnergy,
                    previousBeatEnergy,
                    latentOnsetPulse,
                )
                : 0;
            previousBeatEnergy = targetBeatEnergy;
            // The beats are the onset, whether or not the band onset was turned on: switching
            // 智能动感模式 on is asking for the beat response.
            // Only while 潮汐脉动 plays (retired 2026-10-17: the original pulse even under a mode whose
            // own effect has the beats in).
            const beatSpeedTarget = !isPaused && isBeatFxReady() && getBeatEffectStrength(BEAT_EFFECT_IDS.latentPulse) > 0
                ? resolveLatentBeatSpeedTarget(
                    targetBeatEnergy,
                    resolveLatentBeatFxPulse(beatImpact.get(), downbeatImpact.get()),
                )
                : resolveLatentAudioSpeedTarget(
                    targetBeatEnergy,
                    latentOnsetPulse,
                    tuning.enhancedBeatResponse,
                );
            smoothedBeatSpeed = easeTowards(
                smoothedBeatSpeed,
                beatSpeedTarget,
                beatSpeedTarget > smoothedBeatSpeed ? 0.42 : 0.14,
            );

            const blender = blenderRef.current;
            const blendStep = blender?.isActive()
                ? blender.sample(frameAt)
                : null;
            if (blendStep?.changed) {
                const bg = blendStep.colors[0] ?? '';
                if (bg !== lastBgCssRef.current) {
                    lastBgCssRef.current = bg;
                    if (rootRef.current) rootRef.current.style.backgroundColor = bg;
                    if (overlayRef.current) overlayRef.current.style.backgroundColor = bg;
                }
            }

            const isSettled = (
                isPaused
                && !blender?.isActive()
                && playingRef.current <= SETTLE_EPSILON
                && smoothedPower <= SETTLE_EPSILON
                && smoothedBass <= SETTLE_EPSILON
                && smoothedMid <= SETTLE_EPSILON
                && smoothedBeatSpeed <= SETTLE_EPSILON
                && latentOnsetPulse <= SETTLE_EPSILON
            );

            if (isSettled) {
                playingRef.current = 0;
                smoothedPower = 0;
                smoothedBass = 0;
                smoothedMid = 0;
                smoothedBeatSpeed = 0;
                previousBeatEnergy = 0;
                latentOnsetPulse = 0;
                lastFrameAt = null;
            } else {
                // Asked for before shader uniform/speed writes so that in the next frame this runs ahead
                // of the shader mounts' own frame callbacks: the uniforms written below are then in the
                // frame that loop draws.
                animationFrame = requestAnimationFrame(updateAudioResponse);
            }

            const currentDitheringMount = ditheringRef.current?.paperShaderMount;
            const currentMeshMount = meshRef.current?.paperShaderMount;

            if (currentDitheringMount) {
                if (currentDitheringMount !== lastDitheringMount) {
                    lastDitheringMount = currentDitheringMount;
                    lastDitheringSpeed = null;
                    lastPxSize = tuning.ditheringSize;
                }
                const ditheringSpeed = isSettled ? 0 : speedOf(tuning.ditheringSpeed, tuning.ditheringAudioSpeed);
                const ditheringAnimating = ditheringSpeed !== 0;
                ditheringAnimatingRef.current = ditheringAnimating;
                const ditheringSpeedChanged = lastDitheringSpeed === null
                    || (ditheringSpeed === 0
                        ? lastDitheringSpeed !== 0
                        : Math.abs(ditheringSpeed - lastDitheringSpeed) >= SPEED_EPSILON);
                if (ditheringSpeedChanged) {
                    currentDitheringMount.setSpeed(ditheringSpeed);
                    lastDitheringSpeed = ditheringSpeed;
                }
                const nextPxSize = Math.max(0.5, tuning.ditheringSize - smoothedBass * tuning.ditheringSize * 0.34);
                const hasDitheringColorChange = Boolean(blendStep?.changed && blendStep.colors.length >= 3);
                const pxSizeChanged = lastPxSize === null || Math.abs(nextPxSize - lastPxSize) >= UNIFORM_EPSILON;
                if (pxSizeChanged || hasDitheringColorChange) {
                    updatePaperShaderUniforms(currentDitheringMount, {
                        u_pxSize: nextPxSize,
                        ...(hasDitheringColorChange && blendStep
                            ? {
                                u_colorBack: getShaderColorFromString(blendStep.colors[1]),
                                u_colorFront: getShaderColorFromString(blendStep.colors[2]),
                            }
                            : null),
                    }, ditheringAnimating);
                    lastPxSize = nextPxSize;
                }
            }
            if (currentMeshMount) {
                if (currentMeshMount !== lastMeshMount) {
                    lastMeshMount = currentMeshMount;
                    lastMeshSpeed = null;
                    lastDistortion = tuning.meshDistortion;
                    lastSwirl = tuning.meshSwirl;
                }
                const meshSpeed = isSettled ? 0 : speedOf(tuning.meshSpeed, tuning.meshAudioSpeed);
                const meshAnimating = meshSpeed !== 0;
                meshAnimatingRef.current = meshAnimating;
                const meshSpeedChanged = lastMeshSpeed === null
                    || (meshSpeed === 0
                        ? lastMeshSpeed !== 0
                        : Math.abs(meshSpeed - lastMeshSpeed) >= SPEED_EPSILON);
                if (meshSpeedChanged) {
                    currentMeshMount.setSpeed(meshSpeed);
                    lastMeshSpeed = meshSpeed;
                }
                const nextDistortion = tuning.meshDistortion + smoothedPower * 0.62;
                const nextSwirl = tuning.meshSwirl + smoothedMid * 0.38;
                const hasMeshColorChange = Boolean(blendStep?.changed && blendStep.colors.length > 3);
                const meshUniformChanged = (
                    lastDistortion === null
                    || lastSwirl === null
                    || Math.abs(nextDistortion - lastDistortion) >= UNIFORM_EPSILON
                    || Math.abs(nextSwirl - lastSwirl) >= UNIFORM_EPSILON
                );
                if (meshUniformChanged || hasMeshColorChange) {
                    updatePaperShaderUniforms(currentMeshMount, {
                        u_distortion: nextDistortion,
                        u_swirl: nextSwirl,
                        ...(hasMeshColorChange && blendStep
                            ? {
                                u_colors: blendStep.colors.slice(3).map(getShaderColorFromString),
                                u_colorsCount: blendStep.colors.length - 3,
                            }
                            : null),
                    }, meshAnimating);
                    lastDistortion = nextDistortion;
                    lastSwirl = nextSwirl;
                }
            }

            if (ditheringLayerRef.current) {
                // Quantize smoothed audio-driven CSS strings to 3 decimals so exponential decay tails
                // stop writing sub-0.001 style changes every frame when silence/pause settles.
                writeLayerStyle(ditheringLayerRef.current, 'opacity', showMesh
                    ? Math.min(1, tuning.ditheringOpacity + smoothedBass * 0.25).toFixed(3)
                    : '1');
                writeLayerStyle(ditheringLayerRef.current, 'transform', `scale(${(1.015 + smoothedBass * 0.025).toFixed(3)})`);
            }
            if (meshLayerRef.current) {
                if (!isAndroid) {
                    writeLayerStyle(meshLayerRef.current, 'filter', `saturate(${(1.04 + smoothedMid * 0.34).toFixed(3)}) brightness(${(0.94 + smoothedPower * 0.16).toFixed(3)})`);
                }
                writeLayerStyle(meshLayerRef.current, 'transform', `scale(${(1.025 + smoothedPower * 0.018).toFixed(3)})`);
            }
        };

        const wakeLoop = () => {
            if (cancelled || staticModeRef.current || animationFrame !== 0) return;
            lastFrameAt = null;
            animationFrame = requestAnimationFrame(updateAudioResponse);
        };
        wakeLoopRef.current = wakeLoop;

        animationFrame = requestAnimationFrame(updateAudioResponse);
        return () => {
            cancelled = true;
            wakeLoopRef.current = null;
            lastFrameAt = null;
            if (animationFrame !== 0) {
                cancelAnimationFrame(animationFrame);
                animationFrame = 0;
            }
        };
    }, [applyBlendedColors, audioBands, audioPower, showMesh, staticMode, tuning]);

    // The shaders' `speed` prop is only where they start, and 0 where static: the frame loop sets the
    // speed from there and eases a pause in. A prop that followed `paused` would set it at once.
    return (
        <div
            ref={rootRef}
            className="absolute inset-0 z-0 overflow-hidden"
            style={{ backgroundColor: initialBgColor, pointerEvents: 'none' }}
        >
            {showMesh && (
                <div
                    ref={meshLayerRef}
                    className="absolute inset-0"
                    style={{ transform: 'scale(1.025)', transformOrigin: 'center' }}
                >
                    <MeshGradient
                        ref={meshShaderRef}
                        width="100%"
                        height="100%"
                        colors={meshInitialColors}
                        distortion={tuning.meshDistortion}
                        swirl={tuning.meshSwirl}
                        grainMixer={0}
                        grainOverlay={0.01}
                        speed={staticMode ? 0 : tuning.meshSpeed}
                        minPixelRatio={1}
                        maxPixelCount={MAX_SHADER_PIXELS}
                        webGlContextAttributes={PAPER_SHADER_CONTEXT_ATTRIBUTES}
                        style={FILL_SHADER_STYLE}
                    />
                </div>
            )}
            {showDithering && (
                <div
                    ref={ditheringLayerRef}
                    className="absolute inset-0"
                    style={{
                        mixBlendMode: showMesh ? 'soft-light' : 'normal',
                        opacity: showMesh ? tuning.ditheringOpacity : 1,
                        transform: 'scale(1.015)',
                        transformOrigin: 'center',
                    }}
                >
                    <Dithering
                        ref={ditheringShaderRef}
                        width="100%"
                        height="100%"
                        colorBack={ditheringInitialColors[0]}
                        colorFront={ditheringInitialColors[1]}
                        shape="warp"
                        type="4x4"
                        size={tuning.ditheringSize}
                        speed={staticMode ? 0 : tuning.ditheringSpeed}
                        minPixelRatio={1}
                        maxPixelCount={MAX_SHADER_PIXELS}
                        webGlContextAttributes={PAPER_SHADER_CONTEXT_ATTRIBUTES}
                        style={FILL_SHADER_STYLE}
                    />
                </div>
            )}
            {tuning.overlayEnabled && tuning.overlayOpacity > 0 && (
                <div
                    ref={overlayRef}
                    className="absolute inset-0"
                    style={{
                        backgroundColor: initialBgColor,
                        opacity: tuning.overlayOpacity,
                    }}
                />
            )}
        </div>
    );
};

export default React.memo(LatentBackground);
