import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type CDPSession, type Page, type Route } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';
import { waitBrowserSampleWindow, waitForLatticeCameraSettled } from './helpers/probeWait';

// test/ui/latticeSwitch.probe.ts
// Measures Lattice song-switch performance at Tab S8 Ultra landscape (1480x924 @ DSF 2)
// under real animated word-by-word WebGL lyrics, bilingual translation, dynamic palette colors,
// and continuous audio playback. Outputs full raw JSON for before/after comparison.

const SWITCH_CONTINUOUS_COUNT = 10;
const SWITCH_DELAYED_COUNT = 2;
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
}

interface SwitchSample {
    index: number;
    mode: 'continuous' | 'delayed-after-pause';
    fromSongId: string;
    toSongId: string;
    lyricReadyLatencyMs: number | null;
    longTaskCount: number;
    longTaskTotalMs: number;
    longTaskMaxMs: number;
    longTasks: LongTaskEntry[];
    frameIntervalsMs: number[];
    frameStats: FrameStatsSummary;
    cdp: CdpDelta;
    webglCreationsDelta: number;
    lyricRuntimeCreationsDelta: number;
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
    const words = ['星光', '落入', '深海', '漂流', '此刻', '微风', '轻声', '回响', '夜色', '温柔'];
    for (let i = 0; i < 14; i++) {
        const startMs = i * 2000;
        const durationMs = 1900;
        const segs: string[] = [];
        for (let w = 0; w < 6; w++) {
            const word = words[(songIdx + i + w) % words.length];
            segs.push(`(${startMs + w * 300},280,0)${word}`);
        }
        lines.push(`[${startMs},${durationMs}]${segs.join('')}`);
        const sec = String(Math.floor(startMs / 1000)).padStart(2, '0');
        trans.push(`[00:${sec}.00]Track ${songIdx + 1} line ${i + 1} shimmering across the twilight ocean`);
    }
    const lrcLines = lines.map((_, i) => {
        const sec = String(i * 2).padStart(2, '0');
        return `[00:${sec}.00]第${songIdx + 1}首歌 第${i + 1}句 逐字歌词流动测试`;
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
});

async function setupMockEnvironment(page: Page) {
    const wavBuffer = createSilentWavBuffer(30);
    const tracks = Array.from({ length: 24 }, (_, idx) => ({
        id: 1001 + idx,
        name: `Probe Song ${String(idx + 1).padStart(2, '0')}`,
        ar: [{ id: 500 + idx, name: `Probe Artist ${idx + 1}` }],
        al: {
            id: 2000 + idx,
            name: `Probe Album ${idx + 1}`,
            picUrl: `http://127.0.0.1:${process.env.FOLIA_PROBE_PORT || 4190}/__probe_cover__/${idx}.svg`,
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

        // Instrument WebGL context creations & long tasks without modifying app code.
        const probe = {
            webglCreations: 0,
            lyricRuntimeCreations: 0,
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
            if (ctx && (contextId === 'webgl' || contextId === 'webgl2' || contextId === 'experimental-webgl')) {
                probe.webglCreations += 1;
            }
            return ctx;
        } as typeof HTMLCanvasElement.prototype.getContext;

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

        if (endpoint === '/login/status') {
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
                }),
            });
            return;
        }
        if (endpoint === '/user/account') {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    code: 200,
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
                        url: `http://127.0.0.1:${process.env.FOLIA_PROBE_PORT || 4190}/__probe_audio__/${id}.wav`,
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
                body: JSON.stringify({ code: 200, chorus: [{ startTime: 4000, endTime: 12000 }] }),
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

test('Lattice song-switch performance probe (1480x924 @ DSF 2, >=10 switches)', async ({ page }) => {
    await page.setViewportSize({ width: 1480, height: 924 });
    await setupMockEnvironment(page);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');

    await page.goto('/');

    // Wait for Android home playlist card, open it, play all, then open Lattice.
    const playlistCard = page.getByTestId('android-collection-card').first();
    await expect(playlistCard).toBeVisible({ timeout: 25_000 });
    await playlistCard.click();

    const playAllBtn = page.getByTestId('android-collection-play-all');
    await expect(playAllBtn).toBeEnabled({ timeout: 15_000 });
    await playAllBtn.click();

    // Open Lattice from Player overlay (or Home header if still on home)
    const playerLatticeBtn = page.getByTestId('android-player-lattice-btn');
    const homeLatticeBtn = page.getByTestId('android-open-lattice-btn');
    await Promise.race([
        playerLatticeBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => playerLatticeBtn.click()),
        homeLatticeBtn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => homeLatticeBtn.click()),
    ]).catch(async () => {
        if (await playerLatticeBtn.isVisible()) await playerLatticeBtn.click();
        else await homeLatticeBtn.click();
    });

    // Wait for Lattice wall + first track's expanded poster + live WebGL lyric canvas.
    await expect(page.locator('.lattice-poster.is-expanded.is-current')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.lattice-poster.is-expanded.is-current .lattice-lyrics.is-ready canvas')).toBeVisible({ timeout: 20_000 });
    await waitForLatticeCameraSettled(page, { targetScale: 0.76 });

    const readCounters = () => page.evaluate(() => {
        const probe = (window as unknown as {
            __foliaPerfProbe: { webglCreations: number; lyricRuntimeCreations: number };
            __foliaLyricRuntimeCreatedCount?: number;
        });
        return {
            webglCreations: probe.__foliaPerfProbe.webglCreations,
            lyricRuntimeCreations: probe.__foliaLyricRuntimeCreatedCount ?? probe.__foliaPerfProbe.webglCreations,
        };
    });

    const initialCounters = await readCounters();
    const initialCdp = await readCdpMetrics(cdp);
    const samples: SwitchSample[] = [];

    const readCurrentPosterTitle = () => page.evaluate(() => (
        document.querySelector('.lattice-poster.is-current')?.getAttribute('aria-label') ?? ''
    ));

    const totalSwitches = SWITCH_CONTINUOUS_COUNT + SWITCH_DELAYED_COUNT;
    for (let i = 0; i < totalSwitches; i++) {
        const mode: 'continuous' | 'delayed-after-pause' = i < SWITCH_CONTINUOUS_COUNT ? 'continuous' : 'delayed-after-pause';

        if (mode === 'delayed-after-pause') {
            // Collapse current poster by clicking an in-viewport non-current poster, pause >2s so short reuse timers expire.
            const targetPoint = await page.evaluate(() => {
                const cards = Array.from(document.querySelectorAll<HTMLElement>('.lattice-poster:not(.is-current)'));
                for (const card of cards) {
                    const rect = card.getBoundingClientRect();
                    if (
                        rect.width >= 60 && rect.height >= 60
                        && rect.left >= 80 && rect.right <= window.innerWidth - 80
                        && rect.top >= 80 && rect.bottom <= window.innerHeight - 80
                    ) {
                        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                    }
                }
                return null;
            });
            if (targetPoint) {
                await page.mouse.click(targetPoint.x, targetPoint.y);
            }
            await waitBrowserSampleWindow(page, DELAYED_PAUSE_MS);
        }

        const fromTitle = await readCurrentPosterTitle();
        const beforeCounters = await readCounters();
        const beforeCdp = await readCdpMetrics(cdp);

        // Reveal next button on current poster (or locate/hover) and start rAF + longtask capture.
        if (mode === 'delayed-after-pause') {
            // Play the currently expanded non-current poster via its play button to switch tracks.
            await page.evaluate(() => {
                const probe = (window as unknown as { __foliaPerfProbe: { resetWindow(): void; startRaf(): void } }).__foliaPerfProbe;
                probe.resetWindow();
                probe.startRaf();
            });
            const startMs = Date.now();
            const playBtn = page.locator('.lattice-poster.is-expanded .lattice-transport-button').first();
            await playBtn.click({ force: true });

            // Wait for new song's lyric canvas ready (within window)
            let lyricReadyLatencyMs: number | null;
            try {
                await page.waitForFunction((prev) => {
                    const current = document.querySelector('.lattice-poster.is-expanded.is-current');
                    if (!current || current.getAttribute('aria-label') === prev) return false;
                    return Boolean(current.querySelector('.lattice-lyrics.is-ready canvas'));
                }, fromTitle, { timeout: SWITCH_WINDOW_MS });
                lyricReadyLatencyMs = Date.now() - startMs;
            } catch {
                lyricReadyLatencyMs = null;
            }
            const remaining = Math.max(0, SWITCH_WINDOW_MS - (Date.now() - startMs));
            if (remaining > 0) await waitBrowserSampleWindow(page, remaining);
            const afterCdp = await readCdpMetrics(cdp);
            const afterCounters = await readCounters();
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
            samples.push({
                index: i + 1,
                mode,
                fromSongId: fromTitle,
                toSongId: toTitle,
                lyricReadyLatencyMs,
                longTaskCount: windowData.longTasks.length,
                longTaskTotalMs,
                longTaskMaxMs,
                longTasks: windowData.longTasks,
                frameIntervalsMs: windowData.rafIntervals,
                frameStats: summarizeFrames(windowData.rafIntervals),
                cdp: diffCdp(beforeCdp, afterCdp),
                webglCreationsDelta: afterCounters.webglCreations - beforeCounters.webglCreations,
                lyricRuntimeCreationsDelta: afterCounters.lyricRuntimeCreations - beforeCounters.lyricRuntimeCreations,
            });
            continue;
        }

        // Hover expanded current poster to reveal controls, then click Next Track.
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

        let lyricReadyLatencyMs: number | null;
        try {
            await page.waitForFunction((prev) => {
                const current = document.querySelector('.lattice-poster.is-expanded.is-current');
                if (!current || current.getAttribute('aria-label') === prev) return false;
                return Boolean(current.querySelector('.lattice-lyrics.is-ready canvas'));
            }, fromTitle, { timeout: SWITCH_WINDOW_MS });
            lyricReadyLatencyMs = Date.now() - startMs;
        } catch {
            lyricReadyLatencyMs = null;
        }

        const remaining = Math.max(0, SWITCH_WINDOW_MS - (Date.now() - startMs));
        if (remaining > 0) await waitBrowserSampleWindow(page, remaining);

        const afterCdp = await readCdpMetrics(cdp);
        const afterCounters = await readCounters();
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

        samples.push({
            index: i + 1,
            mode,
            fromSongId: fromTitle,
            toSongId: toTitle,
            lyricReadyLatencyMs,
            longTaskCount: windowData.longTasks.length,
            longTaskTotalMs,
            longTaskMaxMs,
            longTasks: windowData.longTasks,
            frameIntervalsMs: windowData.rafIntervals,
            frameStats: summarizeFrames(windowData.rafIntervals),
            cdp: diffCdp(beforeCdp, afterCdp),
            webglCreationsDelta: afterCounters.webglCreations - beforeCounters.webglCreations,
            lyricRuntimeCreationsDelta: afterCounters.lyricRuntimeCreations - beforeCounters.lyricRuntimeCreations,
        });
    }

    const finalCounters = await readCounters();
    const finalCdp = await readCdpMetrics(cdp);

    const aggregateSamples = (subset: SwitchSample[]) => {
        const allIntervals = subset.flatMap(s => s.frameIntervalsMs);
        const allLongTasks = subset.flatMap(s => s.longTasks);
        const latencies = subset.map(s => s.lyricReadyLatencyMs).filter((v): v is number => v !== null).sort((a, b) => a - b);
        return {
            switches: subset.length,
            longTaskCount: allLongTasks.length,
            longTaskTotalMs: Number(allLongTasks.reduce((sum, t) => sum + t.duration, 0).toFixed(2)),
            longTaskMaxMs: allLongTasks.length > 0 ? Number(Math.max(...allLongTasks.map(t => t.duration)).toFixed(2)) : 0,
            scriptDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.scriptDurationMs, 0).toFixed(2)),
            scriptDurationPerSwitchMs: Number((subset.reduce((sum, s) => sum + s.cdp.scriptDurationMs, 0) / Math.max(1, subset.length)).toFixed(2)),
            taskDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.taskDurationMs, 0).toFixed(2)),
            layoutDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.layoutDurationMs, 0).toFixed(2)),
            recalcStyleDurationTotalMs: Number(subset.reduce((sum, s) => sum + s.cdp.recalcStyleDurationMs, 0).toFixed(2)),
            layoutCountTotal: subset.reduce((sum, s) => sum + s.cdp.layoutCount, 0),
            recalcStyleCountTotal: subset.reduce((sum, s) => sum + s.cdp.recalcStyleCount, 0),
            frameStats: summarizeFrames(allIntervals),
            lyricReadyLatencyMs: {
                resolvedCount: latencies.length,
                p50: percentile(latencies, 50),
                p95: percentile(latencies, 95),
                max: latencies.length > 0 ? latencies[latencies.length - 1] : null,
            },
            webglCreationsDuringSwitches: subset.reduce((sum, s) => sum + s.webglCreationsDelta, 0),
            lyricRuntimeCreationsDuringSwitches: subset.reduce((sum, s) => sum + s.lyricRuntimeCreationsDelta, 0),
        };
    };

    const report = {
        label: process.env.FOLIA_PROBE_LABEL || 'unspecified',
        capturedAt: new Date().toISOString(),
        viewport: { width: 1480, height: 924, deviceScaleFactor: 2 },
        switchWindowMs: SWITCH_WINDOW_MS,
        delayedPauseMs: DELAYED_PAUSE_MS,
        initialCounters,
        finalCounters,
        totalSessionWebglCreations: finalCounters.webglCreations,
        totalSessionLyricRuntimeCreations: finalCounters.lyricRuntimeCreations,
        totalWindowCdp: diffCdp(initialCdp, finalCdp),
        summaryAll: aggregateSamples(samples),
        summaryContinuous10: aggregateSamples(samples.filter(s => s.mode === 'continuous')),
        summaryDelayed2: aggregateSamples(samples.filter(s => s.mode === 'delayed-after-pause')),
        switches: samples.map(({ frameIntervalsMs: _omitRawFrames, ...rest }) => rest),
    };

    const outPath = process.env.FOLIA_PROBE_OUT;
    if (outPath) {
        const resolved = path.resolve(outPath);
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        fs.writeFileSync(resolved, JSON.stringify(report, null, 2) + '\n', 'utf8');
        console.log(`[LatticeSwitchProbe] Wrote raw report to ${resolved}`);
    }

    console.log('[LatticeSwitchProbe] Summary (All 12 switches):', JSON.stringify(report.summaryAll, null, 2));
    console.log('[LatticeSwitchProbe] Summary (Continuous 10 switches):', JSON.stringify(report.summaryContinuous10, null, 2));
    console.log('[LatticeSwitchProbe] Summary (Delayed 2 switches):', JSON.stringify(report.summaryDelayed2, null, 2));

    expect(samples.length).toBeGreaterThanOrEqual(10);
    expect(report.summaryAll.frameStats.sampleCount).toBeGreaterThan(100);
});
