// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Pixi from 'pixi.js';
import { motionValue } from 'framer-motion';
import { DEFAULT_LUMIERE_TUNING, type AudioBands, type Line, type Theme } from '@/types';
import { LUMIERE_PROFILES } from '@/components/visualizer/lumiere/catalog';
import { createLumiereCredits } from '@/components/visualizer/lumiere/credits';
import { createCrossBurst } from '@/components/visualizer/lumiere/light/crossBurst';
import { lightAt, resolveBeams } from '@/components/visualizer/lumiere/light/rig';
import { fromParams, type TransformParams } from '@/components/visualizer/lumiere/lumiereKernel';
import { compileLumiereProgram } from '@/components/visualizer/lumiere/lumiereProgram';
import { createLumiereScene, mapLumiereRigToSafeArea } from '@/components/visualizer/lumiere/scene';
import {
    FLIGHT_PROTECT_MIN,
    NARROW_FLIGHT_PROTECT_MIN,
    NARROW_PROTECT_FLOOR,
    PROTECT_FLOOR,
    protectedAlpha,
    resolveFlightProtectMin,
    resolveProtectFloor,
} from '@/components/visualizer/lumiere/text/lineClearance';
import { frameBand } from '@/components/visualizer/lumiere/text/lineWrap';
import { createLyricEcho } from '@/components/visualizer/lumiere/text/lyricEcho';
import { createLyricWindow, resolveWindowCursor } from '@/components/visualizer/lumiere/text/lyricWindow';
import { DEFAULT_LUMIERE_SCENE_TUNING } from '@/components/visualizer/lumiere/types';
import { installFakeTextMeasure } from './lumiereFixtures';
import { FakeGraphics, fakePixi, fakeSprites, type FakeContainer } from './lumiereWindowFakes';

// test/unit/visualizer/lumiere/lumiereSplitSafety.test.ts
// 绘光分屏全屏出血背景（无硬矩形遮罩）、前景安全区对齐、光束采样对齐、空心字与片尾卡安全区约束，以及 58% 窄画幅 crossed 防碰撞与交接/暂停帧压暗保护单测。

const runtimeMocks = vi.hoisted(() => {
    const overlayCalls: Array<{ width: number; height: number; themeColorMix?: number }> = [];
    const darkFieldCalls: Array<{ width: number; height: number }> = [];
    const sceneBuildCalls: Array<{ width: number; height: number; safeArea?: { left: number; width: number } }> = [];
    const renderCalls: number[] = [];
    const maskGraphics: Array<{
        rects: Array<{ x: number; y: number; width: number; height: number }>;
        contextDestroyed: boolean;
        parent: unknown;
    }> = [];
    let resizeCallback: (() => void) | null = null;
    let lastStage: FakeStageContainer | null = null;

    class FakeStageContainer {
        children: unknown[] = [];
        x = 0;
        y = 0;
        visible = true;
        alpha = 1;
        sortableChildren = false;
        mask: unknown = null;
        parent: FakeStageContainer | null = null;
        position = {
            x: 0,
            y: 0,
            set: (x: number, y: number) => {
                this.position.x = x;
                this.position.y = y;
            },
        };
        pivot = { x: 0, y: 0, set: (x: number, y: number) => { this.pivot.x = x; this.pivot.y = y; } };
        scale = { x: 1, y: 1, set: (x: number, y = x) => { this.scale.x = x; this.scale.y = y; } };
        addChild(...items: unknown[]) {
            for (const item of items) {
                (item as FakeStageContainer).parent = this;
                this.children.push(item);
            }
            return items[0];
        }
        removeChild(item: unknown) {
            const index = this.children.indexOf(item);
            if (index >= 0) this.children.splice(index, 1);
            (item as FakeStageContainer).parent = null;
            return item;
        }
        removeChildren() {
            const removed = [...this.children];
            removed.forEach(item => { (item as FakeStageContainer).parent = null; });
            this.children = [];
            return removed;
        }
        destroy(options?: boolean | { children?: boolean; context?: boolean }) {
            if (options === true || (typeof options === 'object' && options.children)) {
                this.children.forEach(item => (item as FakeStageContainer).destroy(options));
            }
            this.children = [];
        }
    }

    class FakeRuntimeGraphics extends FakeStageContainer {
        rects: Array<{ x: number; y: number; width: number; height: number }> = [];
        contextDestroyed = false;
        constructor() {
            super();
            maskGraphics.push(this);
        }
        clear() {
            this.rects = [];
            return this;
        }
        rect(x: number, y: number, width: number, height: number) {
            this.rects.push({ x, y, width, height });
            return this;
        }
        fill() {
            return this;
        }
        moveTo() { return this; }
        lineTo() { return this; }
        circle() { return this; }
        stroke() { return this; }
        destroy(options?: boolean | { children?: boolean; context?: boolean }) {
            if (!options || options === true || options.context === true) this.contextDestroyed = true;
            super.destroy(options);
        }
    }

    class FakeRuntimeSprite extends FakeStageContainer {
        tint = 0xffffff;
        setSize(width: number, height: number) {
            darkFieldCalls.push({ width, height });
        }
    }

    class FakeAlphaFilter {
        destroy() { return undefined; }
    }

    class FakeApplication {
        stage = new FakeStageContainer();
        canvas = document.createElement('canvas');
        renderer = {
            type: 1,
            resize: vi.fn(),
            render: vi.fn(() => { renderCalls.push(Date.now()); }),
        };
        ticker = {
            add: vi.fn(),
            remove: vi.fn(),
        };
        start = vi.fn();
        stop = vi.fn();
        destroy = vi.fn();
        init() {
            lastStage = this.stage;
            return Promise.resolve();
        }
    }

    return {
        overlayCalls,
        darkFieldCalls,
        sceneBuildCalls,
        renderCalls,
        maskGraphics,
        FakeStageContainer,
        FakeRuntimeGraphics,
        FakeRuntimeSprite,
        FakeAlphaFilter,
        FakeApplication,
        getLastStage: () => lastStage,
        setResizeCallback: (cb: (() => void) | null) => { resizeCallback = cb; },
        triggerResize: () => { resizeCallback?.(); },
    };
});

vi.mock('@/components/visualizer/lumiere/text/glyphLine', async importOriginal => (
    (await import('./lumiereWindowFakes')).fakeGlyphLineModule(await importOriginal())
));

vi.mock('@/components/visualizer/pixi/loadPixi', () => ({
    loadPixi: () => Promise.resolve({
        Application: runtimeMocks.FakeApplication,
        Container: runtimeMocks.FakeStageContainer,
        Graphics: runtimeMocks.FakeRuntimeGraphics,
        Sprite: runtimeMocks.FakeRuntimeSprite,
        AlphaFilter: runtimeMocks.FakeAlphaFilter,
        Texture: { WHITE: {} },
        RendererType: { WEBGL: 1 },
    }),
}));

vi.mock('@/components/visualizer/pixi/pixiWebGLContext', () => ({
    makePixiContext: () => Promise.resolve({}),
}));

vi.mock('@/components/visualizer/pixi/pixiProgramLinks', () => ({
    linkPixiPrograms: () => Promise.resolve(),
}));

vi.mock('@/components/visualizer/lumiere/light/sprites', () => ({
    createLightSprites: () => ({ dot: {}, star: {}, bokeh: {}, streak: {}, destroy: vi.fn() }),
}));

vi.mock('@/components/visualizer/lumiere/lumiereSceneEntry', () => ({
    buildLumiereSceneEntry: (
        _pixi: unknown,
        options: { width: number; height: number; safeArea?: { left: number; width: number } },
        index: number,
    ) => {
        runtimeMocks.sceneBuildCalls.push({
            width: options.width,
            height: options.height,
            safeArea: options.safeArea,
        });
        return {
            index,
            holder: new runtimeMocks.FakeStageContainer(),
            unit: {
                scene: { text: { visible: true } },
                update: vi.fn(),
            },
        };
    },
    applyLumiereSceneQuality: vi.fn(),
    applyLumiereLayerFrame: vi.fn(),
    destroyLumiereSceneEntry: vi.fn(),
}));

vi.mock('@/components/visualizer/pixi/bloomFilter', () => ({
    createBloomFilter: () => ({ antialias: 'inherit', destroy: vi.fn() }),
}));

vi.mock('@/components/visualizer/lumiere/overlay', () => ({
    buildLumiereOverlay: (_pixi: unknown, options: { width: number; height: number; themeColorMix?: number }) => {
        runtimeMocks.overlayCalls.push({
            width: options.width,
            height: options.height,
            themeColorMix: options.themeColorMix,
        });
        return new runtimeMocks.FakeStageContainer();
    },
}));

installFakeTextMeasure();

const makeTheme = (accentColor = '#d8b46a'): Theme => ({
    name: 'Split Test',
    backgroundColor: '#0b0d12',
    primaryColor: '#ffffff',
    secondaryColor: '#a8b3c8',
    accentColor,
    fontStyle: 'sans',
    fontFamily: 'sans-serif',
    animationIntensity: 'normal',
});

const makeAudioBands = (): AudioBands => ({
    bass: motionValue(0),
    lowMid: motionValue(0),
    mid: motionValue(0),
    vocal: motionValue(0),
    treble: motionValue(0),
});

const makeFastEnglishLine = (fullText: string, startTime: number, duration: number): Line => {
    const tokens = fullText.split(/(\s+)/).filter(Boolean);
    const step = duration / Math.max(1, tokens.length);
    return {
        fullText,
        startTime,
        endTime: startTime + duration,
        words: tokens.map((text, index) => ({
            text,
            startTime: startTime + index * step,
            endTime: startTime + (index + 1) * step,
        })),
    };
};

// 模拟 One Way Flight 快节奏多词英文歌词（行间隔 ~1.35s，与 LEAD=1.2s / SLIDE=1.5s 强交叠）
const FAST_ENGLISH_LINES: Line[] = [
    makeFastEnglishLine('I been thinking about taking a one way flight tonight', 1.0, 1.3),
    makeFastEnglishLine('Every mile between the skyline and the runway lights', 2.35, 1.3),
    makeFastEnglishLine('Never looking back at shadows on the terminal floor', 3.7, 1.3),
    makeFastEnglishLine('Counting every second till the engines start to roar', 5.05, 1.3),
    makeFastEnglishLine('We were chasing golden hours through a crowded sky', 6.4, 1.3),
    makeFastEnglishLine('Leaving all the heavy static underneath the clouds', 7.75, 1.3),
    makeFastEnglishLine('Holding onto every word before the cabin dims', 9.1, 1.3),
];

const frameAt = (time: number) => ({
    time,
    beams: [],
    litColor: [1, 0.85, 0.6] as [number, number, number],
    unlitColor: [0.5, 0.6, 0.8] as [number, number, number],
    unlitAlpha: 0.15,
    intensity: 1,
});

interface InkGlyph {
    line: number;
    x: number;
    y: number;
    size: number;
    alpha: number;
}

const readInk = (window: ReturnType<typeof createLyricWindow>, heroPx: number): InkGlyph[] => {
    const glyphLayer = window.view.children[3] as unknown as FakeContainer;
    const out: InkGlyph[] = [];
    glyphLayer.children.forEach(holderItem => {
        const holder = holderItem as FakeContainer;
        if (!holder.visible) return;
        const lineIndex = Number(holder.label.replace('line-', ''));
        const cos = Math.cos(holder.rotation);
        const sin = Math.sin(holder.rotation);
        holder.children.forEach(item => {
            const glyph = item as FakeContainer;
            if (!glyph.visible) return;
            const lx = glyph.position.x * holder.scale.x;
            const ly = glyph.position.y * holder.scale.x;
            out.push({
                line: lineIndex,
                x: holder.position.x + lx * cos - ly * sin,
                y: holder.position.y + lx * sin + ly * cos,
                size: heroPx * holder.scale.x * glyph.scale.x * 1.32,
                alpha: glyph.alpha,
            });
        });
    });
    return out;
};

const lineBox = (window: ReturnType<typeof createLyricWindow>, lineIndex: number, time: number) => {
    const glyphs = window.glyphTimes(lineIndex).map(({ glyphIndex }) => window.glyphAnchor(lineIndex, glyphIndex, time));
    return {
        left: Math.min(...glyphs.map(g => g.x - g.fontPx / 2)),
        right: Math.max(...glyphs.map(g => g.x + g.fontPx / 2)),
        top: Math.min(...glyphs.map(g => g.y - g.fontPx / 2)),
        bottom: Math.max(...glyphs.map(g => g.y + g.fontPx / 2)),
    };
};

const boxesOverlap = (
    a: { left: number; right: number; top: number; bottom: number },
    b: { left: number; right: number; top: number; bottom: number },
) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const createFullSceneFakePixi = () => {
    const geometries: Array<{ aPosition: number[] }> = [];
    const uniformGroups: Array<Record<string, Float32Array>> = [];
    const textInstances: Array<{ text: string; style: { wordWrapWidth?: number }; position: { x: number; y: number } }> = [];

    class FakeSceneContainer {
        children: unknown[] = [];
        x = 0;
        y = 0;
        visible = true;
        renderable = true;
        alpha = 1;
        rotation = 0;
        tint = 0xffffff;
        width = 0;
        height = 0;
        filters: unknown[] = [];
        filterArea: { x: number; y: number; width: number; height: number } | null = null;
        label = '';
        parent: FakeSceneContainer | null = null;
        position = {
            x: 0,
            y: 0,
            set: (x: number, y: number) => {
                this.position.x = x;
                this.position.y = y;
                this.x = x;
                this.y = y;
            },
        };
        pivot = { x: 0, y: 0, set: (x: number, y: number) => { this.pivot.x = x; this.pivot.y = y; } };
        scale = { x: 1, y: 1, set: (x: number, y = x) => { this.scale.x = x; this.scale.y = y; } };
        skew = { x: 0, y: 0, set: (x: number, y = 0) => { this.skew.x = x; this.skew.y = y; } };
        anchor = { set: () => undefined };
        addChild(...items: unknown[]) {
            items.forEach(item => { (item as FakeSceneContainer).parent = this; });
            this.children.push(...items);
            return items[0];
        }
        addChildAt(item: unknown, index: number) {
            (item as FakeSceneContainer).parent = this;
            this.children.splice(index, 0, item);
            return item;
        }
        removeChild(item: unknown) {
            const index = this.children.indexOf(item);
            if (index >= 0) this.children.splice(index, 1);
            (item as FakeSceneContainer).parent = null;
            return item;
        }
        removeChildren() {
            const removed = [...this.children];
            removed.forEach(item => { (item as FakeSceneContainer).parent = null; });
            this.children = [];
            return removed;
        }
        destroy(options?: boolean | { children?: boolean; context?: boolean }) {
            if (options === true || (typeof options === 'object' && options.children)) {
                this.children.forEach(item => (item as FakeSceneContainer).destroy(options));
            }
            this.children = [];
        }
    }

    class FakeSceneSprite extends FakeSceneContainer {
        constructor(public texture?: unknown) { super(); }
    }

    class FakeSceneGraphics extends FakeSceneContainer {
        context = { unload: vi.fn() };
        clear() { return this; }
        moveTo() { return this; }
        lineTo() { return this; }
        stroke() { return this; }
        rect() { return this; }
        fill() { return this; }
    }

    class FakeRectangle {
        constructor(public x: number, public y: number, public width: number, public height: number) {}
    }

    class FakeGeometry {
        constructor(options: { attributes: { aPosition: number[] } }) {
            geometries.push({ aPosition: options.attributes.aPosition });
        }
        destroy() { return undefined; }
    }

    class FakeUniformGroup {
        uniforms: Record<string, Float32Array> = {};
        constructor(entries: Record<string, { value: Float32Array }>) {
            for (const [key, entry] of Object.entries(entries)) {
                this.uniforms[key] = entry.value;
            }
            uniformGroups.push(this.uniforms);
        }
        update() { return undefined; }
    }

    class FakeShader {
        destroy() { return undefined; }
    }

    class FakeMesh extends FakeSceneContainer {}

    class FakeTextStyle {
        wordWrapWidth?: number;
        constructor(options: { wordWrapWidth?: number }) {
            this.wordWrapWidth = options.wordWrapWidth;
        }
    }

    class FakeText extends FakeSceneContainer {
        text: string;
        style: FakeTextStyle;
        constructor(options: { text: string; style: FakeTextStyle }) {
            super();
            this.text = options.text;
            this.style = options.style;
            textInstances.push(this);
        }
    }

    return {
        pixi: {
            Container: FakeSceneContainer,
            Sprite: FakeSceneSprite,
            Graphics: FakeSceneGraphics,
            Rectangle: FakeRectangle,
            Geometry: FakeGeometry,
            UniformGroup: FakeUniformGroup,
            Shader: FakeShader,
            Mesh: FakeMesh,
            GlProgram: { from: () => ({}) },
            TextStyle: FakeTextStyle,
            Text: FakeText,
        } as unknown as typeof Pixi,
        geometries,
        uniformGroups,
        textInstances,
    };
};

describe('绘光分屏全屏出血背景与右侧安全区前景对齐', () => {
    const originalResizeObserver = globalThis.ResizeObserver;

    beforeEach(() => {
        runtimeMocks.overlayCalls.length = 0;
        runtimeMocks.darkFieldCalls.length = 0;
        runtimeMocks.sceneBuildCalls.length = 0;
        runtimeMocks.renderCalls.length = 0;
        runtimeMocks.maskGraphics.length = 0;
        runtimeMocks.setResizeCallback(null);
        globalThis.ResizeObserver = class {
            constructor(cb: ResizeObserverCallback) {
                runtimeMocks.setResizeCallback(() => { cb([], this as unknown as ResizeObserver); });
            }
            observe() { return undefined; }
            disconnect() { return undefined; }
            unobserve() { return undefined; }
        } as unknown as typeof ResizeObserver;
    });

    afterEach(() => {
        globalThis.ResizeObserver = originalResizeObserver;
        document.body.innerHTML = '';
        FakeGraphics.created.length = 0;
    });

    const createHost = (width: number, height: number) => {
        const host = document.createElement('div');
        Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => width });
        Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => height });
        document.body.appendChild(host);
        return {
            host,
            setSize: (nextW: number, nextH: number) => {
                Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => nextW });
                Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => nextH });
            },
        };
    };

    it('分屏态无硬矩形遮罩、sceneLayer.x 为 0、场景按全屏宽构建并透传 safeArea、取景框对齐右侧安全区', async () => {
        const { LumierePixiRuntime } = await import('@/components/visualizer/lumiere/createLumierePixiRuntime');
        const { host, setSize } = createHost(2960, 1848);
        const themeA = makeTheme('#d8b46a');
        const themeB = makeTheme('#72b6ff');
        const program = compileLumiereProgram(FAST_ENGLISH_LINES, 'split-runtime');

        const runtime = await LumierePixiRuntime.create({
            host,
            song: { seed: 'song-a', program, theme: themeA },
            tuning: { ...DEFAULT_LUMIERE_TUNING, overlayFrame: true, textOnly: false },
            currentTime: motionValue(3.0),
            audioPower: motionValue(0),
            audioBands: makeAudioBands(),
            staticMode: false,
            showText: true,
            paused: true,
            metadata: { title: 'One Way Flight', artist: 'Test' },
            renderScale: 1,
            antialias: false,
            safeInsetLeft: 0.42,
        });

        const expectedLeft = Math.round(2960 * 0.42);
        const expectedWidth = 2960 - expectedLeft;
        const stage = runtimeMocks.getLastStage();
        expect(stage).not.toBeNull();

        // stage 子层：darkField.view、sceneLayer、credits.holder、overlayLayer（不再挂硬矩形遮罩）
        expect(stage?.children).toHaveLength(4);
        const darkFieldView = stage?.children[0] as InstanceType<typeof runtimeMocks.FakeStageContainer>;
        const sceneLayer = stage?.children[1] as InstanceType<typeof runtimeMocks.FakeStageContainer>;
        const creditsHolder = stage?.children[2] as InstanceType<typeof runtimeMocks.FakeStageContainer>;
        const overlayLayer = stage?.children[3] as InstanceType<typeof runtimeMocks.FakeStageContainer>;

        expect(runtimeMocks.darkFieldCalls.at(-1)).toEqual({ width: 2960, height: 1848 });
        expect(darkFieldView.mask).toBeNull();
        expect(sceneLayer.mask).toBeNull();
        expect(creditsHolder.mask).toBeNull();
        expect(sceneLayer.x).toBe(0);
        expect(runtimeMocks.maskGraphics).toHaveLength(0);
        expect(runtimeMocks.sceneBuildCalls.at(-1)).toEqual({
            width: 2960,
            height: 1848,
            safeArea: { left: expectedLeft, width: expectedWidth },
        });
        expect(overlayLayer.x).toBe(expectedLeft);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: expectedWidth, height: 1848 });

        // 暂停态修改 safeInsetLeft：立即刷新取景框并按全屏宽 + 新 safeArea 重建场景，无遮罩创建
        const rendersBeforeInset = runtimeMocks.renderCalls.length;
        runtime.setSafeInsetLeft(0.35);
        const left35 = Math.round(2960 * 0.35);
        const width35 = 2960 - left35;
        expect(overlayLayer.x).toBe(left35);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: width35, height: 1848 });
        expect(sceneLayer.x).toBe(0);
        expect(runtimeMocks.maskGraphics).toHaveLength(0);
        expect(runtimeMocks.sceneBuildCalls.at(-1)).toEqual({
            width: 2960,
            height: 1848,
            safeArea: { left: left35, width: width35 },
        });
        expect(runtimeMocks.renderCalls.length).toBeGreaterThan(rendersBeforeInset);

        // 宿主缩放：同步更新取景框，始终不创建硬遮罩
        setSize(2560, 1600);
        runtimeMocks.triggerResize();
        const leftResized = Math.round(2560 * 0.35);
        const widthResized = 2560 - leftResized;
        expect(overlayLayer.x).toBe(leftResized);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: widthResized, height: 1600 });
        expect(sceneLayer.x).toBe(0);
        expect(runtimeMocks.maskGraphics).toHaveLength(0);

        // 调参变更与换歌（commitSong）：保持安全区取景框对齐且无硬遮罩
        runtime.setTuning({ ...DEFAULT_LUMIERE_TUNING, overlayFrame: true, textOnly: false, themeColorMix: 0.6 });
        expect(overlayLayer.x).toBe(leftResized);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: widthResized, height: 1600, themeColorMix: 0.6 });
        await runtime.swapSong({ seed: 'song-b', program, theme: themeB });
        expect(overlayLayer.x).toBe(leftResized);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: widthResized, height: 1600 });
        expect(sceneLayer.mask).toBeNull();
        expect(runtimeMocks.maskGraphics).toHaveLength(0);

        // 退出分屏（safeInsetLeft = 0）：画框恢复全屏，safeArea 覆盖整屏
        runtime.setSafeInsetLeft(0);
        expect(overlayLayer.x).toBe(0);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: 2560, height: 1600 });
        expect(runtimeMocks.sceneBuildCalls.at(-1)).toEqual({
            width: 2560,
            height: 1600,
            safeArea: { left: 0, width: 2560 },
        });
        expect(runtimeMocks.maskGraphics).toHaveLength(0);

        runtime.destroy();
    });

    it('场景光场 100% 全屏宽出血渲染、前景歌词与线稿对齐右侧 safeArea、且光束亮度采样严格重合', () => {
        const FULL_W = 2960;
        const FULL_H = 1848;
        const SAFE_LEFT = Math.round(FULL_W * 0.42);
        const SAFE_WIDTH = FULL_W - SAFE_LEFT;
        const profile = LUMIERE_PROFILES[0]!;
        const fake = createFullSceneFakePixi();

        const scene = createLumiereScene(fake.pixi, {
            width: FULL_W,
            height: FULL_H,
            safeArea: { left: SAFE_LEFT, width: SAFE_WIDTH },
            resolution: 1,
            seed: 'split-full-bleed-scene',
            theme: makeTheme('#d8b46a'),
            tuning: { ...DEFAULT_LUMIERE_SCENE_TUNING, lineArt: true, echo: 1 },
            lines: FAST_ENGLISH_LINES,
            shots: [{ profile, startTime: 0, endTime: 12, lines: FAST_ENGLISH_LINES.map((_, i) => i) }],
            startTime: 0,
            endTime: 12,
            sprites: fakeSprites,
            opening: false,
        });
        scene.update(3.0);

        // 1. lightField 几何与 graphics.filterArea 覆盖 100% 全屏宽 + overscan（无 42% 截断）
        const overscan = Math.ceil(Math.max(FULL_W, FULL_H) * 0.02);
        const pos = fake.geometries[0]?.aPosition ?? [];
        expect(pos[0]).toBe(-overscan);
        expect(pos[2]).toBe(FULL_W + overscan);
        const graphicsFilterArea = (scene.graphics as unknown as { filterArea: { x: number; width: number } }).filterArea;
        expect(graphicsFilterArea.x).toBe(-overscan);
        expect(graphicsFilterArea.width).toBe(FULL_W + overscan * 2);

        // 2. 前景歌词窗口、线稿容器与主题图标容器对齐右侧 safeArea，lineAnchor 暴露全屏坐标
        const windowView = scene.text.children.at(-1) as unknown as { x: number };
        expect(windowView.x).toBe(SAFE_LEFT);
        const lineArtHolder = scene.graphics.children.find(
            child => (child as { x?: number }).x === SAFE_LEFT,
        ) as { x: number } | undefined;
        expect(lineArtHolder?.x).toBe(SAFE_LEFT);
        const anchor = scene.lineAnchor(1, 3.0);
        expect(anchor.x).toBeGreaterThanOrEqual(SAFE_LEFT);
        expect(anchor.x).toBeLessThanOrEqual(FULL_W);

        // 3. 光束映射与 safeBeams 光照采样对齐：全屏安全区中心与局部安全区中心亮度完全一致
        const safeAspect = SAFE_WIDTH / FULL_H;
        const fullAspect = FULL_W / FULL_H;
        const safeLeftU = SAFE_LEFT / FULL_H;
        const baseRig = profile.light({ aspect: safeAspect, random: () => 0.5 });
        const identityRig = mapLumiereRigToSafeArea(baseRig, 0, FULL_W, FULL_W);
        expect(identityRig).toBe(baseRig);

        const mappedRig = mapLumiereRigToSafeArea(baseRig, SAFE_LEFT, SAFE_WIDTH, FULL_W);
        const fullBeams = resolveBeams(mappedRig, 3.0, fullAspect, { intensity: 1, bass: 0, color: [1, 1, 1] });
        const safeBeams = fullBeams.map(beam => ({ ...beam, ox: beam.ox - safeLeftU }));
        const fullCenterU = (SAFE_LEFT + SAFE_WIDTH / 2) / FULL_H;
        const localCenterU = (SAFE_WIDTH / 2) / FULL_H;
        expect(lightAt(fullBeams, fullCenterU, 0.5)).toBeCloseTo(lightAt(safeBeams, localCenterU, 0.5), 6);

        // 4. 着色器 textRegion 压暗保护框同步映射至全屏安全区中心
        const uShield = fake.uniformGroups[0]?.uShield;
        expect(uShield?.[0]).toBeCloseTo((SAFE_LEFT + profile.region.cx * SAFE_WIDTH) / FULL_H, 4);

        scene.destroy();
    });

    it('背景巨型空心字 echo 在分屏安全区约束下绝不侵入左栏，且保持任意 seek 纯函数一致性', () => {
        const FULL_W = 2960;
        const FULL_H = 1848;
        const SAFE_LEFT = Math.round(FULL_W * 0.42);
        const SAFE_WIDTH = FULL_W - SAFE_LEFT;
        const fake = createFullSceneFakePixi();

        const echo = createLyricEcho(fake.pixi, {
            width: FULL_W,
            height: FULL_H,
            safeLeft: SAFE_LEFT,
            safeWidth: SAFE_WIDTH,
            lines: FAST_ENGLISH_LINES,
            font: 'sans-serif',
            weight: 500,
            resolution: 1,
            seed: 'split-echo-safe',
            size: 0.34,
            opacity: 1,
        });

        // 构造一束偏左、极易把空心字推向左栏的光束，验证安全区边界约束与柔和衰减
        const leftPullBeams = [{
            ox: (SAFE_LEFT - 120) / FULL_H,
            oy: 0,
            dx: -0.25,
            dy: 0.968,
            halfWidth: 0.12,
            tanSpread: 0.2,
            softness: 0.7,
            length: 1.4,
            intensity: 1,
            streaks: 0,
            streakFreq: 1,
            streakPhase: 0,
            core: 0.5,
            r: 1,
            g: 1,
            b: 1,
            goboPattern: 0,
            goboFreq: 0,
            goboDuty: 1,
            goboPhase: 0,
            spectrum: 0,
            reach: 0,
        }];

        const snapshotEcho = () => (echo.view.children as unknown as Array<{
            visible: boolean;
            position: { x: number; y: number };
            rotation: number;
            scale: { x: number; y: number };
            children: Array<{ visible: boolean; alpha: number; position: { x: number; y: number } }>;
        }>).filter(holder => holder.visible).map(holder => ({
            x: holder.position.x,
            y: holder.position.y,
            glyphs: holder.children.filter(g => g.visible).map(g => {
                const cos = Math.cos(holder.rotation);
                const sin = Math.sin(holder.rotation);
                const worldX = holder.position.x + g.position.x * holder.scale.x * cos - g.position.y * holder.scale.y * sin;
                return { worldX, alpha: g.alpha };
            }),
        }));

        echo.update({ time: 3.5, beams: leftPullBeams, color: 0xffffff, intensity: 1 });
        const snapA = snapshotEcho();
        expect(snapA.length).toBeGreaterThan(0);
        for (const fragment of snapA) {
            expect(fragment.x).toBeGreaterThanOrEqual(SAFE_LEFT);
            expect(fragment.x).toBeLessThanOrEqual(FULL_W);
            for (const glyph of fragment.glyphs) {
                expect(glyph.worldX).toBeGreaterThanOrEqual(SAFE_LEFT);
            }
        }

        // 任意 seek 往返后，位置与透明度完全一致
        echo.update({ time: 8.2, beams: leftPullBeams, color: 0xffffff, intensity: 1 });
        echo.update({ time: 0.5, beams: leftPullBeams, color: 0xffffff, intensity: 1 });
        echo.update({ time: 3.5, beams: leftPullBeams, color: 0xffffff, intensity: 1 });
        const snapB = snapshotEcho();
        expect(snapB).toEqual(snapA);

        echo.destroy();
    });

    it('片尾卡光场与浮尘 100% 全屏出血，线稿、曲名与艺人/专辑文案对齐右侧 safeArea', () => {
        const FULL_W = 2960;
        const FULL_H = 1848;
        const SAFE_LEFT = Math.round(FULL_W * 0.42);
        const SAFE_WIDTH = FULL_W - SAFE_LEFT;
        const fake = createFullSceneFakePixi();

        const credits = createLumiereCredits(fake.pixi, {
            width: FULL_W,
            height: FULL_H,
            safeArea: { left: SAFE_LEFT, width: SAFE_WIDTH },
            resolution: 1,
            theme: makeTheme('#d8b46a'),
            metadata: { title: 'One Way Flight', artist: 'Test Artist', album: 'Test Album' },
            tuning: { ...DEFAULT_LUMIERE_SCENE_TUNING, lineArt: true },
            sprites: fakeSprites,
        });
        credits.update(3.2);

        // 光场几何与 filterArea 为 100% 全屏宽
        const pos = fake.geometries[0]?.aPosition ?? [];
        expect(pos[0]).toBeCloseTo(0);
        expect(pos[2]).toBe(FULL_W);
        const graphicsFilterArea = (credits.graphics as unknown as { filterArea: { width: number } }).filterArea;
        expect(graphicsFilterArea.width).toBe(FULL_W);

        // 线稿容器与曲名窗口对齐 safeLeft
        const artView = credits.graphics.children[1] as unknown as { x: number };
        expect(artView.x).toBe(SAFE_LEFT);
        const titleWindowView = credits.text.children[0] as unknown as { x: number };
        expect(titleWindowView.x).toBe(SAFE_LEFT);

        // 艺人/专辑文案水平居中于 safeLeft + safeWidth / 2 且换行宽为 safeWidth * 0.6
        expect(fake.textInstances).toHaveLength(2);
        for (const label of fake.textInstances) {
            expect(label.position.x).toBeCloseTo(SAFE_LEFT + SAFE_WIDTH / 2, 4);
            expect(label.style.wordWrapWidth).toBeCloseTo(SAFE_WIDTH * 0.6, 4);
        }

        credits.destroy();
    });
});

describe('窄画幅 crossed 排版防碰撞与交接/暂停帧压暗保护', () => {
    const NARROW_WIDTH = 1716;
    const NARROW_HEIGHT = 1848;
    const NARROW_ASPECT = NARROW_WIDTH / NARROW_HEIGHT;

    it('按宽高比平滑解析保护框下限与飞行保护强度：宽屏不变、窄画幅收紧', () => {
        expect(resolveProtectFloor(16 / 9)).toBeCloseTo(PROTECT_FLOOR);
        expect(resolveFlightProtectMin(16 / 9)).toBeCloseTo(FLIGHT_PROTECT_MIN);
        expect(resolveProtectFloor(NARROW_ASPECT)).toBeCloseTo(NARROW_PROTECT_FLOOR);
        expect(resolveFlightProtectMin(NARROW_ASPECT)).toBeCloseTo(NARROW_FLIGHT_PROTECT_MIN);
        expect(resolveProtectFloor(NARROW_ASPECT)).toBeLessThan(PROTECT_FLOOR);
        expect(protectedAlpha(1, resolveProtectFloor(NARROW_ASPECT))).toBeCloseTo(NARROW_PROTECT_FLOOR);
    });

    it('58% 窄画幅 crossed 排版邻行不越出安全区水平边界，且 ±1 与 ±2 邻行互不碰撞', () => {
        const band = frameBand(NARROW_WIDTH, NARROW_HEIGHT);
        const profile = LUMIERE_PROFILES[0];
        expect(profile).toBeDefined();
        if (!profile) return;
        const heroPx = profile.heroSize * NARROW_HEIGHT;
        const window = createLyricWindow(fakePixi, {
            width: NARROW_WIDTH,
            height: NARROW_HEIGHT,
            lines: FAST_ENGLISH_LINES,
            font: 'sans-serif',
            weight: 500,
            resolution: 1,
            region: {
                cx: profile.region.cx * NARROW_ASPECT,
                cy: profile.region.cy,
                w: profile.region.w * NARROW_ASPECT,
                h: profile.region.h,
            },
            heroPx,
            neighbors: 2,
            typography: 'crossed',
            decay: { strength: 0, delay: 10 },
            drift: 0,
            seed: 'narrow-crossed-bounds',
            sprites: fakeSprites,
            letterSpacing: 0.04,
        });

        // 选用间距足够大的落定歌词测试稳态槽位边界与 ±1/±2 邻行互斥净空
        const settledLines = FAST_ENGLISH_LINES.map((item, idx) => makeFastEnglishLine(item.fullText, 2 + idx * 5, 1.5));
        window.destroy();

        const settledWindow = createLyricWindow(fakePixi, {
            width: NARROW_WIDTH,
            height: NARROW_HEIGHT,
            lines: settledLines,
            font: 'sans-serif',
            weight: 500,
            resolution: 1,
            region: {
                cx: profile.region.cx * NARROW_ASPECT,
                cy: profile.region.cy,
                w: profile.region.w * NARROW_ASPECT,
                h: profile.region.h,
            },
            heroPx,
            neighbors: 2,
            typography: 'crossed',
            decay: { strength: 0, delay: 10 },
            drift: 0,
            seed: 'narrow-crossed-settled',
            sprites: fakeSprites,
            letterSpacing: 0.04,
        });

        // 呼吸晃动与倾斜投影留小余量
        const margin = heroPx * 0.45;
        for (let current = 2; current <= settledLines.length - 3; current += 1) {
            const time = (settledLines[current]?.startTime ?? 0) + 1.0;
            for (const neighbor of [current - 2, current - 1, current + 1, current + 2]) {
                const box = lineBox(settledWindow, neighbor, time);
                expect(box.left, `line ${current}/${neighbor} left`).toBeGreaterThanOrEqual(band.left * NARROW_HEIGHT - margin);
                expect(box.right, `line ${current}/${neighbor} right`).toBeLessThanOrEqual(band.right * NARROW_HEIGHT + margin);
            }
            const prevNear = lineBox(settledWindow, current - 1, time);
            const prevFar = lineBox(settledWindow, current - 2, time);
            const nextNear = lineBox(settledWindow, current + 1, time);
            const nextFar = lineBox(settledWindow, current + 2, time);
            expect(boxesOverlap(prevNear, prevFar), `upper neighbors ${current - 1}/${current - 2}`).toBe(false);
            expect(boxesOverlap(nextNear, nextFar), `lower neighbors ${current + 1}/${current + 2}`).toBe(false);
        }
        settledWindow.destroy();
    });

    it('58% 窄画幅快节奏交接帧与暂停冻结帧中落入保护框的非当前行字元与径迹均被有效压暗，且保持任意 seek 纯函数一致性', () => {
        const profile = LUMIERE_PROFILES[0];
        expect(profile).toBeDefined();
        if (!profile) return;
        const heroPx = profile.heroSize * NARROW_HEIGHT;
        const window = createLyricWindow(fakePixi, {
            width: NARROW_WIDTH,
            height: NARROW_HEIGHT,
            lines: FAST_ENGLISH_LINES,
            font: 'sans-serif',
            weight: 500,
            resolution: 1,
            region: {
                cx: profile.region.cx * NARROW_ASPECT,
                cy: profile.region.cy,
                w: profile.region.w * NARROW_ASPECT,
                h: profile.region.h,
            },
            heroPx,
            neighbors: 2,
            typography: 'crossed',
            alwaysFly: true,
            decay: { ...profile.decay, strength: profile.decay.strength * 1.5 },
            drift: 1,
            seed: 'narrow-handoff-protection',
            sprites: fakeSprites,
            letterSpacing: 0.04,
        });

        let overlappingChecked = 0;
        for (let time = 2.0; time <= 9.5; time += 0.1) {
            const { current } = resolveWindowCursor(FAST_ENGLISH_LINES, time);
            const currentLine = FAST_ENGLISH_LINES[current];
            if (current < 1 || !currentLine || time < currentLine.startTime) continue;
            window.update(frameAt(time));
            const ink = readInk(window, heroPx);
            const hero = ink.filter(glyph => glyph.line === current);
            if (hero.length === 0) continue;
            const heroBox = {
                left: Math.min(...hero.map(g => g.x - g.size / 2)),
                right: Math.max(...hero.map(g => g.x + g.size / 2)),
                top: Math.min(...hero.map(g => g.y - g.size / 2)),
                bottom: Math.max(...hero.map(g => g.y + g.size / 2)),
            };
            for (const other of ink) {
                if (other.line === current) continue;
                const insideHero = other.x >= heroBox.left && other.x <= heroBox.right
                    && other.y >= heroBox.top && other.y <= heroBox.bottom;
                if (!insideHero) continue;
                const lineAlpha = window.lineAnchor(other.line, time).alpha;
                if (lineAlpha < 0.25) continue;
                overlappingChecked += 1;
                // 即使在快节奏满飞行交接期，落入前景当前行保护框内的非当前行也被显著压暗（不再因 1 - flying 归零而保持满亮）
                expect(other.alpha).toBeLessThan(lineAlpha * 0.6);
            }
        }
        expect(overlappingChecked).toBeGreaterThan(0);

        // 稳态暂停帧（flying = 0）与满飞行交接帧（flying = 1）的窄画幅压暗系数对比
        const narrowFloor = resolveProtectFloor(NARROW_ASPECT);
        const narrowFlightMin = resolveFlightProtectMin(NARROW_ASPECT);
        expect(protectedAlpha(1, narrowFloor)).toBeLessThan(PROTECT_FLOOR);
        expect(protectedAlpha(1, narrowFloor)).toBeCloseTo(NARROW_PROTECT_FLOOR);
        expect(protectedAlpha(narrowFlightMin, narrowFloor)).toBeLessThan(0.5);

        // 任意 seek 暂停帧一致性：跳到别处再回到同一时刻，字位置与透明度完全一致
        const pausedTime = 4.35;
        window.update(frameAt(pausedTime));
        const snapshotA = readInk(window, heroPx);
        window.update(frameAt(8.8));
        window.update(frameAt(1.5));
        window.update(frameAt(pausedTime));
        const snapshotB = readInk(window, heroPx);
        expect(snapshotB).toEqual(snapshotA);

        window.destroy();
    });
});

describe('分屏前景几何收敛与左边界软淡出双保险回归', () => {
    const FULL_W = 2960;
    const FULL_H = 1848;
    const SAFE_LEFT = Math.round(FULL_W * 0.42);
    const SAFE_WIDTH = FULL_W - SAFE_LEFT;
    const SAFE_ASPECT = SAFE_WIDTH / FULL_H;

    const ULTRA_WIDE_LINES: Line[] = [
        makeFastEnglishLine('Short lead line before ultra wide chorus arrives', 1.0, 2.0),
        makeFastEnglishLine(
            'Extraordinarily sprawling horizontal lyric line stretching across the split screen safe area boundary with relentless momentum tonight',
            3.5,
            2.5,
        ),
        makeFastEnglishLine(
            'Another super wide continuous horizontal sentence crafted specifically to trigger wrap transition and breathing extent convergence',
            6.5,
            2.5,
        ),
        makeFastEnglishLine('Closing calm line after the wide passage fades away', 9.5, 2.0),
    ];

    const worldXOf = (stageX: number, stageY: number, camera?: TransformParams) => {
        if (!camera) return stageX;
        const m = fromParams(camera);
        return m.a * stageX + m.c * stageY + m.tx;
    };

    it('超宽横排行与 w≈0.49 折行过渡帧在分屏态下前景可见字形不越过 safeLeft（越界处 alpha 归 0）', () => {
        const profile = LUMIERE_PROFILES[0]!;
        const heroPx = profile.heroSize * FULL_H;
        for (const typography of ['horizontal', 'crossed'] as const) {
            const window = createLyricWindow(fakePixi, {
                width: SAFE_WIDTH,
                height: FULL_H,
                safeLeft: SAFE_LEFT,
                lines: ULTRA_WIDE_LINES,
                font: 'sans-serif',
                weight: 500,
                resolution: 1,
                region: {
                    cx: profile.region.cx * SAFE_ASPECT,
                    cy: profile.region.cy,
                    w: profile.region.w * SAFE_ASPECT,
                    h: profile.region.h,
                },
                heroPx,
                neighbors: 2,
                typography,
                decay: { ...profile.decay, strength: profile.decay.strength * 1.2 },
                drift: 1,
                seed: `ultra-wide-${typography}`,
                sprites: fakeSprites,
                letterSpacing: 0.04,
            });

            // 覆盖折行过渡期（含 w≈0.49，位于 startTime - LEAD + SLIDE * 0.5 附近）与稳态落定帧
            let visibleCount = 0;
            for (let time = 1.8; time <= 9.2; time += 0.08) {
                window.update(frameAt(time));
                for (const glyph of readInk(window, heroPx)) {
                    const worldX = glyph.x + SAFE_LEFT;
                    const half = glyph.size * 0.5;
                    if (worldX - half <= SAFE_LEFT) {
                        expect(glyph.alpha, `${typography} t=${time.toFixed(2)} line=${glyph.line}`).toBe(0);
                    } else if (glyph.alpha > 0.003) {
                        visibleCount += 1;
                        expect(worldX - half, `${typography} t=${time.toFixed(2)} line=${glyph.line}`).toBeGreaterThan(SAFE_LEFT);
                    }
                }
            }
            expect(visibleCount).toBeGreaterThan(0);
            window.destroy();
        }
    });

    it('长 age 横排邻行在分屏态下漂移被水平钳位不越过 safeLeft，非分屏态（safeLeft=0）跳过左边界软淡出与分屏钳位', () => {
        const profile = LUMIERE_PROFILES[0]!;
        const heroPx = profile.heroSize * FULL_H;
        const band = frameBand(SAFE_WIDTH, FULL_H);
        const longAgeLines: Line[] = [
            makeFastEnglishLine('Early drifting neighbor line with long elapsed age', 0.5, 1.5),
            makeFastEnglishLine('Second long lived horizontal line waiting in the queue', 28.0, 2.0),
            makeFastEnglishLine('Third line far ahead to keep neighbor alive for long age drift', 56.0, 2.0),
        ];

        const splitWindow = createLyricWindow(fakePixi, {
            width: SAFE_WIDTH,
            height: FULL_H,
            safeLeft: SAFE_LEFT,
            lines: longAgeLines,
            font: 'sans-serif',
            weight: 500,
            resolution: 1,
            region: {
                cx: profile.region.cx * SAFE_ASPECT,
                cy: profile.region.cy,
                w: profile.region.w * SAFE_ASPECT,
                h: profile.region.h,
            },
            heroPx,
            neighbors: 2,
            typography: 'horizontal',
            decay: { strength: 0, delay: 99 },
            drift: 1,
            seed: 'long-age-split-drift',
            sprites: fakeSprites,
            letterSpacing: 0.04,
        });

        // 在第 1 行成为当前行时（t = 29.0），第 0 行的 age 达到 +28.5s，第 2 行的 age 达到 -27.0s
        const checkTime = 29.0;
        splitWindow.update(frameAt(checkTime));
        for (const lineIndex of [0, 1, 2]) {
            const anchor = splitWindow.lineAnchor(lineIndex, checkTime);
            expect(anchor.x).toBeGreaterThanOrEqual(band.left * FULL_H);
            expect(anchor.x).toBeLessThanOrEqual(band.right * FULL_H);
        }
        for (const glyph of readInk(splitWindow, heroPx)) {
            const worldX = glyph.x + SAFE_LEFT;
            const half = glyph.size * 0.5;
            if (worldX - half <= SAFE_LEFT) {
                expect(glyph.alpha).toBe(0);
            }
        }
        splitWindow.destroy();

        // 非分屏态（safeLeft = 0）：即使推近并左移的 camera 把字推到画布左缘，也不触发 safeLeft 软淡出
        const fullWindow = createLyricWindow(fakePixi, {
            width: FULL_W,
            height: FULL_H,
            safeLeft: 0,
            lines: ULTRA_WIDE_LINES,
            font: 'sans-serif',
            weight: 500,
            resolution: 1,
            region: {
                cx: 0.12 * (FULL_W / FULL_H),
                cy: profile.region.cy,
                w: profile.region.w * (FULL_W / FULL_H),
                h: profile.region.h,
            },
            heroPx,
            neighbors: 2,
            typography: 'horizontal',
            decay: { strength: 0, delay: 99 },
            drift: 0,
            seed: 'non-split-no-fade',
            sprites: fakeSprites,
            letterSpacing: 0.04,
        });
        const leftShiftCamera: TransformParams = {
            x: FULL_W / 2 - 600,
            y: FULL_H / 2,
            pivotX: FULL_W / 2,
            pivotY: FULL_H / 2,
            scale: 1.15,
            rotation: 0,
        };
        fullWindow.update({ ...frameAt(4.5), camera: leftShiftCamera });
        const fullInk = readInk(fullWindow, heroPx);
        expect(fullInk.length).toBeGreaterThan(0);
        expect(fullInk.some(g => g.alpha > 0.1)).toBe(true);
        fullWindow.destroy();
    });

    it('camera 推近与偏移下前景歌词字形与十字爆闪对越过 safeLeft 的像素执行软淡出归 0', () => {
        const profile = LUMIERE_PROFILES[0]!;
        const heroPx = profile.heroSize * FULL_H;
        const window = createLyricWindow(fakePixi, {
            width: SAFE_WIDTH,
            height: FULL_H,
            safeLeft: SAFE_LEFT,
            lines: ULTRA_WIDE_LINES,
            font: 'sans-serif',
            weight: 500,
            resolution: 1,
            region: {
                cx: 0.12 * SAFE_ASPECT,
                cy: profile.region.cy,
                w: profile.region.w * SAFE_ASPECT,
                h: profile.region.h,
            },
            heroPx,
            neighbors: 2,
            typography: 'horizontal',
            decay: { strength: 0, delay: 99 },
            drift: 0,
            seed: 'camera-push-window',
            sprites: fakeSprites,
            letterSpacing: 0.04,
        });

        // 模拟运镜大幅推近并左偏，使原本位于 safeArea 左缘附近的字在屏幕世界坐标中越过 SAFE_LEFT
        const zoomLeftCamera: TransformParams = {
            x: FULL_W / 2 - 220,
            y: FULL_H / 2,
            pivotX: FULL_W / 2,
            pivotY: FULL_H / 2,
            scale: 1.18,
            rotation: 0.02,
        };
        window.update({ ...frameAt(4.5), camera: zoomLeftCamera });
        const ink = readInk(window, heroPx);
        let crossedCount = 0;
        for (const glyph of ink) {
            const worldX = worldXOf(glyph.x + SAFE_LEFT, glyph.y, zoomLeftCamera);
            const worldHalf = (glyph.size * 0.5) * zoomLeftCamera.scale;
            if (worldX - worldHalf <= SAFE_LEFT) {
                crossedCount += 1;
                expect(glyph.alpha).toBe(0);
            }
        }
        expect(crossedCount).toBeGreaterThan(0);
        window.destroy();

        // 十字爆闪：右侧安全区内部正常显示；越过 safeLeft（含 camera 推近偏移）时各组件 alpha 归 0
        const burst = createCrossBurst(fakePixi, {
            sprites: fakeSprites,
            safeLeft: SAFE_LEFT,
            safeWidth: SAFE_WIDTH,
        });
        burst.update(
            [
                { age: 0.06, x: SAFE_LEFT + 700, y: FULL_H * 0.5, length: 180, color: [1, 0.9, 0.7] },
                { age: 0.06, x: SAFE_LEFT + 40, y: FULL_H * 0.5, length: 180, color: [1, 0.9, 0.7] },
            ],
            zoomLeftCamera,
        );
        const insideHolder = burst.view.children[0] as unknown as FakeContainer;
        const crossedHolder = burst.view.children[1] as unknown as FakeContainer;
        expect(insideHolder.visible).toBe(true);
        expect((insideHolder.children as unknown as Array<{ alpha: number }>).every(s => s.alpha > 0)).toBe(true);
        expect(crossedHolder.visible).toBe(true);
        expect((crossedHolder.children as unknown as Array<{ alpha: number }>).every(s => s.alpha === 0)).toBe(true);
        burst.destroy();

        // 非分屏态（safeLeft = 0）十字爆闪不触发左侧软淡出
        const fullBurst = createCrossBurst(fakePixi, { sprites: fakeSprites, safeLeft: 0, safeWidth: FULL_W });
        fullBurst.update([{ age: 0.06, x: 10, y: FULL_H * 0.5, length: 180, color: [1, 0.9, 0.7] }], zoomLeftCamera);
        const fullHolder = fullBurst.view.children[0] as unknown as FakeContainer;
        expect((fullHolder.children as unknown as Array<{ alpha: number }>).every(s => s.alpha > 0)).toBe(true);
        fullBurst.destroy();
    });

    it('完整分屏场景中超宽横排行与爆闪不越过 safeLeft，且 sceneLayer 无硬遮罩、背景光场保持 100% 全屏宽', () => {
        const burstProfile = LUMIERE_PROFILES.find(p => p.burst) ?? LUMIERE_PROFILES[0]!;
        const fake = createFullSceneFakePixi();
        const scene = createLumiereScene(fake.pixi, {
            width: FULL_W,
            height: FULL_H,
            safeArea: { left: SAFE_LEFT, width: SAFE_WIDTH },
            resolution: 1,
            seed: 'split-scene-wide-burst',
            theme: makeTheme('#d8b46a'),
            tuning: { ...DEFAULT_LUMIERE_SCENE_TUNING, lineArt: true, echo: 1 },
            lines: ULTRA_WIDE_LINES,
            shots: [{ profile: burstProfile, startTime: 0, endTime: 14, lines: ULTRA_WIDE_LINES.map((_, i) => i) }],
            startTime: 0,
            endTime: 14,
            sprites: fakeSprites,
            opening: false,
            typography: 'horizontal',
        });

        // 1. 保持全屏光场几何且无硬遮罩
        const overscan = Math.ceil(Math.max(FULL_W, FULL_H) * 0.02);
        const pos = fake.geometries[0]?.aPosition ?? [];
        expect(pos[0]).toBe(-overscan);
        expect(pos[2]).toBe(FULL_W + overscan);
        expect((scene.view as unknown as { mask?: unknown }).mask ?? null).toBeNull();
        expect((scene.graphics as unknown as { mask?: unknown }).mask ?? null).toBeNull();
        expect((scene.text as unknown as { mask?: unknown }).mask ?? null).toBeNull();

        // 2. 在多个时刻（含折行过渡与爆闪触发时刻）更新场景，前景字形不越过 safeLeft
        const heroPx = burstProfile.heroSize * FULL_H;
        const sampleTimes = [2.4, 3.0, 4.2, 5.8, 7.2, ...(scene.burstTimes.slice(0, 3).map(t => t + 0.05))];
        const windowView = scene.text.children.at(-1) as unknown as FakeContainer;
        const glyphLayer = windowView.children[3] as unknown as FakeContainer;
        for (const time of sampleTimes) {
            scene.update(time);
            const cam = scene.camera(time);
            for (const holderItem of glyphLayer.children) {
                const holder = holderItem as FakeContainer;
                if (!holder.visible) continue;
                const cos = Math.cos(holder.rotation);
                const sin = Math.sin(holder.rotation);
                for (const item of holder.children) {
                    const glyph = item as FakeContainer;
                    if (!glyph.visible || glyph.alpha <= 0.003) continue;
                    const lx = glyph.position.x * holder.scale.x;
                    const ly = glyph.position.y * holder.scale.x;
                    const stageX = holder.position.x + lx * cos - ly * sin + SAFE_LEFT;
                    const stageY = holder.position.y + lx * sin + ly * cos;
                    const worldX = worldXOf(stageX, stageY, cam);
                    const fontPx = heroPx * holder.scale.x * glyph.scale.x * 1.32;
                    expect(worldX - (fontPx * 0.5) * cam.scale).toBeGreaterThan(SAFE_LEFT);
                }
            }
        }
        scene.destroy();
    });
});
