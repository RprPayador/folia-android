import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// docs/perf/v0.0.4-poster-wall-perf/bench.mjs
// Unified Tab S8U (1480x924 @ DSF 2) poster-wall performance benchmark for song switching (>=12),
// zoom round-trips (>=20), and fast swipes/flings (>=20) across real GPU ANGLE and SwiftShader.

const require = createRequire(import.meta.url);
const { chromium } = require('../../../node_modules/playwright-core');

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
    const idx = args.indexOf(name);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const LABEL = getArg('--label', 'baseline');
const OUT_FILE = path.resolve(getArg('--out', `docs/perf/v0.0.4-poster-wall-perf/${LABEL}.json`));
const TRACE_DIR = path.resolve(getArg('--trace-dir', `android-artifacts/perf-bravais-v2/${LABEL}`));
const PORT = Number(getArg('--port', '4198'));
const MODES = getArg('--modes', 'gpu,swiftshader').split(',').filter(Boolean);
const SONG_SWITCH_COUNT = Number(getArg('--switches', '12'));
const ZOOM_ROUNDTRIP_COUNT = Number(getArg('--zooms', '20'));
const SWIPE_COUNT = Number(getArg('--swipes', '20'));
const BRAVAIS_SWIPE_COUNT = Number(getArg('--bravais-swipes', '10'));
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../../..');

const percentile = (sorted, p) => {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
};

const summarizeFrames = (intervals) => {
    const sorted = [...intervals].sort((a, b) => a - b);
    const mean = intervals.length ? intervals.reduce((s, v) => s + v, 0) / intervals.length : 0;
    const slow20 = intervals.filter(dt => dt > 20.0).length;
    const severe33 = intervals.filter(dt => dt > 33.33).length;
    const over50 = intervals.filter(dt => dt > 50.0).length;
    return {
        sampleCount: intervals.length,
        p50: percentile(sorted, 50),
        p90: percentile(sorted, 90),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        max: sorted.length ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
        mean: Number(mean.toFixed(2)),
        slowFrame20msCount: slow20,
        slowFrame20msPct: intervals.length ? Number(((slow20 / intervals.length) * 100).toFixed(2)) : 0,
        severeFrame33msCount: severe33,
        severeFrame33msPct: intervals.length ? Number(((severe33 / intervals.length) * 100).toFixed(2)) : 0,
        over50msCount: over50,
    };
};

const createSilentWavBuffer = (durationSec = 180, sampleRate = 8000) => {
    const dataSize = durationSec * sampleRate * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
    return buf;
};

const PALETTE = [
    ['#d946ef', '#1e1b4b'], ['#ef4444', '#450a0a'], ['#f59e0b', '#451a03'], ['#10b981', '#022c22'],
    ['#3b82f6', '#172554'], ['#8b5cf6', '#2e1065'], ['#ec4899', '#500724'], ['#06b6d4', '#083344'],
    ['#84cc16', '#1a2e05'], ['#f97316', '#431407'], ['#14b8a6', '#042f2e'], ['#6366f1', '#1e1b4b'],
];

const THEMES = [
    ['月光', '洒在', '静谧', '海岸', '潮汐', '轻拂', '远方', '灯塔'],
    ['流星', '划破', '湛蓝', '夜幕', '晚风', '吹散', '城市', '喧嚣'],
    ['清晨', '薄雾', '漫过', '山谷', '阳光', '唤醒', '沉睡', '松林'],
    ['细雨', '敲打', '玻璃', '窗沿', '暖茶', '映出', '旧日', '书页'],
    ['霓虹', '闪烁', '潮湿', '街角', '倒影', '拉长', '行人', '步伐'],
    ['落叶', '旋落', '金色', '长廊', '钟声', '回荡', '秋日', '黄昏'],
    ['白雪', '覆盖', '静默', '屋檐', '炉火', '照亮', '温暖', '梦境'],
    ['帆船', '驶向', '琥珀', '地平', '海鸥', '掠过', '微光', '波纹'],
];

const hexToRgb = (hex) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
];

// Minimal CRC32 + PNG encoder so mock covers are real raster PNG bitmaps (like NetEase JPEG/WebP),
// avoiding artificial Blink SVGImage layout/InlineNode::FindSvgTextChunks work during Paint.
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
    }
    return t;
})();

const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};

const pngChunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
};

const coverPngCache = new Map();
const createCoverPng = (idx) => {
    const cached = coverPngCache.get(idx);
    if (cached) return cached;
    const size = 512;
    const [r1, g1, b1] = hexToRgb(PALETTE[idx % PALETTE.length][0]);
    const [r2, g2, b2] = hexToRgb(PALETTE[idx % PALETTE.length][1]);
    const raw = Buffer.alloc((size * 3 + 1) * size);
    for (let y = 0; y < size; y += 1) {
        const rowOff = y * (size * 3 + 1);
        raw[rowOff] = 0;
        const ty = y / (size - 1);
        for (let x = 0; x < size; x += 1) {
            const tx = x / (size - 1);
            const t = (tx + ty) * 0.5;
            const dx = tx - 0.5, dy = ty - 0.42;
            const ring = (dx * dx + dy * dy) < 0.07 ? 28 : 0;
            const p = rowOff + 1 + x * 3;
            raw[p] = Math.min(255, Math.round(r1 + (r2 - r1) * t) + ring);
            raw[p + 1] = Math.min(255, Math.round(g1 + (g2 - g1) * t) + ring);
            raw[p + 2] = Math.min(255, Math.round(b1 + (b2 - b1) * t) + ring);
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    const png = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
    coverPngCache.set(idx, png);
    return png;
};

const createRichYrcLyric = (songIdx) => {
    const lines = [];
    const words = THEMES[songIdx % THEMES.length];
    for (let i = 0; i < 16; i += 1) {
        const lineStart = i * 4000;
        const lineDur = 3600;
        const segs = [];
        for (let w = 0; w < 6; w += 1) {
            const token = w === 0 ? `曲${songIdx + 1}·` : words[(i + w) % words.length];
            segs.push(`(${lineStart + w * 550},520,0)${token}`);
        }
        lines.push(`[${lineStart},${lineDur}]${segs.join('')}`);
    }
    return lines.join('\n');
};

const createTranslationLrc = (songIdx) => Array.from({ length: 16 }, (_, i) => {
    const sec = i * 4;
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `[${mm}:${ss}.00]Track ${songIdx + 1} line ${i + 1} English translation`;
}).join('\n');

async function waitForServer(url, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try { if ((await fetch(url)).ok) return; } catch {}
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`Preview server did not start at ${url}`);
}

async function readCdpMetrics(cdp) {
    const { metrics } = await cdp.send('Performance.getMetrics');
    const map = Object.fromEntries(metrics.map(m => [m.name, m.value]));
    return {
        scriptDurationMs: (map.ScriptDuration ?? 0) * 1000,
        taskDurationMs: (map.TaskDuration ?? 0) * 1000,
        layoutDurationMs: (map.LayoutDuration ?? 0) * 1000,
        recalcStyleDurationMs: (map.RecalcStyleDuration ?? 0) * 1000,
        layoutCount: map.LayoutCount ?? 0,
        recalcStyleCount: map.RecalcStyleCount ?? 0,
        jsHeapUsedMB: Number(((map.JSHeapUsedSize ?? 0) / 1048576).toFixed(2)),
        nodes: map.Nodes ?? 0,
    };
}

const diffCdp = (a, b) => ({
    scriptDurationMs: Number((b.scriptDurationMs - a.scriptDurationMs).toFixed(2)),
    taskDurationMs: Number((b.taskDurationMs - a.taskDurationMs).toFixed(2)),
    layoutDurationMs: Number((b.layoutDurationMs - a.layoutDurationMs).toFixed(2)),
    recalcStyleDurationMs: Number((b.recalcStyleDurationMs - a.recalcStyleDurationMs).toFixed(2)),
    layoutCount: b.layoutCount - a.layoutCount,
    recalcStyleCount: b.recalcStyleCount - a.recalcStyleCount,
    jsHeapUsedMB: b.jsHeapUsedMB,
    nodes: b.nodes,
});

function summarizeTrace(traceEvents) {
    const stats = {};
    const trackNames = new Set([
        'UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Commit',
        'RasterTask', 'FireAnimationFrame', 'FunctionCall',
        'MinorGC', 'MajorGC', 'EventDispatch', 'HitTest', 'Layerize',
    ]);
    for (const ev of traceEvents) {
        if (ev.ph === 'X' && trackNames.has(ev.name)) {
            const cur = stats[ev.name] ?? { count: 0, totalMs: 0, maxMs: 0 };
            const ms = (ev.dur || 0) / 1000;
            cur.count += 1;
            cur.totalMs += ms;
            if (ms > cur.maxMs) cur.maxMs = ms;
            stats[ev.name] = cur;
        }
    }
    for (const k of Object.keys(stats)) {
        stats[k].totalMs = Number(stats[k].totalMs.toFixed(2));
        stats[k].maxMs = Number(stats[k].maxMs.toFixed(2));
    }

    // Extract LayerTreeHostImpl peak GPU tile MB and poster layer counts
    const lthi = traceEvents.filter(e => e.name === 'LayerTreeHostImpl:snapshot' && e.args?.snapshot);
    let maxGpuMB = 0;
    let avgGpuMB = 0;
    let maxPosterLayers = 0;
    let gpuSamples = 0;
    for (const snap of lthi) {
        const layers = snap.args.snapshot.active_tree?.layers || [];
        const mb = layers.reduce((s, l) => s + (l.gpu_memory_usage || 0), 0) / 1048576;
        if (mb > 0) {
            gpuSamples += 1;
            avgGpuMB += mb;
            if (mb > maxGpuMB) maxGpuMB = mb;
        }
        const pCount = layers.filter(l => (l.layer_name || '').includes('lattice-poster')).length;
        if (pCount > maxPosterLayers) maxPosterLayers = pCount;
    }

    return {
        events: stats,
        gpuSnapshots: gpuSamples,
        maxGpuMB: Number(maxGpuMB.toFixed(2)),
        avgGpuMB: gpuSamples ? Number((avgGpuMB / gpuSamples).toFixed(2)) : 0,
        maxPosterLayers,
    };
}

async function setupMockPage(page) {
    const wav = createSilentWavBuffer(180);
    const tracks = Array.from({ length: 24 }, (_, idx) => ({
        id: 5001 + idx,
        name: `Perf Song ${idx + 1} · 月光奏鸣曲`,
        ar: [{ id: 900 + idx, name: `Perf Artist ${idx + 1}` }],
        al: { id: 6000 + idx, name: `Perf Album ${idx + 1}`, picUrl: `${BASE}/__perf_cover__/${idx}.png` },
        dt: 180_000,
        fee: 0,
        privilege: { id: 5001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
    }));
    const playlists = Array.from({ length: 18 }, (_, idx) => ({
        id: 99001 + idx,
        name: `Perf Playlist ${idx + 1}`,
        coverImgUrl: `${BASE}/__perf_cover__/${idx % 24}.png`,
        trackCount: tracks.length,
        specialType: idx === 0 ? 5 : 0,
        updateTime: 1730000000000 - idx * 10000,
        creator: { userId: 99001, nickname: 'PerfTester' },
    }));

    await page.addInitScript(() => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('library_suite', 'bravais');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('lattice_auto_focus_on_song_change', 'true');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('folia_guide_version', '0.8.2');

        const counters = {
            webglCreations: 0,
            canvas2dCreations: 0,
            createTextureCalls: 0,
            deleteTextureCalls: 0,
            texImage2DCalls: 0,
            texImage2DPixels: 0,
            drawCalls: 0,
        };
        const origGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function patchedGetContext(type, ...rest) {
            const ctx = origGetContext.call(this, type, ...rest);
            if (!ctx || ctx.__foliaHooked) return ctx;
            ctx.__foliaHooked = true;
            if (type === '2d') {
                counters.canvas2dCreations += 1;
            } else if (type === 'webgl' || type === 'webgl2') {
                counters.webglCreations += 1;
                const origCreateTex = ctx.createTexture.bind(ctx);
                ctx.createTexture = (...a) => { counters.createTextureCalls += 1; return origCreateTex(...a); };
                const origDeleteTex = ctx.deleteTexture.bind(ctx);
                ctx.deleteTexture = (...a) => { counters.deleteTextureCalls += 1; return origDeleteTex(...a); };
                const origTexImage = ctx.texImage2D.bind(ctx);
                ctx.texImage2D = (...a) => {
                    counters.texImage2DCalls += 1;
                    const src = a[a.length - 1];
                    if (src && typeof src === 'object' && 'width' in src && 'height' in src) {
                        counters.texImage2DPixels += (src.width || 0) * (src.height || 0);
                    } else if (typeof a[3] === 'number' && typeof a[4] === 'number') {
                        counters.texImage2DPixels += a[3] * a[4];
                    }
                    return origTexImage(...a);
                };
                const origDrawElements = ctx.drawElements.bind(ctx);
                ctx.drawElements = (...a) => { counters.drawCalls += 1; return origDrawElements(...a); };
                const origDrawArrays = ctx.drawArrays.bind(ctx);
                ctx.drawArrays = (...a) => { counters.drawCalls += 1; return origDrawArrays(...a); };
            }
            return ctx;
        };

        const state = {
            active: false,
            longTasks: [],
            rafIntervals: [],
            lastRaf: 0,
            rafId: 0,
            postersAdded: 0,
            postersRemoved: 0,
            recullFrames: 0,
            recullThisFrame: false,
            droppedOnRecullFrames: 0,
            mo: null,
        };

        if (typeof PerformanceObserver !== 'undefined') {
            try {
                const po = new PerformanceObserver((list) => {
                    if (!state.active) return;
                    for (const entry of list.getEntries()) {
                        state.longTasks.push({
                            startTime: Number(entry.startTime.toFixed(2)),
                            duration: Number(entry.duration.toFixed(2)),
                        });
                    }
                });
                po.observe({ type: 'longtask', buffered: false });
            } catch {}
        }

        const attachWorldObserver = () => {
            if (state.mo) state.mo.disconnect();
            const worlds = document.querySelectorAll('.lattice-world');
            if (!worlds.length) return;
            state.mo = new MutationObserver((muts) => {
                if (!state.active) return;
                let changed = false;
                for (const m of muts) {
                    for (const n of m.addedNodes) {
                        if (n.nodeType === 1 && (n.classList?.contains('lattice-poster') || n.classList?.contains('bravais-tile'))) {
                            state.postersAdded += 1;
                            changed = true;
                        }
                    }
                    for (const n of m.removedNodes) {
                        if (n.nodeType === 1 && (n.classList?.contains('lattice-poster') || n.classList?.contains('bravais-tile'))) {
                            state.postersRemoved += 1;
                            changed = true;
                        }
                    }
                }
                if (changed) state.recullThisFrame = true;
            });
            worlds.forEach(w => state.mo.observe(w, { childList: true }));
        };

        const tick = (now) => {
            if (!state.active) return;
            if (state.lastRaf > 0) {
                const dt = now - state.lastRaf;
                state.rafIntervals.push(Number(dt.toFixed(2)));
                if (state.recullThisFrame) {
                    state.recullFrames += 1;
                    if (dt > 20) state.droppedOnRecullFrames += 1;
                    state.recullThisFrame = false;
                }
            }
            state.lastRaf = now;
            state.rafId = requestAnimationFrame(tick);
        };

        window.__bench = {
            counters,
            start() {
                attachWorldObserver();
                state.longTasks = [];
                state.rafIntervals = [];
                state.lastRaf = 0;
                state.postersAdded = 0;
                state.postersRemoved = 0;
                state.recullFrames = 0;
                state.recullThisFrame = false;
                state.droppedOnRecullFrames = 0;
                state.active = true;
                state.rafId = requestAnimationFrame(tick);
            },
            stop() {
                state.active = false;
                if (state.rafId) cancelAnimationFrame(state.rafId);
                return {
                    longTasks: [...state.longTasks],
                    rafIntervals: [...state.rafIntervals],
                    postersAdded: state.postersAdded,
                    postersRemoved: state.postersRemoved,
                    recullFrames: state.recullFrames,
                    droppedOnRecullFrames: state.droppedOnRecullFrames,
                    counters: { ...counters },
                };
            },
        };
    });

    await page.route('**/__perf_cover__/**', r => {
        const idx = Number((r.request().url().split('/').pop() || '0').replace(/\..*$/, '')) || 0;
        return r.fulfill({ status: 200, contentType: 'image/png', body: createCoverPng(idx) });
    });
    await page.route('**/__perf_audio__/**', r => r.fulfill({ status: 200, contentType: 'audio/wav', body: wav }));
    await page.route('**/__folia_source_api/netease/**', r => {
        const u = new URL(r.request().url());
        const ep = u.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = b => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
        if (ep === '/login/status') return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'PerfTester' } } });
        if (ep === '/user/account') return json({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'PerfTester' } });
        if (ep === '/user/playlist') return json({ code: 200, more: false, playlist: playlists });
        if (ep === '/playlist/track/all') return json({ code: 200, songs: tracks, privileges: tracks.map(t => t.privilege) });
        if (ep === '/playlist/detail') return json({ code: 200, playlist: { ...playlists[0], tracks } });
        if (ep === '/song/url/v1') {
            const id = Number(u.searchParams.get('id') || '5001');
            return json({ code: 200, data: [{ id, url: `${BASE}/__perf_audio__/${id}.wav`, code: 200, level: 'exhigh' }] });
        }
        if (ep === '/lyric' || ep === '/lyric/new') {
            const id = Number(u.searchParams.get('id') || '5001');
            const songIdx = Math.max(0, id - 5001);
            return json({
                code: 200,
                lrc: { lyric: createTranslationLrc(songIdx) },
                tlyric: { lyric: createTranslationLrc(songIdx) },
                yrc: { lyric: createRichYrcLyric(songIdx) },
            });
        }
        return json({ code: 200, data: [] });
    });
}

async function runWithTrace(cdp, categories, traceFile, fn) {
    const chunks = [];
    const onData = ev => { if (ev.value) chunks.push(...ev.value); };
    cdp.on('Tracing.dataCollected', onData);
    const done = new Promise(r => cdp.once('Tracing.tracingComplete', r));
    await cdp.send('Tracing.start', { categories, transferMode: 'ReportEvents' });
    const result = await fn();
    await cdp.send('Tracing.end');
    await done;
    cdp.off('Tracing.dataCollected', onData);
    const summary = summarizeTrace(chunks);
    if (traceFile) {
        fs.mkdirSync(path.dirname(traceFile), { recursive: true });
        fs.writeFileSync(traceFile, JSON.stringify({ traceEvents: chunks }), 'utf8');
    }
    return { result, traceSummary: summary };
}

function aggregateRuns(runs) {
    const allIntervals = runs.flatMap(r => r.rafIntervals);
    const allLongTasks = runs.flatMap(r => r.longTasks);
    const totalLongMs = allLongTasks.reduce((s, t) => s + t.duration, 0);
    const maxLongMs = allLongTasks.length ? Math.max(...allLongTasks.map(t => t.duration)) : 0;
    const sum = (fn) => Number(runs.reduce((s, r) => s + fn(r), 0).toFixed(2));
    return {
        runs: runs.length,
        longTaskCount: allLongTasks.length,
        longTaskTotalMs: Number(totalLongMs.toFixed(2)),
        longTaskMaxMs: Number(maxLongMs.toFixed(2)),
        frames: summarizeFrames(allIntervals),
        cdp: {
            scriptDurationMs: sum(r => r.cdp.scriptDurationMs),
            taskDurationMs: sum(r => r.cdp.taskDurationMs),
            layoutDurationMs: sum(r => r.cdp.layoutDurationMs),
            recalcStyleDurationMs: sum(r => r.cdp.recalcStyleDurationMs),
            layoutCount: sum(r => r.cdp.layoutCount),
            recalcStyleCount: sum(r => r.cdp.recalcStyleCount),
            endJsHeapUsedMB: runs.length ? runs[runs.length - 1].cdp.jsHeapUsedMB : 0,
            endNodes: runs.length ? runs[runs.length - 1].cdp.nodes : 0,
        },
        dom: {
            recullFrames: sum(r => r.recullFrames),
            postersAdded: sum(r => r.postersAdded),
            postersRemoved: sum(r => r.postersRemoved),
            droppedOnRecullFrames: sum(r => r.droppedOnRecullFrames),
        },
        gpuCounters: {
            canvas2dCreations: sum(r => r.gpuDelta.canvas2dCreations),
            createTextureCalls: sum(r => r.gpuDelta.createTextureCalls),
            deleteTextureCalls: sum(r => r.gpuDelta.deleteTextureCalls),
            texImage2DCalls: sum(r => r.gpuDelta.texImage2DCalls),
            texImage2DPixels: sum(r => r.gpuDelta.texImage2DPixels),
            drawCalls: sum(r => r.gpuDelta.drawCalls),
        },
    };
}

const diffCounters = (a, b) => ({
    canvas2dCreations: b.canvas2dCreations - a.canvas2dCreations,
    createTextureCalls: b.createTextureCalls - a.createTextureCalls,
    deleteTextureCalls: b.deleteTextureCalls - a.deleteTextureCalls,
    texImage2DCalls: b.texImage2DCalls - a.texImage2DCalls,
    texImage2DPixels: b.texImage2DPixels - a.texImage2DPixels,
    drawCalls: b.drawCalls - a.drawCalls,
});

async function runMode(mode) {
    const useGpu = mode === 'gpu';
    const launchArgs = useGpu
        ? ['--headless=new', '--use-gl=angle', '--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist']
        : ['--headless=new'];
    const browser = await chromium.launch({ headless: true, args: launchArgs });
    try {
        const ctxOpts = { viewport: { width: 1480, height: 924 }, deviceScaleFactor: 2, hasTouch: true, serviceWorkers: 'block' };
        const context = await browser.newContext(ctxOpts);
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Performance.enable');
        await setupMockPage(page);

        await page.goto(BASE);
        await page.getByTestId('android-collection-card').first().click({ timeout: 25_000 });
        await page.getByTestId('android-collection-play-all').click({ timeout: 15_000 });
        const pBtn = page.getByTestId('android-player-lattice-btn').first();
        const hBtn = page.getByTestId('android-open-lattice-btn').first();
        await Promise.race([
            pBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => pBtn.click()),
            hBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => hBtn.click()),
        ]).catch(async () => { if (await pBtn.isVisible()) await pBtn.click(); else await hBtn.click(); });
        await page.locator('.lattice-poster.is-expanded.is-current .lattice-lyrics.is-ready canvas').waitFor({ state: 'visible', timeout: 25_000 });
        await page.waitForTimeout(1000);

        const gpuInfo = await page.evaluate(() => {
            const c = document.createElement('canvas');
            const gl = c.getContext('webgl2') || c.getContext('webgl');
            const ext = gl?.getExtension('WEBGL_debug_renderer_info');
            return {
                renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown',
                dpr: window.devicePixelRatio,
            };
        });

        // Warmup: 2 song switches + 1 zoom + 1 swipe (ensures caches, JIT, fonts, WebGL shaders warm)
        const revealAndClickNext = async () => {
            const cur = page.locator('.lattice-poster.is-expanded.is-current').first();
            await cur.waitFor({ state: 'visible', timeout: 5_000 });
            const box = await cur.boundingBox();
            if (box) {
                await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.35);
            } else {
                await cur.hover({ force: true });
            }
            const revealedChrome = cur.locator('.lattice-chrome.is-revealed').first();
            if (!(await revealedChrome.isVisible().catch(() => false))) {
                await cur.hover({ position: { x: 100, y: 100 } }).catch(() => {});
                await revealedChrome.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
            }
            const nextBtn = cur.locator('button[data-action="next"]').first();
            await nextBtn.waitFor({ state: 'visible', timeout: 5_000 });
            await nextBtn.click();
        };

        for (let w = 0; w < 2; w += 1) {
            await revealAndClickNext();
            await page.waitForTimeout(1000);
        }
        await page.evaluate(async () => {
            const f = document.querySelector('.lattice-field');
            const s = (t, x, y) => f.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 90, pointerType: 'touch', isPrimary: true, button: 0, buttons: t === 'pointerup' ? 0 : 1, clientX: x, clientY: y }));
            s('pointerdown', 740, 462);
            for (let i = 1; i <= 8; i += 1) { await new Promise(r => requestAnimationFrame(r)); s('pointermove', 740 - i * 30, 462); }
            s('pointerup', 500, 462);
            await new Promise(r => setTimeout(r, 350));
            window.dispatchEvent(new PointerEvent('pointermove', { clientX: 50, clientY: 50, bubbles: true }));
        });
        await page.locator('[data-grid-locate]').first().click({ force: true });
        await page.waitForTimeout(900);
        // Move mouse off poster after locate so next switch's mouse.move triggers a fresh pointerenter
        await page.mouse.move(20, 20);
        await page.waitForTimeout(100);

        const TRACE_CATS = 'devtools.timeline,blink,cc,v8.execute,disabled-by-default-cc.debug';

        // ── SCENARIO 1: SONG SWITCHES (>= 12) ──
        const switchRuns = [];
        let switchTrace = null;
        let animationTrajectory = [];

        const runOneSwitch = async (idx) => {
            await page.mouse.move(20, 20);
            const currentPoster = page.locator('.lattice-poster.is-expanded.is-current').first();
            await currentPoster.waitFor({ state: 'visible', timeout: 5_000 });
            const fromTitle = await currentPoster.getAttribute('aria-label') ?? '';
            const box = await currentPoster.boundingBox();
            if (box) {
                await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.35);
            } else {
                await currentPoster.hover({ force: true });
            }
            const revealedChrome = currentPoster.locator('.lattice-chrome.is-revealed').first();
            await revealedChrome.waitFor({ state: 'visible', timeout: 4_000 }).catch(async () => {
                await currentPoster.hover({ position: { x: 120, y: 120 } });
                await revealedChrome.waitFor({ state: 'visible', timeout: 3_000 });
            });
            const nextBtn = currentPoster.locator('button[data-action="next"]').first();
            await nextBtn.waitFor({ state: 'visible', timeout: 5_000 });

            const beforeCdp = await readCdpMetrics(cdp);
            const beforeCounters = await page.evaluate(() => ({ ...window.__bench.counters }));

            // On switch #0, capture card & camera animation trajectory for invariance check!
            if (idx === 0) {
                await page.evaluate(() => {
                    window.__traj = [];
                    const t0 = performance.now();
                    const step = () => {
                        const dt = performance.now() - t0;
                        const w = document.querySelector('.lattice-world');
                        const exp = document.querySelector('.lattice-poster.is-expanded');
                        const r = exp ? exp.getBoundingClientRect() : null;
                        window.__traj.push({
                            t: Number(dt.toFixed(1)),
                            worldTransform: w?.style.transform ?? '',
                            expandedLabel: exp?.getAttribute('aria-label') ?? '',
                            rect: r ? { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) } : null,
                        });
                        if (dt < 750) requestAnimationFrame(step);
                    };
                    requestAnimationFrame(step);
                });
            }

            await page.evaluate(() => window.__bench.start());
            const startMs = Date.now();
            await nextBtn.click();

            let songChangedLatencyMs = null;
            try {
                await page.waitForFunction((prev) => {
                    const cur = document.querySelector('.lattice-poster.is-current');
                    return Boolean(cur && cur.getAttribute('aria-label') !== prev);
                }, fromTitle, { timeout: 1400 });
                songChangedLatencyMs = Date.now() - startMs;
            } catch {}

            let lyricReadyLatencyMs = null;
            try {
                await page.waitForFunction((prev) => {
                    const cur = document.querySelector('.lattice-poster.is-expanded.is-current');
                    if (!cur || cur.getAttribute('aria-label') === prev) return false;
                    const canvas = cur.querySelector('.lattice-lyrics.is-ready canvas');
                    return Boolean(canvas && canvas.width > 10 && canvas.height > 10);
                }, fromTitle, { timeout: Math.max(100, 1400 - (Date.now() - startMs)) });
                lyricReadyLatencyMs = Date.now() - startMs;
            } catch {}

            const rem = Math.max(0, 1200 - (Date.now() - startMs));
            if (rem > 0) await page.waitForTimeout(rem);

            const afterCdp = await readCdpMetrics(cdp);
            const win = await page.evaluate(() => window.__bench.stop());
            if (idx === 0) {
                animationTrajectory = await page.evaluate(() => window.__traj || []);
            }
            const toTitle = await page.locator('.lattice-poster.is-current').first().getAttribute('aria-label') ?? '';
            switchRuns.push({
                index: idx + 1,
                switched: toTitle !== '' && toTitle !== fromTitle,
                songChangedLatencyMs,
                lyricReadyLatencyMs,
                ...win,
                cdp: diffCdp(beforeCdp, afterCdp),
                gpuDelta: diffCounters(beforeCounters, win.counters),
            });
        };

        // Trace switches 1-3 in full detail, then run remaining 4..SONG_SWITCH_COUNT
        const swTraced = await runWithTrace(
            cdp,
            TRACE_CATS,
            path.join(TRACE_DIR, `${mode}-song-switch-3x.json`),
            async () => {
                for (let i = 0; i < Math.min(3, SONG_SWITCH_COUNT); i += 1) await runOneSwitch(i);
            },
        );
        switchTrace = swTraced.traceSummary;
        for (let i = 3; i < SONG_SWITCH_COUNT; i += 1) await runOneSwitch(i);

        const switchChangedLatencies = switchRuns.map(r => r.songChangedLatencyMs).filter(v => v !== null).sort((a, b) => a - b);
        const switchLyricLatencies = switchRuns.map(r => r.lyricReadyLatencyMs).filter(v => v !== null).sort((a, b) => a - b);

        // ── SCENARIO 2: ZOOM ROUND-TRIPS (>= 20: 10 pinch + 10 Ctrl+wheel) ──
        const zoomRuns = [];
        const pinchCount = Math.ceil(ZOOM_ROUNDTRIP_COUNT / 2);
        const wheelCount = ZOOM_ROUNDTRIP_COUNT - pinchCount;

        const runOneZoom = async (idx, kind) => {
            const beforeCdp = await readCdpMetrics(cdp);
            const beforeCounters = await page.evaluate(() => ({ ...window.__bench.counters }));
            await page.evaluate(() => window.__bench.start());

            const anchorDrift = await page.evaluate(async ({ kind, idx }) => {
                const f = document.querySelector('.lattice-field');
                const w = document.querySelector('.lattice-world');
                const rect = f.getBoundingClientRect();
                const cx = rect.left + rect.width / 2 + ((idx % 3) - 1) * 80;
                const cy = rect.top + rect.height / 2 + ((idx % 2) ? 40 : -40);
                const parseCam = () => {
                    const raw = w.style.transform || '';
                    const m3 = raw.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*[^)]+\)\s*scale\(([-\d.]+)\)/);
                    if (m3) return { x: Number(m3[1]), y: Number(m3[2]), scale: Number(m3[3]) };
                    const m2 = raw.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/);
                    if (m2) return { x: Number(m2[1]), y: Number(m2[2]), scale: Number(m2[3]) };
                    const mat = getComputedStyle(w).transform.match(/matrix\(([-\d.]+),\s*[-\d.]+,\s*[-\d.]+,\s*[-\d.]+,\s*([-\d.]+),\s*([-\d.]+)\)/);
                    return mat ? { x: Number(mat[2]), y: Number(mat[3]), scale: Number(mat[1]) } : null;
                };
                const ax = cx - rect.left;
                const ay = cy - rect.top;
                const c0 = parseCam();
                const wx0 = c0 ? (ax - c0.x) / c0.scale : 0;
                const wy0 = c0 ? (ay - c0.y) / c0.scale : 0;
                let maxDrift = 0;
                const checkDrift = () => {
                    const c = parseCam();
                    if (!c || !c0) return;
                    const sx = c.x + wx0 * c.scale;
                    const sy = c.y + wy0 * c.scale;
                    const d = Math.hypot(sx - ax, sy - ay);
                    if (d > maxDrift) maxDrift = d;
                };

                if (kind === 'pinch') {
                    const s = (t, id, x, y, p) => f.dispatchEvent(new PointerEvent(t, {
                        bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch',
                        isPrimary: p, button: 0, buttons: t === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
                    }));
                    // Pinch in (0.76 -> ~1.55)
                    s('pointerdown', 101 + idx * 4, cx - 120, cy, true);
                    s('pointerdown', 102 + idx * 4, cx + 120, cy, false);
                    for (let i = 1; i <= 12; i += 1) {
                        await new Promise(r => requestAnimationFrame(r));
                        const h = 120 + i * 12;
                        s('pointermove', 101 + idx * 4, cx - h, cy, true);
                        s('pointermove', 102 + idx * 4, cx + h, cy, false);
                        checkDrift();
                    }
                    s('pointerup', 102 + idx * 4, cx + 264, cy, false);
                    s('pointerup', 101 + idx * 4, cx - 264, cy, true);
                    await new Promise(r => setTimeout(r, 120));

                    // Pinch out (~1.55 -> ~0.40)
                    s('pointerdown', 103 + idx * 4, cx - 320, cy, true);
                    s('pointerdown', 104 + idx * 4, cx + 320, cy, false);
                    for (let i = 1; i <= 12; i += 1) {
                        await new Promise(r => requestAnimationFrame(r));
                        const h = 320 - i * 20;
                        s('pointermove', 103 + idx * 4, cx - h, cy, true);
                        s('pointermove', 104 + idx * 4, cx + h, cy, false);
                        checkDrift();
                    }
                    s('pointerup', 104 + idx * 4, cx + 80, cy, false);
                    s('pointerup', 103 + idx * 4, cx - 80, cy, true);
                    await new Promise(r => setTimeout(r, 120));

                    // Pinch back toward 0.76
                    s('pointerdown', 501 + idx * 2, cx - 100, cy, true);
                    s('pointerdown', 502 + idx * 2, cx + 100, cy, false);
                    for (let i = 1; i <= 8; i += 1) {
                        await new Promise(r => requestAnimationFrame(r));
                        const h = 100 + i * 12;
                        s('pointermove', 501 + idx * 2, cx - h, cy, true);
                        s('pointermove', 502 + idx * 2, cx + h, cy, false);
                        checkDrift();
                    }
                    s('pointerup', 502 + idx * 2, cx + 196, cy, false);
                    s('pointerup', 501 + idx * 2, cx - 196, cy, true);
                    await new Promise(r => setTimeout(r, 120));
                } else {
                    for (let i = 0; i < 6; i += 1) {
                        f.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120, deltaMode: 0, clientX: cx, clientY: cy }));
                        await new Promise(r => setTimeout(r, 20));
                        checkDrift();
                    }
                    await new Promise(r => setTimeout(r, 140));
                    for (let i = 0; i < 10; i += 1) {
                        f.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: 120, deltaMode: 0, clientX: cx, clientY: cy }));
                        await new Promise(r => setTimeout(r, 20));
                        checkDrift();
                    }
                    await new Promise(r => setTimeout(r, 140));
                    for (let i = 0; i < 4; i += 1) {
                        f.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120, deltaMode: 0, clientX: cx, clientY: cy }));
                        await new Promise(r => setTimeout(r, 20));
                        checkDrift();
                    }
                    await new Promise(r => setTimeout(r, 140));
                }
                return Number(maxDrift.toFixed(2));
            }, { kind, idx });

            const afterCdp = await readCdpMetrics(cdp);
            const win = await page.evaluate(() => window.__bench.stop());
            zoomRuns.push({
                index: idx + 1,
                kind,
                anchorDriftMaxPx: anchorDrift,
                ...win,
                cdp: diffCdp(beforeCdp, afterCdp),
                gpuDelta: diffCounters(beforeCounters, win.counters),
            });
        };

        const zoomTraced = await runWithTrace(
            cdp,
            TRACE_CATS,
            path.join(TRACE_DIR, `${mode}-zoom-2x.json`),
            async () => {
                await runOneZoom(0, 'pinch');
                await runOneZoom(1, 'wheel');
            },
        );
        for (let i = 1; i < pinchCount; i += 1) await runOneZoom(i * 2, 'pinch');
        for (let i = 1; i < wheelCount; i += 1) await runOneZoom(i * 2 + 1, 'wheel');

        // Reset camera cleanly via Locate before fast swipes
        await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 50, clientY: 50, bubbles: true })));
        await page.locator('[data-grid-locate]').first().click({ force: true });
        await page.waitForTimeout(700);

        // ── SCENARIO 3: FAST SWIPES / FLINGS ON LATTICE (>= 20) ──
        const swipeRuns = [];
        const runOneSwipe = async (idx) => {
            const beforeCdp = await readCdpMetrics(cdp);
            const beforeCounters = await page.evaluate(() => ({ ...window.__bench.counters }));
            await page.evaluate(() => window.__bench.start());

            await page.evaluate(async ({ idx }) => {
                const f = document.querySelector('.lattice-field');
                const dir = idx % 2 === 0 ? -1 : 1;
                const dyDir = idx % 4 < 2 ? -1 : 1;
                const pointerType = idx < 10 ? 'touch' : 'mouse';
                const pid = 700 + idx;
                const sx = dir < 0 ? 1180 : 300;
                const sy = dyDir < 0 ? 680 : 240;
                const send = (t, x, y) => f.dispatchEvent(new PointerEvent(t, {
                    bubbles: true, cancelable: true, pointerId: pid, pointerType,
                    isPrimary: true, button: 0, buttons: t === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
                }));
                send('pointerdown', sx, sy);
                // Fast multi-screen fling: ~820px horizontal + 320px vertical in 8 frames (~133ms -> >6000px/s capped to maxSpeed!)
                for (let i = 1; i <= 8; i += 1) {
                    await new Promise(r => requestAnimationFrame(r));
                    send('pointermove', sx + dir * i * 102, sy + dyDir * i * 40);
                }
                send('pointerup', sx + dir * 816, sy + dyDir * 320);
                // Let inertia coast & trigger multiple reculls
                await new Promise(r => setTimeout(r, 420));
            }, { idx });

            const afterCdp = await readCdpMetrics(cdp);
            const win = await page.evaluate(() => window.__bench.stop());
            swipeRuns.push({
                index: idx + 1,
                pointerType: idx < 10 ? 'touch' : 'mouse',
                ...win,
                cdp: diffCdp(beforeCdp, afterCdp),
                gpuDelta: diffCounters(beforeCounters, win.counters),
            });
        };

        const swipeTraced = await runWithTrace(
            cdp,
            TRACE_CATS,
            path.join(TRACE_DIR, `${mode}-fast-swipe-3x.json`),
            async () => {
                for (let i = 0; i < Math.min(3, SWIPE_COUNT); i += 1) await runOneSwipe(i);
            },
        );
        for (let i = 3; i < SWIPE_COUNT; i += 1) await runOneSwipe(i);

        // ── SCENARIO 4: BRAVAIS WALL FAST SWIPES (>= 10, optional extra coverage) ──
        let bravaisSummary = null;
        let bravaisTrace = null;
        if (BRAVAIS_SWIPE_COUNT > 0) {
            // Return to Home/Bravais library wall if available
            await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 60, clientY: 60, bubbles: true })));
            const backBtn = page.locator('.lattice-back, button[aria-label*="返回"]').first();
            if (await backBtn.isVisible().catch(() => false)) {
                await backBtn.click({ force: true });
                await page.waitForTimeout(500);
            }
            const backHome = page.getByTestId('android-player-back-btn').first();
            if (await backHome.isVisible().catch(() => false)) {
                await backHome.click({ force: true });
                await page.waitForTimeout(500);
            }
            const bravaisField = page.locator('[data-library-stage="bravais"] .lattice-field').first();
            const openClassicBtn = page.getByTestId('android-classic-grid-btn').first();
            if (!(await bravaisField.isVisible().catch(() => false)) && await openClassicBtn.isVisible().catch(() => false)) {
                await openClassicBtn.click({ force: true });
                await bravaisField.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
                await page.waitForTimeout(1000);
            }
            if (await bravaisField.isVisible().catch(() => false)) {
                const bRuns = [];
                const runBravaisSwipe = async (idx) => {
                    const beforeCdp = await readCdpMetrics(cdp);
                    const beforeCounters = await page.evaluate(() => ({ ...window.__bench.counters }));
                    await page.evaluate(() => window.__bench.start());
                    await page.evaluate(async ({ idx }) => {
                        const f = document.querySelector('[data-library-stage="bravais"] .lattice-field');
                        if (!f) return;
                        const dir = idx % 2 === 0 ? -1 : 1;
                        const sx = dir < 0 ? 1200 : 480;
                        const sy = 462;
                        const send = (t, x, y) => f.dispatchEvent(new PointerEvent(t, {
                            bubbles: true, cancelable: true, pointerId: 900 + idx, pointerType: 'touch',
                            isPrimary: true, button: 0, buttons: t === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
                        }));
                        send('pointerdown', sx, sy);
                        for (let i = 1; i <= 8; i += 1) {
                            await new Promise(r => requestAnimationFrame(r));
                            send('pointermove', sx + dir * i * 90, sy + ((idx % 2) ? -25 : 25) * i);
                        }
                        send('pointerup', sx + dir * 720, sy + ((idx % 2) ? -200 : 200));
                        await new Promise(r => setTimeout(r, 420));
                    }, { idx });
                    const afterCdp = await readCdpMetrics(cdp);
                    const win = await page.evaluate(() => window.__bench.stop());
                    bRuns.push({
                        index: idx + 1,
                        ...win,
                        cdp: diffCdp(beforeCdp, afterCdp),
                        gpuDelta: diffCounters(beforeCounters, win.counters),
                    });
                };
                const bTraced = await runWithTrace(
                    cdp,
                    TRACE_CATS,
                    path.join(TRACE_DIR, `${mode}-bravais-swipe-3x.json`),
                    async () => {
                        for (let i = 0; i < Math.min(3, BRAVAIS_SWIPE_COUNT); i += 1) await runBravaisSwipe(i);
                    },
                );
                bravaisTrace = bTraced.traceSummary;
                for (let i = 3; i < BRAVAIS_SWIPE_COUNT; i += 1) await runBravaisSwipe(i);
                bravaisSummary = { ...aggregateRuns(bRuns), trace3x: bravaisTrace };
            }
        }

        await context.close();
        return {
            mode,
            gpuInfo,
            song_switch: {
                ...aggregateRuns(switchRuns),
                switchedCount: switchRuns.filter(r => r.switched).length,
                lyricReadyCount: switchRuns.filter(r => r.lyricReadyLatencyMs !== null).length,
                songChangedLatencyMs: {
                    p50: percentile(switchChangedLatencies, 50),
                    p95: percentile(switchChangedLatencies, 95),
                    max: switchChangedLatencies.length ? switchChangedLatencies[switchChangedLatencies.length - 1] : null,
                },
                lyricReadyLatencyMs: {
                    p50: percentile(switchLyricLatencies, 50),
                    p95: percentile(switchLyricLatencies, 95),
                    max: switchLyricLatencies.length ? switchLyricLatencies[switchLyricLatencies.length - 1] : null,
                },
                trace3x: switchTrace,
                animationTrajectorySample: animationTrajectory.slice(0, 60),
            },
            zoom_roundtrip: {
                ...aggregateRuns(zoomRuns),
                pinchCount,
                wheelCount,
                anchorDriftMaxPx: Math.max(0, ...zoomRuns.map(r => r.anchorDriftMaxPx)),
                trace2x: zoomTraced.traceSummary,
            },
            fast_swipe_fling: {
                ...aggregateRuns(swipeRuns),
                trace3x: swipeTraced.traceSummary,
            },
            bravais_fast_swipe: bravaisSummary,
        };
    } finally {
        await browser.close();
    }
}

async function main() {
    const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
        cwd: ROOT, stdio: 'ignore',
    });
    try {
        await waitForServer(BASE);
        const output = {
            label: LABEL,
            timestamp: new Date().toISOString(),
            viewport: { width: 1480, height: 924, deviceScaleFactor: 2 },
            counts: { songSwitch: SONG_SWITCH_COUNT, zoomRoundtrip: ZOOM_ROUNDTRIP_COUNT, fastSwipe: SWIPE_COUNT, bravaisSwipe: BRAVAIS_SWIPE_COUNT },
            modes: {},
        };
        for (const mode of MODES) {
            console.log(`\n>>> Running benchmark [${LABEL}] mode=${mode} ...`);
            output.modes[mode] = await runMode(mode);
            const m = output.modes[mode];
            console.log(`[${mode}] song_switch: longTasks=${m.song_switch.longTaskCount}(${m.song_switch.longTaskTotalMs}ms, max=${m.song_switch.longTaskMaxMs}ms) frames p50=${m.song_switch.frames.p50} p90=${m.song_switch.frames.p90} p95=${m.song_switch.frames.p95} p99=${m.song_switch.frames.p99} slow20=${m.song_switch.frames.slowFrame20msPct}% layout=${m.song_switch.cdp.layoutCount}(${m.song_switch.cdp.layoutDurationMs}ms) recalc=${m.song_switch.cdp.recalcStyleCount}(${m.song_switch.cdp.recalcStyleDurationMs}ms) script=${m.song_switch.cdp.scriptDurationMs}ms maxGpuMB=${m.song_switch.trace3x.maxGpuMB}`);
            console.log(`[${mode}] zoom_roundtrip: longTasks=${m.zoom_roundtrip.longTaskCount}(${m.zoom_roundtrip.longTaskTotalMs}ms, max=${m.zoom_roundtrip.longTaskMaxMs}ms) frames p50=${m.zoom_roundtrip.frames.p50} p90=${m.zoom_roundtrip.frames.p90} p95=${m.zoom_roundtrip.frames.p95} p99=${m.zoom_roundtrip.frames.p99} slow20=${m.zoom_roundtrip.frames.slowFrame20msPct}% raster=${m.zoom_roundtrip.trace2x.events.RasterTask?.count ?? 0}(${m.zoom_roundtrip.trace2x.events.RasterTask?.totalMs ?? 0}ms) maxGpuMB=${m.zoom_roundtrip.trace2x.maxGpuMB} recull=${m.zoom_roundtrip.dom.recullFrames} added=${m.zoom_roundtrip.dom.postersAdded}`);
            console.log(`[${mode}] fast_swipe_fling: longTasks=${m.fast_swipe_fling.longTaskCount}(${m.fast_swipe_fling.longTaskTotalMs}ms, max=${m.fast_swipe_fling.longTaskMaxMs}ms) frames p50=${m.fast_swipe_fling.frames.p50} p90=${m.fast_swipe_fling.frames.p90} p95=${m.fast_swipe_fling.frames.p95} p99=${m.fast_swipe_fling.frames.p99} slow20=${m.fast_swipe_fling.frames.slowFrame20msPct}% layout=${m.fast_swipe_fling.cdp.layoutCount}(${m.fast_swipe_fling.cdp.layoutDurationMs}ms) recalc=${m.fast_swipe_fling.cdp.recalcStyleCount}(${m.fast_swipe_fling.cdp.recalcStyleDurationMs}ms) script=${m.fast_swipe_fling.cdp.scriptDurationMs}ms recull=${m.fast_swipe_fling.dom.recullFrames} added=${m.fast_swipe_fling.dom.postersAdded}`);
        }
        fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
        fs.writeFileSync(OUT_FILE, JSON.stringify(output, null, 2), 'utf8');
        console.log(`\nSaved benchmark output to ${OUT_FILE}`);
    } finally {
        server.kill('SIGTERM');
    }
}

main().catch(err => { console.error(err); process.exit(1); });
