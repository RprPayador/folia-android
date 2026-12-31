import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_FOLD_PRESETS,
    ANDROID_VIEWPORTS,
    applySafeInsets,
    setupAndroidSession,
    waitForAndroidHome,
    wakePlayerHud,
} from './helpers/androidFixtures';

// test/ui/android/playerSubtitleAndToastSafeArea.spec.ts
// Verifies bilingual translation subtitle safe-area positioning and top-anchored `.status-toast-portal`
// collision avoidance across Android phone portrait (390x844), phone landscape (844x390),
// tablet SM-X900 fullscreen lyrics (1480x924), and foldable Tabletop (900x840, safeTop=24px)
// in both dark and daylight themes.

const BILINGUAL_LYRIC = [
    '[00:00.000]Moonlight falls softly on the piano keys',
    '[00:04.500]Wind drifts quietly past the windowpane',
    '[00:09.000]Dim the lamp and let the night speak slowly',
    '[00:13.500]Every unsent letter folds into a paper plane',
].join('\n');

const BILINGUAL_TRANSLATION_LINES = [
    '月光轻轻落在琴键之上',
    '晚风静静拂过窗沿',
    '把灯调暗让夜晚慢慢说话',
    '把没寄出的信折成纸飞机',
] as const;

const BILINGUAL_TRANSLATION = [
    `[00:00.000]${BILINGUAL_TRANSLATION_LINES[0]}`,
    `[00:04.500]${BILINGUAL_TRANSLATION_LINES[1]}`,
    `[00:09.000]${BILINGUAL_TRANSLATION_LINES[2]}`,
    `[00:13.500]${BILINGUAL_TRANSLATION_LINES[3]}`,
].join('\n');

const shouldCaptureShots = process.env.CAPTURE_ANDROID_PLAYER_SHOTS === '1';

async function installBilingualLyricOverride(page: Page): Promise<void> {
    await page.route('**/__folia_source_api/netease/**', async route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        if (ep === '/lyric' || ep === '/lyric/new') {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    code: 200,
                    lrc: { version: 1, lyric: BILINGUAL_LYRIC },
                    tlyric: { version: 1, lyric: BILINGUAL_TRANSLATION },
                }),
            });
        }
        return route.fallback();
    });
}

async function openFirstTrackInPlayer(page: Page): Promise<void> {
    await page.getByTestId('android-collection-card').first().click();
    await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByTestId('android-track-row').first().waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByTestId('android-track-row').first().click();
    await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
}

async function waitForBilingualSubtitle(page: Page): Promise<void> {
    const subtitle = page.locator('[data-testid="player-visual-surface"] [data-visualizer-subtitle-overlay="true"]').first();
    await subtitle.waitFor({ state: 'attached', timeout: 15_000 });
    await expect.poll(async () => {
        return page.evaluate((expectedLines) => {
            const el = document.querySelector<HTMLElement>(
                '[data-testid="player-visual-surface"] [data-visualizer-subtitle-overlay="true"] [data-subtitle-track="translation"]',
            );
            const text = el?.textContent?.trim() ?? '';
            return expectedLines.some(line => text.includes(line)) ? text : '';
        }, [...BILINGUAL_TRANSLATION_LINES]);
    }, { timeout: 15_000 }).not.toBe('');
}

async function triggerPlayerStatusToast(page: Page): Promise<void> {
    const likeBtn = page.locator('[data-testid="android-local-like-btn"], [data-testid="android-cloud-like-btn"]').first();
    await likeBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await likeBtn.click();
    await page.locator('.status-toast-portal .status-toast').first().waitFor({ state: 'visible', timeout: 10_000 });
}

async function measureStageCollisionSnapshot(page: Page) {
    return page.evaluate(() => {
        const toRect = (el: Element | null) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {
                top: Math.round(r.top),
                bottom: Math.round(r.bottom),
                left: Math.round(r.left),
                right: Math.round(r.right),
                width: Math.round(r.width),
                height: Math.round(r.height),
            };
        };
        const intersects = (
            a: ReturnType<typeof toRect>,
            b: ReturnType<typeof toRect>,
        ): boolean => {
            if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
            return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        };

        const subtitleEl = document.querySelector<HTMLElement>('[data-testid="player-visual-surface"] [data-visualizer-subtitle-overlay="true"]');
        const subtitleOpacity = subtitleEl ? Number(getComputedStyle(subtitleEl).opacity) : 0;
        const subtitleRect = toRect(subtitleEl);

        const footerEl = document.querySelector<HTMLElement>('[data-testid="android-player-footer"]');
        const footerControlsEl = footerEl?.firstElementChild instanceof HTMLElement ? footerEl.firstElementChild : footerEl;
        const footerControlsRect = toRect(footerControlsEl);
        const scrubberRect = toRect(document.querySelector('.android-scrubber'));
        const actionBarEl = document.querySelector<HTMLElement>('[data-testid="android-player-bottom-actions"]');
        const actionBarRect = toRect(actionBarEl);
        const tabletopHeaderRect = toRect(document.querySelector('[data-testid="android-tabletop-header"]'));
        const tabletopControlsRect = toRect(document.querySelector('[data-testid="android-tabletop-controls"]'));
        const toastEl = document.querySelector<HTMLElement>('.status-toast-portal .status-toast');
        const toastRect = toRect(toastEl);

        // Verify a bottom action button is still directly clickable when toast is shown.
        const probeActionBtn = actionBarEl?.querySelector<HTMLButtonElement>('button') ?? null;
        let actionBtnClickable = false;
        if (probeActionBtn) {
            const r = probeActionBtn.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            actionBtnClickable = Boolean(hit && (hit === probeActionBtn || probeActionBtn.contains(hit)));
        }

        return {
            stage: document.documentElement.getAttribute('data-android-stage'),
            subtitleOpacity,
            subtitleRect,
            footerControlsRect,
            scrubberRect,
            actionBarRect,
            tabletopHeaderRect,
            tabletopControlsRect,
            toastRect,
            subtitleHitsFooterControls: intersects(subtitleRect, footerControlsRect),
            subtitleHitsScrubber: intersects(subtitleRect, scrubberRect),
            subtitleHitsActionBar: intersects(subtitleRect, actionBarRect),
            subtitleHitsTabletopHeader: intersects(subtitleRect, tabletopHeaderRect),
            subtitleHitsTabletopControls: intersects(subtitleRect, tabletopControlsRect),
            toastHitsActionBar: intersects(toastRect, actionBarRect),
            toastHitsTabletopControls: intersects(toastRect, tabletopControlsRect),
            actionBtnClickable,
        };
    });
}

test.describe('android-touch: player subtitle safe-area & status toast collision contract', () => {
    for (const daylight of [false, true]) {
        const themeLabel = daylight ? 'daylight' : 'dark';

        test(`phone portrait 390x844 (${themeLabel}): subtitle clears footer controls and toast anchors below safe-top`, async ({ page }) => {
            await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
            await setupAndroidSession(page, {
                daylight,
                nativeBridge: { safeTop: 24, safeBottom: 16 },
            });
            await installBilingualLyricOverride(page);
            await waitForAndroidHome(page);
            await openFirstTrackInPlayer(page);
            await applySafeInsets(page, { top: 24, bottom: 16 });
            await wakePlayerHud(page);
            await waitForBilingualSubtitle(page);
            await triggerPlayerStatusToast(page);

            await expect.poll(async () => {
                const snap = await measureStageCollisionSnapshot(page);
                return {
                    stage: snap.stage,
                    subtitleVisible: snap.subtitleOpacity > 0.5,
                    subtitleAboveSafeTop: (snap.subtitleRect?.top ?? 0) >= 24,
                    subtitleHitsFooterControls: snap.subtitleHitsFooterControls,
                    subtitleHitsScrubber: snap.subtitleHitsScrubber,
                    subtitleHitsActionBar: snap.subtitleHitsActionBar,
                    toastBelowSafeTop: (snap.toastRect?.top ?? 0) >= 24,
                    toastHitsActionBar: snap.toastHitsActionBar,
                    actionBtnClickable: snap.actionBtnClickable,
                };
            }, { timeout: 10_000 }).toEqual({
                stage: 'fullscreen',
                subtitleVisible: true,
                subtitleAboveSafeTop: true,
                subtitleHitsFooterControls: false,
                subtitleHitsScrubber: false,
                subtitleHitsActionBar: false,
                toastBelowSafeTop: true,
                toastHitsActionBar: false,
                actionBtnClickable: true,
            });

            if (shouldCaptureShots) {
                await page.screenshot({ path: `/tmp/android-player-phone-portrait-${themeLabel}.png` });
            }
        });

        test(`phone landscape 844x390 (${themeLabel}): subtitle clears compact footer or yields cleanly and toast stays clear of bottom bar`, async ({ page }) => {
            await page.setViewportSize(ANDROID_VIEWPORTS.phoneLandscape);
            await setupAndroidSession(page, {
                daylight,
                nativeBridge: { safeTop: 0, safeBottom: 0 },
            });
            await installBilingualLyricOverride(page);
            await waitForAndroidHome(page);
            await openFirstTrackInPlayer(page);
            await wakePlayerHud(page);
            await waitForBilingualSubtitle(page);
            await triggerPlayerStatusToast(page);

            await expect.poll(async () => {
                const snap = await measureStageCollisionSnapshot(page);
                return {
                    stage: snap.stage,
                    subtitleYielded: snap.subtitleOpacity < 0.05,
                    toastPresent: Boolean(snap.toastRect && snap.toastRect.height > 0),
                    toastHitsActionBar: snap.toastHitsActionBar,
                    actionBtnClickable: snap.actionBtnClickable,
                };
            }, { timeout: 10_000 }).toEqual({
                stage: 'fullscreen',
                subtitleYielded: true,
                toastPresent: true,
                toastHitsActionBar: false,
                actionBtnClickable: true,
            });

            if (shouldCaptureShots) {
                await page.screenshot({ path: `/tmp/android-player-phone-landscape-${themeLabel}.png` });
            }
        });

        test(`tablet SM-X900 1480x924 fullscreen lyrics (${themeLabel}): subtitle clears multi-row footer and toast stays below safe-top`, async ({ page }) => {
            await page.setViewportSize(ANDROID_VIEWPORTS.tabletLargeLandscape);
            await setupAndroidSession(page, {
                daylight,
                nativeBridge: { safeTop: 24, safeBottom: 16 },
            });
            await installBilingualLyricOverride(page);
            await waitForAndroidHome(page);
            await openFirstTrackInPlayer(page);
            await applySafeInsets(page, { top: 24, bottom: 16 });
            await wakePlayerHud(page);

            // Switch tablet landscape from default split-landscape to fullscreen lyrics mode.
            const toggleStageBtn = page.getByTestId('android-stage-mode-toggle');
            await toggleStageBtn.waitFor({ state: 'visible', timeout: 10_000 });
            await toggleStageBtn.click();
            await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'fullscreen');

            await waitForBilingualSubtitle(page);
            await triggerPlayerStatusToast(page);

            await expect.poll(async () => {
                const snap = await measureStageCollisionSnapshot(page);
                return {
                    stage: snap.stage,
                    subtitleVisible: snap.subtitleOpacity > 0.5,
                    subtitleHitsFooterControls: snap.subtitleHitsFooterControls,
                    subtitleHitsScrubber: snap.subtitleHitsScrubber,
                    subtitleHitsActionBar: snap.subtitleHitsActionBar,
                    toastBelowSafeTop: (snap.toastRect?.top ?? 0) >= 24,
                    toastHitsActionBar: snap.toastHitsActionBar,
                    actionBtnClickable: snap.actionBtnClickable,
                };
            }, { timeout: 10_000 }).toEqual({
                stage: 'fullscreen',
                subtitleVisible: true,
                subtitleHitsFooterControls: false,
                subtitleHitsScrubber: false,
                subtitleHitsActionBar: false,
                toastBelowSafeTop: true,
                toastHitsActionBar: false,
                actionBtnClickable: true,
            });

            if (shouldCaptureShots) {
                await page.screenshot({ path: `/tmp/android-player-tablet-fullscreen-${themeLabel}.png` });
            }
        });

        test(`foldable Tabletop 900x840 (${themeLabel}, safeTop=24px): subtitle anchors above fold hinge without piercing safe-top and toast avoids lower deck`, async ({ page }) => {
            await page.setViewportSize(ANDROID_VIEWPORTS.foldableTabletop);
            await setupAndroidSession(page, {
                daylight,
                foldPosture: ANDROID_FOLD_PRESETS.tabletop,
                nativeBridge: {
                    safeTop: 24,
                    safeBottom: 16,
                    foldPosture: ANDROID_FOLD_PRESETS.tabletop,
                },
            });
            await installBilingualLyricOverride(page);
            await waitForAndroidHome(page);
            await openFirstTrackInPlayer(page);
            await applySafeInsets(page, { top: 24, bottom: 16 });
            await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'tabletop');
            await waitForBilingualSubtitle(page);
            await triggerPlayerStatusToast(page);

            await expect.poll(async () => {
                const snap = await measureStageCollisionSnapshot(page);
                return {
                    stage: snap.stage,
                    subtitleVisible: snap.subtitleOpacity > 0.5,
                    subtitleBelowSafeTop: (snap.subtitleRect?.top ?? 0) >= 24,
                    subtitleAboveFoldHinge: (snap.subtitleRect?.bottom ?? 9999) <= ANDROID_FOLD_PRESETS.tabletop.top,
                    subtitleHitsTabletopHeader: snap.subtitleHitsTabletopHeader,
                    subtitleHitsTabletopControls: snap.subtitleHitsTabletopControls,
                    toastBelowSafeTop: (snap.toastRect?.top ?? 0) >= 24,
                    toastHitsTabletopControls: snap.toastHitsTabletopControls,
                    toastHitsActionBar: snap.toastHitsActionBar,
                    actionBtnClickable: snap.actionBtnClickable,
                };
            }, { timeout: 10_000 }).toEqual({
                stage: 'tabletop',
                subtitleVisible: true,
                subtitleBelowSafeTop: true,
                subtitleAboveFoldHinge: true,
                subtitleHitsTabletopHeader: false,
                subtitleHitsTabletopControls: false,
                toastBelowSafeTop: true,
                toastHitsTabletopControls: false,
                toastHitsActionBar: false,
                actionBtnClickable: true,
            });

            if (shouldCaptureShots) {
                await page.screenshot({ path: `/tmp/android-player-tabletop-${themeLabel}.png` });
            }
        });
    }
});
