import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type CDPSession, type Page, type Route } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';
import { waitForLatticeCameraSettled } from './helpers/probeWait';

// test/ui/latticeWallMotion.probe.ts
// Measures Lattice poster-wall motion smoothness and responsiveness at Tab S8 Ultra landscape
// (1480x924 @ DSF 2): drag/pan, inertia fling, pinch zoom, wheel pan, wheel zoom, and locate/recenter.
// Collects >=10 samples per scenario and emits raw JSON for baseline vs after comparison.

const SAMPLES_PER_SCENARIO = Number(process.env.FOLIA_WALL_PROBE_SAMPLES || 12);
const TRACK_COUNT = 36;

interface LongTaskEntry {
    startTime: number;
    tOffsetMs: number;
    duration: number;
}

interface DroppedFramePosition {
    frameIndex: number;
    tOffsetMs: number;
    intervalMs: number;
    phase: string;
    pointerEventsInFrame: number;
    cameraWritesInFrame: number;
    postersAddedInFrame: number;
    postersRemovedInFrame: number;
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

interface LatencySummary {
    sampleCount: number;
    p50: number;
    p95: number;
    max: number;
    mean: number;
}

interface CdpDelta {
    scriptDurationMs: number;
    taskDurationMs: number;
    layoutDurationMs: number;
    recalcStyleDurationMs: number;
    layoutCount: number;
    recalcStyleCount: number;
    nodesDelta: number;
}

interface CameraFrameSample {
    tOffsetMs: number;
    x: number;
    y: number;
    scale: number;
}

interface RawWindowCapture {
    durationMs: number;
    longTasks: LongTaskEntry[];
    rafIntervals: number[];
    droppedFrames: DroppedFramePosition[];
    pointerToFrameLatencies: number[];
    cameraToFrameLatencies: number[];
    cameraWritesTotal: number;
    cameraWritesPerActiveFrameMax: number;
    cameraWritesPerActiveFrameMean: number;
    recullFrames: number;
    postersAddedTotal: number;
    postersRemovedTotal: number;
    timerCallsDuringWindow: number;
    cameraFrames: CameraFrameSample[];
}

interface ScenarioSample {
    scenario: string;
    index: number;
    variant: string;
    longTaskCount: number;
    longTaskTotalMs: number;
    longTaskMaxMs: number;
    longTasks: LongTaskEntry[];
    frameStats: FrameStatsSummary;
    droppedFrames: DroppedFramePosition[];
    pointerToFrameLatencyMs: LatencySummary;
    cameraUpdateToFrameLatencyMs: LatencySummary;
    cameraWritesTotal: number;
    cameraWritesPerActiveFrameMax: number;
    cameraWritesPerActiveFrameMean: number;
    recullFrames: number;
    postersAddedTotal: number;
    postersRemovedTotal: number;
    timerCallsDuringWindow: number;
    cdp: CdpDelta;
    metrics: Record<string, number | boolean | null>;
}

const percentile = (sorted: number[], p: number): number => {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
};

const summarizeNumbers = (values: number[]): LatencySummary => {
    const sorted = [...values].sort((a, b) => a - b);
    const mean = values.length > 0 ? values.reduce((acc, v) => acc + v, 0) / values.length : 0;
    return {
        sampleCount: values.length,
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        max: sorted.length > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
        mean: Number(mean.toFixed(2)),
    };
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
    ['#d946ef', '#1e1b4b'], ['#ef4444', '#450a0a'], ['#f59e0b', '#451a03'], ['#10b981', '#022c22'],
    ['#3b82f6', '#172554'], ['#8b5cf6', '#2e1065'], ['#ec4899', '#500724'], ['#06b6d4', '#083344'],
    ['#84cc16', '#1a2e05'], ['#f97316', '#431407'], ['#14b8a6', '#042f2e'], ['#6366f1', '#1e1b4b'],
];

const SAMPLE_TITLES = [
    '壤土下的安居 Cozy Home Underground',
    'Piano Sonata, Op. 27 No. 2, in C# minor, "Moonlight"',
    '锤砧间的音符 Notes From Striking the Anvil',
    '新月的摇篮曲（其三）：眉间落英 Lullaby of the New Moon',
    '星海漂流指南 Starlight Drift Protocol',
    '夜航船上的慢板 Adagio on a Night Ferry',
];

const createCoverSvg = (index: number): string => {
    const [c1, c2] = PALETTE_COLORS[index % PALETTE_COLORS.length];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480">
        <defs><linearGradient id="g${index}" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="${c1}" />
            <stop offset="100%" stop-color="${c2}" />
        </linearGradient></defs>
        <rect width="480" height="480" fill="url(#g${index})" />
        <circle cx="240" cy="200" r="110" fill="rgba(255,255,255,0.16)" />
        <text x="50%" y="78%" fill="#ffffff" font-size="48" font-family="sans-serif" text-anchor="middle">WALL ${index + 1}</text>
    </svg>`;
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
    nodesDelta: Math.round((after.Nodes ?? 0) - (before.Nodes ?? 0)),
});

async function setupWallProbePage(page: Page) {
    const port = process.env.FOLIA_PROBE_PORT || 4190;
    const wavBuffer = createSilentWavBuffer(180);
    const tracks = Array.from({ length: TRACK_COUNT }, (_, idx) => ({
        id: 3001 + idx,
        name: `${SAMPLE_TITLES[idx % SAMPLE_TITLES.length]} #${String(idx + 1).padStart(2, '0')}`,
        ar: [{ id: 800 + idx, name: `Wall Artist ${idx + 1}` }],
        al: {
            id: 4000 + idx,
            name: `Wall Album ${idx + 1}`,
            picUrl: `http://127.0.0.1:${port}/__wall_cover__/${idx}.svg`,
        },
        dt: 180_000,
        fee: 0,
        privilege: { id: 3001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
    }));

    await page.addInitScript(([version, guideKey]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('lattice_auto_focus_on_song_change', 'true');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);

        const parseTransform = (raw: string): { x: number; y: number; scale: number } | null => {
            const t3d = raw.match(/translate(?:3d)?\(([-\d.]+)px,\s*([-\d.]+)px(?:,\s*[^)]+)?\)\s*scale\(([-\d.]+)\)/);
            if (t3d) return { x: Number(t3d[1]), y: Number(t3d[2]), scale: Number(t3d[3]) };
            const mat = raw.match(/matrix\(([-\d.]+),\s*[-\d.]+,\s*[-\d.]+,\s*[-\d.]+,\s*([-\d.]+),\s*([-\d.]+)\)/);
            if (mat) return { scale: Number(mat[1]), x: Number(mat[2]), y: Number(mat[3]) };
            return null;
        };

        type MotionProbe = {
            active: boolean;
            phase: string;
            startMs: number;
            lastRafMs: number;
            rafId: number;
            inRaf: boolean;
            longTasks: LongTaskEntry[];
            rafIntervals: number[];
            droppedFrames: DroppedFramePosition[];
            pointerToFrameLatencies: number[];
            cameraToFrameLatencies: number[];
            pendingPointerTimes: number[];
            pendingCameraTimes: number[];
            framePointerCount: number;
            frameCameraWrites: number;
            framePostersAdded: number;
            framePostersRemoved: number;
            activeFrameWriteCounts: number[];
            cameraWritesTotal: number;
            recullFrames: number;
            postersAddedTotal: number;
            postersRemovedTotal: number;
            timerCallsDuringWindow: number;
            cameraFrames: CameraFrameSample[];
            worldObserver: MutationObserver | null;
            worldEl: HTMLElement | null;
            attach(worldEl: HTMLElement): void;
            setPhase(phase: string): void;
            startWindow(initialPhase: string): void;
            stopWindow(): RawWindowCapture;
            readCamera(): { x: number; y: number; scale: number } | null;
        };

        const probe: MotionProbe = {
            active: false,
            phase: 'idle',
            startMs: 0,
            lastRafMs: 0,
            rafId: 0,
            inRaf: false,
            longTasks: [],
            rafIntervals: [],
            droppedFrames: [],
            pointerToFrameLatencies: [],
            cameraToFrameLatencies: [],
            pendingPointerTimes: [],
            pendingCameraTimes: [],
            framePointerCount: 0,
            frameCameraWrites: 0,
            framePostersAdded: 0,
            framePostersRemoved: 0,
            activeFrameWriteCounts: [],
            cameraWritesTotal: 0,
            recullFrames: 0,
            postersAddedTotal: 0,
            postersRemovedTotal: 0,
            timerCallsDuringWindow: 0,
            cameraFrames: [],
            worldObserver: null,
            worldEl: null,
            readCamera() {
                const el = this.worldEl ?? document.querySelector<HTMLElement>('.lattice-world');
                if (!el) return null;
                return parseTransform(el.style.transform || getComputedStyle(el).transform);
            },
            attach(worldEl: HTMLElement) {
                if (this.worldEl === worldEl && this.worldObserver) return;
                this.worldObserver?.disconnect();
                this.worldEl = worldEl;
                const observer = new MutationObserver(records => {
                    if (!this.active) return;
                    const now = performance.now();
                    for (const record of records) {
                        if (record.type === 'attributes' && record.attributeName === 'style') {
                            this.cameraWritesTotal += 1;
                            this.frameCameraWrites += 1;
                            if (!this.inRaf) {
                                this.pendingCameraTimes.push(now);
                            }
                        } else if (record.type === 'childList') {
                            const added = record.addedNodes.length;
                            const removed = record.removedNodes.length;
                            this.framePostersAdded += added;
                            this.framePostersRemoved += removed;
                            this.postersAddedTotal += added;
                            this.postersRemovedTotal += removed;
                        }
                    }
                });
                observer.observe(worldEl, {
                    attributes: true,
                    attributeFilter: ['style'],
                    childList: true,
                });
                this.worldObserver = observer;
            },
            setPhase(phase: string) {
                this.phase = phase;
            },
            startWindow(initialPhase: string) {
                const worldEl = document.querySelector<HTMLElement>('.lattice-world');
                if (worldEl) this.attach(worldEl);
                this.active = true;
                this.phase = initialPhase;
                this.startMs = performance.now();
                this.lastRafMs = 0;
                this.longTasks = [];
                this.rafIntervals = [];
                this.droppedFrames = [];
                this.pointerToFrameLatencies = [];
                this.cameraToFrameLatencies = [];
                this.pendingPointerTimes = [];
                this.pendingCameraTimes = [];
                this.framePointerCount = 0;
                this.frameCameraWrites = 0;
                this.framePostersAdded = 0;
                this.framePostersRemoved = 0;
                this.activeFrameWriteCounts = [];
                this.cameraWritesTotal = 0;
                this.recullFrames = 0;
                this.postersAddedTotal = 0;
                this.postersRemovedTotal = 0;
                this.timerCallsDuringWindow = 0;
                this.cameraFrames = [];

                const step = (rafTs: number) => {
                    if (!this.active) return;
                    this.inRaf = true;
                    const now = performance.now();
                    const tOffsetMs = Number((now - this.startMs).toFixed(2));
                    if (this.lastRafMs > 0) {
                        const dt = Number((rafTs - this.lastRafMs).toFixed(2));
                        this.rafIntervals.push(dt);
                        if (dt > 20.0) {
                            this.droppedFrames.push({
                                frameIndex: this.rafIntervals.length - 1,
                                tOffsetMs,
                                intervalMs: dt,
                                phase: this.phase,
                                pointerEventsInFrame: this.framePointerCount,
                                cameraWritesInFrame: this.frameCameraWrites,
                                postersAddedInFrame: this.framePostersAdded,
                                postersRemovedInFrame: this.framePostersRemoved,
                            });
                        }
                    }
                    this.lastRafMs = rafTs;

                    if (this.pendingPointerTimes.length > 0) {
                        for (const pt of this.pendingPointerTimes) {
                            this.pointerToFrameLatencies.push(Number(Math.max(0, now - pt).toFixed(2)));
                        }
                        this.pendingPointerTimes = [];
                    }
                    if (this.pendingCameraTimes.length > 0) {
                        for (const ct of this.pendingCameraTimes) {
                            this.cameraToFrameLatencies.push(Number(Math.max(0, now - ct).toFixed(2)));
                        }
                        this.pendingCameraTimes = [];
                    }
                    if (this.frameCameraWrites > 0) {
                        this.activeFrameWriteCounts.push(this.frameCameraWrites);
                    }
                    if (this.framePostersAdded > 0 || this.framePostersRemoved > 0) {
                        this.recullFrames += 1;
                    }
                    const cam = this.readCamera();
                    if (cam) {
                        this.cameraFrames.push({ tOffsetMs, x: cam.x, y: cam.y, scale: cam.scale });
                    }

                    this.framePointerCount = 0;
                    this.frameCameraWrites = 0;
                    this.framePostersAdded = 0;
                    this.framePostersRemoved = 0;
                    this.inRaf = false;
                    this.rafId = requestAnimationFrame(step);
                };
                this.rafId = requestAnimationFrame(step);
            },
            stopWindow(): RawWindowCapture {
                this.active = false;
                if (this.rafId) cancelAnimationFrame(this.rafId);
                this.rafId = 0;
                const durationMs = Number((performance.now() - this.startMs).toFixed(2));
                const activeWrites = this.activeFrameWriteCounts;
                const maxWrites = activeWrites.length > 0 ? Math.max(...activeWrites) : 0;
                const meanWrites = activeWrites.length > 0
                    ? Number((activeWrites.reduce((a, b) => a + b, 0) / activeWrites.length).toFixed(2))
                    : 0;
                return {
                    durationMs,
                    longTasks: [...this.longTasks],
                    rafIntervals: [...this.rafIntervals],
                    droppedFrames: [...this.droppedFrames],
                    pointerToFrameLatencies: [...this.pointerToFrameLatencies],
                    cameraToFrameLatencies: [...this.cameraToFrameLatencies],
                    cameraWritesTotal: this.cameraWritesTotal,
                    cameraWritesPerActiveFrameMax: maxWrites,
                    cameraWritesPerActiveFrameMean: meanWrites,
                    recullFrames: this.recullFrames,
                    postersAddedTotal: this.postersAddedTotal,
                    postersRemovedTotal: this.postersRemovedTotal,
                    timerCallsDuringWindow: this.timerCallsDuringWindow,
                    cameraFrames: [...this.cameraFrames],
                };
            },
        };

        (window as unknown as { __foliaWallProbe: MotionProbe }).__foliaWallProbe = probe;

        const recordInput = () => {
            if (!probe.active) return;
            probe.framePointerCount += 1;
            probe.pendingPointerTimes.push(performance.now());
        };
        window.addEventListener('pointermove', recordInput, { capture: true, passive: true });
        window.addEventListener('wheel', recordInput, { capture: true, passive: true });

        const origSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
            if (probe.active) probe.timerCallsDuringWindow += 1;
            return origSetTimeout(handler, timeout, ...args);
        }) as typeof window.setTimeout;

        if (typeof PerformanceObserver !== 'undefined') {
            try {
                const observer = new PerformanceObserver(list => {
                    if (!probe.active) return;
                    for (const entry of list.getEntries()) {
                        if (entry.duration > 50) {
                            probe.longTasks.push({
                                startTime: Number(entry.startTime.toFixed(2)),
                                tOffsetMs: Number(Math.max(0, entry.startTime - probe.startMs).toFixed(2)),
                                duration: Number(entry.duration.toFixed(2)),
                            });
                        }
                    }
                });
                observer.observe({ type: 'longtask', buffered: false });
            } catch {
                // Ignore if longtask unsupported
            }
        }
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY]);

    await page.route('**/__wall_cover__/**', async route => {
        const match = route.request().url().match(/\/(\d+)\.svg/);
        const idx = match ? Number(match[1]) : 0;
        await route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            headers: { 'Cache-Control': 'public, max-age=3600' },
            body: createCoverSvg(idx),
        });
    });

    await page.route('**/__wall_audio__/**', async route => {
        await route.fulfill({
            status: 200,
            contentType: 'audio/wav',
            headers: { 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' },
            body: wavBuffer,
        });
    });

    const handleNeteaseRoute = async (route: Route) => {
        const url = new URL(route.request().url());
        const endpoint = url.pathname
            .replace(/^\/__folia_source_api\/netease/, '')
            .replace(/^\/__mock_netease__/, '');
        if (endpoint === '/login/status') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'WallUser' } } }) });
        }
        if (endpoint === '/user/account') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'WallUser' } }) });
        }
        if (endpoint === '/user/playlist') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, more: false, playlist: [{ id: 88003, name: 'Wall Motion Benchmark', coverImgUrl: tracks[0].al.picUrl, trackCount: tracks.length, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'WallUser' } }] }) });
        }
        if (endpoint === '/playlist/track/all') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, songs: tracks, privileges: tracks.map(t => t.privilege) }) });
        }
        if (endpoint === '/song/url/v1') {
            const id = Number(url.searchParams.get('id') || '3001');
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [{ id, url: `http://127.0.0.1:${port}/__wall_audio__/${id}.wav`, code: 200, level: 'exhigh' }] }) });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 200, data: [] }) });
    };

    await page.route('**/__folia_source_api/netease/**', handleNeteaseRoute);
    await page.route('**/__mock_netease__/**', handleNeteaseRoute);

    await page.goto('/');
    await page.getByTestId('android-collection-card').first().click({ timeout: 20_000 });
    await page.getByTestId('android-collection-play-all').click({ timeout: 15_000 });
    const playerLatticeBtn = page.getByTestId('android-player-lattice-btn');
    const homeLatticeBtn = page.getByTestId('android-open-lattice-btn');
    await Promise.race([
        playerLatticeBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => playerLatticeBtn.click()),
        homeLatticeBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => homeLatticeBtn.click()),
    ]).catch(async () => {
        if (await playerLatticeBtn.isVisible()) await playerLatticeBtn.click();
        else await homeLatticeBtn.click();
    });
    await expect(page.locator('.lattice-poster.is-expanded.is-current')).toBeVisible({ timeout: 20_000 });
    await page.waitForFunction(() => {
        const el = document.querySelector('.lattice-field');
        return Boolean(el && Math.abs(el.getBoundingClientRect().left) < 1);
    }, { timeout: 5_000 });
    // Let the opening wave finish completely so benchmarks start from a clean resting wall.
    await waitForLatticeCameraSettled(page, { targetScale: 0.76, stableFrames: 10 });
}

const buildSample = (
    scenario: string,
    index: number,
    variant: string,
    raw: RawWindowCapture,
    cdp: CdpDelta,
    metrics: Record<string, number | boolean | null>,
): ScenarioSample => {
    const longTaskTotalMs = Number(raw.longTasks.reduce((sum, item) => sum + item.duration, 0).toFixed(2));
    const longTaskMaxMs = raw.longTasks.length > 0
        ? Number(Math.max(...raw.longTasks.map(item => item.duration)).toFixed(2))
        : 0;
    return {
        scenario,
        index,
        variant,
        longTaskCount: raw.longTasks.length,
        longTaskTotalMs,
        longTaskMaxMs,
        longTasks: raw.longTasks,
        frameStats: summarizeFrames(raw.rafIntervals),
        droppedFrames: raw.droppedFrames,
        pointerToFrameLatencyMs: summarizeNumbers(raw.pointerToFrameLatencies),
        cameraUpdateToFrameLatencyMs: summarizeNumbers(raw.cameraToFrameLatencies),
        cameraWritesTotal: raw.cameraWritesTotal,
        cameraWritesPerActiveFrameMax: raw.cameraWritesPerActiveFrameMax,
        cameraWritesPerActiveFrameMean: raw.cameraWritesPerActiveFrameMean,
        recullFrames: raw.recullFrames,
        postersAddedTotal: raw.postersAddedTotal,
        postersRemovedTotal: raw.postersRemovedTotal,
        timerCallsDuringWindow: raw.timerCallsDuringWindow,
        cdp,
        metrics,
    };
};

const aggregateScenario = (samples: ScenarioSample[]) => {
    const allLongTasks = samples.flatMap(s => s.longTasks);
    const allDropped = samples.flatMap(s => s.droppedFrames);
    const sum = (fn: (s: ScenarioSample) => number) => Number(samples.reduce((acc, s) => acc + fn(s), 0).toFixed(2));
    const metricStats = (key: string) => {
        const vals = samples.map(s => s.metrics[key]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        return vals.length > 0 ? summarizeNumbers(vals) : null;
    };
    const metricKeys = [...new Set(samples.flatMap(s => Object.keys(s.metrics)))];
    const extraMetrics: Record<string, LatencySummary> = {};
    for (const key of metricKeys) {
        const stats = metricStats(key);
        if (stats) extraMetrics[key] = stats;
    }

    const totalFrameSamples = samples.reduce((acc, s) => acc + s.frameStats.sampleCount, 0);
    const totalDropped60 = samples.reduce((acc, s) => acc + s.frameStats.dropped60fpsCount, 0);
    const totalSevere30 = samples.reduce((acc, s) => acc + s.frameStats.severeDrop30fpsCount, 0);
    const totalOver50 = samples.reduce((acc, s) => acc + s.frameStats.over50msCount, 0);
    const droppedByPhase: Record<string, number> = {};
    let droppedOnRecullFrames = 0;
    for (const d of allDropped) {
        droppedByPhase[d.phase] = (droppedByPhase[d.phase] ?? 0) + 1;
        if (d.postersAddedInFrame > 0 || d.postersRemovedInFrame > 0) droppedOnRecullFrames += 1;
    }

    return {
        samples: samples.length,
        longTaskCount: allLongTasks.length,
        longTaskTotalMs: Number(allLongTasks.reduce((acc, t) => acc + t.duration, 0).toFixed(2)),
        longTaskMaxMs: allLongTasks.length > 0 ? Number(Math.max(...allLongTasks.map(t => t.duration)).toFixed(2)) : 0,
        frameStats: {
            sampleCount: totalFrameSamples,
            p50Mean: Number((sum(s => s.frameStats.p50) / Math.max(1, samples.length)).toFixed(2)),
            p95Mean: Number((sum(s => s.frameStats.p95) / Math.max(1, samples.length)).toFixed(2)),
            p95Max: Number(Math.max(0, ...samples.map(s => s.frameStats.p95)).toFixed(2)),
            max: Number(Math.max(0, ...samples.map(s => s.frameStats.max)).toFixed(2)),
            mean: Number((sum(s => s.frameStats.mean) / Math.max(1, samples.length)).toFixed(2)),
            dropped60fpsCount: totalDropped60,
            dropped60fpsPct: totalFrameSamples > 0 ? Number(((totalDropped60 / totalFrameSamples) * 100).toFixed(2)) : 0,
            severeDrop30fpsCount: totalSevere30,
            severeDrop30fpsPct: totalFrameSamples > 0 ? Number(((totalSevere30 / totalFrameSamples) * 100).toFixed(2)) : 0,
            over50msCount: totalOver50,
            droppedByPhase,
            droppedOnRecullFrames,
        },
        pointerToFrameLatencyMs: {
            p50Mean: Number((sum(s => s.pointerToFrameLatencyMs.p50) / Math.max(1, samples.length)).toFixed(2)),
            p95Mean: Number((sum(s => s.pointerToFrameLatencyMs.p95) / Math.max(1, samples.length)).toFixed(2)),
            max: Number(Math.max(0, ...samples.map(s => s.pointerToFrameLatencyMs.max)).toFixed(2)),
        },
        cameraUpdateToFrameLatencyMs: {
            p50Mean: Number((sum(s => s.cameraUpdateToFrameLatencyMs.p50) / Math.max(1, samples.length)).toFixed(2)),
            p95Mean: Number((sum(s => s.cameraUpdateToFrameLatencyMs.p95) / Math.max(1, samples.length)).toFixed(2)),
            max: Number(Math.max(0, ...samples.map(s => s.cameraUpdateToFrameLatencyMs.max)).toFixed(2)),
        },
        cameraWritesTotal: sum(s => s.cameraWritesTotal),
        cameraWritesPerActiveFrameMax: Math.max(0, ...samples.map(s => s.cameraWritesPerActiveFrameMax)),
        cameraWritesPerActiveFrameMean: Number((sum(s => s.cameraWritesPerActiveFrameMean) / Math.max(1, samples.length)).toFixed(2)),
        recullFramesTotal: sum(s => s.recullFrames),
        postersAddedTotal: sum(s => s.postersAddedTotal),
        postersRemovedTotal: sum(s => s.postersRemovedTotal),
        timerCallsTotal: sum(s => s.timerCallsDuringWindow),
        cdp: {
            scriptDurationTotalMs: sum(s => s.cdp.scriptDurationMs),
            scriptDurationPerSampleMs: Number((sum(s => s.cdp.scriptDurationMs) / Math.max(1, samples.length)).toFixed(2)),
            taskDurationTotalMs: sum(s => s.cdp.taskDurationMs),
            layoutDurationTotalMs: sum(s => s.cdp.layoutDurationMs),
            recalcStyleDurationTotalMs: sum(s => s.cdp.recalcStyleDurationMs),
            layoutCountTotal: sum(s => s.cdp.layoutCount),
            recalcStyleCountTotal: sum(s => s.cdp.recalcStyleCount),
        },
        extraMetrics,
    };
};

test('Lattice wall motion benchmark (1480x924 @ DSF 2, >=10 samples per scenario)', async ({ page }) => {
    await page.setViewportSize({ width: 1480, height: 924 });
    await setupWallProbePage(page);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');

    const startWindow = (phase: string) => page.evaluate((p) => {
        (window as unknown as { __foliaWallProbe: { startWindow(ph: string): void } }).__foliaWallProbe.startWindow(p);
    }, phase);
    const stopWindow = () => page.evaluate(() => (
        (window as unknown as { __foliaWallProbe: { stopWindow(): RawWindowCapture } }).__foliaWallProbe.stopWindow()
    ));

    const locateToHome = async () => {
        const locateBtn = page.locator('[data-grid-locate]').first();
        if (await locateBtn.isVisible()) {
            await locateBtn.click();
            await waitForLatticeCameraSettled(page, { targetScale: 0.76 });
        }
    };

    const allSamples: Record<string, ScenarioSample[]> = {
        drag_pan: [],
        inertia_fling: [],
        pinch_zoom: [],
        wheel_pan: [],
        wheel_zoom: [],
        locate_recenter: [],
    };

    // -------------------------------------------------------------------------
    // 1. DRAG / PAN (12 samples: 6 touch 120Hz bursts + 6 mouse long drags)
    // -------------------------------------------------------------------------
    for (let i = 0; i < SAMPLES_PER_SCENARIO; i++) {
        const isTouch = i % 2 === 0;
        const dir = i % 4 < 2 ? 1 : -1;
        const beforeCdp = await readCdpMetrics(cdp);
        await startWindow(isTouch ? 'touch-drag' : 'mouse-drag');

        const dragInfo = await page.evaluate(async ({ isTouchMode, direction, idx }) => {
            const field = document.querySelector<HTMLElement>('.lattice-field')!;
            const probe = (window as unknown as {
                __foliaWallProbe: {
                    readCamera(): { x: number; y: number; scale: number } | null;
                    setPhase(p: string): void;
                };
            }).__foliaWallProbe;
            const startCam = probe.readCamera()!;
            const pointerId = 100 + idx;
            const startX = direction > 0 ? 340 : 1140;
            const startY = 460;
            const send = (type: string, x: number, y: number) => {
                field.dispatchEvent(new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId,
                    pointerType: isTouchMode ? 'touch' : 'mouse',
                    isPrimary: true,
                    button: 0,
                    buttons: type === 'pointerup' ? 0 : 1,
                    clientX: x,
                    clientY: y,
                }));
            };
            send('pointerdown', startX, startY);
            let firstMovedJumpPx: number | null = null;
            let curX = startX;
            let curY = startY;
            // 26 frames x 2 high-frequency sub-frame events = 52 moves (~120Hz touch input) covering ~900px
            const totalFrames = 26;
            const stepPerSub = (direction * 17.5);
            const yWave = idx % 3 === 0 ? 5.5 : -4.5;
            for (let f = 0; f < totalFrames; f++) {
                await new Promise<void>(r => requestAnimationFrame(() => r()));
                for (let sub = 0; sub < 2; sub++) {
                    curX += stepPerSub;
                    curY += yWave * (sub === 0 ? 0.5 : 0.5);
                    send('pointermove', curX, curY);
                    if (firstMovedJumpPx === null) {
                        const cam = probe.readCamera()!;
                        const moved = Math.hypot(cam.x - startCam.x, cam.y - startCam.y);
                        if (moved > 0.25) firstMovedJumpPx = Number(moved.toFixed(2));
                    }
                }
            }
            // Pause slightly before release so this scenario isolates pure drag without inertia coast
            probe.setPhase('drag-release');
            await new Promise<void>(r => setTimeout(r, 95));
            send('pointerup', curX, curY);
            await new Promise<void>(r => setTimeout(r, 80));
            const endCam = probe.readCamera()!;
            return {
                firstMovedJumpPx: firstMovedJumpPx ?? 0,
                totalTravelPx: Number(Math.hypot(endCam.x - startCam.x, endCam.y - startCam.y).toFixed(2)),
            };
        }, { isTouchMode: isTouch, direction: dir, idx: i });

        const raw = await stopWindow();
        const afterCdp = await readCdpMetrics(cdp);
        allSamples.drag_pan.push(buildSample('drag_pan', i + 1, isTouch ? 'touch-120hz' : 'mouse-120hz', raw, diffCdp(beforeCdp, afterCdp), dragInfo));
    }

    // -------------------------------------------------------------------------
    // 2. INERTIA FLING (12 samples: 6 clean flings + 6 jittery-lift flings)
    // -------------------------------------------------------------------------
    for (let i = 0; i < SAMPLES_PER_SCENARIO; i++) {
        const jitteryLift = i % 2 === 1;
        const dir = i % 4 < 2 ? 1 : -1;
        const beforeCdp = await readCdpMetrics(cdp);
        await startWindow('fling-drag');

        const flingInfo = await page.evaluate(async ({ jittery, direction, idx }) => {
            const field = document.querySelector<HTMLElement>('.lattice-field')!;
            const probe = (window as unknown as {
                __foliaWallProbe: {
                    readCamera(): { x: number; y: number; scale: number } | null;
                    setPhase(p: string): void;
                };
            }).__foliaWallProbe;
            const pointerId = 200 + idx;
            const startX = direction > 0 ? 320 : 1160;
            const startY = 460;
            const send = (type: string, x: number, y: number) => {
                field.dispatchEvent(new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId,
                    pointerType: 'touch',
                    isPrimary: true,
                    button: 0,
                    buttons: type === 'pointerup' ? 0 : 1,
                    clientX: x,
                    clientY: y,
                }));
            };
            send('pointerdown', startX, startY);
            const gestureStart = performance.now();
            let curX = startX;
            let curY = startY;
            const frameStepX = direction * 34; // ~2040 px/s @ 60Hz
            const frameStepY = (idx % 2 === 0 ? 1 : -1) * 6;
            for (let f = 0; f < 8; f++) {
                await new Promise<void>(r => requestAnimationFrame(() => r()));
                curX += frameStepX;
                curY += frameStepY;
                send('pointermove', curX, curY);
            }
            const gestureElapsedSec = Math.max(0.01, (performance.now() - gestureStart) / 1000);
            const expectedVx = (curX - startX) / gestureElapsedSec;
            const expectedVy = (curY - startY) / gestureElapsedSec;
            const expectedSpeed = Math.hypot(expectedVx, expectedVy);

            if (jittery) {
                // Realistic Android finger-lift micro-jitter: 2ms before lift, finger twitches 2px sideways/back
                await new Promise<void>(r => setTimeout(r, 2));
                curX -= direction * 1.5;
                curY += 4.5;
                send('pointermove', curX, curY);
            }
            const releaseCam = probe.readCamera()!;
            probe.setPhase('inertia-coast');
            send('pointerup', curX, curY);

            // Observe 780ms of inertia coasting frame-by-frame
            const coastPoints: Array<{ t: number; x: number; y: number }> = [{ t: performance.now(), x: releaseCam.x, y: releaseCam.y }];
            const coastStart = performance.now();
            while (performance.now() - coastStart < 780) {
                await new Promise<void>(r => requestAnimationFrame(() => r()));
                const c = probe.readCamera()!;
                coastPoints.push({ t: performance.now(), x: c.x, y: c.y });
            }
            const endCam = coastPoints[coastPoints.length - 1];
            const coastDx = endCam.x - releaseCam.x;
            const coastDy = endCam.y - releaseCam.y;
            const coastDistancePx = Math.hypot(coastDx, coastDy);

            // Direction angle error between intended swipe and actual coast trajectory
            let directionErrorDeg = 0;
            if (coastDistancePx > 5 && expectedSpeed > 10) {
                const dot = (coastDx * expectedVx + coastDy * expectedVy) / (coastDistancePx * expectedSpeed);
                directionErrorDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * (180 / Math.PI);
            } else if (expectedSpeed > 100) {
                // Fling died completely when it should have coasted
                directionErrorDeg = 180;
            }

            // Initial coast velocity (first ~32ms)
            let initialSpeedPxS = 0;
            for (let k = 1; k < coastPoints.length; k++) {
                const dtS = (coastPoints[k].t - coastPoints[0].t) / 1000;
                if (dtS >= 0.025) {
                    initialSpeedPxS = Math.hypot(coastPoints[k].x - coastPoints[0].x, coastPoints[k].y - coastPoints[0].y) / dtS;
                    break;
                }
            }
            const velocityRetentionRatio = expectedSpeed > 1 ? initialSpeedPxS / expectedSpeed : 0;

            // Monotonicity check along expected swipe direction
            let monotonicityViolations = 0;
            const ux = expectedVx / Math.max(1, expectedSpeed);
            const uy = expectedVy / Math.max(1, expectedSpeed);
            for (let k = 1; k < coastPoints.length; k++) {
                const proj = (coastPoints[k].x - coastPoints[k - 1].x) * ux + (coastPoints[k].y - coastPoints[k - 1].y) * uy;
                if (proj < -1.0) monotonicityViolations += 1;
            }

            return {
                expectedSpeedPxS: Number(expectedSpeed.toFixed(1)),
                initialCoastSpeedPxS: Number(initialSpeedPxS.toFixed(1)),
                velocityRetentionRatio: Number(velocityRetentionRatio.toFixed(3)),
                coastDistancePx: Number(coastDistancePx.toFixed(2)),
                directionErrorDeg: Number(directionErrorDeg.toFixed(2)),
                monotonicityViolations,
            };
        }, { jittery: jitteryLift, direction: dir, idx: i });

        const raw = await stopWindow();
        const afterCdp = await readCdpMetrics(cdp);
        allSamples.inertia_fling.push(buildSample('inertia_fling', i + 1, jitteryLift ? 'jittery-finger-lift' : 'clean-fling', raw, diffCdp(beforeCdp, afterCdp), flingInfo));
    }

    await locateToHome();

    // -------------------------------------------------------------------------
    // 3. PINCH ZOOM (12 samples: 6 pinch-out zoom-in + 6 pinch-in zoom-out + handoff)
    // -------------------------------------------------------------------------
    for (let i = 0; i < SAMPLES_PER_SCENARIO; i++) {
        const zoomIn = i % 2 === 0;
        const beforeCdp = await readCdpMetrics(cdp);
        await startWindow(zoomIn ? 'pinch-zoom-in' : 'pinch-zoom-out');

        const pinchInfo = await page.evaluate(async ({ isZoomIn, idx }) => {
            const field = document.querySelector<HTMLElement>('.lattice-field')!;
            const rect = field.getBoundingClientRect();
            const probe = (window as unknown as {
                __foliaWallProbe: {
                    readCamera(): { x: number; y: number; scale: number } | null;
                    setPhase(p: string): void;
                };
            }).__foliaWallProbe;
            const id1 = 300 + idx * 2;
            const id2 = 301 + idx * 2;
            const send = (type: string, pointerId: number, x: number, y: number, isPrimary: boolean) => {
                field.dispatchEvent(new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId,
                    pointerType: 'touch',
                    isPrimary,
                    button: 0,
                    buttons: type === 'pointerup' ? 0 : 1,
                    clientX: x,
                    clientY: y,
                }));
            };
            const centerX = 740 + (idx % 3 - 1) * 90;
            const centerY = 462 + ((idx % 2) * 2 - 1) * 50;
            const startHalf = isZoomIn ? 95 : 220;
            const endHalf = isZoomIn ? 210 : 90;
            const startCam = probe.readCamera()!;
            const startAnchor = { x: centerX - rect.left, y: centerY - rect.top };
            const worldPoint = {
                x: (startAnchor.x - startCam.x) / startCam.scale,
                y: (startAnchor.y - startCam.y) / startCam.scale,
            };

            send('pointerdown', id1, centerX - startHalf, centerY, true);
            send('pointerdown', id2, centerX + startHalf, centerY, false);

            const drifts: number[] = [];
            const steps = 20;
            let lastCx = centerX;
            let lastCy = centerY;
            let lastHalf = startHalf;
            for (let s = 1; s <= steps; s++) {
                await new Promise<void>(r => requestAnimationFrame(() => r()));
                const t = s / steps;
                lastHalf = startHalf + (endHalf - startHalf) * t;
                // Simultaneous slow midpoint pan during pinch
                lastCx = centerX + t * 55 * (isZoomIn ? 1 : -1);
                lastCy = centerY + t * 30 * (isZoomIn ? -1 : 1);
                send('pointermove', id1, lastCx - lastHalf, lastCy, true);
                send('pointermove', id2, lastCx + lastHalf, lastCy, false);
                const cam = probe.readCamera()!;
                const nextAnchorX = lastCx - rect.left;
                const nextAnchorY = lastCy - rect.top;
                const mappedX = cam.x + worldPoint.x * cam.scale;
                const mappedY = cam.y + worldPoint.y * cam.scale;
                drifts.push(Math.hypot(mappedX - nextAnchorX, mappedY - nextAnchorY));
            }

            // Lift finger 2, keep finger 1 moving briefly to check handoff stability
            probe.setPhase('pinch-handoff');
            const beforeLiftCam = probe.readCamera()!;
            send('pointerup', id2, lastCx + lastHalf, lastCy, false);
            await new Promise<void>(r => requestAnimationFrame(() => r()));
            const afterLiftCam = probe.readCamera()!;
            const handoffJumpPx = Math.hypot(afterLiftCam.x - beforeLiftCam.x, afterLiftCam.y - beforeLiftCam.y);

            let f1x = lastCx - lastHalf;
            const f1y = lastCy;
            for (let k = 1; k <= 3; k++) {
                await new Promise<void>(r => requestAnimationFrame(() => r()));
                f1x += 12;
                send('pointermove', id1, f1x, f1y, true);
            }
            send('pointerup', id1, f1x, f1y, true);
            await new Promise<void>(r => setTimeout(r, 80));
            const finalCam = probe.readCamera()!;
            const sortedDrifts = [...drifts].sort((a, b) => a - b);
            const p95Idx = Math.min(sortedDrifts.length - 1, Math.floor(sortedDrifts.length * 0.95));

            return {
                anchorDriftMaxPx: Number(Math.max(0, ...drifts).toFixed(3)),
                anchorDriftP95Px: Number((sortedDrifts[p95Idx] ?? 0).toFixed(3)),
                handoffJumpPx: Number(handoffJumpPx.toFixed(3)),
                scaleBefore: Number(startCam.scale.toFixed(3)),
                scaleAfter: Number(finalCam.scale.toFixed(3)),
            };
        }, { isZoomIn: zoomIn, idx: i });

        const raw = await stopWindow();
        const afterCdp = await readCdpMetrics(cdp);
        allSamples.pinch_zoom.push(buildSample('pinch_zoom', i + 1, zoomIn ? 'pinch-zoom-in' : 'pinch-zoom-out', raw, diffCdp(beforeCdp, afterCdp), pinchInfo));
    }

    await locateToHome();

    // -------------------------------------------------------------------------
    // 4. WHEEL PAN (12 samples: 6 notched mouse wheel + 6 continuous trackpad)
    // -------------------------------------------------------------------------
    for (let i = 0; i < SAMPLES_PER_SCENARIO; i++) {
        const isTrackpad = i % 2 === 1;
        const dir = i % 4 < 2 ? 1 : -1;
        const beforeCdp = await readCdpMetrics(cdp);
        await startWindow(isTrackpad ? 'trackpad-pan' : 'mouse-wheel-pan');

        const wheelPanInfo = await page.evaluate(async ({ trackpad, direction }) => {
            const field = document.querySelector<HTMLElement>('.lattice-field')!;
            const probe = (window as unknown as {
                __foliaWallProbe: {
                    readCamera(): { x: number; y: number; scale: number } | null;
                };
            }).__foliaWallProbe;
            const startCam = probe.readCamera()!;
            let expectedDx = 0;
            let expectedDy = 0;
            if (trackpad) {
                for (let s = 0; s < 24; s++) {
                    await new Promise<void>(r => requestAnimationFrame(() => r()));
                    const dx = direction * 22;
                    const dy = direction * 9;
                    expectedDx -= dx;
                    expectedDy -= dy;
                    field.dispatchEvent(new WheelEvent('wheel', {
                        deltaX: dx, deltaY: dy, deltaMode: 0, bubbles: true, cancelable: true, clientX: 740, clientY: 462,
                    }));
                }
                await new Promise<void>(r => setTimeout(r, 80));
            } else {
                for (let notch = 0; notch < 6; notch++) {
                    await new Promise<void>(r => setTimeout(r, 45));
                    const dy = direction * 120;
                    expectedDy -= dy;
                    field.dispatchEvent(new WheelEvent('wheel', {
                        deltaX: 0, deltaY: dy, deltaMode: 0, bubbles: true, cancelable: true, clientX: 740, clientY: 462,
                    }));
                }
                await new Promise<void>(r => setTimeout(r, 480));
            }
            const endCam = probe.readCamera()!;
            const landingErrorPx = Math.hypot((endCam.x - startCam.x) - expectedDx, (endCam.y - startCam.y) - expectedDy);
            return {
                landingErrorPx: Number(landingErrorPx.toFixed(2)),
                travelPx: Number(Math.hypot(endCam.x - startCam.x, endCam.y - startCam.y).toFixed(2)),
            };
        }, { trackpad: isTrackpad, direction: dir });

        const raw = await stopWindow();
        const afterCdp = await readCdpMetrics(cdp);
        allSamples.wheel_pan.push(buildSample('wheel_pan', i + 1, isTrackpad ? 'trackpad-direct' : 'mouse-wheel-smooth', raw, diffCdp(beforeCdp, afterCdp), wheelPanInfo));
    }

    await locateToHome();

    // -------------------------------------------------------------------------
    // 5. CTRL+WHEEL ZOOM (12 samples: 6 zoom-in bursts + 6 zoom-out bursts)
    // -------------------------------------------------------------------------
    for (let i = 0; i < SAMPLES_PER_SCENARIO; i++) {
        const zoomIn = i % 2 === 0;
        const beforeCdp = await readCdpMetrics(cdp);
        await startWindow(zoomIn ? 'wheel-zoom-in' : 'wheel-zoom-out');

        const wheelZoomInfo = await page.evaluate(async ({ isZoomIn, idx }) => {
            const field = document.querySelector<HTMLElement>('.lattice-field')!;
            const rect = field.getBoundingClientRect();
            const probe = (window as unknown as {
                __foliaWallProbe: {
                    readCamera(): { x: number; y: number; scale: number } | null;
                };
            }).__foliaWallProbe;
            const clientX = 560 + (idx % 3) * 180;
            const clientY = 340 + (idx % 2) * 220;
            const anchor = { x: clientX - rect.left, y: clientY - rect.top };
            const startCam = probe.readCamera()!;
            const worldPoint = {
                x: (anchor.x - startCam.x) / startCam.scale,
                y: (anchor.y - startCam.y) / startCam.scale,
            };
            const drifts: number[] = [];
            const distinctScales = new Set<number>();

            for (let tick = 0; tick < 6; tick++) {
                field.dispatchEvent(new WheelEvent('wheel', {
                    deltaY: isZoomIn ? -100 : 100,
                    deltaMode: 0,
                    ctrlKey: true,
                    bubbles: true,
                    cancelable: true,
                    clientX,
                    clientY,
                }));
                for (let f = 0; f < 3; f++) {
                    await new Promise<void>(r => requestAnimationFrame(() => r()));
                    const c = probe.readCamera()!;
                    distinctScales.add(Number(c.scale.toFixed(4)));
                    drifts.push(Math.hypot((c.x + worldPoint.x * c.scale) - anchor.x, (c.y + worldPoint.y * c.scale) - anchor.y));
                }
            }
            // Wait for any smooth zoom tail to settle
            const tailStart = performance.now();
            while (performance.now() - tailStart < 360) {
                await new Promise<void>(r => requestAnimationFrame(() => r()));
                const c = probe.readCamera()!;
                distinctScales.add(Number(c.scale.toFixed(4)));
                drifts.push(Math.hypot((c.x + worldPoint.x * c.scale) - anchor.x, (c.y + worldPoint.y * c.scale) - anchor.y));
            }
            const endCam = probe.readCamera()!;
            const sortedDrifts = [...drifts].sort((a, b) => a - b);
            const p95Idx = Math.min(sortedDrifts.length - 1, Math.floor(sortedDrifts.length * 0.95));
            return {
                anchorDriftMaxPx: Number(Math.max(0, ...drifts).toFixed(3)),
                anchorDriftP95Px: Number((sortedDrifts[p95Idx] ?? 0).toFixed(3)),
                distinctScaleFrames: distinctScales.size,
                scaleDelta: Number(Math.abs(endCam.scale - startCam.scale).toFixed(3)),
            };
        }, { isZoomIn: zoomIn, idx: i });

        const raw = await stopWindow();
        const afterCdp = await readCdpMetrics(cdp);
        allSamples.wheel_zoom.push(buildSample('wheel_zoom', i + 1, zoomIn ? 'wheel-zoom-in' : 'wheel-zoom-out', raw, diffCdp(beforeCdp, afterCdp), wheelZoomInfo));
    }

    await locateToHome();

    // -------------------------------------------------------------------------
    // 6. LOCATE / RECENTER & INTERRUPTED PAN (12 samples: 6 full locate + 6 mid-flight interrupted)
    // -------------------------------------------------------------------------
    for (let i = 0; i < SAMPLES_PER_SCENARIO; i++) {
        const interrupted = i % 2 === 1;

        // First pan away + zoom off default scale so locate has real travel + scale reset to perform
        await page.evaluate(async (idx) => {
            const field = document.querySelector<HTMLElement>('.lattice-field')!;
            const dirX = idx % 4 < 2 ? 1 : -1;
            const dirY = idx % 2 === 0 ? 1 : -1;
            field.dispatchEvent(new WheelEvent('wheel', {
                deltaY: idx % 2 === 0 ? -240 : 220, deltaMode: 0, ctrlKey: true, bubbles: true, cancelable: true, clientX: 740, clientY: 462,
            }));
            for (let s = 0; s < 5; s++) {
                field.dispatchEvent(new WheelEvent('wheel', {
                    deltaX: dirX * 42, deltaY: dirY * 28, deltaMode: 0, bubbles: true, cancelable: true, clientX: 740, clientY: 462,
                }));
            }
            // Extra long jump so locate truly traverses >1 viewport and triggers reserveBounds
            field.dispatchEvent(new WheelEvent('wheel', {
                deltaX: dirX * 1450, deltaY: dirY * 820, deltaMode: 0, bubbles: true, cancelable: true, clientX: 740, clientY: 462,
            }));
            await new Promise<void>(r => setTimeout(r, 120));
        }, i);

        const beforeCdp = await readCdpMetrics(cdp);
        await startWindow(interrupted ? 'locate-interrupted' : 'locate-recenter');

        const locateInfo = await page.evaluate(async ({ doInterrupt }) => {
            const field = document.querySelector<HTMLElement>('.lattice-field')!;
            const locateBtn = document.querySelector<HTMLButtonElement>('[data-grid-locate]')!;
            const probe = (window as unknown as {
                __foliaWallProbe: {
                    readCamera(): { x: number; y: number; scale: number } | null;
                    setPhase(p: string): void;
                };
            }).__foliaWallProbe;

            const samples: Array<{ t: number; x: number; y: number; scale: number }> = [];
            const record = () => {
                const c = probe.readCamera();
                if (c) samples.push({ t: performance.now(), ...c });
            };
            record();
            locateBtn.click();

            let interruptedAtIdx = -1;
            const startMs = performance.now();
            const totalMs = doInterrupt ? 780 : 620;
            let didInterrupt = false;
            while (performance.now() - startMs < totalMs) {
                await new Promise<void>(r => requestAnimationFrame(() => r()));
                record();
                if (doInterrupt && !didInterrupt && performance.now() - startMs >= 135) {
                    didInterrupt = true;
                    interruptedAtIdx = samples.length - 1;
                    probe.setPhase('re-locate-interrupt');
                    // Click another visible non-current poster OR re-trigger locate mid-flight!
                    const otherPoster = Array.from(document.querySelectorAll<HTMLElement>('.lattice-poster:not(.is-current)'))
                        .find(card => {
                            const r = card.getBoundingClientRect();
                            return r.width > 50 && r.left > 80 && r.right < window.innerWidth - 80 && r.top > 80 && r.bottom < window.innerHeight - 80;
                        });
                    if (otherPoster) {
                        otherPoster.click();
                        // Immediately press locate again 90ms later so two panTo calls interrupt each other mid-flight!
                        setTimeout(() => locateBtn.click(), 90);
                    } else {
                        // Fallback: small trackpad nudge + immediate re-locate
                        field.dispatchEvent(new WheelEvent('wheel', { deltaX: 25, deltaY: 15, deltaMode: 0, bubbles: true, cancelable: true }));
                        locateBtn.click();
                    }
                }
            }

            // Compute max frame-to-frame velocity jump (jerk) around interruption or overall
            let maxFrameJerkPx = 0;
            for (let k = 2; k < samples.length; k++) {
                const dx1 = samples[k - 1].x - samples[k - 2].x;
                const dy1 = samples[k - 1].y - samples[k - 2].y;
                const dx2 = samples[k].x - samples[k - 1].x;
                const dy2 = samples[k].y - samples[k - 1].y;
                const jerk = Math.hypot(dx2 - dx1, dy2 - dy1);
                if (jerk > maxFrameJerkPx) maxFrameJerkPx = jerk;
            }

            // Check final centering and scale accuracy on the expanded current poster
            const fieldRect = field.getBoundingClientRect();
            const expanded = document.querySelector<HTMLElement>('.lattice-poster.is-expanded.is-current');
            let finalCenterErrorPx = 0;
            if (expanded) {
                const er = expanded.getBoundingClientRect();
                finalCenterErrorPx = Math.hypot(
                    (er.left + er.width / 2) - (fieldRect.left + fieldRect.width / 2),
                    (er.top + er.height / 2) - (fieldRect.top + fieldRect.height / 2),
                );
            }
            const endCam = probe.readCamera()!;
            const finalScaleError = Math.abs(endCam.scale - 0.76);
            const firstTwoIntervalsMaxMs = samples.length >= 3
                ? Math.max(samples[1].t - samples[0].t, samples[2].t - samples[1].t)
                : 0;

            return {
                firstTwoFramesMaxMs: Number(firstTwoIntervalsMaxMs.toFixed(2)),
                maxFrameJerkPx: Number(maxFrameJerkPx.toFixed(2)),
                finalCenterErrorPx: Number(finalCenterErrorPx.toFixed(2)),
                finalScaleError: Number(finalScaleError.toFixed(4)),
                interruptedAtFrame: interruptedAtIdx,
            };
        }, { doInterrupt: interrupted });

        const raw = await stopWindow();
        const afterCdp = await readCdpMetrics(cdp);
        allSamples.locate_recenter.push(buildSample('locate_recenter', i + 1, interrupted ? 'interrupted-pan' : 'full-locate-reset', raw, diffCdp(beforeCdp, afterCdp), locateInfo));
    }

    const summaryByScenario: Record<string, ReturnType<typeof aggregateScenario>> = {};
    for (const [name, list] of Object.entries(allSamples)) {
        summaryByScenario[name] = aggregateScenario(list);
    }

    const allFlat = Object.values(allSamples).flat();
    const report = {
        label: process.env.FOLIA_PROBE_LABEL || 'unspecified',
        capturedAt: new Date().toISOString(),
        viewport: { width: 1480, height: 924, deviceScaleFactor: 2 },
        samplesPerScenario: SAMPLES_PER_SCENARIO,
        trackCount: TRACK_COUNT,
        summaryAll: aggregateScenario(allFlat),
        summaryByScenario,
        scenarios: allSamples,
    };

    const outPath = process.env.FOLIA_PROBE_OUT;
    if (outPath) {
        const resolved = path.resolve(outPath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, JSON.stringify(report, null, 2) + '\n', 'utf8');
        console.log(`[LatticeWallMotionProbe] Wrote raw report to ${resolved}`);
    }

    console.log('[LatticeWallMotionProbe] Summary All:', JSON.stringify(report.summaryAll, null, 2));
    for (const [name, summary] of Object.entries(summaryByScenario)) {
        console.log(`[LatticeWallMotionProbe] Summary [${name}]:`, JSON.stringify({
            samples: summary.samples,
            longTasks: `${summary.longTaskCount} (${summary.longTaskTotalMs}ms, max ${summary.longTaskMaxMs}ms)`,
            frames: summary.frameStats,
            pointerToFrameMs: summary.pointerToFrameLatencyMs,
            cameraToFrameMs: summary.cameraUpdateToFrameLatencyMs,
            writesPerFrame: `${summary.cameraWritesPerActiveFrameMean} mean / ${summary.cameraWritesPerActiveFrameMax} max`,
            recullFrames: summary.recullFramesTotal,
            timerCalls: summary.timerCallsTotal,
            cdp: summary.cdp,
            extraMetrics: summary.extraMetrics,
        }, null, 2));
    }

    for (const [name, list] of Object.entries(allSamples)) {
        expect(list.length, `scenario ${name} sample count`).toBeGreaterThanOrEqual(10);
    }
});
