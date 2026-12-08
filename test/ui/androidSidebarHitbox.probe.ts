import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';

// test/ui/androidSidebarHitbox.probe.ts
// Android sidebar hit-test & Settings/AI destination probe across safe-bottom (0/48/56),
// safe-left (0/24), and viewports (1480x924, 844x390, 390x844).

const PORT = Number(process.env.FOLIA_PROBE_PORT || 4190);
const BASE = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${PORT}`;

const PLAYLISTS = Array.from({ length: 8 }, (_, idx) => ({
    id: 88101 + idx,
    name: `测试歌单 ${idx + 1}`,
    coverImgUrl: `${BASE}/__sidebar_cover__/${idx}.svg`,
    trackCount: 20,
    specialType: idx === 0 ? 5 : 0,
    updateTime: 1730000000000,
    creator: { userId: 99001, nickname: '瑞穗测试' },
    description: '侧栏命中回归测试',
}));

const TRACKS = Array.from({ length: 12 }, (_, idx) => ({
    id: 21001 + idx,
    name: `测试曲目 ${idx + 1}`,
    ar: [{ id: 800 + idx, name: `音乐人 ${idx + 1}` }],
    al: { id: 4100 + idx, name: `专辑 ${idx + 1}`, picUrl: `${BASE}/__sidebar_cover__/${idx % 8}.svg` },
    dt: 180_000,
    fee: 0,
    privilege: { id: 21001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
}));

async function setupAndroidHome(page: Page, seededLastSection?: string) {
    await page.addInitScript(([version, guideKey, lastSection]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_sidebar_mock');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_sidebar_mock');
        localStorage.setItem(guideKey, version);
        if (lastSection) {
            localStorage.setItem('folia_settings_last_section', lastSection);
        }

        const plugin: Record<string, unknown> = {
            getSafeAreaInsets: () => Promise.resolve({
                top: 0, right: 0, bottom: 0, left: 0, immersive: false, statusBarVisible: true, navigationBarVisible: true,
            }),
            getImmersiveMode: () => Promise.resolve({
                immersive: false, statusBarVisible: true, navigationBarVisible: true,
            }),
            setImmersiveMode: () => Promise.resolve({
                top: 0, right: 0, bottom: 0, left: 0, immersive: false, statusBarVisible: true, navigationBarVisible: true,
            }),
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
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, seededLastSection ?? ''] as const);

    await page.route('**/__sidebar_cover__/*.svg', route => route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#1f2937"/></svg>',
    }));
    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (ep === '/login/status') return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: '瑞穗测试' } } });
        if (ep === '/user/account') return json({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: '瑞穗测试' } });
        if (ep === '/user/playlist') return json({ code: 200, more: false, playlist: PLAYLISTS });
        if (ep === '/playlist/track/all') return json({ code: 200, songs: TRACKS, privileges: TRACKS.map(item => item.privilege) });
        if (ep === '/playlist/detail') return json({ code: 200, playlist: { ...PLAYLISTS[0], tracks: TRACKS } });
        return json({ code: 200, data: [] });
    });

    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 25_000 });
}

async function applySafeInsets(page: Page, safeBottom: number, safeLeft: number) {
    await page.evaluate(([bottom, left]) => {
        const root = document.documentElement;
        root.style.setProperty('--android-safe-top', '0px');
        root.style.setProperty('--android-safe-right', '0px');
        root.style.setProperty('--android-safe-bottom', `${bottom}px`);
        root.style.setProperty('--android-safe-left', `${left}px`);
    }, [safeBottom, safeLeft] as const);
    await page.waitForTimeout(80);
}

test.describe('Android sidebar hitbox & Settings/AI destination', () => {
    test('tablet landscape 1480x924: exact hitboxes across safe-bottom 0/48/56 and safe-left 0/24, Settings vs AI never swap', async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width: 1480, height: 924 }, deviceScaleFactor: 2, hasTouch: true });
        const page = await context.newPage();
        try {
            // Pre-seed legacy localStorage['folia_settings_last_section'] = 'ai' to simulate r4 -> r5 upgrade.
            await setupAndroidHome(page, 'ai');
            await page.getByTestId('android-left-rail').waitFor({ state: 'visible', timeout: 15_000 });

            for (const safeBottom of [0, 48, 56]) {
                for (const safeLeft of [0, 24]) {
                    await applySafeInsets(page, safeBottom, safeLeft);
                    const audit = await page.evaluate(([bottomInset, leftInset]) => {
                        const rail = document.querySelector<HTMLElement>('[data-testid="android-left-rail"]');
                        if (!rail) return { ok: false, reason: 'missing rail' };
                        const railRect = rail.getBoundingClientRect();
                        const ids = [
                            'android-rail-account-btn',
                            'android-rail-cookie-btn',
                            'android-rail-ai-btn',
                            'android-rail-settings-btn',
                        ];
                        const rects: Record<string, { top: number; bottom: number; left: number; right: number; width: number; height: number }> = {};
                        const misses: Array<{ id: string; x: number; y: number; got: string }> = [];
                        for (const id of ids) {
                            const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
                            if (!el) return { ok: false, reason: `missing ${id}` };
                            const r = el.getBoundingClientRect();
                            rects[id] = { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
                            const probeXs = [r.left + 8, r.left + r.width * 0.5, r.right - 8];
                            const probeYs = [r.top + 4, r.top + r.height * 0.5, r.bottom - 4];
                            for (const x of probeXs) {
                                for (const y of probeYs) {
                                    const hit = document.elementFromPoint(x, y);
                                    if (!hit || (hit !== el && !el.contains(hit))) {
                                        misses.push({ id, x: Math.round(x), y: Math.round(y), got: hit?.getAttribute?.('data-testid') || hit?.tagName || 'null' });
                                    }
                                }
                            }
                        }
                        const ai = rects['android-rail-ai-btn'];
                        const settings = rects['android-rail-settings-btn'];
                        const cookie = rects['android-rail-cookie-btn'];
                        return {
                            ok: misses.length === 0,
                            misses,
                            railWidth: Math.round(railRect.width),
                            expectedRailWidth: 164 + leftInset,
                            settingsLeft: Math.round(settings.left),
                            expectedSettingsLeft: leftInset,
                            settingsBottom: Math.round(settings.bottom),
                            maxAllowedBottom: window.innerHeight - bottomInset,
                            aiAboveSettings: ai.bottom <= settings.top,
                            cookieAboveAi: cookie.bottom <= ai.top,
                            aiHeight: Math.round(ai.height),
                            settingsHeight: Math.round(settings.height),
                        };
                    }, [safeBottom, safeLeft] as const);

                    expect(audit.ok, `safeBottom=${safeBottom}, safeLeft=${safeLeft}, misses=${JSON.stringify(audit.misses)}`).toBe(true);
                    expect(audit.railWidth).toBe(audit.expectedRailWidth);
                    expect(audit.settingsLeft).toBe(audit.expectedSettingsLeft);
                    expect(audit.settingsBottom).toBeLessThanOrEqual(audit.maxAllowedBottom ?? -1);
                    expect(audit.aiAboveSettings).toBe(true);
                    expect(audit.cookieAboveAi).toBe(true);
                    expect(audit.aiHeight).toBeGreaterThanOrEqual(48);
                    expect(audit.settingsHeight).toBeGreaterThanOrEqual(48);
                }
            }

            // Real coordinate click verification under safe-bottom=56, safe-left=24:
            await applySafeInsets(page, 56, 24);
            // 1. Even with 'ai' seeded in localStorage, tapping Settings MUST open general Settings (appearance), NOT AI.
            const settingsBox = await page.getByTestId('android-rail-settings-btn').boundingBox();
            if (!settingsBox) throw new Error('Expected settings button bounding box');
            await page.touchscreen.tap(settingsBox.x + settingsBox.width / 2, settingsBox.y + settingsBox.height / 2);
            await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible', timeout: 10_000 });
            await page.keyboard.press('Escape');
            await page.locator('[data-settings-active-section]').waitFor({ state: 'detached', timeout: 10_000 });

            // 2. Tapping AI MUST open AI Services ('ai').
            const aiBox = await page.getByTestId('android-rail-ai-btn').boundingBox();
            if (!aiBox) throw new Error('Expected AI button bounding box');
            await page.touchscreen.tap(aiBox.x + aiBox.width / 2, aiBox.y + aiBox.height / 2);
            await page.locator('[data-settings-active-section="ai"]').waitFor({ state: 'visible', timeout: 10_000 });
            await page.keyboard.press('Escape');
            await page.locator('[data-settings-active-section]').waitFor({ state: 'detached', timeout: 10_000 });

            // 3. Immediately tapping Settings right after AI MUST STILL open Settings (appearance), NEVER AI.
            await page.touchscreen.tap(settingsBox.x + settingsBox.width / 2, settingsBox.y + settingsBox.height - 6);
            await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible', timeout: 10_000 });
            await page.keyboard.press('Escape');
        } finally {
            await context.close();
        }
    });

    test('phone landscape 844x390: scrollable rail preserves non-shrunk hitboxes across safe-bottom 0/48/56 and safe-left 0/24', async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, hasTouch: true });
        const page = await context.newPage();
        try {
            await setupAndroidHome(page, 'ai');
            await page.getByTestId('android-left-rail').waitFor({ state: 'visible', timeout: 15_000 });

            for (const safeBottom of [0, 48, 56]) {
                for (const safeLeft of [0, 24]) {
                    await applySafeInsets(page, safeBottom, safeLeft);
                    const audit = await page.evaluate(([bottomInset, leftInset]) => {
                        const rail = document.querySelector<HTMLElement>('[data-testid="android-left-rail"]');
                        const ai = document.querySelector<HTMLElement>('[data-testid="android-rail-ai-btn"]');
                        const settings = document.querySelector<HTMLElement>('[data-testid="android-rail-settings-btn"]');
                        if (!rail || !ai || !settings) return { ok: false, reason: 'missing elements' };
                        rail.scrollTop = rail.scrollHeight;
                        const aiRect = ai.getBoundingClientRect();
                        const setRect = settings.getBoundingClientRect();
                        const aiHit = document.elementFromPoint(aiRect.left + aiRect.width / 2, aiRect.top + aiRect.height / 2);
                        const setHit = document.elementFromPoint(setRect.left + setRect.width / 2, setRect.top + setRect.height / 2);
                        return {
                            ok: Boolean(aiHit && (aiHit === ai || ai.contains(aiHit)))
                                && Boolean(setHit && (setHit === settings || settings.contains(setHit))),
                            aiHeight: Math.round(aiRect.height),
                            settingsHeight: Math.round(setRect.height),
                            settingsLeft: Math.round(setRect.left),
                            expectedLeft: leftInset,
                            settingsBottom: Math.round(setRect.bottom),
                            maxAllowedBottom: window.innerHeight - bottomInset,
                        };
                    }, [safeBottom, safeLeft] as const);

                    expect(audit.ok, `844x390 safeBottom=${safeBottom} safeLeft=${safeLeft}`).toBe(true);
                    expect(audit.aiHeight).toBeGreaterThanOrEqual(48);
                    expect(audit.settingsHeight).toBeGreaterThanOrEqual(48);
                    expect(audit.settingsLeft).toBe(audit.expectedLeft);
                    expect(audit.settingsBottom).toBeLessThanOrEqual(audit.maxAllowedBottom ?? -1);
                }
            }

            // Verify real tap after scrolling rail to bottom under safe-bottom=56, safe-left=24:
            await applySafeInsets(page, 56, 24);
            await page.evaluate(() => {
                const rail = document.querySelector<HTMLElement>('[data-testid="android-left-rail"]');
                if (rail) rail.scrollTop = rail.scrollHeight;
            });
            const aiBox = await page.getByTestId('android-rail-ai-btn').boundingBox();
            if (!aiBox) throw new Error('Expected AI button bounding box in 844x390');
            await page.touchscreen.tap(aiBox.x + aiBox.width / 2, aiBox.y + aiBox.height / 2);
            await page.locator('[data-settings-active-section="ai"]').waitFor({ state: 'visible', timeout: 10_000 });
            await page.keyboard.press('Escape');
            await page.locator('[data-settings-active-section]').waitFor({ state: 'detached', timeout: 10_000 });

            const setBox = await page.getByTestId('android-rail-settings-btn').boundingBox();
            if (!setBox) throw new Error('Expected settings button bounding box in 844x390');
            await page.touchscreen.tap(setBox.x + setBox.width / 2, setBox.y + setBox.height / 2);
            await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible', timeout: 10_000 });
            await page.keyboard.press('Escape');
        } finally {
            await context.close();
        }
    });

    test('phone portrait 390x844: header settings and bottom nav hitboxes across safe-bottom 0/48/56 and safe-left 0/24', async ({ browser }) => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
        const page = await context.newPage();
        try {
            await setupAndroidHome(page, 'ai');
            await page.getByTestId('android-header-settings-btn').waitFor({ state: 'visible', timeout: 15_000 });

            for (const safeBottom of [0, 48, 56]) {
                for (const safeLeft of [0, 24]) {
                    await applySafeInsets(page, safeBottom, safeLeft);
                    const audit = await page.evaluate(([bottomInset]) => {
                        const ids = [
                            'android-header-cookie-btn',
                            'android-header-account-btn',
                            'android-header-settings-btn',
                            'android-tab-playlists',
                            'android-open-lattice-btn',
                            'android-classic-grid-btn',
                        ];
                        const misses: string[] = [];
                        for (const id of ids) {
                            const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
                            if (!el) { misses.push(`missing:${id}`); continue; }
                            const r = el.getBoundingClientRect();
                            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                            if (!hit || (hit !== el && !el.contains(hit))) misses.push(`miss:${id}`);
                        }
                        const bottomTab = document.querySelector<HTMLElement>('[data-testid="android-tab-playlists"]')?.getBoundingClientRect();
                        return {
                            ok: misses.length === 0,
                            misses,
                            bottomTabBottom: bottomTab ? Math.round(bottomTab.bottom) : 9999,
                            maxAllowedBottom: window.innerHeight - bottomInset,
                        };
                    }, [safeBottom] as const);

                    expect(audit.ok, `390x844 safeBottom=${safeBottom} safeLeft=${safeLeft} ${JSON.stringify(audit.misses)}`).toBe(true);
                    expect(audit.bottomTabBottom).toBeLessThanOrEqual(audit.maxAllowedBottom);
                }
            }

            // Tapping header Settings with legacy 'ai' stored MUST open Settings (appearance), not AI.
            await applySafeInsets(page, 56, 24);
            const headerSettingsBox = await page.getByTestId('android-header-settings-btn').boundingBox();
            if (!headerSettingsBox) throw new Error('Expected header settings button bounding box');
            await page.touchscreen.tap(
                headerSettingsBox.x + headerSettingsBox.width / 2,
                headerSettingsBox.y + headerSettingsBox.height / 2,
            );
            await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible', timeout: 10_000 });
            await page.keyboard.press('Escape');
        } finally {
            await context.close();
        }
    });
});
