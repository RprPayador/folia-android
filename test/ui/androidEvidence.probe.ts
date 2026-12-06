import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';

// test/ui/androidEvidence.probe.ts
// Android 前端返工的证据截图脚本：按场景把书库 / 播放器（分屏、全屏歌词）/ Lattice 墙 / 设置等界面截一遍，
// 存到 android-artifacts/evidence-v2/<FOLIA_EVIDENCE_PHASE>/（phase 缺省 before）。前后两轮各跑一次，
// 得到同视口同场景的「改前 / 改后」对照。
// 跑法（预览服务已在 4180 上）：
//   FOLIA_EVIDENCE_PHASE=after FOLIA_PROBE_EXTERNAL_SERVER=true FOLIA_PROBE_BASE_URL=http://127.0.0.1:4180 \
//     npx playwright test -c test/ui/playwright.android-probe.config.ts androidEvidence.probe.ts
// 只跑其中一段：FOLIA_EVIDENCE_ONLY=tablet|phone|immersive|bravais|walkthrough。
// 注意：这个 config 的 testMatch 是 **/*.probe.ts，不指定文件会把 test/ui 下四个探针全跑一遍。

const PHASE = process.env.FOLIA_EVIDENCE_PHASE || 'before';
const ONLY = process.env.FOLIA_EVIDENCE_ONLY || '';
const OUT = path.resolve(process.cwd(), 'android-artifacts/evidence-v2', PHASE);
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.FOLIA_PROBE_PORT || 4190);
const BASE = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${PORT}`;

const TRACKS = Array.from({ length: 14 }, (_, idx) => ({
    id: 2001 + idx,
    name: ['月光奏鸣曲 第三乐章', 'Nocturne No. 9', '晚风', 'Clair de Lune', '海潮', 'Gymnopédie No.1', '雨后街角', 'River Flows in You', '夜航', 'Comptine', '雾中列车', 'Arabesque No.1', '星屑', 'Pavane'][idx],
    ar: [{ id: 700 + idx, name: ['林深见鹿', 'Clara Vance', '鲸鱼马戏团', 'Erik Satie', '落日飞车', 'Yiruma', '万能青年旅店', 'Ólafur Arnalds', '陈粒', 'Yann Tiersen', '房东的猫', 'Debussy', 'Sakamoto', 'Fauré'][idx] }],
    al: { id: 3000 + idx, name: `专辑 ${idx + 1}`, picUrl: `${BASE}/__evidence_cover__/${idx}.svg` },
    dt: 215_000 + idx * 7_000,
    fee: 0,
    privilege: { id: 2001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
}));

const PLAYLISTS = [
    { id: 88001, name: '深夜书房 · 纯音乐', coverImgUrl: `${BASE}/__evidence_cover__/0.svg`, trackCount: 42, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '一个人的夜晚' },
    { id: 88002, name: '通勤路上的华语独立', coverImgUrl: `${BASE}/__evidence_cover__/1.svg`, trackCount: 128, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '地铁上听' },
    { id: 88003, name: 'Lo-fi 雨天', coverImgUrl: `${BASE}/__evidence_cover__/2.svg`, trackCount: 66, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88004, name: '2026 年度听歌报告', coverImgUrl: `${BASE}/__evidence_cover__/3.svg`, trackCount: 30, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88005, name: '古典钢琴小品', coverImgUrl: `${BASE}/__evidence_cover__/4.svg`, trackCount: 54, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88006, name: '周末早晨的爵士', coverImgUrl: `${BASE}/__evidence_cover__/5.svg`, trackCount: 21, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88007, name: '电影原声', coverImgUrl: `${BASE}/__evidence_cover__/6.svg`, trackCount: 87, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88008, name: '写代码时听的电子', coverImgUrl: `${BASE}/__evidence_cover__/7.svg`, trackCount: 73, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
];
const ALBUMS = PLAYLISTS.slice(0, 6).map((item, idx) => ({
    id: 77000 + idx,
    name: ['月光 · 钢琴独奏集', '城市夜行', '雨季来信', '北纬三十度', '时间的褶皱', '白日梦飞行'][idx],
    picUrl: item.coverImgUrl,
    size: 12,
    artists: [{ id: 500 + idx, name: ['林深见鹿', '鲸鱼马戏团', '落日飞车', '万能青年旅店', '陈粒', '房东的猫'][idx] }],
}));
const RECOMMENDED = PLAYLISTS.slice(2, 7).map((item, idx) => ({
    id: 99000 + idx,
    name: ['每日推荐', '根据你常听 · 钢琴', '深夜歌单', '华语独立新歌', '相似歌曲推荐'][idx],
    picUrl: item.coverImgUrl,
    playCount: 120000 + idx,
    trackCount: 30,
    creator: { userId: 99001, nickname: 'Folia 用户' },
}));

const log = (message: string) => console.log(`[evidence:${PHASE}] ${message}`);

async function setup(page: Page, options: { native?: boolean } = {}) {
    await page.addInitScript(([version, guideKey, native]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('lattice_auto_focus_on_song_change', 'true');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);
        if (native) {
            const calls: Array<{ method: string; args: unknown }> = [];
            const record = (method: string) => (...args: unknown[]) => {
                calls.push({ method, args });
                if (method === 'getSafeAreaInsets') return Promise.resolve({ top: 0, right: 0, bottom: 0, left: 0 });
                if (method === 'getImmersiveMode') return Promise.resolve({ immersive: false, statusBarVisible: true, navigationBarVisible: true });
                if (method === 'setImmersiveMode') {
                    const enabled = Boolean((args[0] as { enabled?: boolean } | undefined)?.enabled);
                    document.documentElement.setAttribute('data-android-immersive', enabled ? 'true' : 'false');
                    window.dispatchEvent(new CustomEvent('folia-android-insets-changed', {
                        detail: { top: 0, right: 0, bottom: 0, left: 0, immersive: enabled, statusBarVisible: !enabled, navigationBarVisible: !enabled },
                    }));
                    return Promise.resolve({ top: 0, right: 0, bottom: 0, left: 0, immersive: enabled, statusBarVisible: !enabled, navigationBarVisible: !enabled });
                }
                return Promise.resolve();
            };
            const plugin: Record<string, unknown> = {};
            for (const method of ['updateMediaState', 'clearMediaState', 'moveTaskToBack', 'getSafeAreaInsets', 'setKeepScreenOn', 'setSystemBarAppearance', 'setImmersiveMode', 'getImmersiveMode']) {
                plugin[method] = record(method);
            }
            plugin.addListener = (eventName: string, listener: (event: unknown) => void) => {
                (window as unknown as { __foliaListeners?: Record<string, unknown> }).__foliaListeners = {
                    ...((window as unknown as { __foliaListeners?: Record<string, unknown> }).__foliaListeners ?? {}),
                    [eventName]: listener,
                };
                return Promise.resolve({ remove: () => Promise.resolve() });
            };
            (window as unknown as { __foliaNativeCalls?: unknown }).__foliaNativeCalls = calls;
            (window as unknown as { Capacitor?: unknown }).Capacitor = {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: { FoliaAndroid: plugin },
            };
        }
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, Boolean(options.native)] as const);

    await page.route('**/__evidence_cover__/**', route => {
        const idx = Number(route.request().url().split('/').pop()?.replace('.svg', '') || '0');
        const hue = (idx * 47 + 200) % 360;
        const label = String.fromCharCode(65 + (idx % 26));
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 62% 58%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 58% 22%)"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><circle cx="300" cy="300" r="150" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="10"/><text x="300" y="340" font-size="180" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.9)" text-anchor="middle">${label}</text></svg>`,
        });
    });
    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (ep === '/login/status') {
            return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 用户', avatarUrl: `${BASE}/__evidence_cover__/9.svg` } } });
        }
        // 上游 /user/account 的 account 与 profile 在顶层（音源按顶层读），与 /login/status 的 data.profile 不同。
        if (ep === '/user/account') {
            return json({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 用户', avatarUrl: `${BASE}/__evidence_cover__/9.svg` } });
        }
        if (ep === '/user/playlist') {
            return json({ code: 200, more: false, playlist: PLAYLISTS });
        }
        if (ep === '/playlist/track/all') {
            return json({ code: 200, songs: TRACKS, privileges: TRACKS.map(track => track.privilege) });
        }
        if (ep === '/playlist/detail') {
            const id = Number(url.searchParams.get('id') || '88001');
            const playlist = PLAYLISTS.find(item => item.id === id) ?? PLAYLISTS[0];
            return json({ code: 200, playlist: { ...playlist, tracks: TRACKS } });
        }
        if (ep === '/album/sublist') {
            return json({ code: 200, data: ALBUMS, count: ALBUMS.length });
        }
        if (ep === '/album') {
            const id = Number(url.searchParams.get('id') || '77000');
            const album = ALBUMS.find(item => item.id === id) ?? ALBUMS[0];
            return json({ code: 200, album: { ...album, description: '一张安静的专辑。', publishTime: 1700000000000 }, songs: TRACKS, privileges: TRACKS.map(track => track.privilege) });
        }
        if (ep === '/recommend/resource') {
            return json({ code: 200, recommend: RECOMMENDED });
        }
        if (ep === '/recommend/songs') {
            return json({ code: 200, data: { dailySongs: TRACKS, recommendReasons: [] } });
        }
        if (ep === '/song/url/v1') {
            const id = Number(url.searchParams.get('id') || '2001');
            return json({ code: 200, data: [{ id, url: `${BASE}/__evidence_audio__/${id}.wav`, code: 200, level: 'exhigh' }] });
        }
        if (ep === '/lyric' || ep === '/lyric/new') {
            const lines = ['月光落在琴键上', '风从窗外经过', '我把灯调暗一点', '让夜晚慢慢说话', '那些没寄出的信', '都折成了纸飞机', '飞过整座城市', '落在你的窗前', '我们隔着时间', '听同一首歌', '直到最后一个音符', '慢慢消失在夜里']
                .map((text, index) => ({ time: 1500 + index * 3200, text }));
            return json({ code: 200, lrc: { version: 1, lyric: lines.map(line => `[00:${String(Math.floor(line.time / 1000)).padStart(2, '0')}.${String(line.time % 1000).padStart(3, '0')}]${line.text}`).join('\n') }, tlyric: { version: 1, lyric: '' } });
        }
        log(`unmocked netease endpoint: ${ep}`);
        return json({ code: 200, data: [] });
    });
    await page.route('**/__evidence_audio__/**', route => {
        const dataSize = 60 * 8000 * 2;
        const buf = Buffer.alloc(44 + dataSize);
        buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
        buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
        buf.writeUInt16LE(1, 22); buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(16000, 28);
        buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
        return route.fulfill({ status: 200, contentType: 'audio/wav', body: buf });
    });
}

const shot = async (page: Page, name: string) => {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file, timeout: 30_000 });
    log(`shot ${name}.png`);
};

/** 单个步骤的上限：卡住（例如控件空闲隐去后点不到）就记一条失败并继续下一步，不让整轮截图停在这里。 */
const STEP_TIMEOUT_MS = 60_000;

const step = async (name: string, run: () => Promise<void>) => {
    let timer: NodeJS.Timeout | undefined;
    try {
        await Promise.race([
            run(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`step timed out after ${STEP_TIMEOUT_MS}ms`)), STEP_TIMEOUT_MS);
            }),
        ]);
    } catch (error) {
        log(`STEP FAILED ${name}: ${String(error).split('\n')[0]}`);
    } finally {
        if (timer) clearTimeout(timer);
    }
};

/**
 * 叫醒空闲时钟：悬浮控件（播放页 HUD、墙上的返回 / 工具 / 展开卡播放条）空闲 3.5s 后会隐去并关掉命中区，
 * 之后的任何点击都会被 Playwright 的可点检查一直重试到超时。这里往 window 发一次指针移动把时钟重置，
 * 等淡入结束再点。合成事件不落到任何元素上，不会点出别的东西。
 */
const wakeChrome = async (page: Page) => {
    await page.evaluate(() => {
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'touch', clientX: 4, clientY: 4 }));
    });
    await page.waitForTimeout(420);
};

const waitForHome = async (page: Page) => {
    await page.goto('/');
    await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
    await page.getByTestId('android-collection-card').first().waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(900);
};

const openPlayer = async (page: Page) => {
    await page.getByTestId('android-collection-card').first().click({ timeout: 20_000 });
    await page.getByTestId('android-collection-play-all').click({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    const back = page.getByTestId('android-player-back').first();
    if (!(await back.isVisible().catch(() => false))) {
        const mini = page.getByTestId('android-mini-player');
        if (await mini.isVisible().catch(() => false)) await mini.locator('button').first().click();
        await page.waitForTimeout(800);
    }
    await page.getByTestId('android-player-back').first().waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForTimeout(1200);
};

const openLattice = async (page: Page) => {
    await wakeChrome(page);
    // 全屏舞台下分屏左栏仍挂载着（滑出视口、visibility: hidden），同一个 testid 在 DOM 里有两颗：
    // 只点看得见的那一颗，否则严格模式报错、落空到书库页的入口上。
    const playerBtn = page.locator('[data-testid="android-player-lattice-btn"]:visible').first();
    const homeBtn = page.locator('[data-testid="android-open-lattice-btn"]:visible').first();
    const fromPlayer = await playerBtn.count() > 0;
    log(`openLattice: fromPlayer=${fromPlayer}`);
    // 每一处都带自己的超时：真卡住了，日志里能看出停在哪一步。
    await (fromPlayer ? playerBtn : homeBtn).click({ timeout: 10_000 });
    log('openLattice: clicked');
    await page.locator('.lattice-poster.is-expanded.is-current').waitFor({ state: 'visible', timeout: 20_000 });
    log('openLattice: expanded poster visible');
    await page.waitForFunction(() => {
        const el = document.querySelector('.lattice-field');
        return Boolean(el && Math.abs(el.getBoundingClientRect().left) < 1);
    }, undefined, { timeout: 8_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
};

test.use({ hasTouch: true });

test.describe('android evidence', () => {
    test('tablet landscape 1480x924', async ({ page }) => {
        test.skip(ONLY !== '' && ONLY !== 'tablet');
        test.setTimeout(900_000);
        await page.setViewportSize({ width: 1480, height: 924 });
        await setup(page);
        log(`media hover: ${JSON.stringify(await page.evaluate(() => ({ hover: matchMedia('(hover: hover)').matches, pointerCoarse: matchMedia('(pointer: coarse)').matches })))}`);

        await step('home', async () => {
            await waitForHome(page);
            await shot(page, 't01-home-library');
        });
        await step('home albums tab', async () => {
            await page.getByTestId('android-tab-albums').first().click();
            await page.waitForTimeout(1200);
            await shot(page, 't02-home-albums-tab');
            await page.getByTestId('android-tab-recommended').first().click();
            await page.waitForTimeout(1200);
            await shot(page, 't03-home-recommended-tab');
            await page.getByTestId('android-tab-playlists').first().click();
            await page.waitForTimeout(600);
        });
        await step('home detail split', async () => {
            await page.getByTestId('android-collection-card').first().click();
            await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForTimeout(1500);
            await shot(page, 't04-home-detail-split');
        });
        await step('player split', async () => {
            await openPlayer(page);
            await wakeChrome(page);
            await shot(page, 't05-player-split-fresh');
            await page.waitForTimeout(6000);
            await shot(page, 't06-player-split-idle-6s');
        });
        await step('player fullscreen', async () => {
            // 上一张是空闲 6s 之后的截图，HUD 已经隐去：先叫醒再点，否则可点检查会一直重试。
            await wakeChrome(page);
            await page.getByTestId('android-stage-mode-toggle').click({ timeout: 15_000 });
            await page.waitForTimeout(1500);
            await shot(page, 't07-player-fullscreen-fresh');
            await page.waitForTimeout(6000);
            await shot(page, 't08-player-fullscreen-idle-6s');
        });
        await step('lattice', async () => {
            await wakeChrome(page);
            await openLattice(page);
            await wakeChrome(page);
            await shot(page, 't09-lattice-expanded-fresh');
            await page.waitForTimeout(6000);
            await shot(page, 't10-lattice-expanded-idle-6s');
        });
        await step('lattice sticky highlight', async () => {
            // 触屏点一下播放键，再等 1.2s：粘滞高亮的版本里按钮仍带着边框与底色。
            await wakeChrome(page);
            const btn = page.locator('.lattice-poster.is-expanded .lattice-chrome-transport > button').first();
            const box = await btn.boundingBox();
            if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
            await page.waitForTimeout(1200);
            await shot(page, 't11-lattice-after-tap-transport');
            const back = page.locator('.lattice-back').first();
            const backBox = await back.boundingBox();
            if (backBox) await page.touchscreen.tap(backBox.x + backBox.width / 2, backBox.y + backBox.height / 2).catch(() => undefined);
            await page.waitForTimeout(300);
        });
    });

    test('tablet lattice zoom and locate', async ({ page }) => {
        test.skip(ONLY !== '' && ONLY !== 'tablet');
        test.setTimeout(900_000);
        await page.setViewportSize({ width: 1480, height: 924 });
        await setup(page);
        await waitForHome(page);
        await openPlayer(page);
        await openLattice(page);
        await step('zoom', async () => {
            await page.locator('.lattice-field').evaluate((el) => {
                const send = (type: string, pointerId: number, clientX: number, clientY: number, isPrimary: boolean) => {
                    el.dispatchEvent(new PointerEvent(type, {
                        bubbles: true, cancelable: true, pointerId, pointerType: 'touch',
                        isPrimary, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
                    }));
                };
                send('pointerdown', 11, 640, 462, true);
                send('pointerdown', 12, 840, 462, false);
                send('pointermove', 11, 480, 462, true);
                send('pointermove', 12, 1000, 462, false);
                send('pointerup', 12, 1000, 462, false);
                send('pointerup', 11, 480, 462, true);
            });
            await page.waitForTimeout(900);
            await shot(page, 't12-lattice-zoomed-in');
            const locate = page.locator('[data-grid-locate]').first();
            const box = await locate.boundingBox();
            log(`locate box after zoom: ${JSON.stringify(box)}`);
            if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
            await page.waitForTimeout(1200);
            await shot(page, 't13-lattice-after-locate');
        });
        await step('tools panel', async () => {
            await wakeChrome(page);
            const tools = page.locator('.lattice-tools .slide-action-button, .lattice-tools button').last();
            const box = await tools.boundingBox();
            if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
            await page.waitForTimeout(900);
            await shot(page, 't14-lattice-tools-panel');
        });
    });

    test('phone landscape 844x390', async ({ page }) => {
        test.skip(ONLY !== '' && ONLY !== 'phone');
        test.setTimeout(900_000);
        await page.setViewportSize({ width: 844, height: 390 });
        await setup(page);
        await waitForHome(page);
        await shot(page, 'p01-phone-landscape-home');
        await openPlayer(page);
        await wakeChrome(page);
        await shot(page, 'p02-phone-landscape-player');
        await step('lattice', async () => {
            await openLattice(page);
            await shot(page, 'p03-phone-landscape-lattice');
        });
    });

    test('phone portrait 390x844', async ({ page }) => {
        test.skip(ONLY !== '' && ONLY !== 'phone');
        test.setTimeout(900_000);
        await page.setViewportSize({ width: 390, height: 844 });
        await setup(page);
        await waitForHome(page);
        await shot(page, 'p04-phone-portrait-home');
        await openPlayer(page);
        await wakeChrome(page);
        await shot(page, 'p05-phone-portrait-player');
        await page.waitForTimeout(6000);
        await shot(page, 'p06-phone-portrait-player-idle-6s');
        await step('lattice', async () => {
            await openLattice(page);
            await shot(page, 'p07-phone-portrait-lattice');
        });
    });

    test('immersive contract with a mocked native plugin', async ({ page }) => {
        test.skip(ONLY !== '' && ONLY !== 'immersive');
        test.setTimeout(900_000);
        await page.setViewportSize({ width: 1480, height: 924 });
        await setup(page, { native: true });
        await waitForHome(page);
        const readCalls = () => page.evaluate(() => (window as unknown as { __foliaNativeCalls: Array<{ method: string; args: unknown }> }).__foliaNativeCalls.filter(call => call.method.includes('mmersive')));
        log(`immersive calls on home: ${JSON.stringify(await readCalls())}`);
        await openPlayer(page);
        await page.waitForTimeout(800);
        log(`immersive calls in player: ${JSON.stringify(await readCalls())}`);
        log(`root data-android-immersive: ${await page.evaluate(() => document.documentElement.getAttribute('data-android-immersive'))}`);
        await wakeChrome(page);
        await shot(page, 'i01-immersive-player');
        await wakeChrome(page);
        await page.getByTestId('android-queue-btn').click({ timeout: 15_000 });
        await page.waitForTimeout(600);
        log(`immersive calls with queue sheet open: ${JSON.stringify(await readCalls())}`);
        await shot(page, 'i02-immersive-queue-sheet');
        // 关抽屉要点抽屉自己的关闭钮：播放页的 Escape 走的是「返回书库」阶梯，按下去人已经不在播放页了。
        await page.locator('[data-testid="android-player-overlay"] button[aria-label="关闭"]:visible').last().click({ timeout: 15_000 });
        await page.waitForTimeout(500);
        log(`immersive calls after closing the queue sheet: ${JSON.stringify(await readCalls())}`);
        await wakeChrome(page);
        await page.locator('[data-testid="android-player-back"]:visible').first().click({ timeout: 15_000 });
        await page.waitForTimeout(1200);
        const backOnHome = await readCalls();
        log(`immersive calls back on home: ${JSON.stringify(backOnHome)}`);
        // 回书库必须把系统栏叫回来：最后一条沉浸调用是 enabled:false。
        expect(backOnHome.filter(call => call.method === 'setImmersiveMode').at(-1)?.args).toEqual([{ enabled: false }]);
    });

    // 条目 17（倾斜拼贴总开关）与条目 15（书库右下角按钮的位置）：bravais 墙 + 触屏书库两处的实测。
    test('bravais wall, tilt switch and bottom-right controls', async ({ page }) => {
        test.skip(ONLY !== '' && ONLY !== 'bravais');
        test.setTimeout(900_000);
        await page.setViewportSize({ width: 1480, height: 924 });
        await setup(page);
        await waitForHome(page);

        // 触屏书库右下角（条目 15）：没有歌时这里本来就没有悬浮按钮；有歌时是迷你播放条的两颗键。
        await shot(page, 'b01-touch-library-home');
        const boxes = async (label: string) => {
            const found = await page.evaluate(() => {
                const viewport = { w: window.innerWidth, h: window.innerHeight };
                const pick = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
                    .map(element => element.getBoundingClientRect())
                    .filter(rect => rect.width > 0 && rect.height > 0)
                    .map(rect => ({ left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom) }));
                return {
                    viewport,
                    miniPlayer: pick('[data-testid="android-mini-player"]'),
                    miniLattice: pick('[data-testid="android-mini-lattice-btn"]'),
                    detail: pick('[data-testid="android-collection-detail"]'),
                };
            });
            log(`${label}: ${JSON.stringify(found)}`);
        };
        // 分屏详情开着 + 有歌：迷你条让开右边的详情面板（这是布局安排，右端离屏幕右边 452px）。
        await step('touch library: song playing, detail open', async () => {
            await page.getByTestId('android-collection-card').first().click({ timeout: 20_000 });
            await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForTimeout(1500);
            await boxes('touch library, no song yet, detail open');
            await shot(page, 'b02-touch-library-detail-no-song');
        });
        // 点歌单里的一首（不是「播放全部」——那会直接跳到播放页），回到书库首页：有歌、详情关着，迷你条贴回右下角。
        await step('touch library: song playing, detail closed', async () => {
            // 曲目行自己带 testid（android-track-row）。之前用「详情面板里第一颗 button」点到了面板的返回键，
            // 结果没点出歌、miniPlayer 是空的，条目 15 的「有歌时右下角」就没截到。
            await page.locator('[data-testid="android-collection-detail"] [data-testid="android-track-row"]').first().click({ timeout: 15_000 });
            await page.waitForTimeout(1500);
            // 回到了播放页就按返回键回书库。
            if (await page.locator('[data-testid="android-player-back"]:visible').count() > 0) {
                await wakeChrome(page);
                await page.locator('[data-testid="android-player-back"]:visible').first().click({ timeout: 15_000 });
                await page.waitForTimeout(1200);
            }
            // 书库首页上关掉分屏详情（详情面板自己的返回键，aria-label 是「返回曲库」），让迷你条右端回到屏幕右边。
            if (await page.getByTestId('android-collection-detail').isVisible().catch(() => false)) {
                await page.locator('[data-testid="android-collection-detail"] button[aria-label="返回曲库"]').first().click({ timeout: 10_000 }).catch(() => undefined);
                await page.waitForTimeout(900);
            }
            await boxes('touch library with a song, detail closed');
            await shot(page, 'b03-touch-library-mini');
        });

        // 进 bravais 墙（经典网格）：左栏底部的「3D 网格视图」。
        await page.getByTestId('android-classic-grid-btn').click({ timeout: 15_000 });
        const stage = page.locator('[data-library-stage="bravais"]');
        await stage.waitFor({ state: 'visible', timeout: 30_000 });
        await page.waitForTimeout(2500);

        // 墙上的悬浮控件（条目 15 / 5）：工具按钮、定位钮、返回键各自的矩形。
        const wallBoxes = async (label: string) => {
            const found = await page.evaluate(() => {
                const pick = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
                    .map(element => {
                        const rect = element.getBoundingClientRect();
                        const style = getComputedStyle(element);
                        return {
                            left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom),
                            opacity: style.opacity, idle: element.classList.contains('is-idle'),
                        };
                    })
                    .filter(rect => rect.right > rect.left && rect.bottom > rect.top);
                return {
                    viewport: { w: window.innerWidth, h: window.innerHeight },
                    tools: pick('.lattice-tools'),
                    // SlideActionButton 的外层（带 translate-x-1/2 / opacity-60 那一档）与里面的按钮本体。
                    toolsSlider: pick('.lattice-tools > .relative'),
                    toolsButton: pick('.lattice-tools > .relative > button'),
                    locate: pick('[data-grid-locate]'),
                    back: pick('.lattice-back'),
                    returnButton: pick('[data-testid="android-touch-library-return"]'),
                    seamMore: pick('.bravais-seam-tools [data-bravais-seam-action="more"]'),
                };
            });
            log(`${label}: ${JSON.stringify(found)}`);
        };
        // 截图前叫醒空闲时钟：工具钮空闲 3.5s 后就隐去，不叫醒的话图里右下角是空的（条目 15 的证据就看不出来了）。
        await wakeChrome(page);
        await wallBoxes('bravais home, fresh');
        await shot(page, 'b04-bravais-home');
        await page.waitForTimeout(6000);
        await wallBoxes('bravais home, idle 6s');
        await shot(page, 'b05-bravais-home-idle-6s');

        // 条目 17：专辑页海报，倾斜开 → 关。
        await step('album poster tilt on', async () => {
            // 首页是两级页签：一级是组（data-bravais-tab="online"），在线组的页是二级切换（data-bravais-section）。
            const group = page.locator('[data-bravais-seam] [data-bravais-tab="online"]');
            if (await group.getAttribute('aria-selected') !== 'true') await group.click({ timeout: 15_000 });
            await page.locator('[data-bravais-seam] [data-bravais-section="albums"]').first().click({ timeout: 15_000 });
            await page.waitForFunction(() => document.querySelector('[data-library-stage="bravais"]')?.getAttribute('data-bravais-layer') === 'home:albums', undefined, { timeout: 20_000 });
            await page.waitForTimeout(2500);
            // 墙是循环拼贴：同一个 card key 有几十颗磁贴，第一颗常常在视口外。挑一颗中心在视口中部、最上层就是它自己的。
            const slot = await page.evaluate(() => {
                const tile = [...document.querySelectorAll<HTMLElement>('.bravais-tile[data-library-card^="card:album:"]')].find((element) => {
                    const rect = element.getBoundingClientRect();
                    const x = rect.left + rect.width / 2;
                    const y = rect.top + rect.height / 2;
                    if (x < 320 || y < 240 || x > window.innerWidth - 320 || y > window.innerHeight - 320) return false;
                    const hit = document.elementFromPoint(x, y);
                    return Boolean(hit && element.contains(hit));
                });
                return tile?.dataset.bravaisSlot ?? null;
            });
            log(`album tile slot: ${slot}`);
            if (!slot) throw new Error('no album tile inside the viewport');
            await page.locator(`[data-bravais-slot="${slot}"] article`).click({ timeout: 15_000 });
            await page.locator('[data-bravais-album-poster]').waitFor({ state: 'visible', timeout: 20_000 });
            // 等整层倾斜与封面入场落定。
            await page.waitForTimeout(3500);
            await shot(page, 'b06-album-poster-tilt-on');
            const on = await page.evaluate(() => {
                const root = document.querySelector('[data-library-stage="bravais"]')!;
                const cover = document.querySelector<HTMLElement>('.bravais-album-cover');
                const kicker = document.querySelector<HTMLElement>('.bravais-album-kicker');
                return {
                    tilt: root.getAttribute('data-bravais-tilt'),
                    variable: (root as HTMLElement).style.getPropertyValue('--bravais-tilt'),
                    coverTransform: cover ? getComputedStyle(cover).transform : null,
                    kickerTransform: kicker ? getComputedStyle(kicker).transform : null,
                    stageTransform: getComputedStyle(document.querySelector<HTMLElement>('.bravais-seam')!).transform,
                };
            });
            log(`tilt on: ${JSON.stringify(on)}`);
        });

        await step('album poster tilt off', async () => {
            await wakeChrome(page);
            await page.locator('.lattice-tools > .relative > button').last().click({ timeout: 15_000 });
            await page.locator('[data-bravais-tilt-toggle]').waitFor({ state: 'visible', timeout: 10_000 });
            await shot(page, 'b07-tools-panel-tilt-toggle');
            await page.locator('[data-bravais-tilt-toggle]').click({ timeout: 10_000 });
            await page.waitForTimeout(2600);
            await shot(page, 'b08-album-poster-tilt-off');
            const off = await page.evaluate(() => {
                const root = document.querySelector('[data-library-stage="bravais"]')!;
                const cover = document.querySelector<HTMLElement>('.bravais-album-cover');
                const kicker = document.querySelector<HTMLElement>('.bravais-album-kicker');
                return {
                    tilt: root.getAttribute('data-bravais-tilt'),
                    variable: (root as HTMLElement).style.getPropertyValue('--bravais-tilt'),
                    coverTransform: cover ? getComputedStyle(cover).transform : null,
                    kickerTransform: kicker ? getComputedStyle(kicker).transform : null,
                    stageTransform: getComputedStyle(document.querySelector<HTMLElement>('.bravais-seam')!).transform,
                    stored: localStorage.getItem('library_wall_tilt_enabled'),
                };
            });
            log(`tilt off: ${JSON.stringify(off)}`);
            expect(off.tilt).toBe('off');
            expect(off.stored).toBe('false');
            expect(off.coverTransform).toBe('matrix(1, 0, 0, 1, 0, 0)');
            expect(off.kickerTransform).toBe('matrix(1, 0, 0, 1, 0, 0)');
            expect(off.stageTransform).toBe('none');
        });
    });

    // 条目 16（其余页面深度走查）：S8U 视口下把还没截过的界面全截一遍——设置、播放页的三个面板（歌词样式 / 音质 /
    // 队列）、专辑详情、bravais 的歌单 / 专辑缝、Lattice 的命令面板。每一步都用 step 包住：某一步点不到只记一条
    // 失败日志并继续，不让整轮走查停在那里。
    test('tablet walkthrough of the remaining pages', async ({ page }) => {
        test.skip(ONLY !== '' && ONLY !== 'walkthrough');
        test.setTimeout(900_000);
        await page.setViewportSize({ width: 1480, height: 924 });
        await setup(page);
        await waitForHome(page);

        await step('settings', async () => {
            // 左栏底部那一列里的设置齿轮（与账号、Cookie 登录同一列）。
            await page.locator('[data-testid="android-home-surface"] button[aria-label="设置"]').first().click({ timeout: 15_000 });
            await page.getByRole('dialog').first().waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForTimeout(1200);
            await shot(page, 'w01-settings');
            // 宽屏是左侧栏 + 内容；往下滚一段看分组与开关的排布。
            await page.getByRole('dialog').first().locator('div.overflow-y-auto').first().evaluate(el => { el.scrollTop = 520; });
            await page.waitForTimeout(600);
            await shot(page, 'w02-settings-scrolled');
            await page.keyboard.press('Escape');
            await page.waitForTimeout(700);
        });

        await step('album detail in the split pane', async () => {
            await page.getByTestId('android-tab-albums').first().click({ timeout: 15_000 });
            await page.waitForTimeout(1000);
            await page.getByTestId('android-collection-card').first().click({ timeout: 15_000 });
            await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForTimeout(1500);
            await shot(page, 'w03-album-detail-split');
            await page.keyboard.press('Escape');
            await page.waitForTimeout(700);
            await page.getByTestId('android-tab-playlists').first().click({ timeout: 15_000 });
            await page.waitForTimeout(600);
        });

        await step('player sheets', async () => {
            await openPlayer(page);
            await wakeChrome(page);
            await page.getByTestId('android-lyric-style-btn').click({ timeout: 15_000 });
            await page.waitForTimeout(800);
            await shot(page, 'w04-player-style-sheet');
            await page.locator('[data-testid="android-player-overlay"] button[aria-label="关闭"]:visible').last().click({ timeout: 15_000 });
            await page.waitForTimeout(500);

            await wakeChrome(page);
            await page.getByTestId('android-quality-btn').click({ timeout: 15_000 });
            await page.waitForTimeout(800);
            await shot(page, 'w05-player-quality-sheet');
            await page.locator('[data-testid="android-player-overlay"] button[aria-label="关闭"]:visible').last().click({ timeout: 15_000 });
            await page.waitForTimeout(500);

            await wakeChrome(page);
            await page.getByTestId('android-queue-btn').click({ timeout: 15_000 });
            await page.waitForTimeout(800);
            await shot(page, 'w06-player-queue-sheet');
            await page.locator('[data-testid="android-player-overlay"] button[aria-label="关闭"]:visible').last().click({ timeout: 15_000 });
            await page.waitForTimeout(500);
        });

        await step('lattice command palette', async () => {
            await wakeChrome(page);
            await openLattice(page);
            await wakeChrome(page);
            // 工具钮向左滑打开命令面板（SlideActionButton 的 onSlide）。
            const tools = page.locator('.lattice-tools > .relative > button').last();
            const box = await tools.boundingBox();
            if (!box) throw new Error('no tools button');
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width / 2 - 90, box.y + box.height / 2, { steps: 8 });
            await page.mouse.up();
            await page.locator('[data-testid="command-palette-panel"]').waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForTimeout(900);
            await shot(page, 'w07-lattice-command-palette');
            await page.keyboard.press('Escape');
            await page.waitForTimeout(600);
        });
    });
});
