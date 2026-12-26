import { expect, test } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    applySafeInsets,
    dispatchAndroidBack,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';

// test/ui/android/safeAreaHitbox.spec.ts
// Verifies left-rail, header, and bottom-nav hitboxes and safe-area non-occlusion across
// 1024x768 (tablet touch), 844x390 (phone landscape), and 390x844 (phone portrait) under
// safe-bottom (0/48/56) and safe-left (0/24), plus Settings vs AI destination separation.

test.describe('android-touch: safe-area hitboxes & Settings/AI destination', () => {
    test('tablet 1024x768: rail hitboxes across safe-bottom 0/48/56 and safe-left 0/24, Settings vs AI never swap', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        // Pre-seed legacy localStorage['folia_settings_last_section'] = 'ai' to guard against Settings/AI swap.
        await setupAndroidSession(page, {
            seededSettingsLastSection: 'ai',
            nativeBridge: true,
        });
        await waitForAndroidHome(page, { waitForCard: false });
        await page.getByTestId('android-left-rail').waitFor({ state: 'visible' });

        for (const safeBottom of [0, 48, 56]) {
            for (const safeLeft of [0, 24]) {
                await applySafeInsets(page, { bottom: safeBottom, left: safeLeft });
                const audit = await page.evaluate(([bottomInset, leftInset]) => {
                    const rail = document.querySelector<HTMLElement>('[data-testid="android-left-rail"]');
                    if (!rail) return { ok: false, reason: 'missing rail' };
                    const ids = ['android-rail-ai-btn', 'android-rail-settings-btn'];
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
                                    misses.push({
                                        id,
                                        x: Math.round(x),
                                        y: Math.round(y),
                                        got: hit?.getAttribute?.('data-testid') || hit?.tagName || 'null',
                                    });
                                }
                            }
                        }
                    }

                    const ai = rects['android-rail-ai-btn'];
                    const settings = rects['android-rail-settings-btn'];
                    return {
                        ok: misses.length === 0,
                        misses,
                        settingsLeft: Math.round(settings.left),
                        minAllowedLeft: leftInset,
                        settingsBottom: Math.round(settings.bottom),
                        maxAllowedBottom: window.innerHeight - bottomInset,
                        aiAboveSettings: ai.bottom <= settings.top + 1,
                        aiHeight: Math.round(ai.height),
                        settingsHeight: Math.round(settings.height),
                    };
                }, [safeBottom, safeLeft] as const);

                expect(audit.ok, `1024x768 safeBottom=${safeBottom} safeLeft=${safeLeft} misses=${JSON.stringify(audit.misses)}`).toBe(true);
                expect(audit.settingsLeft).toBeGreaterThanOrEqual(audit.minAllowedLeft ?? 0);
                expect(audit.settingsBottom).toBeLessThanOrEqual(audit.maxAllowedBottom ?? -1);
                expect(audit.aiAboveSettings).toBe(true);
                expect(audit.aiHeight).toBeGreaterThanOrEqual(44);
                expect(audit.settingsHeight).toBeGreaterThanOrEqual(44);
            }
        }

        // Real coordinate tap verification under safe-bottom=56, safe-left=24.
        await applySafeInsets(page, { bottom: 56, left: 24 });

        // 1. Even with 'ai' seeded in localStorage, tapping Settings MUST open general Settings (appearance).
        const settingsBox = await page.getByTestId('android-rail-settings-btn').boundingBox();
        expect(settingsBox).not.toBeNull();
        await page.touchscreen.tap(settingsBox!.x + settingsBox!.width / 2, settingsBox!.y + settingsBox!.height / 2);
        await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached' });

        // 2. Tapping AI MUST open AI Services ('ai') and dismiss via hardware back.
        const aiBox = await page.getByTestId('android-rail-ai-btn').boundingBox();
        expect(aiBox).not.toBeNull();
        await page.touchscreen.tap(aiBox!.x + aiBox!.width / 2, aiBox!.y + aiBox!.height / 2);
        await page.locator('[data-settings-active-section="ai"]').waitFor({ state: 'visible' });
        await dispatchAndroidBack(page);
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached' });

        // 3. Tapping Settings immediately after AI MUST STILL open Settings (appearance), never AI.
        await page.touchscreen.tap(settingsBox!.x + settingsBox!.width / 2, settingsBox!.y + settingsBox!.height - 6);
        await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached' });
    });

    test('phone landscape 844x390: scrollable rail preserves non-shrunk hitboxes across safe-bottom 0/48/56 and safe-left 0/24', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phoneLandscape);
        await setupAndroidSession(page, {
            seededSettingsLastSection: 'ai',
            nativeBridge: true,
        });
        await waitForAndroidHome(page, { waitForCard: false });
        await page.getByTestId('android-left-rail').waitFor({ state: 'visible' });

        for (const safeBottom of [0, 48, 56]) {
            for (const safeLeft of [0, 24]) {
                await applySafeInsets(page, { bottom: safeBottom, left: safeLeft });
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
                        minAllowedLeft: leftInset,
                        settingsBottom: Math.round(setRect.bottom),
                        maxAllowedBottom: window.innerHeight - bottomInset,
                    };
                }, [safeBottom, safeLeft] as const);

                expect(audit.ok, `844x390 safeBottom=${safeBottom} safeLeft=${safeLeft}`).toBe(true);
                expect(audit.aiHeight).toBeGreaterThanOrEqual(44);
                expect(audit.settingsHeight).toBeGreaterThanOrEqual(44);
                expect(audit.settingsLeft).toBeGreaterThanOrEqual(audit.minAllowedLeft ?? 0);
                expect(audit.settingsBottom).toBeLessThanOrEqual(audit.maxAllowedBottom ?? -1);
            }
        }

        // Verify real tap after scrolling rail to bottom under safe-bottom=56, safe-left=24.
        await applySafeInsets(page, { bottom: 56, left: 24 });
        await page.evaluate(() => {
            const rail = document.querySelector<HTMLElement>('[data-testid="android-left-rail"]');
            if (rail) rail.scrollTop = rail.scrollHeight;
        });
        const aiBox = await page.getByTestId('android-rail-ai-btn').boundingBox();
        expect(aiBox).not.toBeNull();
        await page.touchscreen.tap(aiBox!.x + aiBox!.width / 2, aiBox!.y + aiBox!.height / 2);
        await page.locator('[data-settings-active-section="ai"]').waitFor({ state: 'visible' });
        await page.keyboard.press('Escape');
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached' });

        const setBox = await page.getByTestId('android-rail-settings-btn').boundingBox();
        expect(setBox).not.toBeNull();
        await page.touchscreen.tap(setBox!.x + setBox!.width / 2, setBox!.y + setBox!.height / 2);
        await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible' });
        await dispatchAndroidBack(page);
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached' });
    });

    test('phone portrait 390x844: header & bottom nav hitboxes across safe-bottom 0/48/56 and safe-left 0/24', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            seededSettingsLastSection: 'ai',
            nativeBridge: true,
        });
        await waitForAndroidHome(page, { waitForCard: false });
        await page.getByTestId('android-header-settings-btn').waitFor({ state: 'visible' });

        for (const safeBottom of [0, 48, 56]) {
            for (const safeLeft of [0, 24]) {
                await applySafeInsets(page, { bottom: safeBottom, left: safeLeft });
                const audit = await page.evaluate(([bottomInset]) => {
                    const ids = [
                        'android-header-search-btn',
                        'android-header-refresh-btn',
                        'android-header-settings-btn',
                        'android-nav-folia',
                        'android-nav-local',
                        'android-nav-streaming',
                        'android-open-lattice-btn',
                        'android-classic-grid-btn',
                    ];
                    const misses: string[] = [];
                    for (const id of ids) {
                        const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
                        if (!el) {
                            misses.push(`missing:${id}`);
                            continue;
                        }
                        const r = el.getBoundingClientRect();
                        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                        if (!hit || (hit !== el && !el.contains(hit))) {
                            misses.push(`miss:${id}`);
                        }
                    }
                    const navBtn = document.querySelector<HTMLElement>('[data-testid="android-nav-streaming"]')?.getBoundingClientRect();
                    return {
                        ok: misses.length === 0,
                        misses,
                        bottomNavBottom: navBtn ? Math.round(navBtn.bottom) : 9999,
                        maxAllowedBottom: window.innerHeight - bottomInset,
                    };
                }, [safeBottom] as const);

                expect(audit.ok, `390x844 safeBottom=${safeBottom} safeLeft=${safeLeft} ${JSON.stringify(audit.misses)}`).toBe(true);
                expect(audit.bottomNavBottom).toBeLessThanOrEqual(audit.maxAllowedBottom);
            }
        }

        // Tapping header Settings with legacy 'ai' stored MUST open Settings (appearance).
        await applySafeInsets(page, { bottom: 56, left: 24 });
        const headerSettingsBox = await page.getByTestId('android-header-settings-btn').boundingBox();
        expect(headerSettingsBox).not.toBeNull();
        await page.touchscreen.tap(
            headerSettingsBox!.x + headerSettingsBox!.width / 2,
            headerSettingsBox!.y + headerSettingsBox!.height / 2,
        );
        await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible' });
        await dispatchAndroidBack(page);
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached' });
    });
});
