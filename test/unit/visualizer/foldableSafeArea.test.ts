// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VisualizerMode } from '@/types';
import {
    ANDROID_SAFE_AREA_MAX_INSET_RATIO,
    ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
    ANDROID_TABLETOP_STAGE_INSET_BOTTOM_RATIO,
    type SplitStageLayoutInfo,
} from '@/components/visualizer/definition';
import {
    DEFAULT_ANDROID_STAGE_SAFE_AREA,
    readAndroidStageSafeArea,
    useAndroidStageSafeArea,
    useSplitStageLayout,
    type AndroidStageSafeArea,
} from '@/components/visualizer/splitStageLayout';
import VisualizerStyleTransition, { useStyleSwitch } from '@/components/visualizer/styleTransition/VisualizerStyleTransition';
import { MachiCamera } from '@/components/visualizer/machi/engine/camera';
import { layoutNebbiaSong } from '@/components/visualizer/nebbia/nebbiaLayout';
import type { NebbiaSourceLine } from '@/components/visualizer/nebbia/nebbiaChars';
import { resolveSonnetSafeAreaFrame } from '@/components/visualizer/sonnet/sonnetSceneBuilder';
import { resolveFumeSafeAreaFrame } from '@/components/visualizer/fume/useFumeCanvasStage';

// test/unit/visualizer/foldableSafeArea.test.ts
// Verifies reactive foldable safe-area resolution (Book, Tabletop, plain split-landscape,
// fullscreen, fallbacks, clamping, disabled mode, MutationObserver/resize updates),
// VisualizerStyleTransition propagation, and Canvas/Pixi/WebGL visualizer framing math.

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

const resetDocumentStage = () => {
    const el = document.documentElement;
    el.removeAttribute('data-android-stage');
    el.removeAttribute('data-android-fold-aligned');
    el.removeAttribute('data-android-fold-posture');
    el.style.removeProperty('--android-fold-left');
    el.style.removeProperty('--android-fold-right');
    el.style.removeProperty('--android-fold-top');
    el.style.removeProperty('--android-fold-bottom');
    el.style.removeProperty('--folia-split-stage-inset-left');
};

const setViewportSize = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
};

beforeEach(() => {
    resetDocumentStage();
    setViewportSize(1064, 904);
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
    resetDocumentStage();
    vi.restoreAllMocks();
});

describe('readAndroidStageSafeArea', () => {
    it('resolves Book posture insetLeftRatio dynamically from --android-fold-right / window.innerWidth', () => {
        setViewportSize(1064, 904);
        const el = document.documentElement;
        el.setAttribute('data-android-stage', 'split-landscape');
        el.setAttribute('data-android-fold-aligned', 'book');
        el.style.setProperty('--android-fold-left', '520px');
        el.style.setProperty('--android-fold-right', '544px');

        const result = readAndroidStageSafeArea(document, window);
        expect(result.stageMode).toBe('split-landscape');
        expect(result.isSplitLandscape).toBe(true);
        expect(result.isTabletop).toBe(false);
        expect(result.isBookFoldAligned).toBe(true);
        expect(result.insetLeftRatio).toBeCloseTo(544 / 1064, 5);
        expect(result.insetBottomRatio).toBe(0);
    });

    it('prefers --folia-split-stage-inset-left override in Book posture (px and %)', () => {
        setViewportSize(1000, 800);
        const el = document.documentElement;
        el.setAttribute('data-android-stage', 'split-landscape');
        el.setAttribute('data-android-fold-aligned', 'book');
        el.style.setProperty('--android-fold-right', '540px');
        el.style.setProperty('--folia-split-stage-inset-left', '510px');

        expect(readAndroidStageSafeArea(document, window).insetLeftRatio).toBeCloseTo(0.51, 5);

        el.style.setProperty('--folia-split-stage-inset-left', '53%');
        expect(readAndroidStageSafeArea(document, window).insetLeftRatio).toBeCloseTo(0.53, 5);
    });

    it('resolves Tabletop posture insetBottomRatio dynamically from 1 - --android-fold-top / window.innerHeight', () => {
        setViewportSize(1064, 904);
        const el = document.documentElement;
        el.setAttribute('data-android-stage', 'tabletop');
        el.style.setProperty('--android-fold-top', '440px');
        el.style.setProperty('--android-fold-bottom', '464px');

        const result = readAndroidStageSafeArea(document, window);
        expect(result.stageMode).toBe('tabletop');
        expect(result.isSplitLandscape).toBe(false);
        expect(result.isTabletop).toBe(true);
        expect(result.isBookFoldAligned).toBe(false);
        expect(result.insetLeftRatio).toBe(0);
        expect(result.insetBottomRatio).toBeCloseTo(1 - 440 / 904, 5);
    });

    it('resolves plain tablet split-landscape to 0.42 / 0 without book alignment', () => {
        setViewportSize(1280, 800);
        const el = document.documentElement;
        el.setAttribute('data-android-stage', 'split-landscape');

        const result = readAndroidStageSafeArea(document, window);
        expect(result).toEqual({
            stageMode: 'split-landscape',
            isSplitLandscape: true,
            isTabletop: false,
            isBookFoldAligned: false,
            insetLeftRatio: ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO,
            insetBottomRatio: 0,
        });
    });

    it('resolves fullscreen or missing stage to 0 / 0', () => {
        expect(readAndroidStageSafeArea(document, window)).toEqual(DEFAULT_ANDROID_STAGE_SAFE_AREA);

        document.documentElement.setAttribute('data-android-stage', 'fullscreen');
        expect(readAndroidStageSafeArea(document, window)).toEqual(DEFAULT_ANDROID_STAGE_SAFE_AREA);
    });

    it('falls back to 0.42 for Book and 0.5 for Tabletop when CSS variables are missing, invalid, or non-positive', () => {
        const el = document.documentElement;
        el.setAttribute('data-android-stage', 'split-landscape');
        el.setAttribute('data-android-fold-aligned', 'book');
        el.style.setProperty('--android-fold-right', 'not-a-number');
        expect(readAndroidStageSafeArea(document, window).insetLeftRatio).toBe(ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO);

        el.style.setProperty('--android-fold-right', '-20px');
        expect(readAndroidStageSafeArea(document, window).insetLeftRatio).toBe(ANDROID_SPLIT_STAGE_INSET_LEFT_RATIO);

        resetDocumentStage();
        el.setAttribute('data-android-stage', 'tabletop');
        expect(readAndroidStageSafeArea(document, window).insetBottomRatio).toBe(ANDROID_TABLETOP_STAGE_INSET_BOTTOM_RATIO);

        el.style.setProperty('--android-fold-top', 'invalid');
        expect(readAndroidStageSafeArea(document, window).insetBottomRatio).toBe(ANDROID_TABLETOP_STAGE_INSET_BOTTOM_RATIO);

        el.style.setProperty('--android-fold-top', '0px');
        expect(readAndroidStageSafeArea(document, window).insetBottomRatio).toBe(ANDROID_TABLETOP_STAGE_INSET_BOTTOM_RATIO);

        el.style.setProperty('--android-fold-top', '904px');
        expect(readAndroidStageSafeArea(document, window).insetBottomRatio).toBe(ANDROID_TABLETOP_STAGE_INSET_BOTTOM_RATIO);
    });

    it('clamps extreme CSS variable values to ANDROID_SAFE_AREA_MAX_INSET_RATIO (0.65)', () => {
        setViewportSize(1000, 1000);
        const el = document.documentElement;
        el.setAttribute('data-android-stage', 'split-landscape');
        el.setAttribute('data-android-fold-aligned', 'book');
        el.style.setProperty('--android-fold-right', '900px');
        expect(readAndroidStageSafeArea(document, window).insetLeftRatio).toBe(ANDROID_SAFE_AREA_MAX_INSET_RATIO);

        resetDocumentStage();
        el.setAttribute('data-android-stage', 'tabletop');
        el.style.setProperty('--android-fold-top', '100px');
        expect(readAndroidStageSafeArea(document, window).insetBottomRatio).toBe(ANDROID_SAFE_AREA_MAX_INSET_RATIO);
    });
});

describe('useAndroidStageSafeArea hook & VisualizerStyleTransition propagation', () => {
    it('reacts to attribute/style mutations and window resize, and returns 0/0 when disabled', async () => {
        setViewportSize(1064, 904);
        let observed: AndroidStageSafeArea = DEFAULT_ANDROID_STAGE_SAFE_AREA;

        const Probe: React.FC<{ disabled?: boolean }> = ({ disabled = false }) => {
            observed = useAndroidStageSafeArea(disabled);
            return React.createElement('div', { 'data-testid': 'safe-area-probe' });
        };

        mount(React.createElement(Probe));
        expect(observed).toEqual(DEFAULT_ANDROID_STAGE_SAFE_AREA);

        await act(async () => {
            const el = document.documentElement;
            el.setAttribute('data-android-stage', 'split-landscape');
            el.setAttribute('data-android-fold-aligned', 'book');
            el.style.setProperty('--android-fold-right', '544px');
            await Promise.resolve();
        });
        expect(observed.isBookFoldAligned).toBe(true);
        expect(observed.insetLeftRatio).toBeCloseTo(544 / 1064, 5);
        expect(observed.insetBottomRatio).toBe(0);

        await act(async () => {
            const el = document.documentElement;
            el.removeAttribute('data-android-fold-aligned');
            el.setAttribute('data-android-stage', 'tabletop');
            el.style.setProperty('--android-fold-top', '440px');
            await Promise.resolve();
        });
        expect(observed.isTabletop).toBe(true);
        expect(observed.insetLeftRatio).toBe(0);
        expect(observed.insetBottomRatio).toBeCloseTo(1 - 440 / 904, 5);

        // Window resize should recalculate tabletop ratio via rAF
        await act(async () => {
            setViewportSize(1064, 1000);
            window.dispatchEvent(new Event('resize'));
            await new Promise<void>((resolveRaf) => requestAnimationFrame(() => resolveRaf()));
        });
        expect(observed.insetBottomRatio).toBeCloseTo(1 - 440 / 1000, 5);

        // Disabled mode (preview / static / disableSplitStage) always returns 0 / 0
        mount(React.createElement(Probe, { disabled: true }));
        expect(observed).toEqual(DEFAULT_ANDROID_STAGE_SAFE_AREA);
    });

    it('propagates Book and Tabletop safe-area ratios through VisualizerStyleTransition and zeroes them when disableSplitStage=true', () => {
        setViewportSize(1064, 904);
        const el = document.documentElement;
        el.setAttribute('data-android-stage', 'split-landscape');
        el.setAttribute('data-android-fold-aligned', 'book');
        el.style.setProperty('--android-fold-right', '544px');

        let observed: SplitStageLayoutInfo | null = null;
        const Probe: React.FC = () => {
            observed = useSplitStageLayout();
            return React.createElement('div', { 'data-testid': 'transition-probe' });
        };

        const Harness: React.FC<{ mode: VisualizerMode; disableSplitStage?: boolean }> = ({
            mode,
            disableSplitStage = false,
        }) => {
            const styleSwitch = useStyleSwitch(mode, null);
            return React.createElement(VisualizerStyleTransition, {
                styleSwitch,
                transition: null,
                disableSplitStage,
                isSelfBackdrop: () => true,
                renderStyle: () => React.createElement(Probe),
            });
        };

        mount(React.createElement(Harness, { mode: 'machi' }));
        expect(observed).not.toBeNull();
        expect(observed!.isSplitLandscape).toBe(true);
        expect(observed!.isBookFoldAligned).toBe(true);
        expect(observed!.insetLeftRatio).toBeCloseTo(544 / 1064, 5);
        expect(observed!.insetBottomRatio).toBe(0);

        mount(React.createElement(Harness, { mode: 'machi', disableSplitStage: true }));
        expect(observed!.isSplitLandscape).toBe(false);
        expect(observed!.isTabletop).toBe(false);
        expect(observed!.insetLeftRatio).toBe(0);
        expect(observed!.insetBottomRatio).toBe(0);
    });
});

describe('Visualizer safe-area framing math for Book and Tabletop', () => {
    it('MachiCamera accepts Book insetLeftRatio > 0.48 and shifts vertical frustum upward in Tabletop', () => {
        const bookInset = 544 / 1064;
        const machi = new MachiCamera();
        machi.setAspect(1064, 904);
        machi.setSafeArea(bookInset, 0);
        // OrthographicCamera projects x = 0 to NDC x = -(left + right) / (right - left).
        const bookNdcX = -(machi.camera.left + machi.camera.right) / (machi.camera.right - machi.camera.left);
        expect(bookNdcX).toBeCloseTo(bookInset, 4);
        expect(bookNdcX).toBeGreaterThan(0.48);

        const tabletopInset = 1 - 440 / 904;
        machi.setSafeArea(0, tabletopInset);
        const tabletopNdcX = -(machi.camera.left + machi.camera.right) / (machi.camera.right - machi.camera.left);
        // OrthographicCamera projects y = 0 to NDC y = -(bottom + top) / (top - bottom).
        // MachiCamera preserves its 5% SUBTITLE_RESERVE inside the remaining (1 - safeInsetBottom) safe height.
        const tabletopNdcY = -(machi.camera.bottom + machi.camera.top) / (machi.camera.top - machi.camera.bottom);
        const expectedTabletopNdcY = tabletopInset + (1 - tabletopInset) * 0.05;
        expect(tabletopNdcX).toBeCloseTo(0, 5);
        expect(tabletopNdcY).toBeCloseTo(expectedTabletopNdcY, 4);
        expect(tabletopNdcY).toBeGreaterThan(0.48);
    });

    it('layoutNebbiaSong frames Book insetLeftRatio > 0.48 and keeps Tabletop lyrics in the upper half', () => {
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

        const W = 1064;
        const H = 904;
        const sourceLines = [
            makeSourceLine('折光轻落静音之境', 4, 8, 9),
            makeSourceLine('夜色微凉浮云上行', 9, 13, Infinity),
        ];

        const bookInset = 544 / 1064;
        const bookLaid = layoutNebbiaSong(sourceLines, {
            W,
            H,
            jitter: 0,
            layouts: ['ribbon', 'lines2'],
            fontScale: 1,
            safeInsetLeft: bookInset,
            safeInsetBottom: 0,
            visibleUntil: i => sourceLines[i].end + 4,
            fogAt: i => sourceLines[i].end + 1,
        });
        const expectedBookLeft = W * bookInset;
        for (const lineChars of bookLaid) {
            expect(lineChars.length).toBeGreaterThan(0);
            for (const pos of lineChars) {
                expect(pos.x - pos.s / 2).toBeGreaterThanOrEqual(expectedBookLeft - 1);
            }
        }

        const tabletopInset = 1 - 440 / 904;
        const tabletopLaid = layoutNebbiaSong(sourceLines, {
            W,
            H,
            jitter: 0,
            layouts: ['ribbon', 'lines2'],
            fontScale: 1,
            safeInsetLeft: 0,
            safeInsetBottom: tabletopInset,
            visibleUntil: i => sourceLines[i].end + 4,
            fogAt: i => sourceLines[i].end + 1,
        });
        const safeBottomBound = H * (1 - tabletopInset);
        for (const lineChars of tabletopLaid) {
            expect(lineChars.length).toBeGreaterThan(0);
            for (const pos of lineChars) {
                expect(pos.y + pos.s / 2).toBeLessThanOrEqual(safeBottomBound + 1);
            }
        }
    });

    it('resolveSonnetSafeAreaFrame frames both Book horizontal and Tabletop vertical safe areas', () => {
        const bookInset = 544 / 1064;
        const bookFrame = resolveSonnetSafeAreaFrame(1064, bookInset, 904, 0);
        expect(bookFrame.safeLeftPx).toBeCloseTo(544, 1);
        expect(bookFrame.safeWidth).toBeCloseTo(1064 - 544, 1);
        expect(bookFrame.safeHeight).toBe(904);
        expect(bookFrame.safeCenterY).toBeCloseTo(452, 1);

        const tabletopInset = 1 - 440 / 904;
        const tabletopFrame = resolveSonnetSafeAreaFrame(1064, 0, 904, tabletopInset);
        expect(tabletopFrame.safeLeftPx).toBe(0);
        expect(tabletopFrame.safeWidth).toBe(1064);
        expect(tabletopFrame.safeHeight).toBeCloseTo(440, 1);
        expect(tabletopFrame.safeCenterY).toBeCloseTo(220, 1);
    });

    it('resolveFumeSafeAreaFrame frames both Book horizontal and Tabletop vertical safe areas', () => {
        const bookInset = 544 / 1064;
        const bookFrame = resolveFumeSafeAreaFrame({ width: 1064, height: 904 }, bookInset, 0);
        expect(bookFrame.safeLeftPx).toBeCloseTo(544, 1);
        expect(bookFrame.safeClipWidth).toBeCloseTo(1064 - 544, 1);
        expect(bookFrame.safeClipHeight).toBe(904);
        expect(bookFrame.bottomEdgeFadePx).toBe(0);

        const tabletopInset = 1 - 440 / 904;
        const tabletopFrame = resolveFumeSafeAreaFrame({ width: 1064, height: 904 }, 0, tabletopInset);
        expect(tabletopFrame.safeLeftPx).toBe(0);
        expect(tabletopFrame.safeClipWidth).toBe(1064);
        expect(tabletopFrame.safeClipHeight).toBeCloseTo(440, 1);
        expect(tabletopFrame.articleCenterY).toBeCloseTo(220, 1);
        expect(tabletopFrame.bottomEdgeFadePx).toBeGreaterThan(0);
    });
});
