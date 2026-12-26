// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_THEME } from '@/services/baseThemes';
import type { Line, Theme } from '@/types';
import { ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO } from '@/components/visualizer/definition';
import { ARRIVING_MARK } from '@/components/visualizer/preview/frozenPicture';
import { buildFumeBackgroundScene } from '@/components/visualizer/fume/FumeBackground';
import {
    constrainBlockFocusPointToViewport,
    resolveBlockEntryFocusPoint,
    resolveCameraScaleForBlock,
    resolveFumeHorizontalSafePadding,
} from '@/components/visualizer/fume/fumeCamera';
import { createFumeCameraState, stepFumeCamera } from '@/components/visualizer/fume/fumeCameraStep';
import type { FumeStageDriver, FumeStageScene } from '@/components/visualizer/fume/fumeStage';
import type { FumeArticleLayout, FumeBlock, RenderLineSlice } from '@/components/visualizer/fume/fumeTypes';
import {
    applyFumeSafeAreaEdgeFade,
    resolveFumeSafeAreaFrame,
    useFumeCanvasStage,
} from '@/components/visualizer/fume/useFumeCanvasStage';
import VisualizerFume from '@/components/visualizer/fume/VisualizerFume';
import * as fumeArticleLayout from '@/components/visualizer/fume/fumeArticleLayout';

// test/unit/visualizer/fumeSplitStageSafeArea.test.ts
// Verifies fume split-stage right safe-area clipping & soft edge fade, narrow safe-area camera
// width/focus constraints, background halo alignment to articleCenterX, and anti-flash atomic reflow.

vi.mock('@/components/visualizer/backgrounds/VisualizerBackgroundRenderer', () => ({
    default: () => React.createElement('div', { 'data-testid': 'background-renderer' }),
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
        root?.render(node);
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
        startTime: 4,
        endTime: 8,
        fullText: 'Booked a one-way to Miami with no attitude, tonight',
        words: [
            { text: 'Booked a one-way to Miami with no attitude, tonight', startTime: 4, endTime: 8 },
        ],
    },
];

const makeRenderLine = (text: string, width: number, left = 0, top = 0): RenderLineSlice => {
    const graphemes = Array.from(text);
    const step = graphemes.length > 0 ? width / graphemes.length : 0;
    return {
        id: 'line-0',
        text,
        start: 0,
        end: graphemes.length,
        graphemes,
        glyphOffsets: graphemes.map((_, index) => index * step),
        segments: [],
        left,
        top,
        width,
    };
};

const makeBlock = ({
    x = 120,
    y = 180,
    width = 580,
    lineWidth = 580,
    lineHeight = 52,
    text = 'Booked a one-way to Miami with no attitude, tonight',
}: {
    x?: number;
    y?: number;
    width?: number;
    lineWidth?: number;
    lineHeight?: number;
    text?: string;
} = {}): FumeBlock => {
    const renderLine = makeRenderLine(text, lineWidth, 0, 0);
    const line: Line = {
        startTime: 4,
        endTime: 8,
        fullText: text,
        words: [{ text, startTime: 4, endTime: 8 }],
    };
    return {
        id: 'block-0',
        sourceLineIndex: 0,
        line,
        variant: 'body',
        x,
        y,
        width,
        height: lineHeight,
        innerWidth: width,
        fontPx: 36,
        lineHeight,
        prepared: {} as FumeBlock['prepared'],
        layout: { lines: [], height: lineHeight, lineCount: 1 } as unknown as FumeBlock['layout'],
        graphemes: renderLine.graphemes,
        segmentMetas: [],
        wordRanges: [],
        wordRangeIndexByOffset: [],
        colorRangeIndexByOffset: [],
        renderLines: [renderLine],
    };
};

const makeArticle = (block: FumeBlock, width = 1800, height = 1600): FumeArticleLayout => ({
    width,
    height,
    viewportHeight: 925,
    columns: 3,
    gap: 12,
    paperBounds: { left: 100, top: 80, right: width - 100, bottom: height - 80 },
    blocks: [block],
    blockBySourceLineIndex: new Map([[block.sourceLineIndex, block]]),
    chronologicalBlocks: [block],
    firstRenderableStartTime: block.line.startTime,
    lastChronologicalRenderEndTime: block.line.endTime,
});

interface CanvasCallLog {
    translates: Array<{ x: number; y: number; clipped: boolean }>;
    clipRects: Array<{ x: number; y: number; width: number; height: number }>;
    clipCalls: number;
    gradientStops: Array<{ offset: number; color: string }>;
    gradientArgs: Array<[number, number, number, number]>;
    fillRects: Array<{ x: number; y: number; width: number; height: number; composite: string }>;
    drawImages: number;
}

const createMockCanvasContext = () => {
    const log: CanvasCallLog = {
        translates: [],
        clipRects: [],
        clipCalls: 0,
        gradientStops: [],
        gradientArgs: [],
        fillRects: [],
        drawImages: 0,
    };
    let lastRect: { x: number; y: number; width: number; height: number } | null = null;
    const clipStack: boolean[] = [false];
    let isClipped = false;

    const ctx = {
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        lineCap: 'butt',
        shadowBlur: 0,
        shadowColor: 'transparent',
        font: '16px sans-serif',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save: vi.fn(() => {
            clipStack.push(isClipped);
        }),
        restore: vi.fn(() => {
            isClipped = clipStack.pop() ?? false;
        }),
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        translate: vi.fn((x: number, y: number) => {
            log.translates.push({ x, y, clipped: isClipped });
        }),
        scale: vi.fn(),
        rotate: vi.fn(),
        beginPath: vi.fn(() => {
            lastRect = null;
        }),
        rect: vi.fn((x: number, y: number, width: number, height: number) => {
            lastRect = { x, y, width, height };
        }),
        clip: vi.fn(() => {
            log.clipCalls += 1;
            isClipped = true;
            if (lastRect) {
                log.clipRects.push(lastRect);
            }
        }),
        ellipse: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
        fillRect: vi.fn((x: number, y: number, width: number, height: number) => {
            log.fillRects.push({
                x,
                y,
                width,
                height,
                composite: ctx.globalCompositeOperation,
            });
        }),
        drawImage: vi.fn(() => {
            log.drawImages += 1;
        }),
        createLinearGradient: vi.fn((x0: number, y0: number, x1: number, y1: number) => {
            log.gradientArgs.push([x0, y0, x1, y1]);
            return {
                addColorStop: vi.fn((offset: number, color: string) => {
                    log.gradientStops.push({ offset, color });
                }),
            };
        }),
    };

    return {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        log,
    };
};

beforeEach(() => {
    document.documentElement.removeAttribute('data-android-stage');
});

afterEach(() => {
    if (root) {
        act(() => {
            root?.unmount();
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

describe('Fume split-stage safe-area clipping, soft edge fade, and background alignment', () => {
    it('computes safe-area frame metrics accurately for fullscreen, split-landscape, and edge inputs', () => {
        const full = resolveFumeSafeAreaFrame({ width: 1480, height: 925 }, 0);
        expect(full.safeInsetLeft).toBe(0);
        expect(full.safeLeftPx).toBe(0);
        expect(full.safeClipWidth).toBe(1480);
        expect(full.articleCenterX).toBe(740);
        expect(full.edgeFadePx).toBe(0);

        const split = resolveFumeSafeAreaFrame({ width: 1480, height: 925 }, ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO);
        expect(split.safeInsetLeft).toBeCloseTo(0.42, 4);
        expect(split.safeLeftPx).toBeCloseTo(1480 * 0.42, 4);
        expect(split.safeClipWidth).toBeCloseTo(1480 * 0.58, 4);
        expect(split.articleCenterX).toBeCloseTo(1480 * 0.71, 4);
        expect(split.edgeFadePx).toBeGreaterThanOrEqual(24);
        expect(split.edgeFadePx).toBeLessThanOrEqual(64);
        expect(split.edgeFadePx).toBeLessThan(resolveFumeHorizontalSafePadding(split.safeWidth));

        const nanFrame = resolveFumeSafeAreaFrame({ width: 1200, height: 800 }, Number.NaN);
        expect(nanFrame.safeInsetLeft).toBe(0);
        expect(nanFrame.articleCenterX).toBe(600);
    });

    it('clips article rendering strictly to [safeLeftPx, viewport.width], aligns background to articleCenterX outside clip, and fades edges', () => {
        const viewport = { width: 1480, height: 925 };
        const block = makeBlock();
        const article = makeArticle(block);
        const backgroundScene = buildFumeBackgroundScene({
            viewport,
            world: { width: article.width, height: article.height },
            paperBounds: article.paperBounds,
            seed: 'fume-split-test',
        });

        const mainMock = createMockCanvasContext();
        const offscreenMock = createMockCanvasContext();

        let mainCanvasElement: HTMLCanvasElement | null = null;
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContextStub(
            this: HTMLCanvasElement,
            contextId: string,
        ) {
            if (contextId !== '2d') {
                return null;
            }
            if (this === mainCanvasElement) {
                return mainMock.ctx;
            }
            return offscreenMock.ctx;
        } as unknown as HTMLCanvasElement['getContext']);

        const driver: FumeStageDriver = {
            currentTime: motionValue(5),
            audioPower: motionValue(0),
            audioBands: createAudioBands(),
            cameraState: createFumeCameraState(),
            getLineIndex: () => 0,
            onPrintedContent: vi.fn(),
        };

        const scene: FumeStageScene = {
            article,
            lines: SAMPLE_LINES,
            theme: DEFAULT_THEME as Theme,
            viewport,
            backgroundScene,
            overviewCamera: null,
            overviewStartTime: Number.POSITIVE_INFINITY,
            passedFadeDuration: 2,
            cameraSpeed: 1,
            cameraTrackingMode: 'smooth',
            glowIntensity: 1,
            backgroundObjectOpacity: 0.5,
            showPrintStamp: false,
            textHoldRatio: 0.6,
            showText: true,
            staticMode: false,
            safeInsetLeft: ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
        };

        const StageHarness: React.FC<{ stageScene: FumeStageScene }> = ({ stageScene }) => {
            const canvasRef = useRef<HTMLCanvasElement | null>(null);
            useFumeCanvasStage(canvasRef, stageScene, driver, true, 1);
            return React.createElement('canvas', {
                ref: (el: HTMLCanvasElement | null) => {
                    canvasRef.current = el;
                    mainCanvasElement = el;
                },
            });
        };

        mount(React.createElement(StageHarness, { stageScene: scene }));

        const expectedFrame = resolveFumeSafeAreaFrame(viewport, ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO);

        // Background layer translates to articleCenterX OUTSIDE clip scope
        const unclippedTranslates = mainMock.log.translates.filter(entry => !entry.clipped);
        expect(unclippedTranslates.some(entry => Math.abs(entry.x - expectedFrame.articleCenterX) < 0.01)).toBe(true);

        // Strict clip() established on [safeLeftPx, viewport.width]
        expect(mainMock.log.clipCalls).toBe(1);
        expect(mainMock.log.clipRects[0]?.x).toBeCloseTo(expectedFrame.safeLeftPx, 2);
        expect(mainMock.log.clipRects[0]?.width).toBeCloseTo(expectedFrame.safeClipWidth, 2);
        expect((mainMock.log.clipRects[0]?.x ?? 0) + (mainMock.log.clipRects[0]?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 0.01);

        // Offscreen article layer applies destination-in horizontal fade mask and composites onto main canvas
        const fadeRect = offscreenMock.log.fillRects.find(entry => entry.composite === 'destination-in');
        expect(fadeRect).toBeDefined();
        expect(fadeRect?.x).toBeCloseTo(expectedFrame.safeLeftPx, 2);
        expect(fadeRect?.width).toBeCloseTo(expectedFrame.safeClipWidth, 2);
        expect(offscreenMock.log.gradientStops.map(stop => stop.color)).toEqual([
            'rgba(0, 0, 0, 0)',
            'rgba(0, 0, 0, 1)',
            'rgba(0, 0, 0, 1)',
            'rgba(0, 0, 0, 0)',
        ]);
        expect(mainMock.log.drawImages).toBeGreaterThanOrEqual(1);
    });

    it('keeps fullscreen mode unclipped and centered at viewportCenterX when safeInsetLeft is 0', () => {
        const viewport = { width: 1480, height: 925 };
        const block = makeBlock();
        const article = makeArticle(block);
        const backgroundScene = buildFumeBackgroundScene({
            viewport,
            world: { width: article.width, height: article.height },
            paperBounds: article.paperBounds,
            seed: 'fume-full-test',
        });

        const mainMock = createMockCanvasContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
            (() => mainMock.ctx) as unknown as HTMLCanvasElement['getContext'],
        );

        const driver: FumeStageDriver = {
            currentTime: motionValue(5),
            audioPower: motionValue(0),
            audioBands: createAudioBands(),
            cameraState: createFumeCameraState(),
            getLineIndex: () => 0,
            onPrintedContent: vi.fn(),
        };

        const scene: FumeStageScene = {
            article,
            lines: SAMPLE_LINES,
            theme: DEFAULT_THEME as Theme,
            viewport,
            backgroundScene,
            overviewCamera: null,
            overviewStartTime: Number.POSITIVE_INFINITY,
            passedFadeDuration: 2,
            cameraSpeed: 1,
            cameraTrackingMode: 'smooth',
            glowIntensity: 1,
            backgroundObjectOpacity: 0.5,
            showPrintStamp: false,
            textHoldRatio: 0.6,
            showText: true,
            staticMode: false,
            safeInsetLeft: 0,
        };

        const StageHarness: React.FC = () => {
            const canvasRef = useRef<HTMLCanvasElement | null>(null);
            useFumeCanvasStage(canvasRef, scene, driver, true, 1);
            return React.createElement('canvas', { ref: canvasRef });
        };

        mount(React.createElement(StageHarness));

        expect(mainMock.log.clipCalls).toBe(0);
        expect(mainMock.log.translates.some(entry => Math.abs(entry.x - 740) < 0.01)).toBe(true);
    });

    it('no-ops applyFumeSafeAreaEdgeFade cleanly when edgeFadePx or width is zero', () => {
        const mock = createMockCanvasContext();
        applyFumeSafeAreaEdgeFade(mock.ctx, 600, 0, 925, 48, 2);
        applyFumeSafeAreaEdgeFade(mock.ctx, 600, 800, 925, 0, 2);
        expect(mock.log.fillRects.length).toBe(0);
    });
});

describe('Fume narrow safe-area camera scaling and horizontal focus centering', () => {
    it('caps camera scale by articleViewport width minus safe padding for wide lines in split mode', () => {
        const splitViewport = { width: 858, height: 925 };
        const wideBlock = makeBlock({ width: 580, lineWidth: 580, lineHeight: 52 });

        const splitScale = resolveCameraScaleForBlock(wideBlock, splitViewport);
        const padding = resolveFumeHorizontalSafePadding(splitViewport.width);
        expect((wideBlock.renderLines[0]?.width ?? 0) * splitScale).toBeLessThanOrEqual(
            splitViewport.width - padding * 2 + 0.01,
        );

        // Fullscreen wide viewport keeps original larger scale without unnecessary shrinking
        const fullViewport = { width: 1480, height: 925 };
        const fullScale = resolveCameraScaleForBlock(wideBlock, fullViewport);
        expect(fullScale).toBeGreaterThan(splitScale);
    });

    it('biases entry and tracked focus points horizontally so wide lines stay inside safe margins', () => {
        const splitViewport = { width: 858, height: 925 };
        const wideBlock = makeBlock({ x: 100, width: 520, lineWidth: 520, lineHeight: 52 });
        const scale = resolveCameraScaleForBlock(wideBlock, splitViewport);
        const padding = resolveFumeHorizontalSafePadding(splitViewport.width);

        // Legacy call without viewport remains backwards compatible (anchors at line start)
        const legacyEntry = resolveBlockEntryFocusPoint(wideBlock);
        expect(legacyEntry.x).toBe(100);

        // Viewport-aware entry focus shifts right of line start so the right edge never overflows
        const constrainedEntry = resolveBlockEntryFocusPoint(wideBlock, splitViewport, scale);
        expect(constrainedEntry.x).toBeGreaterThan(100);

        const screenLeftAtEntry = splitViewport.width * 0.5 + (100 - constrainedEntry.x) * scale;
        const screenRightAtEntry = splitViewport.width * 0.5 + (100 + 520 - constrainedEntry.x) * scale;
        expect(screenLeftAtEntry).toBeGreaterThanOrEqual(padding - 0.5);
        expect(screenRightAtEntry).toBeLessThanOrEqual(splitViewport.width - padding + 0.5);

        // Tracked focus at the very end of the line also keeps the left edge inside safe padding
        const constrainedEnd = constrainBlockFocusPointToViewport(
            wideBlock,
            { x: 620, y: constrainedEntry.y },
            splitViewport,
            scale,
        );
        const screenLeftAtEnd = splitViewport.width * 0.5 + (100 - constrainedEnd.x) * scale;
        const screenRightAtEnd = splitViewport.width * 0.5 + (100 + 520 - constrainedEnd.x) * scale;
        expect(screenLeftAtEnd).toBeGreaterThanOrEqual(padding - 0.5);
        expect(screenRightAtEnd).toBeLessThanOrEqual(splitViewport.width - padding + 0.5);
    });

    it('converges stepFumeCamera onto a safe focus target inside narrow split-landscape bounds', () => {
        const splitViewport = { width: 858, height: 925 };
        const wideBlock = makeBlock({ x: 200, y: 300, width: 560, lineWidth: 560, lineHeight: 52 });
        const article = makeArticle(wideBlock);
        const state = createFumeCameraState();

        for (let step = 0; step < 90; step += 1) {
            stepFumeCamera(state, {
                article,
                time: 4.1 + step * 0.016,
                now: step * 16,
                dt: 1 / 60,
                lineIndex: 0,
                viewport: splitViewport,
                overviewCamera: null,
                overviewStartTime: Number.POSITIVE_INFINITY,
                cameraSpeed: 1,
                cameraTrackingMode: 'smooth',
                staticMode: true,
                animationIntensity: 'normal',
            });
        }

        const padding = resolveFumeHorizontalSafePadding(splitViewport.width);
        const screenLeft = splitViewport.width * 0.5 + (wideBlock.x - state.camera.x) * state.camera.scale;
        const screenRight = splitViewport.width * 0.5 + (wideBlock.x + 560 - state.camera.x) * state.camera.scale;
        expect(screenLeft).toBeGreaterThanOrEqual(padding - 2);
        expect(screenRight).toBeLessThanOrEqual(splitViewport.width - padding + 2);
    });
});

describe('VisualizerFume 420ms throttled sizing and anti-flash atomic split/fullscreen transition', () => {
    it('migrates container observation to useVisualizerContainerSize instead of native ResizeObserver', () => {
        const source = readFileSync(
            resolve(process.cwd(), 'src/components/visualizer/fume/VisualizerFume.tsx'),
            'utf8',
        );
        expect(source).toContain('useVisualizerContainerSize');
        expect(source).not.toContain('new ResizeObserver');
    });

    it('shows Hourglass on cold start, then keeps old layout atomically without flashing Hourglass during split-stage switch', async () => {
        vi.useFakeTimers();

        const pendingCallbacks: Array<(article: FumeArticleLayout | null) => void> = [];
        vi.spyOn(fumeArticleLayout, 'buildArticleLayout').mockImplementation(function* mockBuild() {
            yield;
            return null;
        });
        vi.spyOn(fumeArticleLayout, 'runLayoutInSlices').mockImplementation((_gen, onDone) => {
            pendingCallbacks.push(onDone);
            return () => undefined;
        });

        const mainMock = createMockCanvasContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
            (() => mainMock.ctx) as unknown as HTMLCanvasElement['getContext'],
        );

        const baseProps = {
            currentTime: motionValue(5),
            currentLineIndex: 0,
            lines: SAMPLE_LINES,
            theme: DEFAULT_THEME,
            audioPower: motionValue(0),
            audioBands: createAudioBands(),
            paused: true,
        };

        // 1. Cold start: no article yet -> Hourglass card with ARRIVING_MARK is shown
        const host = mount(React.createElement(VisualizerFume, baseProps));
        expect(host.querySelector(`[${ARRIVING_MARK}]`)).not.toBeNull();

        // Advance rAF + 0ms timeout to trigger initial layout slice
        act(() => {
            vi.advanceTimersByTime(32);
        });
        expect(pendingCallbacks.length).toBe(1);

        const initialArticle = makeArticle(makeBlock({ x: 100, width: 480, lineWidth: 480 }));
        act(() => {
            pendingCallbacks.shift()?.(initialArticle);
        });

        // Initial article ready -> Hourglass disappears
        expect(host.querySelector(`[${ARRIVING_MARK}]`)).toBeNull();
        expect(mainMock.log.clipCalls).toBe(0);

        // 2. Switch to split-landscape: async reflow starts, Hourglass MUST NOT flash, old safeInsetLeft (0) stays atomic
        await act(async () => {
            document.documentElement.setAttribute('data-android-stage', 'split-landscape');
            await Promise.resolve();
        });

        // Still pending debounce/slices -> no Hourglass card and still no split clip applied prematurely
        expect(host.querySelector(`[${ARRIVING_MARK}]`)).toBeNull();
        expect(mainMock.log.clipCalls).toBe(0);

        act(() => {
            vi.advanceTimersByTime(150);
        });
        expect(host.querySelector(`[${ARRIVING_MARK}]`)).toBeNull();
        expect(pendingCallbacks.length).toBe(1);
        expect(mainMock.log.clipCalls).toBe(0);

        // 3. Atomic commit when new split article finishes -> safeInsetLeft (0.42) applies together with new article
        const splitArticle = makeArticle(makeBlock({ x: 80, width: 420, lineWidth: 420 }), 1400, 1500);
        act(() => {
            pendingCallbacks.shift()?.(splitArticle);
        });
        expect(host.querySelector(`[${ARRIVING_MARK}]`)).toBeNull();
        expect(mainMock.log.clipCalls).toBeGreaterThanOrEqual(1);
    });
});
