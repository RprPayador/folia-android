// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { DEFAULT_MONET_TUNING, type Line, type VisualizerMode } from '@/types';
import { DEFAULT_NEBBIA_TUNING } from '@/components/visualizer/nebbia/types';
import {
    ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
    ANDROID_SPLIT_STAGE_TRANSITION_MS,
    isVisualizerSelfBackdrop,
    type SplitStageLayoutInfo,
} from '@/components/visualizer/definition';
import { getVisualizerRegistryEntry } from '@/components/visualizer/registry';
import {
    useIsAndroidSplitLandscapeStage,
    useSplitStageLayout,
    useVisualizerContainerSize,
} from '@/components/visualizer/splitStageLayout';
import VisualizerStyleTransition, { useStyleSwitch } from '@/components/visualizer/styleTransition/VisualizerStyleTransition';
import VisualizerShell from '@/components/visualizer/VisualizerShell';
import VisualizerStill from '@/components/visualizer/still/VisualizerStill';
import VisualizerMonet from '@/components/visualizer/monet/VisualizerMonet';
import { getTiltAvailableWidth } from '@/components/visualizer/tilt/VisualizerTilt';
import { MachiCamera } from '@/components/visualizer/machi/engine/camera';
import { layoutNebbiaSong } from '@/components/visualizer/nebbia/nebbiaLayout';
import type { NebbiaSourceLine } from '@/components/visualizer/nebbia/nebbiaChars';

// test/unit/visualizer/splitStageLayeringAndAdaptation.test.ts
// Verifies Android tablet landscape split-stage backdrop/foreground layering, shared hooks,
// multi-mode layout adaptation, self-backdrop safe-zone framing, and the unified intro preview.

vi.mock('@/components/visualizer/backgrounds/VisualizerBackgroundRenderer', () => ({
    default: () => React.createElement('div', { 'data-testid': 'background-renderer' }),
}));
vi.mock('@/components/visualizer/monet/AudioOverlay', () => ({
    default: () => React.createElement('div', { 'data-testid': 'monet-audio-overlay' }),
}));
vi.mock('@/components/visualizer/monet/MonetFloatingDecor', () => ({
    default: () => React.createElement('div', { 'data-testid': 'monet-floating-decor' }),
}));
vi.mock('@/components/visualizer/monet/MonetLyricsRail', () => ({
    default: () => React.createElement('div', { 'data-testid': 'monet-lyrics-rail' }),
}));
vi.mock('@/components/visualizer/monet/MonetPortraitImage', () => ({
    default: () => React.createElement('div', { 'data-testid': 'monet-portrait-image' }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const mount = (node: React.ReactElement) => {
    if (!container) {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    }
    act(() => {
        root!.render(node);
    });
    return container;
};

const createAudioBands = () => ({
    bass: motionValue(0),
    lowMid: motionValue(0),
    mid: motionValue(0),
    vocal: motionValue(0),
    treble: motionValue(0),
});

const SAMPLE_LINES: Line[] = [
    {
        startTime: 8,
        endTime: 12,
        fullText: 'First opening line of the song',
        words: [{ text: 'First opening line of the song', startTime: 8, endTime: 12 }],
    },
    {
        startTime: 13,
        endTime: 17,
        fullText: 'Second opening line follows softly',
        words: [{ text: 'Second opening line follows softly', startTime: 13, endTime: 17 }],
    },
    {
        startTime: 18,
        endTime: 22,
        fullText: 'Third opening line completes preview',
        words: [{ text: 'Third opening line completes preview', startTime: 18, endTime: 22 }],
    },
    {
        startTime: 23,
        endTime: 27,
        fullText: 'Fourth line should not appear in 3-line intro preview',
        words: [{ text: 'Fourth line should not appear in 3-line intro preview', startTime: 23, endTime: 27 }],
    },
];

beforeEach(() => {
    document.documentElement.removeAttribute('data-android-stage');
});

afterEach(() => {
    if (root) {
        act(() => {
            root!.unmount();
        });
        root = null;
    }
    if (container) {
        container.remove();
        container = null;
    }
    document.documentElement.removeAttribute('data-android-stage');
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('Split-stage self-backdrop layering contract', () => {
    it('classifies self-backdrop visualizers statically and reacts dynamically to Nebbia behind tuning', () => {
        expect(isVisualizerSelfBackdrop(getVisualizerRegistryEntry('machi'))).toBe(true);
        expect(isVisualizerSelfBackdrop(getVisualizerRegistryEntry('metaphor'))).toBe(true);
        expect(isVisualizerSelfBackdrop(getVisualizerRegistryEntry('still'))).toBe(true);
        expect(isVisualizerSelfBackdrop(getVisualizerRegistryEntry('nebbia'))).toBe(true);
        expect(isVisualizerSelfBackdrop(getVisualizerRegistryEntry('nebbia'), {
            nebbia: { ...DEFAULT_NEBBIA_TUNING, behind: 'scene' },
        } as Parameters<typeof isVisualizerSelfBackdrop>[1])).toBe(true);
        // When Nebbia switches to see-through backdrop mode, the shared background renders behind it
        // so it must no longer be treated as a self-backdrop visualizer.
        expect(isVisualizerSelfBackdrop(getVisualizerRegistryEntry('nebbia'), {
            nebbia: { ...DEFAULT_NEBBIA_TUNING, behind: 'backdrop' },
        } as Parameters<typeof isVisualizerSelfBackdrop>[1])).toBe(false);

        for (const mode of ['classic', 'monet', 'tilt', 'partita', 'cappella', 'cadenza', 'diorama'] as const) {
            expect(isVisualizerSelfBackdrop(getVisualizerRegistryEntry(mode))).toBe(false);
        }
    });

    it('tags [data-visualizer-style] with data-visualizer-self-backdrop and exposes SplitStageLayoutContext', () => {
        document.documentElement.setAttribute('data-android-stage', 'split-landscape');
        let observedContext: SplitStageLayoutInfo = {
            stageMode: 'fullscreen',
            isSplitLandscape: false,
            isTabletop: false,
            isBookFoldAligned: false,
            insetLeftRatio: 0,
            insetBottomRatio: 0,
            selfBackdrop: false,
        };

        const Probe: React.FC = () => {
            observedContext = useSplitStageLayout();
            return React.createElement('div', { 'data-testid': 'probe' });
        };

        const Harness: React.FC<{ mode: VisualizerMode; selfBackdrop: boolean }> = ({ mode, selfBackdrop }) => {
            const styleSwitch = useStyleSwitch(mode, null);
            return React.createElement(VisualizerStyleTransition, {
                styleSwitch,
                transition: null,
                isSelfBackdrop: () => selfBackdrop,
                renderStyle: () => React.createElement(Probe),
            });
        };

        const host = mount(React.createElement(Harness, { mode: 'machi', selfBackdrop: true }));
        const machiSlot = host.querySelector('[data-visualizer-style="machi"]');
        expect(machiSlot?.getAttribute('data-visualizer-self-backdrop')).toBe('true');
        expect(observedContext).toEqual({
            stageMode: 'split-landscape',
            isSplitLandscape: true,
            isTabletop: false,
            isBookFoldAligned: false,
            insetLeftRatio: ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
            insetBottomRatio: 0,
            selfBackdrop: true,
        });

        mount(React.createElement(Harness, { mode: 'nebbia', selfBackdrop: false }));
        const nebbiaSlot = host.querySelector('[data-visualizer-style="nebbia"]');
        expect(nebbiaSlot?.getAttribute('data-visualizer-self-backdrop')).toBeNull();
        expect(observedContext).toEqual({
            stageMode: 'split-landscape',
            isSplitLandscape: true,
            isTabletop: false,
            isBookFoldAligned: false,
            insetLeftRatio: ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
            insetBottomRatio: 0,
            selfBackdrop: false,
        });
    });

    it('locks android.css unified full-bleed visualizer, safe-area, subtitle, and reduced-motion rules', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(css).toContain('--folia-split-stage-inset-left: 42%');
        expect(css).toMatch(
            /html\[data-android-stage='split-landscape'\]\s*\[data-testid='player-visual-surface'\]\s*\[data-visualizer-style\]\s*\{[^}]*left:\s*0\s*!important;[^}]*width:\s*100%\s*!important;/,
        );
        expect(css).not.toContain("[data-visualizer-style][data-visualizer-self-backdrop='true']");
        expect(css).toContain("[data-visualizer-safe-area='true']");
        expect(css).toContain("[data-visualizer-subtitle-overlay='true']");
        expect(css).toContain("[data-visualizer-harmony-overlay='true']");
        expect(css).toContain("[data-visualizer-split-intro-active='true'] [data-visualizer-waiting-fallback='true']");
        expect(css).toContain('prefers-reduced-motion: reduce');
    });
});

describe('Shared split-stage and container-size hooks', () => {
    it('subscribes to data-android-stage changes and respects disabled flag', async () => {
        const StageProbe: React.FC<{ disabled?: boolean }> = ({ disabled = false }) => {
            const isSplit = useIsAndroidSplitLandscapeStage(disabled);
            return React.createElement('div', { 'data-testid': 'stage-flag' }, String(isSplit));
        };

        const host = mount(React.createElement(StageProbe));
        expect(host.querySelector('[data-testid="stage-flag"]')?.textContent).toBe('false');

        await act(async () => {
            document.documentElement.setAttribute('data-android-stage', 'split-landscape');
            await Promise.resolve();
        });
        expect(host.querySelector('[data-testid="stage-flag"]')?.textContent).toBe('true');

        mount(React.createElement(StageProbe, { disabled: true }));
        expect(host.querySelector('[data-testid="stage-flag"]')?.textContent).toBe('false');

        mount(React.createElement(StageProbe, { disabled: false }));
        expect(host.querySelector('[data-testid="stage-flag"]')?.textContent).toBe('true');

        await act(async () => {
            document.documentElement.setAttribute('data-android-stage', 'fullscreen');
            await Promise.resolve();
        });
        expect(host.querySelector('[data-testid="stage-flag"]')?.textContent).toBe('false');
    });

    it('observes container dimensions with ResizeObserver and coalesces during 420ms stage transitions', async () => {
        vi.useFakeTimers();
        const callbacks: ResizeObserverCallback[] = [];
        class MockResizeObserver {
            constructor(cb: ResizeObserverCallback) {
                callbacks.push(cb);
            }
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);

        const SizeProbe: React.FC = () => {
            const ref = useRef<HTMLDivElement | null>(null);
            const size = useVisualizerContainerSize(ref, { fallbackWidth: 1200, fallbackHeight: 800 });
            return React.createElement('div', { ref, 'data-testid': 'size-probe' }, `${size.width}x${size.height}`);
        };

        const host = mount(React.createElement(SizeProbe));
        expect(callbacks.length).toBeGreaterThan(0);

        const triggerResize = (width: number, height: number) => {
            const entry = {
                contentRect: { width, height } as DOMRectReadOnly,
            } as ResizeObserverEntry;
            callbacks.forEach(cb => cb([entry], {} as ResizeObserver));
        };

        // Outside transition: commits on next rAF
        act(() => {
            triggerResize(1280, 800);
            vi.advanceTimersByTime(32);
        });
        expect(host.querySelector('[data-testid="size-probe"]')?.textContent).toBe('1280x800');

        // Trigger stage transition -> intermediate ticks are throttled until 420ms settles
        await act(async () => {
            document.documentElement.setAttribute('data-android-stage', 'split-landscape');
            await Promise.resolve();
        });

        act(() => {
            triggerResize(980, 800);
            triggerResize(820, 800);
            triggerResize(742, 800);
            vi.advanceTimersByTime(100);
        });
        expect(host.querySelector('[data-testid="size-probe"]')?.textContent).toBe('1280x800');

        act(() => {
            vi.advanceTimersByTime(ANDROID_SPLIT_STAGE_TRANSITION_MS);
        });
        expect(host.querySelector('[data-testid="size-probe"]')?.textContent).toBe('742x800');

        vi.unstubAllGlobals();
    });

    it('falls back to window resize when ResizeObserver is unavailable', () => {
        const originalRO = globalThis.ResizeObserver;
        // @ts-expect-error testing runtime fallback when ResizeObserver is undefined
        delete globalThis.ResizeObserver;

        try {
            Object.defineProperty(window, 'innerWidth', { value: 900, configurable: true });
            Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true });

            const SizeProbe: React.FC = () => {
                const ref = useRef<HTMLDivElement | null>(null);
                const size = useVisualizerContainerSize(ref);
                return React.createElement('div', { ref, 'data-testid': 'fallback-probe' }, `${size.width}x${size.height}`);
            };

            const host = mount(React.createElement(SizeProbe));
            expect(host.querySelector('[data-testid="fallback-probe"]')?.textContent).toBe('900x600');

            act(() => {
                Object.defineProperty(window, 'innerWidth', { value: 740, configurable: true });
                window.dispatchEvent(new Event('resize'));
            });
            expect(host.querySelector('[data-testid="fallback-probe"]')?.textContent).toBe('740x600');
        } finally {
            globalThis.ResizeObserver = originalRO;
        }
    });
});

describe('Self-backdrop foreground safe-zone framing', () => {
    it('shifts MachiCamera horizontal projection frustum into the right 58% safe area', () => {
        const machi = new MachiCamera();
        machi.setAspect(1280, 800);
        machi.setSafeInsetLeft(0);
        expect(machi.camera.left + machi.camera.right).toBeCloseTo(0, 5);

        machi.setSafeInsetLeft(ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO);
        // OrthographicCamera projects x = 0 to NDC x = -(left + right) / (right - left).
        const ndcCenter = -(machi.camera.left + machi.camera.right) / (machi.camera.right - machi.camera.left);
        expect(ndcCenter).toBeCloseTo(ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO, 4);

        machi.setSafeInsetLeft(0);
        expect(machi.camera.left + machi.camera.right).toBeCloseTo(0, 5);
    });

    it('constrains Nebbia writing area to the right 58% safe zone when safeInsetLeft is set', () => {
        const makeSourceLine = (text: string, t: number, end: number, next: number): NebbiaSourceLine => {
            const chars = Array.from(text).map((ch, idx) => ({
                ch,
                t: t + idx * 0.1,
                d: 0.1,
            }));
            return {
                t,
                end,
                next,
                chars,
                words: chars.map((_, idx) => [idx]),
            };
        };

        const W = 1280;
        const H = 800;
        const sourceLines = [
            makeSourceLine('雨落窗前轻声吟唱', 4, 8, 9),
            makeSourceLine('夜色渐浓灯火阑珊', 9, 13, Infinity),
        ];

        const splitSafeLaid = layoutNebbiaSong(sourceLines, {
            W,
            H,
            jitter: 0,
            layouts: ['ribbon', 'lines2'],
            fontScale: 1,
            safeInsetLeft: ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
            visibleUntil: i => sourceLines[i].end + 4,
            fogAt: i => sourceLines[i].end + 1,
        });

        expect(splitSafeLaid.length).toBe(2);
        const leftBound = W * ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO;
        for (const chars of splitSafeLaid) {
            expect(chars.length).toBeGreaterThan(0);
            for (const pos of chars) {
                expect(pos.x - pos.s / 2).toBeGreaterThanOrEqual(leftBound - 1);
                expect(pos.x + pos.s / 2).toBeLessThanOrEqual(W + 1);
            }
        }
    });

    it('marks Still lyric stack with data-visualizer-safe-area while keeping backdrop full-bleed', () => {
        const host = mount(
            React.createElement(VisualizerStill, {
                currentTime: motionValue(9),
                currentLineIndex: 0,
                lines: SAMPLE_LINES,
                theme: DEFAULT_THEME,
                audioPower: motionValue(0),
                audioBands: createAudioBands(),
            }),
        );

        const safeArea = host.querySelector('[data-visualizer-safe-area="true"]');
        expect(safeArea).not.toBeNull();
        expect(safeArea?.textContent).toContain('First opening line of the song');
    });
});

describe('Multi-mode layout adaptation in split-landscape', () => {
    it('hides Monet duplicate portrait in split-landscape, restores on fullscreen, and preserves preview mode', async () => {
        const baseProps = {
            currentTime: motionValue(9),
            currentLineIndex: 0,
            lines: SAMPLE_LINES,
            theme: DEFAULT_THEME,
            audioPower: motionValue(0),
            audioBands: createAudioBands(),
            coverUrl: 'https://example.com/cover.jpg',
            monetTuning: { ...DEFAULT_MONET_TUNING, portraitSource: 'cover' as const },
        };

        document.documentElement.setAttribute('data-android-stage', 'split-landscape');
        const host = mount(React.createElement(VisualizerMonet, baseProps));
        expect(host.querySelector('[data-testid="monet-portrait-image"]')).toBeNull();

        // Preview mode must never suppress the portrait even while split-landscape is active.
        mount(React.createElement(VisualizerMonet, { ...baseProps, isPreviewMode: true }));
        expect(host.querySelector('[data-testid="monet-portrait-image"]')).not.toBeNull();

        // Fullscreen mode restores the portrait immediately.
        mount(React.createElement(VisualizerMonet, { ...baseProps, isPreviewMode: false }));
        expect(host.querySelector('[data-testid="monet-portrait-image"]')).toBeNull();
        await act(async () => {
            document.documentElement.setAttribute('data-android-stage', 'fullscreen');
            await Promise.resolve();
        });
        expect(host.querySelector('[data-testid="monet-portrait-image"]')).not.toBeNull();
    });

    it('derives Tilt available width from observed container width rather than full window width', () => {
        expect(getTiltAvailableWidth(700)).toBeCloseTo(700 * 0.85, 4);
        expect(getTiltAvailableWidth(1280)).toBeCloseTo(1280 * 0.85, 4);
        expect(getTiltAvailableWidth(200)).toBeCloseTo(320 * 0.85, 4);
    });
});

describe('Unified shared split-stage intro preview overlay', () => {
    it('shows breathing countdown and up to 3 clickable intro lines in split-landscape, then hides when activeLine appears', () => {
        document.documentElement.setAttribute('data-android-stage', 'split-landscape');
        const onSeek = vi.fn();
        const currentTime = motionValue(2.2);

        const sharedProps = {
            currentTime,
            currentLineIndex: -1,
            lines: SAMPLE_LINES,
            showText: true,
            lyricsFontScale: 1,
            onLyricLineSeek: onSeek,
        };

        const host = mount(
            React.createElement(VisualizerShell, {
                theme: DEFAULT_THEME,
                audioPower: motionValue(0),
                audioBands: createAudioBands(),
                sharedProps,
                children: React.createElement('div', { 'data-visualizer-waiting-fallback': 'true' }, 'Waiting...'),
            }),
        );

        const overlay = host.querySelector('[data-testid="split-stage-shared-intro-preview"]');
        expect(overlay).not.toBeNull();
        expect(overlay?.getAttribute('data-visualizer-safe-area')).toBe('true');
        expect(host.querySelector('[data-testid="split-stage-intro-countdown"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="split-stage-intro-countdown-seconds"]')?.textContent).toBe('6s');
        expect(overlay?.textContent).toContain('First opening line of the song');
        expect(overlay?.textContent).toContain('Second opening line follows softly');
        expect(overlay?.textContent).toContain('Third opening line completes preview');
        expect(overlay?.textContent).not.toContain('Fourth line should not appear');
        expect(host.firstElementChild?.getAttribute('data-visualizer-split-intro-active')).toBe('true');

        const buttons = overlay?.querySelectorAll('button') ?? [];
        expect(buttons.length).toBe(3);
        act(() => {
            buttons[1]?.click();
        });
        expect(onSeek).toHaveBeenCalledWith(13);

        // Once the first vocal line becomes active, the shared intro preview auto-hides.
        mount(
            React.createElement(VisualizerShell, {
                theme: DEFAULT_THEME,
                audioPower: motionValue(0),
                audioBands: createAudioBands(),
                sharedProps: {
                    ...sharedProps,
                    currentLineIndex: 0,
                },
                children: React.createElement('div', null, 'Active lyric'),
            }),
        );

        expect(host.firstElementChild?.getAttribute('data-visualizer-split-intro-active')).toBeNull();
        expect(host.querySelector('[data-testid="split-stage-shared-intro-preview"]')).toBeNull();
    });

    it('does not render shared intro preview for instrumental tracks, preview mode, fullscreen, or opted-out modes', () => {
        document.documentElement.setAttribute('data-android-stage', 'split-landscape');
        const currentTime = motionValue(1);

        // Instrumental / empty lyrics
        const host = mount(
            React.createElement(VisualizerShell, {
                theme: DEFAULT_THEME,
                audioPower: motionValue(0),
                audioBands: createAudioBands(),
                sharedProps: {
                    currentTime,
                    currentLineIndex: -1,
                    lines: [],
                    showText: true,
                },
                children: React.createElement('div'),
            }),
        );
        expect(host.querySelector('[data-testid="split-stage-shared-intro-preview"]')).toBeNull();

        // Preview mode
        mount(
            React.createElement(VisualizerShell, {
                theme: DEFAULT_THEME,
                audioPower: motionValue(0),
                audioBands: createAudioBands(),
                sharedProps: {
                    currentTime,
                    currentLineIndex: -1,
                    lines: SAMPLE_LINES,
                    showText: true,
                    isPreviewMode: true,
                },
                children: React.createElement('div'),
            }),
        );
        expect(host.querySelector('[data-testid="split-stage-shared-intro-preview"]')).toBeNull();

        // Opted-out mode (classic/monet/still)
        mount(
            React.createElement(VisualizerShell, {
                theme: DEFAULT_THEME,
                audioPower: motionValue(0),
                audioBands: createAudioBands(),
                disableSplitIntroPreview: true,
                sharedProps: {
                    currentTime,
                    currentLineIndex: -1,
                    lines: SAMPLE_LINES,
                    showText: true,
                },
                children: React.createElement('div'),
            }),
        );
        expect(host.querySelector('[data-testid="split-stage-shared-intro-preview"]')).toBeNull();

        // Fullscreen stage
        document.documentElement.setAttribute('data-android-stage', 'fullscreen');
        mount(
            React.createElement(VisualizerShell, {
                theme: DEFAULT_THEME,
                audioPower: motionValue(0),
                audioBands: createAudioBands(),
                sharedProps: {
                    currentTime,
                    currentLineIndex: -1,
                    lines: SAMPLE_LINES,
                    showText: true,
                },
                children: React.createElement('div'),
            }),
        );
        expect(host.querySelector('[data-testid="split-stage-shared-intro-preview"]')).toBeNull();
    });
});
