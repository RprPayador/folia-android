import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    clearNativeCalls,
    dispatchAndroidBack,
    emitNativeSleepTimerExpired,
    getLatestImmersiveModeEnabled,
    getLatestScheduledSleepTimer,
    getNativeListenerCount,
    getSleepTimerCalls,
    setupAndroidSession,
    waitForAndroidHome,
    wakePlayerHud,
} from './helpers/androidFixtures';

// test/ui/android/commandPaletteAndSleepTimer.spec.ts
// Verifies Command Palette Android platform command filtering, manual immersive toggle state machine,
// safe-area & dvh geometry across phonePortrait / phoneLandscape / tabletTouch viewports,
// and native sleep timer scheduling, cancellation, token matching, and expiry recovery.

async function openCommandPalette(page: Page): Promise<void> {
    await page.keyboard.press('Control+k');
    await page.getByTestId('command-palette-panel').waitFor({ state: 'visible', timeout: 15_000 });
}

async function queryCommandPalette(page: Page, query: string): Promise<void> {
    const input = page.locator('[data-testid="command-palette-panel"] input').first();
    await input.waitFor({ state: 'visible', timeout: 10_000 });
    await input.fill(query);
}

test.describe('android-touch: command palette Android mode, safe-area dvh & native sleep timer', () => {
    const viewportCases = [
        {
            name: 'phonePortrait (390x844)',
            viewport: ANDROID_VIEWPORTS.phonePortrait,
            insets: { safeTop: 44, safeBottom: 24, safeLeft: 0, safeRight: 0, immersiveCutoutTop: 34 },
        },
        {
            name: 'phoneLandscape (844x390)',
            viewport: ANDROID_VIEWPORTS.phoneLandscape,
            insets: { safeTop: 12, safeBottom: 16, safeLeft: 44, safeRight: 20, immersiveCutoutTop: 0 },
        },
        {
            name: 'tabletTouch (1024x768)',
            viewport: ANDROID_VIEWPORTS.tabletTouch,
            insets: { safeTop: 28, safeBottom: 20, safeLeft: 16, safeRight: 16, immersiveCutoutTop: 24 },
        },
    ] as const;

    for (const testCase of viewportCases) {
        test(`${testCase.name}: Android platform filtering, safe-area dvh geometry & fullscreen immersive toggle`, async ({ page }) => {
            await page.setViewportSize(testCase.viewport);
            await setupAndroidSession(page, {
                nativeBridge: testCase.insets,
            });
            await waitForAndroidHome(page);

            // Wait for initial native immersive handshake to settle on Home (false).
            await expect(page.locator('html')).toHaveAttribute('data-android-app', 'true');

            await openCommandPalette(page);
            const panel = page.getByTestId('command-palette-panel');
            const body = page.getByTestId('command-palette-body');
            await expect(body).toBeVisible();

            // 1. Safe-area & dvh geometry bounds: panel and body must stay inside viewport + safe-area insets.
            const geometry = await page.evaluate(() => {
                const frameEl = document.querySelector<HTMLElement>('[data-palette-frame="standard"]');
                const panelEl = document.querySelector<HTMLElement>('[data-testid="command-palette-panel"]');
                const bodyEl = document.querySelector<HTMLElement>('[data-testid="command-palette-body"]');
                if (!frameEl || !panelEl || !bodyEl) {
                    return null;
                }
                const panelRect = panelEl.getBoundingClientRect();
                const bodyRect = bodyEl.getBoundingClientRect();
                const frameCs = getComputedStyle(frameEl);
                return {
                    innerWidth: window.innerWidth,
                    innerHeight: window.innerHeight,
                    framePaddingTop: Number.parseFloat(frameCs.paddingTop) || 0,
                    framePaddingLeft: Number.parseFloat(frameCs.paddingLeft) || 0,
                    framePaddingRight: Number.parseFloat(frameCs.paddingRight) || 0,
                    framePaddingBottom: Number.parseFloat(frameCs.paddingBottom) || 0,
                    panelTop: panelRect.top,
                    panelBottom: panelRect.bottom,
                    panelLeft: panelRect.left,
                    panelRight: panelRect.right,
                    panelHeight: panelRect.height,
                    bodyHeight: bodyRect.height,
                    bodyBottom: bodyRect.bottom,
                };
            });

            expect(geometry).not.toBeNull();
            if (!geometry) return;

            expect(geometry.panelTop).toBeGreaterThanOrEqual(testCase.insets.safeTop + 15);
            expect(geometry.panelLeft).toBeGreaterThanOrEqual(testCase.insets.safeLeft + 15);
            expect(geometry.panelRight).toBeLessThanOrEqual(geometry.innerWidth - testCase.insets.safeRight - 15);
            expect(geometry.panelBottom).toBeLessThanOrEqual(geometry.innerHeight - testCase.insets.safeBottom + 1);
            expect(geometry.bodyHeight).toBeGreaterThan(0);
            expect(geometry.bodyBottom).toBeLessThanOrEqual(geometry.panelBottom + 1);

            // 2. Android platform command availability: desktop/web-only commands must be filtered out.
            const paletteOptions = page.locator('[data-testid="command-palette-body"] [role="option"]');
            await queryCommandPalette(page, 'output device');
            await expect(paletteOptions).toHaveCount(0);

            await queryCommandPalette(page, 'stage mode');
            await expect(paletteOptions).toHaveCount(0);

            // 3. Fullscreen command is available on Android and drives setImmersiveMode via manual override.
            await clearNativeCalls(page);
            await queryCommandPalette(page, 'immersive');
            const fullscreenOption = page.locator('[data-testid="command-palette-body"] [role="option"]').first();
            await expect(fullscreenOption).toBeVisible();
            await fullscreenOption.click();

            // Palette closes and Home enters manual immersive mode (`enabled: true`).
            await expect(panel).toHaveCount(0);
            await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(true);
            await expect(page.locator('html')).toHaveAttribute('data-android-immersive', 'true');

            // Re-open palette (transient overlay temporarily yields immersive -> false), then toggle fullscreen off.
            await openCommandPalette(page);
            await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(false);

            await queryCommandPalette(page, 'immersive');
            await page.locator('[data-testid="command-palette-body"] [role="option"]').first().click();
            await expect(panel).toHaveCount(0);

            // Manual override clears back to Home default (`enabled: false`).
            await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(false);
            await expect(page.locator('html')).toHaveAttribute('data-android-immersive', 'false');
        });
    }

    test('native sleep timer lifecycle: schedule, manual cancel, mismatched token ignored & matching expiry pauses playback without redundant cancel', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            nativeBridge: { safeTop: 44, safeBottom: 24, immersiveCutoutTop: 34 },
        });
        await waitForAndroidHome(page);

        // Start playback so we can verify pause on sleep timer expiry.
        await page.getByTestId('android-collection-card').first().click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 20_000 });
        await page.getByTestId('android-track-row').first().waitFor({ state: 'visible', timeout: 20_000 });
        await page.getByTestId('android-track-row').first().click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
        await wakePlayerHud(page);

        // Confirm audio is playing (toggle-play button aria-label is "暂停").
        const playToggleBtn = page.getByTestId('android-player-toggle-play');
        await expect.poll(async () => playToggleBtn.getAttribute('aria-label'), { timeout: 10_000 }).toBe('暂停');

        await clearNativeCalls(page);

        // 1. Arm sleep timer for 15 minutes via command palette.
        await openCommandPalette(page);
        await queryCommandPalette(page, '睡眠定时');
        const sleepOption = page.locator('[data-testid="command-palette-body"] [role="option"]').first();
        await expect(sleepOption).toBeVisible();
        await sleepOption.click();

        const beforeArmMs = Date.now();
        await queryCommandPalette(page, '15');
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('command-palette-panel')).toHaveCount(0);

        await expect.poll(() => getLatestScheduledSleepTimer(page), { timeout: 10_000 }).not.toBeNull();
        const firstSchedule = await getLatestScheduledSleepTimer(page);
        expect(firstSchedule).not.toBeNull();
        if (!firstSchedule) return;
        expect(firstSchedule.token).toMatch(/^sleep-/);
        expect(firstSchedule.deadlineMs).toBeGreaterThanOrEqual(beforeArmMs + 14 * 60 * 1000);
        expect(firstSchedule.deadlineMs).toBeLessThanOrEqual(beforeArmMs + 16 * 60 * 1000);
        await expect.poll(() => getNativeListenerCount(page, 'sleepTimerExpired'), { timeout: 10_000 }).toBe(1);

        // 2. Manually cancel sleep timer via `--off` and verify cancelSleepTimer + listener cleanup.
        const cancelCountBeforeManual = (await getSleepTimerCalls(page)).cancelCount;
        await openCommandPalette(page);
        await queryCommandPalette(page, '睡眠定时');
        await page.locator('[data-testid="command-palette-body"] [role="option"]').first().click();
        await queryCommandPalette(page, '--off');
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('command-palette-panel')).toHaveCount(0);

        await expect.poll(async () => (await getSleepTimerCalls(page)).cancelCount, { timeout: 10_000 })
            .toBeGreaterThan(cancelCountBeforeManual);
        await expect.poll(() => getNativeListenerCount(page, 'sleepTimerExpired'), { timeout: 10_000 }).toBe(0);

        // 3. Re-arm sleep timer for 10 minutes, verify stale token is ignored, then fire matching token.
        await clearNativeCalls(page);
        await openCommandPalette(page);
        await queryCommandPalette(page, '睡眠定时');
        await page.locator('[data-testid="command-palette-body"] [role="option"]').first().click();
        await queryCommandPalette(page, '10');
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('command-palette-panel')).toHaveCount(0);

        await expect.poll(() => getLatestScheduledSleepTimer(page), { timeout: 10_000 }).not.toBeNull();
        const secondSchedule = await getLatestScheduledSleepTimer(page);
        expect(secondSchedule).not.toBeNull();
        if (!secondSchedule) return;
        expect(secondSchedule.token).not.toBe(firstSchedule.token);
        await expect.poll(() => getNativeListenerCount(page, 'sleepTimerExpired'), { timeout: 10_000 }).toBe(1);

        const cancelCountBeforeExpiry = (await getSleepTimerCalls(page)).cancelCount;

        // Mismatched token must be ignored (playback stays playing and listener stays attached).
        const invokedMismatched = await emitNativeSleepTimerExpired(page, {
            token: 'sleep-stale-token-mismatch',
            deadlineMs: secondSchedule.deadlineMs,
            firedAtMs: Date.now(),
        });
        expect(invokedMismatched).toBe(1);
        await wakePlayerHud(page);
        await expect(playToggleBtn).toHaveAttribute('aria-label', '暂停');
        await expect.poll(() => getNativeListenerCount(page, 'sleepTimerExpired')).toBe(1);

        // Matching token triggers native expiry -> playback pauses, listener removed, no redundant cancelSleepTimer.
        const invokedMatching = await emitNativeSleepTimerExpired(page, {
            token: secondSchedule.token,
            deadlineMs: secondSchedule.deadlineMs,
            firedAtMs: Date.now(),
        });
        expect(invokedMatching).toBe(1);

        await wakePlayerHud(page);
        await expect.poll(async () => playToggleBtn.getAttribute('aria-label'), { timeout: 10_000 }).toBe('播放');
        await expect.poll(() => getNativeListenerCount(page, 'sleepTimerExpired'), { timeout: 10_000 }).toBe(0);

        // Native expiry already cleared the native timer on the Kotlin side; JS must not redundantly call cancelSleepTimer
        // during the expired branch (note: the subsequent disabled-state effect calls cancelNativeSleepTimer('disabled')
        // at most once, whereas cleanup skips cancelNativeSleepTimer('cleanup') because `expired === true`).
        const callsAfterExpiry = await getSleepTimerCalls(page);
        expect(callsAfterExpiry.cancelCount - cancelCountBeforeExpiry).toBeLessThanOrEqual(1);

        // Verify UI sleep timer control reflects disabled state.
        await openCommandPalette(page);
        await queryCommandPalette(page, '睡眠定时');
        await page.locator('[data-testid="command-palette-body"] [role="option"]').first().click();
        await expect(page.getByText('开启后开始倒计时')).toBeVisible();
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('command-palette-panel')).toHaveCount(0);
    });
});
