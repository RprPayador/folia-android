// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { DEFAULT_LUMIERE_TUNING, type AudioBands, type Line, type Theme } from '@/types';
import { LUMIERE_PROFILES } from '@/components/visualizer/lumiere/catalog';
import { compileLumiereProgram } from '@/components/visualizer/lumiere/lumiereProgram';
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
import { createLyricWindow, resolveWindowCursor } from '@/components/visualizer/lumiere/text/lyricWindow';
import { installFakeTextMeasure } from './lumiereFixtures';
import { FakeGraphics, fakePixi, fakeSprites, type FakeContainer } from './lumiereWindowFakes';

// test/unit/visualizer/lumiere/lumiereSplitSafety.test.ts
// 绘光分屏安全区取景框对齐、安全区容器遮罩启停与 GPU 释放、以及 58% 窄画幅 crossed 防碰撞与交接/暂停帧压暗保护单测。

const runtimeMocks = vi.hoisted(() => {
    const overlayCalls: Array<{ width: number; height: number; themeColorMix?: number }> = [];
    const darkFieldCalls: Array<{ width: number; height: number }> = [];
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
    buildLumiereSceneEntry: (_pixi: unknown, _options: unknown, index: number) => ({
        index,
        holder: new runtimeMocks.FakeStageContainer(),
        unit: {
            scene: { text: { visible: true } },
            update: vi.fn(),
        },
    }),
    applyLumiereSceneQuality: vi.fn(),
    applyLumiereLayerFrame: vi.fn(),
    destroyLumiereSceneEntry: vi.fn(),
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

describe('绘光分屏取景框对齐与安全区遮罩隔离', () => {
    const originalResizeObserver = globalThis.ResizeObserver;

    beforeEach(() => {
        runtimeMocks.overlayCalls.length = 0;
        runtimeMocks.darkFieldCalls.length = 0;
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

    it('分屏态保持全屏暗场、取景框对齐右侧安全区、并挂接 [safe.left, 0, safe.width, height] 容器遮罩', async () => {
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

        // stage 子层：darkField.view（全屏无遮罩）、safeContentLayer（包裹 sceneLayer 与 credits.holder）、overlayLayer、safeAreaMask
        const darkFieldView = stage?.children[0] as InstanceType<typeof runtimeMocks.FakeStageContainer>;
        const safeContentLayer = stage?.children[1] as InstanceType<typeof runtimeMocks.FakeStageContainer>;
        const overlayLayer = stage?.children[2] as InstanceType<typeof runtimeMocks.FakeStageContainer>;

        expect(runtimeMocks.darkFieldCalls.at(-1)).toEqual({ width: 2960, height: 1848 });
        expect(darkFieldView.mask).toBeNull();
        expect(overlayLayer.x).toBe(expectedLeft);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: expectedWidth, height: 1848 });
        expect(safeContentLayer.x).toBe(expectedLeft);
        expect(safeContentLayer.children).toHaveLength(2);
        expect(runtimeMocks.maskGraphics).toHaveLength(1);
        const mask = runtimeMocks.maskGraphics[0];
        expect(safeContentLayer.mask).toBe(mask);
        expect(mask?.rects).toEqual([{ x: expectedLeft, y: 0, width: expectedWidth, height: 1848 }]);

        // 暂停态修改 safeInsetLeft：立即刷新取景框、复用遮罩并调用 renderOnce
        const rendersBeforeInset = runtimeMocks.renderCalls.length;
        runtime.setSafeInsetLeft(0.35);
        const left35 = Math.round(2960 * 0.35);
        const width35 = 2960 - left35;
        expect(overlayLayer.x).toBe(left35);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: width35, height: 1848 });
        expect(runtimeMocks.maskGraphics).toHaveLength(1);
        expect(mask?.rects).toEqual([{ x: left35, y: 0, width: width35, height: 1848 }]);
        expect(runtimeMocks.renderCalls.length).toBeGreaterThan(rendersBeforeInset);

        // 宿主缩放：同步更新取景框与复用遮罩
        setSize(2560, 1600);
        runtimeMocks.triggerResize();
        const leftResized = Math.round(2560 * 0.35);
        const widthResized = 2560 - leftResized;
        expect(overlayLayer.x).toBe(leftResized);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: widthResized, height: 1600 });
        expect(runtimeMocks.maskGraphics).toHaveLength(1);
        expect(mask?.rects).toEqual([{ x: leftResized, y: 0, width: widthResized, height: 1600 }]);

        // 调参变更与换歌（commitSong）：保持安全区取景框对齐与遮罩
        runtime.setTuning({ ...DEFAULT_LUMIERE_TUNING, overlayFrame: true, textOnly: false, themeColorMix: 0.6 });
        expect(overlayLayer.x).toBe(leftResized);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: widthResized, height: 1600, themeColorMix: 0.6 });
        await runtime.swapSong({ seed: 'song-b', program, theme: themeB });
        expect(overlayLayer.x).toBe(leftResized);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: widthResized, height: 1600 });
        expect(safeContentLayer.mask).toBe(mask);

        // 退出分屏（safeInsetLeft = 0）：移除遮罩并释放 GPU context，画框恢复全屏
        runtime.setSafeInsetLeft(0);
        expect(safeContentLayer.mask).toBeNull();
        expect(mask?.contextDestroyed).toBe(true);
        expect(mask?.parent).toBeNull();
        expect(overlayLayer.x).toBe(0);
        expect(runtimeMocks.overlayCalls.at(-1)).toMatchObject({ width: 2560, height: 1600 });

        // 再次进入分屏并销毁运行时：遮罩 GPU context 完整释放
        runtime.setSafeInsetLeft(0.42);
        expect(runtimeMocks.maskGraphics).toHaveLength(2);
        const secondMask = runtimeMocks.maskGraphics[1];
        expect(safeContentLayer.mask).toBe(secondMask);
        runtime.destroy();
        expect(safeContentLayer.mask).toBeNull();
        expect(secondMask?.contextDestroyed).toBe(true);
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
