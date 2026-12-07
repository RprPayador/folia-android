import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';

// test/ui/androidPortraitLibrary.probe.ts
// 手机竖屏（390x844 / 360x800）书库入口回归探针：
// 1. 验证首页底栏五入口（收藏歌单 / 收藏专辑 / 个性推荐 / 队列拼贴 / 书库）可见、无截断、命中区完整；
// 2. 验证从竖屏首页可进入 Bravais「书库」并返回触控曲库视图；
// 3. 验证从歌单详情与迷你播放条进入全屏播放器后，返回按钮在安全区之下、hit-test 命中自身、3.5s 空闲隐去与触摸唤醒正常，且点击可回到书库；
// 4. 验证 Lattice 返回路径与 open_player_on_launch 空曲态返回路径。

const PHASE = process.env.FOLIA_PORTRAIT_PHASE || 'after';
const OUT = path.resolve(process.cwd(), 'android-artifacts/evidence-portrait-library', PHASE);
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.FOLIA_PROBE_PORT || 4190);
const BASE = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${PORT}`;

const TRACKS = Array.from({ length: 10 }, (_, idx) => ({
    id: 3001 + idx,
    name: ['月光奏鸣曲 第三乐章', 'Nocturne No. 9', '晚风', 'Clair de Lune', '海潮', 'Gymnopédie No.1', '雨后街角', 'River Flows in You', '夜航', 'Comptine'][idx],
    ar: [{ id: 800 + idx, name: ['林深见鹿', 'Clara Vance', '鲸鱼马戏团', 'Erik Satie', '落日飞车', 'Yiruma', '万能青年旅店', 'Ólafur Arnalds', '陈粒', 'Yann Tiersen'][idx] }],
    al: { id: 4000 + idx, name: `专辑 ${idx + 1}`, picUrl: `${BASE}/__evidence_cover__/${idx}.svg` },
    dt: 215_000 + idx * 7_000,
    fee: 0,
    privilege: { id: 3001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
}));

const PLAYLISTS = [
    { id: 88001, name: '深夜书房 · 纯音乐', coverImgUrl: `${BASE}/__evidence_cover__/0.svg`, trackCount: 42, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '一个人的夜晚' },
    { id: 88002, name: '通勤路上的华语独立', coverImgUrl: `${BASE}/__evidence_cover__/1.svg`, trackCount: 128, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '地铁上听' },
    { id: 88003, name: 'Lo-fi 雨天', coverImgUrl: `${BASE}/__evidence_cover__/2.svg`, trackCount: 66, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88004, name: '2026 年度听歌报告', coverImgUrl: `${BASE}/__evidence_cover__/3.svg`, trackCount: 30, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
];

const ALBUMS = PLAYLISTS.slice(0, 4).map((item, idx) => ({
    id: 77000 + idx,
    name: ['月光 · 钢琴独奏集', '城市夜行', '雨季来信', '北纬三十度'][idx],
    picUrl: item.coverImgUrl,
    size: 12,
    artists: [{ id: 500 + idx, name: ['林深见鹿', '鲸鱼马戏团', '落日飞车', '万能青年旅店'][idx] }],
}));

const RECOMMENDED = PLAYLISTS.slice(1, 4).map((item, idx) => ({
    id: 99000 + idx,
    name: ['每日推荐', '根据你常听 · 钢琴', '深夜歌单'][idx],
    picUrl: item.coverImgUrl,
    playCount: 120000 + idx,
    trackCount: 30,
    creator: { userId: 99001, nickname: 'Folia 用户' },
}));

const log = (message: string) => console.log(`[portrait:${PHASE}] ${message}`);

interface SetupOptions {
    safeTop?: number;
    safeBottom?: number;
    immersiveCutoutTop?: number;
    openPlayerOnLaunch?: boolean;
}

async function setup(page: Page, options: SetupOptions = {}) {
    const safeTop = options.safeTop ?? 44;
    const safeBottom = options.safeBottom ?? 24;
    const immersiveCutoutTop = options.immersiveCutoutTop ?? 34;
    const openPlayerOnLaunch = options.openPlayerOnLaunch ?? false;

    await page.addInitScript(([version, guideKey, top, bottom, cutoutTop, launchPlayer]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', launchPlayer ? 'true' : 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);

        const applyInsets = (t: number, b: number, immersive: boolean) => {
            const r = document.documentElement;
            r.style.setProperty('--android-safe-top', `${t}px`);
            r.style.setProperty('--android-safe-right', '0px');
            r.style.setProperty('--android-safe-bottom', `${b}px`);
            r.style.setProperty('--android-safe-left', '0px');
            r.setAttribute('data-android-immersive', immersive ? 'true' : 'false');
            window.dispatchEvent(new CustomEvent('folia-android-insets-changed', {
                detail: { top: t, right: 0, bottom: b, left: 0, immersive, statusBarVisible: !immersive, navigationBarVisible: !immersive },
            }));
        };

        const plugin: Record<string, unknown> = {
            getSafeAreaInsets: () => Promise.resolve({
                top, right: 0, bottom, left: 0, immersive: false, statusBarVisible: true, navigationBarVisible: true,
            }),
            getImmersiveMode: () => Promise.resolve({
                immersive: false, statusBarVisible: true, navigationBarVisible: true,
            }),
            setImmersiveMode: (args?: { enabled?: boolean }) => {
                const enabled = Boolean(args?.enabled);
                const nextTop = enabled ? cutoutTop : top;
                const nextBottom = enabled ? 0 : bottom;
                applyInsets(nextTop, nextBottom, enabled);
                return Promise.resolve({
                    top: nextTop, right: 0, bottom: nextBottom, left: 0,
                    immersive: enabled, statusBarVisible: !enabled, navigationBarVisible: !enabled,
                });
            },
            updateMediaState: () => Promise.resolve(),
            clearMediaState: () => Promise.resolve(),
            moveTaskToBack: () => Promise.resolve(),
            setKeepScreenOn: () => Promise.resolve(),
            setSystemBarAppearance: () => Promise.resolve(),
            addListener: () => Promise.resolve({ remove: () => Promise.resolve() }),
        };

        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: plugin },
        };
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, safeTop, safeBottom, immersiveCutoutTop, openPlayerOnLaunch] as const);

    await page.route('**/__evidence_cover__/**', route => {
        const idx = Number(route.request().url().split('/').pop()?.replace('.svg', '') || '0');
        const hue = (idx * 47 + 200) % 360;
        const label = String.fromCharCode(65 + (idx % 26));
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 62% 58%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 58% 22%)"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><text x="300" y="340" font-size="180" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.9)" text-anchor="middle">${label}</text></svg>`,
        });
    });

    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (ep === '/login/status') {
            return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 用户', avatarUrl: `${BASE}/__evidence_cover__/9.svg` } } });
        }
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
            const id = Number(url.searchParams.get('id') || '3001');
            return json({ code: 200, data: [{ id, url: `${BASE}/__evidence_audio__/${id}.wav`, code: 200, level: 'exhigh' }] });
        }
        if (ep === '/lyric' || ep === '/lyric/new') {
            const lines = ['月光落在琴键上', '风从窗外经过', '我把灯调暗一点', '让夜晚慢慢说话', '那些没寄出的信', '都折成了纸飞机']
                .map((text, index) => ({ time: 1500 + index * 3200, text }));
            return json({ code: 200, lrc: { version: 1, lyric: lines.map(line => `[00:${String(Math.floor(line.time / 1000)).padStart(2, '0')}.${String(line.time % 1000).padStart(3, '0')}]${line.text}`).join('\n') }, tlyric: { version: 1, lyric: '' } });
        }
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

const inspectPlayerBack = async (page: Page, label: string) => {
    const info = await page.evaluate(() => {
        const root = document.documentElement;
        const nodes = [...document.querySelectorAll<HTMLElement>('[data-testid="android-player-back"]')];
        const items = nodes.map((el, idx) => {
            const rect = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            const inViewport = cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight;
            const topHit = inViewport ? document.elementFromPoint(cx, cy) : null;
            let inertAncestor: string | null = null;
            let cur: HTMLElement | null = el;
            while (cur) {
                if (cur.inert || cur.hasAttribute('inert')) {
                    inertAncestor = cur.dataset?.testid ?? cur.tagName;
                    break;
                }
                cur = cur.parentElement;
            }
            return {
                idx,
                parentTag: el.parentElement?.tagName ?? '',
                rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
                opacity: cs.opacity,
                pointerEvents: cs.pointerEvents,
                visibility: cs.visibility,
                zIndex: cs.zIndex,
                inertAncestor,
                inViewport,
                hitLandsOnSelf: Boolean(topHit && (topHit === el || el.contains(topHit))),
            };
        });
        const aside = document.querySelector<HTMLElement>('[data-testid="android-split-stage-left"]');
        return {
            stage: root.getAttribute('data-android-stage'),
            immersive: root.getAttribute('data-android-immersive'),
            safeTop: root.style.getPropertyValue('--android-safe-top'),
            asideInert: aside ? aside.inert : null,
            asideVisibility: aside ? getComputedStyle(aside).visibility : null,
            backButtons: items,
        };
    });
    log(`${label}: ${JSON.stringify(info)}`);
    return info;
};

const inspectBottomNav = async (page: Page) => page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>('[data-testid="android-home-surface"] nav');
    const heading = document.querySelector<HTMLElement>('[data-testid="android-home-surface"] header h1');
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-testid="android-home-surface"] nav button')].map(btn => {
        const rect = btn.getBoundingClientRect();
        const span = btn.querySelector('span:last-child') as HTMLElement | null;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        return {
            testId: btn.dataset.testid ?? null,
            text: btn.textContent?.trim() ?? '',
            rect: { x: Math.round(rect.left), y: Math.round(rect.top), right: Math.round(rect.right), w: Math.round(rect.width), h: Math.round(rect.height) },
            truncated: span ? span.scrollWidth > span.clientWidth + 1 : false,
            hitSelf: Boolean(hit && (hit === btn || btn.contains(hit))),
        };
    });
    return {
        viewportWidth: window.innerWidth,
        navRect: nav ? { top: Math.round(nav.getBoundingClientRect().top), bottom: Math.round(nav.getBoundingClientRect().bottom) } : null,
        headingTruncated: heading ? heading.scrollWidth > heading.clientWidth + 1 : false,
        classicGridTotalCount: document.querySelectorAll('[data-testid="android-classic-grid-btn"]').length,
        buttons,
    };
});

test.use({ hasTouch: true, deviceScaleFactor: 2 });

test.describe('android portrait library entry regression', () => {
    test('phone portrait 390x844: library tabs, Bravais entry, player back hit-test, idle/wake, mini-player, and Lattice', async ({ page }) => {
        test.setTimeout(300_000);
        await page.setViewportSize({ width: 390, height: 844 });
        await setup(page, { safeTop: 44, safeBottom: 24, immersiveCutoutTop: 34 });

        await page.goto('/');
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
        await page.getByTestId('android-collection-card').first().waitFor({ state: 'visible', timeout: 30_000 });
        await page.waitForTimeout(700);
        await shot(page, 'a01-home-portrait-390x844');

        // 1. Verify all 5 bottom nav destinations including Bravais「书库」
        const navAudit = await inspectBottomNav(page);
        log(`NAV AUDIT 390x844: ${JSON.stringify(navAudit)}`);
        expect(navAudit.classicGridTotalCount).toBe(1);
        expect(navAudit.headingTruncated).toBe(false);
        expect(navAudit.buttons.map(b => b.testId)).toEqual([
            'android-tab-playlists',
            'android-tab-albums',
            'android-tab-recommended',
            'android-open-lattice-btn',
            'android-classic-grid-btn',
        ]);
        for (const btn of navAudit.buttons) {
            expect(btn.rect.w).toBeGreaterThanOrEqual(48);
            expect(btn.rect.h).toBeGreaterThanOrEqual(48);
            expect(btn.rect.right).toBeLessThanOrEqual(390);
            expect(btn.truncated).toBe(false);
            expect(btn.hitSelf).toBe(true);
        }

        // Verify tab switching across all three library tabs
        await page.getByTestId('android-tab-albums').click();
        await page.waitForTimeout(400);
        await expect(page.locator('[data-testid="android-home-surface"] header h1')).toHaveText('收藏专辑');
        await page.getByTestId('android-tab-recommended').click();
        await page.waitForTimeout(400);
        await expect(page.locator('[data-testid="android-home-surface"] header h1')).toHaveText('个性推荐');
        await page.getByTestId('android-tab-playlists').click();
        await page.waitForTimeout(400);
        await expect(page.locator('[data-testid="android-home-surface"] header h1')).toHaveText('收藏歌单');

        // 2. Enter Bravais「书库」directly from phone portrait bottom nav and return cleanly
        const classicBtnBox = await page.getByTestId('android-classic-grid-btn').boundingBox();
        expect(classicBtnBox).not.toBeNull();
        await page.touchscreen.tap(classicBtnBox!.x + classicBtnBox!.width / 2, classicBtnBox!.y + classicBtnBox!.height / 2);
        await page.locator('[data-library-stage="bravais"]').waitFor({ state: 'visible', timeout: 30_000 });
        await page.waitForTimeout(1500);
        await shot(page, 'a02-bravais-portrait-from-nav');

        const returnToTouch = page.getByTestId('android-touch-library-return');
        await returnToTouch.waitFor({ state: 'visible', timeout: 10_000 });
        const returnBox = await returnToTouch.boundingBox();
        expect(returnBox).not.toBeNull();
        expect(returnBox!.y).toBeGreaterThanOrEqual(44);
        await page.touchscreen.tap(returnBox!.x + returnBox!.width / 2, returnBox!.y + returnBox!.height / 2);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });
        await page.waitForTimeout(400);

        // 3. Playlist detail -> Player -> hit-test fresh, idle, touch-wake, and tap back
        await page.getByTestId('android-collection-card').first().click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 15_000 });
        await page.getByTestId('android-track-row').first().waitFor({ state: 'visible', timeout: 15_000 });

        const detailBack = page.locator('[data-testid="android-collection-detail"] button[aria-label="返回曲库"]');
        const detailBackBox = await detailBack.boundingBox();
        expect(detailBackBox).not.toBeNull();
        expect(detailBackBox!.y).toBeGreaterThanOrEqual(44);

        await page.getByTestId('android-track-row').first().click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 15_000 });
        await page.waitForTimeout(700);
        await shot(page, 'a03-player-fresh');

        const fresh = await inspectPlayerBack(page, 'PLAYER FRESH');
        expect(fresh.stage).toBe('fullscreen');
        expect(fresh.asideInert).toBe(true);
        expect(fresh.asideVisibility).toBe('hidden');
        const visibleBack = fresh.backButtons.find(b => b.inViewport);
        expect(visibleBack).toBeDefined();
        expect(visibleBack!.opacity).toBe('1');
        expect(visibleBack!.pointerEvents).toBe('auto');
        expect(visibleBack!.inertAncestor).toBeNull();
        expect(visibleBack!.rect.y).toBeGreaterThanOrEqual(34);
        expect(visibleBack!.rect.w).toBeGreaterThanOrEqual(48);
        expect(visibleBack!.rect.h).toBeGreaterThanOrEqual(48);
        expect(visibleBack!.hitLandsOnSelf).toBe(true);

        // Wait past 3.5s idle threshold
        await page.waitForTimeout(4500);
        await shot(page, 'a04-player-idle');
        const idle = await inspectPlayerBack(page, 'PLAYER IDLE');
        const idleBack = idle.backButtons.find(b => b.inViewport);
        expect(idleBack).toBeDefined();
        expect(idleBack!.opacity).toBe('0');
        expect(idleBack!.pointerEvents).toBe('none');
        expect(idleBack!.hitLandsOnSelf).toBe(false);

        // Touch wake by tapping lyric area
        await page.touchscreen.tap(195, 422);
        await page.waitForTimeout(500);
        await shot(page, 'a05-player-after-touch-wake');
        const woken = await inspectPlayerBack(page, 'PLAYER AFTER TOUCH WAKE');
        const wokenBack = woken.backButtons.find(b => b.inViewport);
        expect(wokenBack).toBeDefined();
        expect(wokenBack!.opacity).toBe('1');
        expect(wokenBack!.pointerEvents).toBe('auto');
        expect(wokenBack!.hitLandsOnSelf).toBe(true);

        // Tap back button -> lands back on playlist detail sheet -> tap back to 3-tab library
        await page.touchscreen.tap(wokenBack!.rect.x + wokenBack!.rect.w / 2, wokenBack!.rect.y + wokenBack!.rect.h / 2);
        await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden', timeout: 10_000 });
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 10_000 });
        await detailBack.click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'hidden', timeout: 10_000 });
        await page.waitForTimeout(400);
        await shot(page, 'a06-home-with-miniplayer');

        // 4. Mini-player clearance & Mini-player -> Player -> Back -> 3-tab library directly
        const miniRect = await page.getByTestId('android-mini-player').boundingBox();
        const bottomNavNow = await inspectBottomNav(page);
        expect(miniRect).not.toBeNull();
        expect(bottomNavNow.navRect).not.toBeNull();
        expect(miniRect!.y + miniRect!.height).toBeLessThanOrEqual(bottomNavNow.navRect!.top);

        await page.locator('[data-testid="android-mini-player"] button').first().click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 15_000 });
        await page.waitForTimeout(700);

        // Also test direct tap on back button area after idle
        await page.waitForTimeout(4500);
        const bx = visibleBack!.rect.x + visibleBack!.rect.w / 2;
        const by = visibleBack!.rect.y + visibleBack!.rect.h / 2;
        await page.touchscreen.tap(bx, by);
        await page.waitForTimeout(500);
        if (await page.getByTestId('android-player-overlay').isVisible().catch(() => false)) {
            await page.touchscreen.tap(bx, by);
        }
        await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden', timeout: 10_000 });
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);
        const navAfterMiniBack = await inspectBottomNav(page);
        expect(navAfterMiniBack.buttons.every(b => b.hitSelf)).toBe(true);
        await shot(page, 'a07-back-from-miniplayer');

        // 5. Lattice in portrait -> back button works
        await page.getByTestId('android-open-lattice-btn').click();
        await page.locator('.lattice-root').waitFor({ state: 'visible', timeout: 20_000 });
        await page.waitForTimeout(900);
        await shot(page, 'a08-lattice-portrait');
        const latticeBackBox = await page.locator('.lattice-back').first().boundingBox();
        expect(latticeBackBox).not.toBeNull();
        expect(latticeBackBox!.y).toBeGreaterThanOrEqual(44);
        await page.touchscreen.tap(latticeBackBox!.x + latticeBackBox!.width / 2, latticeBackBox!.y + latticeBackBox!.height / 2);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });
    });

    test('narrow phone portrait 360x800 layout & open_player_on_launch return to library', async ({ page }) => {
        test.setTimeout(180_000);
        await page.setViewportSize({ width: 360, height: 800 });
        await setup(page, { safeTop: 44, safeBottom: 24 });

        await page.goto('/');
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
        await page.getByTestId('android-collection-card').first().waitFor({ state: 'visible', timeout: 30_000 });
        await page.waitForTimeout(600);
        await shot(page, 'a09-narrow-360x800-home');

        const narrowAudit = await inspectBottomNav(page);
        log(`NAV AUDIT 360x800: ${JSON.stringify(narrowAudit)}`);
        expect(narrowAudit.classicGridTotalCount).toBe(1);
        expect(narrowAudit.buttons).toHaveLength(5);
        for (const btn of narrowAudit.buttons) {
            expect(btn.rect.w).toBeGreaterThanOrEqual(48);
            expect(btn.rect.h).toBeGreaterThanOrEqual(48);
            expect(btn.rect.right).toBeLessThanOrEqual(360);
            expect(btn.truncated).toBe(false);
            expect(btn.hitSelf).toBe(true);
        }

        // Open Bravais from 360x800 portrait bottom nav
        await page.getByTestId('android-classic-grid-btn').click();
        await page.locator('[data-library-stage="bravais"]').waitFor({ state: 'visible', timeout: 30_000 });
        await page.getByTestId('android-touch-library-return').click();
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });

        // Open directly into empty player on launch -> back returns to 3-tab library + Bravais entry
        await setup(page, { safeTop: 44, safeBottom: 24, openPlayerOnLaunch: true });
        await page.goto('/');
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
        await page.waitForTimeout(700);
        const launchInfo = await inspectPlayerBack(page, 'OPEN PLAYER ON LAUNCH');
        const launchBack = launchInfo.backButtons.find(b => b.inViewport);
        expect(launchBack).toBeDefined();
        expect(launchBack!.pointerEvents).toBe('auto');
        expect(launchBack!.hitLandsOnSelf).toBe(true);
        await page.touchscreen.tap(launchBack!.rect.x + launchBack!.rect.w / 2, launchBack!.rect.y + launchBack!.rect.h / 2);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });
        await expect(page.getByTestId('android-classic-grid-btn')).toBeVisible();
    });
});
