// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => {
    const items = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => { items.set(key, String(value)); },
            removeItem: (key: string) => { items.delete(key); },
            clear: () => items.clear(),
            key: (index: number) => Array.from(items.keys())[index] ?? null,
            get length() { return items.size; },
        },
    });
    const ditheringSetSpeed = vi.fn();
    const meshSetSpeed = vi.fn();
    const ditheringSetUniforms = vi.fn();
    const meshSetUniforms = vi.fn();
    const ditheringSetUniformValues = vi.fn();
    const meshSetUniformValues = vi.fn();
    const chosenSceneRef: { current: unknown } = { current: null };
    return {
        ditheringSetSpeed,
        meshSetSpeed,
        ditheringSetUniforms,
        meshSetUniforms,
        ditheringSetUniformValues,
        meshSetUniformValues,
        chosenSceneRef,
    };
});

vi.mock('@paper-design/shaders-react', async () => {
    const ReactMod = await import('react');
    const makeMount = (
        setSpeed: ReturnType<typeof vi.fn>,
        setUniforms: ReturnType<typeof vi.fn>,
        setUniformValues: ReturnType<typeof vi.fn>,
    ) => ({
        setSpeed,
        setUniforms,
        setUniformValues,
        dispose: vi.fn(),
        render: vi.fn(),
    });
    const Dithering = ReactMod.forwardRef<HTMLDivElement, Record<string, unknown>>((_props, ref) => {
        const innerRef = ReactMod.useCallback((el: HTMLDivElement | null) => {
            if (el) {
                (el as HTMLDivElement & { paperShaderMount?: unknown }).paperShaderMount = makeMount(
                    hoisted.ditheringSetSpeed,
                    hoisted.ditheringSetUniforms,
                    hoisted.ditheringSetUniformValues,
                );
            }
            if (typeof ref === 'function') ref(el);
            else if (ref) ref.current = el;
        }, [ref]);
        return ReactMod.createElement('div', { ref: innerRef, 'data-mock-shader': 'dithering' });
    });
    const MeshGradient = ReactMod.forwardRef<HTMLDivElement, Record<string, unknown>>((_props, ref) => {
        const innerRef = ReactMod.useCallback((el: HTMLDivElement | null) => {
            if (el) {
                (el as HTMLDivElement & { paperShaderMount?: unknown }).paperShaderMount = makeMount(
                    hoisted.meshSetSpeed,
                    hoisted.meshSetUniforms,
                    hoisted.meshSetUniformValues,
                );
            }
            if (typeof ref === 'function') ref(el);
            else if (ref) ref.current = el;
        }, [ref]);
        return ReactMod.createElement('div', { ref: innerRef, 'data-mock-shader': 'mesh' });
    });
    return { Dithering, MeshGradient };
});

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

vi.mock('@/components/visualizer/VisualizerShell', async () => {
    const ReactMod = await import('react');
    const MockShell = ReactMod.forwardRef<HTMLDivElement, { children?: React.ReactNode }>((props, ref) => (
        ReactMod.createElement('div', { ref }, props.children)
    ));
    return { default: MockShell };
});

vi.mock('@/components/visualizer/VisualizerRenderer', async () => {
    const ReactMod = await import('react');
    return {
        default: () => ReactMod.createElement('div', { 'data-mock-renderer': 'true' }),
    };
});

vi.mock('@/components/scenes/registry', () => ({
    useChosenScene: () => hoisted.chosenSceneRef.current,
}));

vi.mock('@/platform/runtime', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        isAndroidRuntime: () => false,
    };
});

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import {
    DEFAULT_LATENT_BACKGROUND_TUNING,
    DEFAULT_MONET_TUNING,
    PlayerState,
    type AudioBands,
    type Theme,
} from '@/types';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useBackgroundLyricHoldStore } from '@/components/app/backgroundThrottling/backgroundLyricHoldStore';
import { useVisualizerRendererModel } from '@/components/visualizer/useVisualizerRendererModel';
import LatentBackground from '@/components/visualizer/backgrounds/latent/LatentBackground';
import VisualizerCadenza from '@/components/visualizer/cadenza/VisualizerCadenza';
import VisualizerCladdagh from '@/components/visualizer/claddagh/VisualizerCladdagh';
import PendoloClockworkCanvas from '@/components/visualizer/pendolo/PendoloClockworkCanvas';
import { resolvePendoloMotionProfile } from '@/components/visualizer/pendolo/pendoloMotionProfile';
import AudioOverlay from '@/components/visualizer/monet/AudioOverlay';
import VisualizerMonet from '@/components/visualizer/monet/VisualizerMonet';
import SceneHost from '@/components/scenes/engine/SceneHost';
import type { SceneDefinition, SceneRuntime } from '@/components/scenes/definition';

// test/unit/visualizer/backgroundRafPauseGating.test.ts
// Verifies background static-freeze propagation and paused requestAnimationFrame gating across Latent,
// Cadenza, Claddagh, Pendolo, Monet AudioOverlay, and SceneHost.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_THEME: Theme = {
    name: 'Test',
    backgroundColor: '#10141c',
    primaryColor: '#f5f7fa',
    secondaryColor: '#9aa4b2',
    accentColor: '#5b8cff',
    fontStyle: 'sans',
    animationIntensity: 'calm',
};

const createAudioBands = (): AudioBands => ({
    bass: motionValue(120),
    lowMid: motionValue(90),
    mid: motionValue(80),
    vocal: motionValue(100),
    treble: motionValue(60),
    spectrum: motionValue(new Uint8Array(0)),
});

interface FakeRafController {
    pending: Map<number, FrameRequestCallback>;
    requestCalls: number;
    cancelCalls: number;
    flushOne: (nowMs: number) => void;
    restore: () => void;
}

const installFakeRaf = (): FakeRafController => {
    const origRequest = window.requestAnimationFrame;
    const origCancel = window.cancelAnimationFrame;
    const origGlobalRequest = globalThis.requestAnimationFrame;
    const origGlobalCancel = globalThis.cancelAnimationFrame;
    const pending = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const controller: FakeRafController = {
        pending,
        requestCalls: 0,
        cancelCalls: 0,
        flushOne: (nowMs: number) => {
            const entries = Array.from(pending.entries());
            pending.clear();
            for (const [, cb] of entries) {
                cb(nowMs);
            }
        },
        restore: () => {
            window.requestAnimationFrame = origRequest;
            window.cancelAnimationFrame = origCancel;
            globalThis.requestAnimationFrame = origGlobalRequest;
            globalThis.cancelAnimationFrame = origGlobalCancel;
        },
    };
    const fakeReq = (cb: FrameRequestCallback): number => {
        const id = nextId;
        nextId += 1;
        controller.requestCalls += 1;
        pending.set(id, cb);
        return id;
    };
    const fakeCancel = (id: number): void => {
        controller.cancelCalls += 1;
        pending.delete(id);
    };
    window.requestAnimationFrame = fakeReq;
    window.cancelAnimationFrame = fakeCancel;
    globalThis.requestAnimationFrame = fakeReq;
    globalThis.cancelAnimationFrame = fakeCancel;
    return controller;
};

const createMock2dContext = () => {
    const gradient = { addColorStop: vi.fn() };
    return {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        arc: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        transform: vi.fn(),
        rotate: vi.fn(),
        scale: vi.fn(),
        ellipse: vi.fn(),
        createLinearGradient: vi.fn(() => gradient),
        createRadialGradient: vi.fn(() => gradient),
        measureText: vi.fn(() => ({ width: 40, actualBoundingBoxAscent: 24 })),
        setLineDash: vi.fn(),
        clip: vi.fn(),
        drawImage: vi.fn(),
        font: '',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'round',
        lineJoin: 'round',
        textBaseline: 'alphabetic',
        globalAlpha: 1,
    };
};

let container: HTMLDivElement;
let root: Root;
let raf: FakeRafController;
let mock2d: ReturnType<typeof createMock2dContext>;
const origResizeObserver = globalThis.ResizeObserver;
const origGetContext = HTMLCanvasElement.prototype.getContext;
const origGetBoundingClientRect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
    hoisted.ditheringSetSpeed.mockClear();
    hoisted.meshSetSpeed.mockClear();
    hoisted.ditheringSetUniforms.mockClear();
    hoisted.meshSetUniforms.mockClear();
    hoisted.ditheringSetUniformValues.mockClear();
    hoisted.meshSetUniformValues.mockClear();
    hoisted.chosenSceneRef.current = null;
    useBackgroundLyricHoldStore.setState({ held: false });
    usePlaybackStore.setState({ playerState: PlayerState.PLAYING });

    raf = installFakeRaf();
    mock2d = createMock2dContext();

    class FakeResizeObserver {
        private readonly callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
            this.callback = callback;
        }
        observe(target: Element): void {
            this.callback(
                [{ target, contentRect: { width: 800, height: 600 } as DOMRectReadOnly } as ResizeObserverEntry],
                this as unknown as ResizeObserver,
            );
        }
        unobserve(): void { /* noop */ }
        disconnect(): void { /* noop */ }
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    HTMLCanvasElement.prototype.getContext = vi.fn((contextId: string) => (
        contextId === '2d' ? (mock2d as unknown as CanvasRenderingContext2D) : null
    )) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    Element.prototype.getBoundingClientRect = () => ({
        width: 400,
        height: 40,
        top: 0,
        left: 0,
        right: 400,
        bottom: 40,
        x: 0,
        y: 0,
        toJSON: () => ({}),
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => {
        root.unmount();
    });
    container.remove();
    raf.restore();
    globalThis.ResizeObserver = origResizeObserver;
    HTMLCanvasElement.prototype.getContext = origGetContext;
    Element.prototype.getBoundingClientRect = origGetBoundingClientRect;
    useBackgroundLyricHoldStore.setState({ held: false });
});

describe('useVisualizerRendererModel backgroundStaticMode', () => {
    it('enables backgroundStaticMode when backgroundLyricHeld is true but keeps it false for foreground manual pause', () => {
        let latestModel: ReturnType<typeof useVisualizerRendererModel> | null = null;
        const Probe: React.FC = () => {
            latestModel = useVisualizerRendererModel({
                theme: BASE_THEME,
                subtitleTheme: BASE_THEME,
                seed: 'song-1',
                isObsBrowserSourceRendering: false,
                shouldPauseVisualizerBackground: false,
                hideTranslationSubtitle: false,
                isPlayerPageTransparent: false,
                onLyricLineSeek: () => { /* noop */ },
                onBack: () => { /* noop */ },
            });
            return null;
        };

        act(() => {
            root.render(React.createElement(Probe));
        });
        expect(latestModel).not.toBeNull();
        expect(latestModel!.backgroundStaticMode).toBe(false);
        expect(latestModel!.paused).toBe(false);

        act(() => {
            useBackgroundLyricHoldStore.setState({ held: true });
        });
        expect(latestModel!.backgroundStaticMode).toBe(true);
        expect(latestModel!.paused).toBe(true);

        act(() => {
            useBackgroundLyricHoldStore.setState({ held: false });
            usePlaybackStore.setState({ playerState: PlayerState.PAUSED });
        });
        expect(latestModel!.backgroundStaticMode).toBe(false);
        expect(latestModel!.paused).toBe(true);
    });
});

describe('LatentBackground background freeze and foreground pause', () => {
    it('freezes both shaders to speed 0 and stops rAF in staticMode while smoothly sleeping after foreground pause convergence', () => {
        const audioPower = motionValue(120);
        const audioBands = createAudioBands();
        const tuning = {
            ...DEFAULT_LATENT_BACKGROUND_TUNING,
            displayMode: 'both' as const,
            ditheringSpeed: 0.5,
            meshSpeed: 0.4,
        };

        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: false,
                tuning,
            }));
        });
        expect(raf.pending.size).toBe(1);
        raf.flushOne(100);
        expect(hoisted.ditheringSetSpeed).toHaveBeenCalled();
        expect(hoisted.meshSetSpeed).toHaveBeenCalled();
        const playingMeshSpeed = hoisted.meshSetSpeed.mock.calls.at(-1)?.[0] as number;

        // Foreground manual pause eases smoothly over PAUSE_EASE_MS before sleeping at speed 0.
        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: true,
                tuning,
            }));
        });
        expect(raf.pending.size).toBe(1);
        raf.flushOne(250);
        const midEaseMeshSpeed = hoisted.meshSetSpeed.mock.calls.at(-1)?.[0] as number;
        expect(midEaseMeshSpeed).toBeGreaterThan(0);
        expect(midEaseMeshSpeed).toBeLessThan(playingMeshSpeed);
        expect(raf.pending.size).toBe(1);

        // Background static freeze immediately sets both shaders to speed 0 and stops rAF.
        hoisted.ditheringSetSpeed.mockClear();
        hoisted.meshSetSpeed.mockClear();
        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: true,
                paused: true,
                tuning,
            }));
        });
        expect(hoisted.ditheringSetSpeed).toHaveBeenCalledWith(0);
        expect(hoisted.meshSetSpeed).toHaveBeenCalledWith(0);
        expect(raf.pending.size).toBe(0);

        // Resuming to foreground restarts rAF cleanly without jumping back to full playing speed on the first frame.
        hoisted.meshSetSpeed.mockClear();
        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: false,
                tuning,
            }));
        });
        expect(raf.pending.size).toBe(1);
        raf.flushOne(10000);
        const firstResumeMeshSpeed = hoisted.meshSetSpeed.mock.calls.at(-1)?.[0] as number;
        expect(firstResumeMeshSpeed).toBeGreaterThan(0);
        expect(firstResumeMeshSpeed).toBeLessThan(playingMeshSpeed);
    });

    it('puts rAF and both shader mounts to sleep after pause convergence with 0 idle calls over 8.5s at 120Hz', () => {
        const audioPower = motionValue(140);
        const audioBands = createAudioBands();
        const tuning = {
            ...DEFAULT_LATENT_BACKGROUND_TUNING,
            displayMode: 'both' as const,
            ditheringSpeed: 0.5,
            meshSpeed: 0.4,
        };

        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: false,
                tuning,
            }));
        });

        let now = 0;
        const stepMs = 1000 / 120;
        for (let i = 0; i < 12; i += 1) {
            now += stepMs;
            raf.flushOne(now);
        }

        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: true,
                tuning,
            }));
        });

        // Advance at 120Hz until pause easing converges and rAF sleeps.
        let convergeFrames = 0;
        while (raf.pending.size > 0 && convergeFrames < 400) {
            now += stepMs;
            raf.flushOne(now);
            convergeFrames += 1;
        }

        expect(raf.pending.size).toBe(0);
        expect(convergeFrames).toBeGreaterThan(0);
        expect(convergeFrames).toBeLessThan(400);
        expect(hoisted.ditheringSetSpeed.mock.calls.at(-1)?.[0]).toBe(0);
        expect(hoisted.meshSetSpeed.mock.calls.at(-1)?.[0]).toBe(0);

        // Over an 8.5s (1020-frame at 120Hz) steady-state paused window, 0 rAF / setSpeed / setUniforms calls occur.
        const reqCallsBefore = raf.requestCalls;
        hoisted.ditheringSetSpeed.mockClear();
        hoisted.meshSetSpeed.mockClear();
        hoisted.ditheringSetUniforms.mockClear();
        hoisted.meshSetUniforms.mockClear();
        hoisted.ditheringSetUniformValues.mockClear();
        hoisted.meshSetUniformValues.mockClear();

        for (let i = 0; i < 1020; i += 1) {
            now += stepMs;
            raf.flushOne(now);
        }

        expect(raf.requestCalls - reqCallsBefore).toBe(0);
        expect(hoisted.ditheringSetSpeed).not.toHaveBeenCalled();
        expect(hoisted.meshSetSpeed).not.toHaveBeenCalled();
        expect(hoisted.ditheringSetUniforms).not.toHaveBeenCalled();
        expect(hoisted.meshSetUniforms).not.toHaveBeenCalled();
        expect(hoisted.ditheringSetUniformValues).not.toHaveBeenCalled();
        expect(hoisted.meshSetUniformValues).not.toHaveBeenCalled();
    });

    it('avoids setUniforms and setUniformValues calls after pause convergence when ditheringSpeed and meshSpeed are 0', () => {
        const audioPower = motionValue(0);
        const audioBands: AudioBands = {
            bass: motionValue(0),
            lowMid: motionValue(0),
            mid: motionValue(0),
            vocal: motionValue(0),
            treble: motionValue(0),
            spectrum: motionValue(new Uint8Array(0)),
        };
        const tuning = {
            ...DEFAULT_LATENT_BACKGROUND_TUNING,
            displayMode: 'both' as const,
            ditheringSpeed: 0,
            meshSpeed: 0,
        };

        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: true,
                tuning,
            }));
        });

        let now = 16;
        while (raf.pending.size > 0 && now < 5000) {
            raf.flushOne(now);
            now += 16;
        }
        expect(raf.pending.size).toBe(0);

        hoisted.ditheringSetUniforms.mockClear();
        hoisted.meshSetUniforms.mockClear();
        hoisted.ditheringSetUniformValues.mockClear();
        hoisted.meshSetUniformValues.mockClear();

        for (let i = 0; i < 120; i += 1) {
            now += 16;
            raf.flushOne(now);
        }

        expect(hoisted.ditheringSetUniforms).not.toHaveBeenCalled();
        expect(hoisted.meshSetUniforms).not.toHaveBeenCalled();
        expect(hoisted.ditheringSetUniformValues).not.toHaveBeenCalled();
        expect(hoisted.meshSetUniformValues).not.toHaveBeenCalled();
    });

    it('wakes from sleep for paused color blends, returns to sleep after blend finishes, and resumes smoothly without speed jump', () => {
        const audioPower = motionValue(100);
        const audioBands = createAudioBands();
        const tuning = {
            ...DEFAULT_LATENT_BACKGROUND_TUNING,
            displayMode: 'both' as const,
            ditheringSpeed: 0.5,
            meshSpeed: 0.4,
        };

        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: BASE_THEME,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: true,
                tuning,
                blendMs: 300,
            }));
        });

        // Initial paused mount converges and sleeps immediately on first frame.
        raf.flushOne(100);
        expect(raf.pending.size).toBe(0);

        // Changing theme while paused with blendMs > 0 wakes the loop for the blend.
        const nextTheme: Theme = {
            ...BASE_THEME,
            backgroundColor: '#221433',
            primaryColor: '#ffaa44',
            secondaryColor: '#55ccff',
            accentColor: '#ff55aa',
        };
        hoisted.meshSetUniforms.mockClear();
        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: nextTheme,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: true,
                tuning,
                blendMs: 300,
            }));
        });
        expect(raf.pending.size).toBe(1);

        // Advance frames past blend duration: colors apply and loop returns to sleep.
        const blendStart = performance.now();
        let steps = 0;
        while (raf.pending.size > 0 && steps < 40) {
            steps += 1;
            raf.flushOne(blendStart + steps * 25);
        }
        expect(raf.pending.size).toBe(0);
        expect(hoisted.meshSetUniforms).toHaveBeenCalled();

        // Resuming playback wakes rAF and starts from speed 0 on the first frame (no jump).
        hoisted.meshSetSpeed.mockClear();
        hoisted.ditheringSetSpeed.mockClear();
        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: nextTheme,
                coverUrl: null,
                audioPower,
                audioBands,
                staticMode: false,
                paused: false,
                tuning,
                blendMs: 300,
            }));
        });
        expect(raf.pending.size).toBe(1);
        raf.flushOne(blendStart + 5000);
        // First woken frame has pauseStep = 0 so playingRef stays 0 (no jump).
        expect(hoisted.meshSetSpeed).not.toHaveBeenCalled();
        expect(raf.pending.size).toBe(1);

        // Subsequent frame accelerates smoothly above 0.
        raf.flushOne(blendStart + 5100);
        const acceleratedMeshSpeed = hoisted.meshSetSpeed.mock.calls.at(-1)?.[0] as number;
        expect(acceleratedMeshSpeed).toBeGreaterThan(0);
        expect(acceleratedMeshSpeed).toBeLessThan(tuning.meshAudioSpeed);
    });
});

describe('VisualizerCadenza paused rAF gating', () => {
    it('stops scheduling rAF when paused and restarts when resumed', () => {
        const baseProps = {
            currentTime: motionValue(1),
            currentLineIndex: -1,
            lines: [],
            theme: BASE_THEME,
            audioPower: motionValue(80),
            audioBands: createAudioBands(),
            showText: true,
            paused: false,
        };

        act(() => {
            root.render(React.createElement(VisualizerCadenza, baseProps));
        });
        expect(raf.pending.size).toBeGreaterThan(0);

        act(() => {
            root.render(React.createElement(VisualizerCadenza, { ...baseProps, paused: true }));
        });
        expect(raf.pending.size).toBe(0);

        act(() => {
            root.render(React.createElement(VisualizerCadenza, { ...baseProps, paused: false }));
        });
        expect(raf.pending.size).toBe(1);
    });
});

describe('VisualizerCladdagh paused rAF gating', () => {
    it('converges axis line style and stops scheduling rAF when paused, then resumes on play', () => {
        const baseProps = {
            currentTime: motionValue(1),
            currentLineIndex: -1,
            lines: [],
            theme: BASE_THEME,
            audioPower: motionValue(80),
            audioBands: createAudioBands(),
            showText: false,
            paused: false,
        };

        act(() => {
            root.render(React.createElement(VisualizerCladdagh, baseProps));
        });
        expect(raf.pending.size).toBeGreaterThan(0);

        act(() => {
            root.render(React.createElement(VisualizerCladdagh, { ...baseProps, paused: true }));
        });
        expect(raf.pending.size).toBe(0);

        act(() => {
            root.render(React.createElement(VisualizerCladdagh, { ...baseProps, paused: false }));
        });
        expect(raf.pending.size).toBeGreaterThan(0);
    });
});

describe('PendoloClockworkCanvas paused rAF gating', () => {
    it('cancels and stops rAF when paused, and restarts cleanly on resume', () => {
        const baseProps = {
            centerX: 400,
            centerY: 300,
            viewportWidth: 800,
            viewportHeight: 600,
            baseRadius: 120,
            lyricRingRadius: 200,
            escapementAngleMotionValue: motionValue(0),
            audioBassMotionValue: motionValue(0.2),
            primaryTextColor: '#ffffff',
            accentTextColor: '#5b8cff',
            showGearDecor: 'full' as const,
            motionProfile: resolvePendoloMotionProfile('normal'),
            paused: false,
        };

        act(() => {
            root.render(React.createElement(PendoloClockworkCanvas, baseProps));
        });
        expect(raf.pending.size).toBe(1);
        raf.flushOne(100);
        expect(raf.pending.size).toBe(1);

        act(() => {
            root.render(React.createElement(PendoloClockworkCanvas, { ...baseProps, paused: true }));
        });
        expect(raf.pending.size).toBe(0);

        act(() => {
            root.render(React.createElement(PendoloClockworkCanvas, { ...baseProps, paused: false }));
        });
        expect(raf.pending.size).toBe(1);
    });
});

describe('Monet AudioOverlay & VisualizerMonet paused rAF gating', () => {
    it('draws static bars and stops rAF when paused, and resumes rAF when unpaused', () => {
        const baseProps = {
            audioPower: motionValue(100),
            audioBands: createAudioBands(),
            theme: BASE_THEME,
            mode: 'bar' as const,
            staticMode: false,
            isPreviewMode: false,
            paused: false,
        };

        act(() => {
            root.render(React.createElement(AudioOverlay, baseProps));
        });
        expect(raf.pending.size).toBe(1);

        mock2d.fillRect.mockClear();
        act(() => {
            root.render(React.createElement(AudioOverlay, { ...baseProps, paused: true }));
        });
        expect(raf.pending.size).toBe(0);
        expect(mock2d.fillRect).toHaveBeenCalled();

        act(() => {
            root.render(React.createElement(AudioOverlay, { ...baseProps, paused: false }));
        });
        expect(raf.pending.size).toBe(1);
    });

    it('forwards paused from VisualizerMonet to AudioOverlay so zero rAFs remain while paused', () => {
        act(() => {
            root.render(React.createElement(VisualizerMonet, {
                currentTime: motionValue(1),
                currentLineIndex: -1,
                lines: [],
                theme: BASE_THEME,
                audioPower: motionValue(100),
                audioBands: createAudioBands(),
                showText: true,
                staticMode: false,
                paused: true,
                monetTuning: {
                    ...DEFAULT_MONET_TUNING,
                    showAudioVisualization: true,
                    portraitSource: 'none',
                },
            }));
        });
        expect(raf.pending.size).toBe(0);
    });
});

describe('SceneHost paused tick rAF gating', () => {
    it('stops tick rAF when paused without disposing the scene, and resets lastNow on resume', async () => {
        const frames: Parameters<SceneRuntime['frame']>[0][] = [];
        const dispose = vi.fn();
        const definition: SceneDefinition = {
            manifest: {
                format: 1,
                engine: '^1.0',
                id: 'test-scene',
                version: '1.0.0',
                name: { en: 'Test Scene' },
                lyrics: { style: 'none' },
                background: { host: 'none' },
                quality: { default: 'low', presets: { low: {}, medium: {}, high: {} } },
            },
            load: async () => async (ctx) => {
                ctx.ready();
                return {
                    frame: (frame) => { frames.push(frame); },
                    dispose,
                };
            },
        };
        hoisted.chosenSceneRef.current = definition;

        const baseProps = {
            mode: 'classic' as const,
            currentTime: motionValue(1),
            currentLineIndex: -1,
            lines: [],
            theme: BASE_THEME,
            audioPower: motionValue(80),
            audioBands: createAudioBands(),
            paused: false,
        };

        await act(async () => {
            root.render(React.createElement(SceneHost, baseProps));
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(raf.pending.size).toBe(1);

        act(() => {
            raf.flushOne(1000);
            raf.flushOne(1016);
        });
        expect(frames.length).toBe(2);
        expect(frames[1].dt).toBeGreaterThan(0);

        // Pausing cancels pending rAF immediately and keeps the scene mounted.
        act(() => {
            root.render(React.createElement(SceneHost, { ...baseProps, paused: true }));
        });
        expect(raf.pending.size).toBe(0);
        expect(dispose).not.toHaveBeenCalled();

        // Resuming restarts tick with lastNow reset so the first resumed frame has dt = 0.
        act(() => {
            root.render(React.createElement(SceneHost, { ...baseProps, paused: false }));
        });
        expect(raf.pending.size).toBe(1);

        act(() => {
            raf.flushOne(5000);
        });
        expect(frames.length).toBe(3);
        expect(frames[2].dt).toBe(0);

        act(() => {
            raf.flushOne(5016);
        });
        expect(frames.length).toBe(4);
        expect(frames[3].dt).toBeCloseTo(0.016, 4);
    });
});
