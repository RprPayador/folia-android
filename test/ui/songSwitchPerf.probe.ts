import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type CDPSession, type Page, type Route } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';
import { waitBrowserAnimationFrames, waitBrowserSampleWindow, waitForLatticeCameraSettled } from './helpers/probeWait';

// test/ui/songSwitchPerf.probe.ts
// Measures both Lattice and Android Split Stage song-switch performance at Tab S8 Ultra landscape
// (1480x924 @ DSF 2) under animated word-by-word lyrics, bilingual translation, dynamic covers,
// and continuous audio playback. Outputs full raw JSON for baseline/after comparison.

const LATTICE_CONTINUOUS_COUNT = 10;
const LATTICE_DELAYED_COUNT = 2;
const SPLIT_CONTINUOUS_COUNT = 10;
const SPLIT_DELAYED_COUNT = 2;
const SWITCH_WINDOW_MS = 1500;
const DELAYED_PAUSE_MS = 2300;

interface LongTaskEntry {
    startTime: number;
    duration: number;
}

interface FrameStatsSummary {
    sampleCount: number;
    p50: number;
    p90: number;
    p95: number;
    p99: number;
    max: number;
    mean: number;
    dropped60fpsCount: number;
    dropped60fpsPct: number;
    severeDrop30fpsCount: number;
    severeDrop30fpsPct: number;
    over50msCount: number;
}

interface CdpDelta {
    scriptDurationMs: number;
    taskDurationMs: number;
    layoutDurationMs: number;
    recalcStyleDurationMs: number;
    layoutCount: number;
    recalcStyleCount: number;
    jsHeapUsedMB: number;
    nodes: number;
}

interface GpuCounters {
    webglCreations: number;
    canvas2dCreations: number;
    texImage2DCalls: number;
    texSubImage2DCalls: number;
    texImage2DPixels: number;
    bufferDataCalls: number;
    linkProgramCalls: number;
    createTextureCalls: number;
    deleteTextureCalls: number;
    drawCalls: number;
}

interface SwitchSample {
    index: number;
    scenario: 'lattice' | 'split-stage';
    mode: 'continuous' | 'delayed-after-pause';
    fromSongId: string;
    toSongId: string;
    switched: boolean;
    songChangedLatencyMs: number | null;
    lyricReadyLatencyMs: number | null;
    longTaskCount: number;
    longTaskTotalMs: number;
    longTaskMaxMs: number;
    longTasks: LongTaskEntry[];
    frameIntervalsMs: number[];
    frameStats: FrameStatsSummary;
    cdp: CdpDelta;
    gpu: GpuCounters;
}

const percentile = (sorted: number[], p: number): number => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
};

const summarizeFrames = (intervals: number[]): FrameStatsSummary => {
    const sorted = [...intervals].sort((a, b) => a - b);
    const mean = intervals.length > 0 ? intervals.reduce((acc, v) => acc + v, 0) / intervals.length : 0;
    const dropped60 = intervals.filter(dt => dt > 20.0).length;
    const severe30 = intervals.filter(dt => dt > 33.33).length;
    const over50 = intervals.filter(dt => dt > 50.0).length;
    return {
        sampleCount: intervals.length,
        p50: percentile(sorted, 50),
        p90: percentile(sorted, 90),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        max: sorted.length > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
        mean: Number(mean.toFixed(2)),
        dropped60fpsCount: dropped60,
        dropped60fpsPct: intervals.length > 0 ? Number(((dropped60 / intervals.length) * 100).toFixed(2)) : 0,
        severeDrop30fpsCount: severe30,
        severeDrop30fpsPct: intervals.length > 0 ? Number(((severe30 / intervals.length) * 100).toFixed(2)) : 0,
        over50msCount: over50,
    };
};

const diffGpu = (before: GpuCounters, after: GpuCounters): GpuCounters => ({
    webglCreations: after.webglCreations - before.webglCreations,
    canvas2dCreations: after.canvas2dCreations - before.canvas2dCreations,
    texImage2DCalls: after.texImage2DCalls - before.texImage2DCalls,
    texSubImage2DCalls: after.texSubImage2DCalls - before.texSubImage2DCalls,
    texImage2DPixels: after.texImage2DPixels - before.texImage2DPixels,
    bufferDataCalls: after.bufferDataCalls - before.bufferDataCalls,
    linkProgramCalls: after.linkProgramCalls - before.linkProgramCalls,
    createTextureCalls: after.createTextureCalls - before.createTextureCalls,
    deleteTextureCalls: after.deleteTextureCalls - before.deleteTextureCalls,
    drawCalls: after.drawCalls - before.drawCalls,
});

const sumGpu = (samples: SwitchSample[]): GpuCounters => ({
    webglCreations: samples.reduce((s, x) => s + x.gpu.webglCreations, 0),
    canvas2dCreations: samples.reduce((s, x) => s + x.gpu.canvas2dCreations, 0),
    texImage2DCalls: samples.reduce((s, x) => s + x.gpu.texImage2DCalls, 0),
    texSubImage2DCalls: samples.reduce((s, x) => s + x.gpu.texSubImage2DCalls, 0),
    texImage2DPixels: samples.reduce((s, x) => s + x.gpu.texImage2DPixels, 0),
    bufferDataCalls: samples.reduce((s, x) => s + x.gpu.bufferDataCalls, 0),
    linkProgramCalls: samples.reduce((s, x) => s + x.gpu.linkProgramCalls, 0),
    createTextureCalls: samples.reduce((s, x) => s + x.gpu.createTextureCalls, 0),
    deleteTextureCalls: samples.reduce((s, x) => s + x.gpu.deleteTextureCalls, 0),
    drawCalls: samples.reduce((s, x) => s + x.gpu.drawCalls, 0),
});

/** Generates a valid silent 16-bit mono PCM WAV buffer so HTMLAudioElement actually plays. */
const createSilentWavBuffer = (durationSec = 30, sampleRate = 8000): Buffer => {
    const numSamples = durationSec * sampleRate;
    const dataSize = numSamples * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);
    return buf;
};

const PALETTE_COLORS = [
    ['#d946ef', '#1e1b4b'],
    ['#ef4444', '#450a0a'],
    ['#f59e0b', '#451a03'],
    ['#10b981', '#022c22'],
    ['#3b82f6', '#172554'],
    ['#8b5cf6', '#2e1065'],
    ['#ec4899', '#500724'],
    ['#06b6d4', '#083344'],
    ['#84cc16', '#1a2e05'],
    ['#f97316', '#431407'],
    ['#14b8a6', '#042f2e'],
    ['#6366f1', '#1e1b4b'],
];

const SONG_THEMES = [
    ['月光', '洒在', '静谧', '海岸', '潮汐', '轻拂', '远方', '灯塔'],
    ['流星', '划破', '湛蓝', '夜幕', '晚风', '吹散', '城市', '喧嚣'],
    ['清晨', '薄雾', '漫过', '山谷', '阳光', '唤醒', '沉睡', '松林'],
    ['细雨', '敲打', '玻璃', '窗沿', '暖茶', '映出', '旧日', '书页'],
    ['霓虹', '闪烁', '潮湿', '街角', '倒影', '拉长', '行人', '步伐'],
    ['落叶', '旋落', '金色', '长廊', '钟声', '回荡', '秋日', '黄昏'],
    ['白雪', '覆盖', '静默', '屋檐', '炉火', '照亮', '温暖', '梦境'],
    ['帆船', '驶向', '琥珀', '地平', '海鸥', '掠过', '微光', '波纹'],
    ['星河', '倾泻', '旷野', '之上', '蝉鸣', '伴随', '仲夏', '微醺'],
    ['樱花', '飘落', '石板', '小径', '春风', '送来', '温柔', '问候'],
    ['极光', '舞动', '寒夜', '穹顶', '冰湖', '映照', '璀璨', '色彩'],
    ['云海', '翻涌', '峻岭', '之间', '飞鸟', '穿行', '晨曦', '微露'],
];

const createCoverSvg = (index: number): string => {
    const [c1, c2] = PALETTE_COLORS[index % PALETTE_COLORS.length];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
        <defs><linearGradient id="g${index}" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${c1}" />
            <stop offset="100%" stop-color="${c2}" />
        </linearGradient></defs>
        <rect width="600" height="600" fill="url(#g${index})" />
        <circle cx="300" cy="240" r="140" fill="rgba(255,255,255,0.18)" />
        <text x="50%" y="76%" fill="#ffffff" font-size="64" font-family="sans-serif" text-anchor="middle">TRACK ${index + 1}</text>
    </svg>`;
};

const createRichYrcLyric = (songIdx: number) => {
    const lines: string[] = [];
    const trans: string[] = [];
    const vocab = SONG_THEMES[songIdx % SONG_THEMES.length];
    const songTag = `曲${songIdx + 1}`;
    for (let i = 0; i < 16; i++) {
        const startMs = i * 1800;
        const durationMs = 1720;
        const segs: string[] = [];
        segs.push(`(${startMs},240,0)${songTag}`);
        for (let w = 0; w < 6; w++) {
            const word = vocab[(i + w) % vocab.length];
            segs.push(`(${startMs + 260 + w * 240},220,0)${word}`);
        }
        lines.push(`[${startMs},${durationMs}]${segs.join('')}`);
        const sec = String(Math.floor(startMs / 1000)).padStart(2, '0');
        const cs = String(Math.floor((startMs % 1000) / 10)).padStart(2, '0');
        trans.push(`[00:${sec}.${cs}]Track ${songIdx + 1} line ${i + 1} shimmering across the twilight ocean`);
    }
    const lrcLines = lines.map((_, i) => {
        const startMs = i * 1800;
        const sec = String(Math.floor(startMs / 1000)).padStart(2, '0');
        const cs = String(Math.floor((startMs % 1000) / 10)).padStart(2, '0');
        return `[00:${sec}.${cs}]${songTag}${vocab.slice(0, 6).join('')}`;
    });
    return {
        code: 200,
        lrc: { lyric: lrcLines.join('\n') },
        yrc: { lyric: lines.join('\n') },
        tlyric: { lyric: trans.join('\n') },
        ytlrc: { lyric: trans.join('\n') },
    };
};

const readCdpMetrics = async (cdp: CDPSession): Promise<Record<string, number>> => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    const out: Record<string, number> = {};
    for (const entry of metrics) {
        out[entry.name] = entry.value;
    }
    return out;
};

const diffCdp = (before: Record<string, number>, after: Record<string, number>): CdpDelta => ({
    scriptDurationMs: Number((((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000).toFixed(2)),
    taskDurationMs: Number((((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000).toFixed(2)),
    layoutDurationMs: Number((((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000).toFixed(2)),
    recalcStyleDurationMs: Number((((after.RecalcStyleDuration ?? 0) - (before.RecalcStyleDuration ?? 0)) * 1000).toFixed(2)),
    layoutCount: Math.max(0, Math.round((after.LayoutCount ?? 0) - (before.LayoutCount ?? 0))),
    recalcStyleCount: Math.max(0, Math.round((after.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0))),
    jsHeapUsedMB: Number(((after.JSHeapUsedSize ?? 0) / (1024 * 1024)).toFixed(2)),
    nodes: Math.round(after.Nodes ?? 0),
});

async function setupMockEnvironment(page: Page) {
    const wavBuffer = createSilentWavBuffer(30);
    const port = process.env.FOLIA_PROBE_PORT || '4190';
    const tracks = Array.from({ length: 24 }, (_, idx) => ({
        id: 1001 + idx,
        name: `Probe Song ${String(idx + 1).padStart(2, '0')}`,
        ar: [{ id: 500 + idx, name: `Probe Artist ${idx + 1}` }],
        al: {
            id: 2000 + idx,
            name: `Probe Album ${idx + 1}`,
            picUrl: `http://127.0.0.1:${port}/__probe_cover__/${idx}.svg`,
        },
        dt: 30_000,
        fee: 0,
        privilege: { id: 1001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
    }));

    await page.addInitScript(([version, guideKey]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('visualizer_mode', 'monet');
        localStorage.setItem('lattice_auto_focus_on_song_change', 'true');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);

        const probe = {
            counters: {
                webglCreations: 0,
                canvas2dCreations: 0,
                texImage2DCalls: 0,
                texSubImage2DCalls: 0,
                texImage2DPixels: 0,
                bufferDataCalls: 0,
                linkProgramCalls: 0,
                createTextureCalls: 0,
                deleteTextureCalls: 0,
                drawCalls: 0,
            },
            longTasks: [] as Array<{ startTime: number; duration: number }>,
            rafIntervals: [] as number[],
            rafRunning: false,
            rafId: 0,
            lastRaf: 0,
            resetWindow() {
                this.longTasks = [];
                this.rafIntervals = [];
                this.lastRaf = 0;
            },
            startRaf() {
                if (this.rafRunning) return;
                this.rafRunning = true;
                this.lastRaf = 0;
                const step = (ts: number) => {
                    if (!this.rafRunning) return;
                    if (this.lastRaf > 0) {
                        this.rafIntervals.push(Number((ts - this.lastRaf).toFixed(2)));
                    }
                    this.lastRaf = ts;
                    this.rafId = requestAnimationFrame(step);
                };
                this.rafId = requestAnimationFrame(step);
            },
            stopRaf() {
                this.rafRunning = false;
                if (this.rafId) cancelAnimationFrame(this.rafId);
                this.rafId = 0;
            },
        };
        (window as unknown as { __foliaPerfProbe: typeof probe }).__foliaPerfProbe = probe;

        const origGetContext = HTMLCanvasElement.prototype.getContext as (
            this: HTMLCanvasElement,
            contextId: string,
            options?: unknown,
        ) => RenderingContext | null;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, contextId: string, options?: unknown) {
            const ctx = origGetContext.call(this, contextId, options);
            if (ctx) {
                if (contextId === 'webgl' || contextId === 'webgl2' || contextId === 'experimental-webgl') {
                    probe.counters.webglCreations += 1;
                } else if (contextId === '2d') {
                    probe.counters.canvas2dCreations += 1;
                }
            }
            return ctx;
        } as typeof HTMLCanvasElement.prototype.getContext;

        const patchGlProto = (proto: Record<string, unknown> | undefined) => {
            if (!proto) return;
            const origTexImage2D = proto.texImage2D as ((...args: unknown[]) => unknown) | undefined;
            if (origTexImage2D) {
                proto.texImage2D = function (...args: unknown[]) {
                    probe.counters.texImage2DCalls += 1;
                    if (args.length === 6) {
                        const src = args[5] as { width?: number; height?: number; videoWidth?: number; videoHeight?: number } | null;
                        const w = src?.width ?? src?.videoWidth ?? 0;
                        const h = src?.height ?? src?.videoHeight ?? 0;
                        probe.counters.texImage2DPixels += w * h;
                    } else if (args.length >= 9 && typeof args[3] === 'number' && typeof args[4] === 'number') {
                        probe.counters.texImage2DPixels += (args[3] as number) * (args[4] as number);
                    }
                    return origTexImage2D.apply(this, args);
                };
            }
            const origTexSubImage2D = proto.texSubImage2D as ((...args: unknown[]) => unknown) | undefined;
            if (origTexSubImage2D) {
                proto.texSubImage2D = function (...args: unknown[]) {
                    probe.counters.texSubImage2DCalls += 1;
                    return origTexSubImage2D.apply(this, args);
                };
            }
            const origBufferData = proto.bufferData as ((...args: unknown[]) => unknown) | undefined;
            if (origBufferData) {
                proto.bufferData = function (...args: unknown[]) {
                    probe.counters.bufferDataCalls += 1;
                    return origBufferData.apply(this, args);
                };
            }
            const origLinkProgram = proto.linkProgram as ((...args: unknown[]) => unknown) | undefined;
            if (origLinkProgram) {
                proto.linkProgram = function (...args: unknown[]) {
                    probe.counters.linkProgramCalls += 1;
                    return origLinkProgram.apply(this, args);
                };
            }
            const origCreateTexture = proto.createTexture as ((...args: unknown[]) => unknown) | undefined;
            if (origCreateTexture) {
                proto.createTexture = function (...args: unknown[]) {
                    probe.counters.createTextureCalls += 1;
                    return origCreateTexture.apply(this, args);
                };
            }
            const origDeleteTexture = proto.deleteTexture as ((...args: unknown[]) => unknown) | undefined;
            if (origDeleteTexture) {
                proto.deleteTexture = function (...args: unknown[]) {
                    probe.counters.deleteTextureCalls += 1;
                    return origDeleteTexture.apply(this, args);
                };
            }
            const origDrawElements = proto.drawElements as ((...args: unknown[]) => unknown) | undefined;
            if (origDrawElements) {
                proto.drawElements = function (...args: unknown[]) {
                    probe.counters.drawCalls += 1;
                    return origDrawElements.apply(this, args);
                };
            }
            const origDrawArrays = proto.drawArrays as ((...args: unknown[]) => unknown) | undefined;
            if (origDrawArrays) {
                proto.drawArrays = function (...args: unknown[]) {
                    probe.counters.drawCalls += 1;
                    return origDrawArrays.apply(this, args);
                };
            }
        };
        if (typeof WebGLRenderingContext !== 'undefined') patchGlProto(WebGLRenderingContext.prototype as unknown as Record<string, unknown>);
        if (typeof WebGL2RenderingContext !== 'undefined') patchGlProto(WebGL2RenderingContext.prototype as unknown as Record<string, unknown>);

        if (typeof PerformanceObserver !== 'undefined') {
            try {
                const observer = new PerformanceObserver(list => {
                    for (const entry of list.getEntries()) {
                        if (entry.duration > 50) {
                            probe.longTasks.push({
                                startTime: Number(entry.startTime.toFixed(2)),
                                duration: Number(entry.duration.toFixed(2)),
                            });
                        }
                    }
                });
                observer.observe({ type: 'longtask', buffered: false });
            } catch {
                // Ignore if longtask observer unsupported
            }
        }
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY]);

    await page.route('**/__probe_cover__/**', async route => {
        const match = route.request().url().match(/\/(\d+)\.svg/);
        const idx = match ? Number(match[1]) : 0;
        await route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            headers: { 'Cache-Control': 'public, max-age=3600' },
            body: createCoverSvg(idx),
        });
    });

    await page.route('**/__probe_audio__/**', async route => {
        await route.fulfill({
            status: 200,
            contentType: 'audio/wav',
            headers: {
                'Accept-Ranges': 'bytes',
                'Cache-Control': 'public, max-age=3600',
            },
            body: wavBuffer,
        });
    });

    const handleNeteaseRoute = async (route: Route) => {
        const url = new URL(route.request().url());
        const endpoint = url.pathname
            .replace(/^\/__folia_source_api\/netease/, '')
            .replace(/^\/__mock_netease__/, '');

        if (endpoint === '/login/status' || endpoint === '/user/account') {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    code: 200,
                    data: {
                        code: 200,
                        account: { id: 99001 },
                        profile: { userId: 99001, nickname: 'ProbeUser', avatarUrl: tracks[0].al.picUrl },
                    },
                    account: { id: 99001 },
                    profile: { userId: 99001, nickname: 'ProbeUser', avatarUrl: tracks[0].al.picUrl },
                }),
            });
            return;
        }
        if (endpoint === '/user/playlist') {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    code: 200,
                    more: false,
                    playlist: [{
                        id: 88001,
                        name: 'Probe Benchmark Playlist',
                        coverImgUrl: tracks[0].al.picUrl,
                        trackCount: tracks.length,
                        specialType: 5,
                        updateTime: 1730000000000,
                        trackUpdateTime: 1730000000000,
                        creator: { userId: 99001, nickname: 'ProbeUser' },
                    }],
                }),
            });
            return;
        }
        if (endpoint === '/likelist') {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, ids: [1001, 1002] }) });
            return;
        }
        if (endpoint === '/playlist/track/all') {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    code: 200,
                    songs: tracks,
                    privileges: tracks.map(t => t.privilege),
                }),
            });
            return;
        }
        if (endpoint === '/song/url/v1') {
            const id = Number(url.searchParams.get('id') || '1001');
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    code: 200,
                    data: [{
                        id,
                        url: `http://127.0.0.1:${port}/__probe_audio__/${id}.wav`,
                        code: 200,
                        level: 'exhigh',
                        gain: -6.5,
                    }],
                }),
            });
            return;
        }
        if (endpoint === '/lyric/new') {
            const id = Number(url.searchParams.get('id') || '1001');
            const idx = Math.max(0, id - 1001);
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify(createRichYrcLyric(idx)),
            });
            return;
        }
        if (endpoint === '/song/chorus') {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ code: 200, chorus: [{ startTime: 3600, endTime: 12600 }] }),
            });
            return;
        }
        if (endpoint === '/user/cloud') {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, count: 0, data: [], hasMore: false }) });
            return;
        }
        if (endpoint === '/user/record') {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, weekData: [], allData: [] }) });
            return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200 }) });
    };

    await page.route('**/__folia_source_api/netease/**', handleNeteaseRoute);
    await page.route('**/__mock_netease__/**', handleNeteaseRoute);
}

const aggregateSamples = (subset: SwitchSample[]) => {
    const allIntervals = subset.flatMap(s => s.frameIntervalsMs);
    const allLongTasks = subset.flatMap(s => s.longTasks);
    const latencies = subset.map(s => s.lyricReadyLatencyMs).filter((v): v is number => v !== null).sort((a, b) => a - b);
    const songLatencies = subset.map(s => s.songChangedLatencyMs).filter((v): v is number => v !== null).sort((a, b) => a - b);
    const n = Math.max(1, subset.length);
    return {
        switches: subset.length,
        switchedCount: subset.filter(s => s.switched).length,
        longTaskCount: allLongTasks.length,
        longTaskTotalMs: Number(allLongTasks.reduce((sum, t) => sum + t.duration, 0).toFixed(2)),
        longTaskMaxMs: allLongTasks.length > 0 ? Number(Math.max(...allLongTasks.map(t => t.duration)).toFixed(2)) : 0,
        scriptDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.scriptDurationMs, 0).toFixed(2)),
        scriptDurationPerSwitchMs: Number((subset.reduce((sum, s) => sum + s.cdp.scriptDurationMs, 0) / n).toFixed(2)),
        taskDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.taskDurationMs, 0).toFixed(2)),
        layoutDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.layoutDurationMs, 0).toFixed(2)),
        recalcStyleDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.recalcStyleDurationMs, 0).toFixed(2)),
        layoutCountTotal: subset.reduce((sum, s) => sum + s.cdp.layoutCount, 0),
        recalcStyleCountTotal: subset.reduce((sum, s) => sum + s.cdp.recalcStyleCount, 0),
        frameStats: summarizeFrames(allIntervals),
        songChangedLatencyMs: {
            resolvedCount: songLatencies.length,
            p50: percentile(songLatencies, 50),
            p95: percentile(songLatencies, 95),
            max: songLatencies.length > 0 ? songLatencies[songLatencies.length - 1] : null,
        },
        lyricReadyLatencyMs: {
            resolvedCount: latencies.length,
            p50: percentile(latencies, 50),
            p95: percentile(latencies, 95),
            max: latencies.length > 0 ? latencies[latencies.length - 1] : null,
        },
        gpuTotal: sumGpu(subset),
    };
};

const startTraceIfRequested = async (cdp: CDPSession, traceFile: string | null) => {
    if (!traceFile) return null;
    const chunks: unknown[] = [];
    const listener = (event: { value: unknown[] }) => {
        chunks.push(...event.value);
    };
    cdp.on('Tracing.dataCollected', listener);
    await cdp.send('Tracing.start', {
        categories: [
            'devtools.timeline',
            'disabled-by-default-devtools.timeline',
            'disabled-by-default-devtools.timeline.frame',
            'v8.execute',
            'blink.user_timing',
            'toplevel',
            'gpu',
        ].join(','),
        transferMode: 'ReportEvents',
    });
    return async () => {
        const done = new Promise<void>(resolve => {
            cdp.once('Tracing.tracingComplete', () => resolve());
        });
        await cdp.send('Tracing.end');
        await done;
        cdp.off('Tracing.dataCollected', listener);
        fs.mkdirSync(path.dirname(traceFile), { recursive: true });
        fs.writeFileSync(traceFile, JSON.stringify({ traceEvents: chunks }), 'utf8');
        console.log(`[SongSwitchPerf] Wrote Chrome trace (${chunks.length} events) to ${traceFile}`);
    };
};

test('v0.0.2 Song-switch performance probe: Lattice + Split Stage (1480x924 @ DSF 2)', async ({ page }) => {
    await page.setViewportSize({ width: 1480, height: 924 });
    await setupMockEnvironment(page);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');

    await page.goto('/');

    const playlistCard = page.getByTestId('android-collection-card').first();
    await expect(playlistCard).toBeVisible({ timeout: 25_000 });
    await playlistCard.click();

    const playAllBtn = page.getByTestId('android-collection-play-all');
    await expect(playAllBtn).toBeEnabled({ timeout: 15_000 });
    await playAllBtn.click();

    // Verify we landed in Split Stage on tablet landscape (1480x924).
    const splitLeft = page.getByTestId('android-split-stage-left');
    await expect(splitLeft).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'split-landscape', { timeout: 10_000 });
    await expect(page.getByTestId('player-visual-surface')).toBeVisible({ timeout: 15_000 });
    await waitBrowserAnimationFrames(page, 6);

    const readGpuCounters = () => page.evaluate(() => ({
        ...(window as unknown as { __foliaPerfProbe: { counters: GpuCounters } }).__foliaPerfProbe.counters,
    }));

    const traceDir = process.env.FOLIA_PROBE_TRACE_DIR ? path.resolve(process.env.FOLIA_PROBE_TRACE_DIR) : null;

    // ── SCENARIO 1: SPLIT STAGE (12 switches: 10 continuous + 2 delayed) ──
    const splitSamples: SwitchSample[] = [];
    const readSplitTitle = () => page.evaluate(() => (
        document.querySelector('[data-testid="android-split-stage-left"] h2')?.textContent?.trim() ?? ''
    ));

    let stopSplitTrace = await startTraceIfRequested(cdp, traceDir ? path.join(traceDir, 'split-stage-trace.json') : null);
    const totalSplitSwitches = SPLIT_CONTINUOUS_COUNT + SPLIT_DELAYED_COUNT;
    for (let i = 0; i < totalSplitSwitches; i++) {
        if (i === 3 && stopSplitTrace) {
            await stopSplitTrace();
            stopSplitTrace = null;
        }
        const mode: 'continuous' | 'delayed-after-pause' = i < SPLIT_CONTINUOUS_COUNT ? 'continuous' : 'delayed-after-pause';
        if (mode === 'delayed-after-pause') {
            await waitBrowserSampleWindow(page, DELAYED_PAUSE_MS);
        }

        // Wake HUD in case idle timer hid controls, then click Next in Split Stage.
        await page.mouse.move(260, 700);
        const nextBtn = splitLeft.locator('button[aria-label="下一首"]').first();
        await expect(nextBtn).toBeVisible({ timeout: 5_000 });

        const fromTitle = await readSplitTitle();
        const fromMatch = fromTitle.match(/(\d+)$/);
        const expectedNextNum = fromMatch ? ((Number(fromMatch[1]) % 24) + 1) : (i + 2);
        const expectedLyricMarker = `曲${expectedNextNum}`;

        const beforeGpu = await readGpuCounters();
        const beforeCdp = await readCdpMetrics(cdp);
        await page.evaluate(() => {
            const probe = (window as unknown as { __foliaPerfProbe: { resetWindow(): void; startRaf(): void } }).__foliaPerfProbe;
            probe.resetWindow();
            probe.startRaf();
        });

        const startMs = Date.now();
        await nextBtn.click({ force: true });

        let songChangedLatencyMs: number | null;
        try {
            await page.waitForFunction((prev) => {
                const title = document.querySelector('[data-testid="android-split-stage-left"] h2')?.textContent?.trim() ?? '';
                return title !== '' && title !== prev;
            }, fromTitle, { timeout: SWITCH_WINDOW_MS });
            songChangedLatencyMs = Date.now() - startMs;
        } catch {
            songChangedLatencyMs = null;
        }

        let lyricReadyLatencyMs: number | null;
        try {
            await page.waitForFunction((marker) => {
                const surface = document.querySelector('[data-testid="player-visual-surface"]');
                return Boolean(surface && surface.textContent && surface.textContent.includes(marker));
            }, expectedLyricMarker, { timeout: Math.max(100, SWITCH_WINDOW_MS - (Date.now() - startMs)) });
            lyricReadyLatencyMs = Date.now() - startMs;
        } catch {
            lyricReadyLatencyMs = null;
        }

        const remaining = Math.max(0, SWITCH_WINDOW_MS - (Date.now() - startMs));
        if (remaining > 0) await waitBrowserSampleWindow(page, remaining);

        const afterCdp = await readCdpMetrics(cdp);
        const afterGpu = await readGpuCounters();
        const windowData = await page.evaluate(() => {
            const probe = (window as unknown as {
                __foliaPerfProbe: { stopRaf(): void; longTasks: LongTaskEntry[]; rafIntervals: number[] };
            }).__foliaPerfProbe;
            probe.stopRaf();
            return { longTasks: [...probe.longTasks], rafIntervals: [...probe.rafIntervals] };
        });

        const toTitle = await readSplitTitle();
        const longTaskTotalMs = Number(windowData.longTasks.reduce((sum, item) => sum + item.duration, 0).toFixed(2));
        const longTaskMaxMs = windowData.longTasks.length > 0
            ? Number(Math.max(...windowData.longTasks.map(item => item.duration)).toFixed(2))
            : 0;

        splitSamples.push({
            index: i + 1,
            scenario: 'split-stage',
            mode,
            fromSongId: fromTitle,
            toSongId: toTitle,
            switched: toTitle !== '' && toTitle !== fromTitle,
            songChangedLatencyMs,
            lyricReadyLatencyMs,
            longTaskCount: windowData.longTasks.length,
            longTaskTotalMs,
            longTaskMaxMs,
            longTasks: windowData.longTasks,
            frameIntervalsMs: windowData.rafIntervals,
            frameStats: summarizeFrames(windowData.rafIntervals),
            cdp: diffCdp(beforeCdp, afterCdp),
            gpu: diffGpu(beforeGpu, afterGpu),
        });
    }
    if (stopSplitTrace) {
        await stopSplitTrace();
    }

    // ── SCENARIO 2: LATTICE (12 switches: 10 continuous + 2 delayed after collapse) ──
    await page.mouse.move(260, 820);
    const playerLatticeBtn = page.getByTestId('android-player-lattice-btn');
    await expect(playerLatticeBtn).toBeVisible({ timeout: 10_000 });
    await playerLatticeBtn.click({ force: true });

    await expect(page.locator('.lattice-poster.is-expanded.is-current')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.lattice-poster.is-expanded.is-current .lattice-lyrics.is-ready canvas')).toBeVisible({ timeout: 20_000 });
    await waitForLatticeCameraSettled(page, { targetScale: 0.76 });

    const latticeSamples: SwitchSample[] = [];
    const readCurrentPosterTitle = () => page.evaluate(() => (
        document.querySelector('.lattice-poster.is-current')?.getAttribute('aria-label') ?? ''
    ));

    let stopLatticeTrace = await startTraceIfRequested(cdp, traceDir ? path.join(traceDir, 'lattice-trace.json') : null);
    const totalLatticeSwitches = LATTICE_CONTINUOUS_COUNT + LATTICE_DELAYED_COUNT;
    for (let i = 0; i < totalLatticeSwitches; i++) {
        if (i === 3 && stopLatticeTrace) {
            await stopLatticeTrace();
            stopLatticeTrace = null;
        }
        const mode: 'continuous' | 'delayed-after-pause' = i < LATTICE_CONTINUOUS_COUNT ? 'continuous' : 'delayed-after-pause';

        if (mode === 'delayed-after-pause') {
            // Click an UNOBSTRUCTED non-current poster to collapse the current poster, pause >2.3s, then play it.
            const targetPoint = await page.evaluate(() => {
                const cards = Array.from(document.querySelectorAll<HTMLElement>('.lattice-poster:not(.is-current)'));
                for (const card of cards) {
                    const rect = card.getBoundingClientRect();
                    if (
                        rect.width >= 60 && rect.height >= 60
                        && rect.left >= 100 && rect.right <= window.innerWidth - 100
                        && rect.top >= 100 && rect.bottom <= window.innerHeight - 100
                    ) {
                        const cx = rect.left + rect.width / 2;
                        const cy = rect.top + rect.height / 2;
                        const topEl = document.elementFromPoint(cx, cy);
                        if (topEl && topEl.closest('.lattice-poster') === card) {
                            return { x: cx, y: cy };
                        }
                    }
                }
                return null;
            });
            if (targetPoint) {
                await page.mouse.click(targetPoint.x, targetPoint.y);
                await expect(page.locator('.lattice-poster.is-expanded:not(.is-current)')).toBeVisible({ timeout: 5_000 });
            }
            await waitBrowserSampleWindow(page, DELAYED_PAUSE_MS);
        }

        const fromTitle = await readCurrentPosterTitle();
        const beforeGpu = await readGpuCounters();
        const beforeCdp = await readCdpMetrics(cdp);

        if (mode === 'delayed-after-pause') {
            await page.mouse.move(740, 460);
            const playBtn = page.locator('.lattice-poster.is-expanded:not(.is-current) .lattice-transport-button').first();
            await expect(playBtn).toBeVisible({ timeout: 5_000 });

            await page.evaluate(() => {
                const probe = (window as unknown as { __foliaPerfProbe: { resetWindow(): void; startRaf(): void } }).__foliaPerfProbe;
                probe.resetWindow();
                probe.startRaf();
            });
            const startMs = Date.now();
            await playBtn.click({ force: true });

            let songChangedLatencyMs: number | null;
            try {
                await page.waitForFunction((prev) => {
                    const current = document.querySelector('.lattice-poster.is-current');
                    return Boolean(current && current.getAttribute('aria-label') !== prev);
                }, fromTitle, { timeout: SWITCH_WINDOW_MS });
                songChangedLatencyMs = Date.now() - startMs;
            } catch {
                songChangedLatencyMs = null;
            }

            let lyricReadyLatencyMs: number | null;
            try {
                await page.waitForFunction((prev) => {
                    const current = document.querySelector('.lattice-poster.is-expanded.is-current');
                    if (!current || current.getAttribute('aria-label') === prev) return false;
                    const canvas = current.querySelector<HTMLCanvasElement>('.lattice-lyrics.is-ready canvas');
                    return Boolean(canvas && canvas.width > 10 && canvas.height > 10);
                }, fromTitle, { timeout: Math.max(100, SWITCH_WINDOW_MS - (Date.now() - startMs)) });
                lyricReadyLatencyMs = Date.now() - startMs;
            } catch {
                lyricReadyLatencyMs = null;
            }

            const remaining = Math.max(0, SWITCH_WINDOW_MS - (Date.now() - startMs));
            if (remaining > 0) await waitBrowserSampleWindow(page, remaining);
            const afterCdp = await readCdpMetrics(cdp);
            const afterGpu = await readGpuCounters();
            const windowData = await page.evaluate(() => {
                const probe = (window as unknown as {
                    __foliaPerfProbe: { stopRaf(): void; longTasks: LongTaskEntry[]; rafIntervals: number[] };
                }).__foliaPerfProbe;
                probe.stopRaf();
                return { longTasks: [...probe.longTasks], rafIntervals: [...probe.rafIntervals] };
            });
            const toTitle = await readCurrentPosterTitle();
            const longTaskTotalMs = Number(windowData.longTasks.reduce((sum, item) => sum + item.duration, 0).toFixed(2));
            const longTaskMaxMs = windowData.longTasks.length > 0
                ? Number(Math.max(...windowData.longTasks.map(item => item.duration)).toFixed(2))
                : 0;
            latticeSamples.push({
                index: i + 1,
                scenario: 'lattice',
                mode,
                fromSongId: fromTitle,
                toSongId: toTitle,
                switched: toTitle !== '' && toTitle !== fromTitle,
                songChangedLatencyMs,
                lyricReadyLatencyMs,
                longTaskCount: windowData.longTasks.length,
                longTaskTotalMs,
                longTaskMaxMs,
                longTasks: windowData.longTasks,
                frameIntervalsMs: windowData.rafIntervals,
                frameStats: summarizeFrames(windowData.rafIntervals),
                cdp: diffCdp(beforeCdp, afterCdp),
                gpu: diffGpu(beforeGpu, afterGpu),
            });
            continue;
        }

        const currentPoster = page.locator('.lattice-poster.is-expanded.is-current').first();
        await currentPoster.hover({ force: true });
        const nextBtn = currentPoster.locator('button[data-action="next"]').first();
        await expect(nextBtn).toBeVisible({ timeout: 5_000 });

        await page.evaluate(() => {
            const probe = (window as unknown as { __foliaPerfProbe: { resetWindow(): void; startRaf(): void } }).__foliaPerfProbe;
            probe.resetWindow();
            probe.startRaf();
        });

        const startMs = Date.now();
        await nextBtn.click({ force: true });

        let songChangedLatencyMs: number | null;
        try {
            await page.waitForFunction((prev) => {
                const current = document.querySelector('.lattice-poster.is-current');
                return Boolean(current && current.getAttribute('aria-label') !== prev);
            }, fromTitle, { timeout: SWITCH_WINDOW_MS });
            songChangedLatencyMs = Date.now() - startMs;
        } catch {
            songChangedLatencyMs = null;
        }

        let lyricReadyLatencyMs: number | null;
        try {
            await page.waitForFunction((prev) => {
                const current = document.querySelector('.lattice-poster.is-expanded.is-current');
                if (!current || current.getAttribute('aria-label') === prev) return false;
                const canvas = current.querySelector<HTMLCanvasElement>('.lattice-lyrics.is-ready canvas');
                return Boolean(canvas && canvas.width > 10 && canvas.height > 10);
            }, fromTitle, { timeout: Math.max(100, SWITCH_WINDOW_MS - (Date.now() - startMs)) });
            lyricReadyLatencyMs = Date.now() - startMs;
        } catch {
            lyricReadyLatencyMs = null;
        }

        const remaining = Math.max(0, SWITCH_WINDOW_MS - (Date.now() - startMs));
        if (remaining > 0) await waitBrowserSampleWindow(page, remaining);

        const afterCdp = await readCdpMetrics(cdp);
        const afterGpu = await readGpuCounters();
        const windowData = await page.evaluate(() => {
            const probe = (window as unknown as {
                __foliaPerfProbe: { stopRaf(): void; longTasks: LongTaskEntry[]; rafIntervals: number[] };
            }).__foliaPerfProbe;
            probe.stopRaf();
            return { longTasks: [...probe.longTasks], rafIntervals: [...probe.rafIntervals] };
        });

        const toTitle = await readCurrentPosterTitle();
        const longTaskTotalMs = Number(windowData.longTasks.reduce((sum, item) => sum + item.duration, 0).toFixed(2));
        const longTaskMaxMs = windowData.longTasks.length > 0
            ? Number(Math.max(...windowData.longTasks.map(item => item.duration)).toFixed(2))
            : 0;

        latticeSamples.push({
            index: i + 1,
            scenario: 'lattice',
            mode,
            fromSongId: fromTitle,
            toSongId: toTitle,
            switched: toTitle !== '' && toTitle !== fromTitle,
            songChangedLatencyMs,
            lyricReadyLatencyMs,
            longTaskCount: windowData.longTasks.length,
            longTaskTotalMs,
            longTaskMaxMs,
            longTasks: windowData.longTasks,
            frameIntervalsMs: windowData.rafIntervals,
            frameStats: summarizeFrames(windowData.rafIntervals),
            cdp: diffCdp(beforeCdp, afterCdp),
            gpu: diffGpu(beforeGpu, afterGpu),
        });
    }
    if (stopLatticeTrace) {
        await stopLatticeTrace();
    }

    const report = {
        label: process.env.FOLIA_PROBE_LABEL || 'unspecified',
        gitHead: process.env.FOLIA_PROBE_GIT_HEAD || 'unknown',
        capturedAt: new Date().toISOString(),
        viewport: { width: 1480, height: 924, deviceScaleFactor: 2 },
        switchWindowMs: SWITCH_WINDOW_MS,
        delayedPauseMs: DELAYED_PAUSE_MS,
        splitStage: {
            summaryAll: aggregateSamples(splitSamples),
            summaryContinuous10: aggregateSamples(splitSamples.filter(s => s.mode === 'continuous')),
            summaryDelayed2: aggregateSamples(splitSamples.filter(s => s.mode === 'delayed-after-pause')),
            switches: splitSamples.map(({ frameIntervalsMs: _omit, ...rest }) => rest),
        },
        lattice: {
            summaryAll: aggregateSamples(latticeSamples),
            summaryContinuous10: aggregateSamples(latticeSamples.filter(s => s.mode === 'continuous')),
            summaryDelayed2: aggregateSamples(latticeSamples.filter(s => s.mode === 'delayed-after-pause')),
            switches: latticeSamples.map(({ frameIntervalsMs: _omit, ...rest }) => rest),
        },
    };

    const outPath = process.env.FOLIA_PROBE_OUT;
    if (outPath) {
        const resolved = path.resolve(outPath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, JSON.stringify(report, null, 2) + '\n', 'utf8');
        console.log(`[SongSwitchPerf] Wrote raw report to ${resolved}`);
    }

    console.log('[SongSwitchPerf] Split Stage (All 12):', JSON.stringify(report.splitStage.summaryAll, null, 2));
    console.log('[SongSwitchPerf] Lattice (All 12):', JSON.stringify(report.lattice.summaryAll, null, 2));

    expect(splitSamples.filter(s => s.switched).length).toBeGreaterThanOrEqual(10);
    expect(latticeSamples.filter(s => s.switched).length).toBeGreaterThanOrEqual(10);
});
