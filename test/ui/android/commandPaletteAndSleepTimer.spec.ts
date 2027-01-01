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

    const matrixCases = [
        { name: 'phonePortrait-dark (390x844)', viewport: ANDROID_VIEWPORTS.phonePortrait, daylight: false },
        { name: 'phonePortrait-daylight (390x844)', viewport: ANDROID_VIEWPORTS.phonePortrait, daylight: true },
        { name: 'phoneLandscape-daylight (844x390)', viewport: ANDROID_VIEWPORTS.phoneLandscape, daylight: true },
        { name: 'tabletLargeLandscape-dark (1480x924)', viewport: ANDROID_VIEWPORTS.tabletLargeLandscape, daylight: false },
        { name: 'tabletPortrait-daylight (924x1480)', viewport: ANDROID_VIEWPORTS.tabletPortrait, daylight: true },
    ] as const;

    for (const item of matrixCases) {
        test(`${item.name}: opaque surface, >=44px touch targets, 2-item pinned row, hidden Run hint & sleep timer UX`, async ({ page }) => {
            const parseRgba = (raw: string): [number, number, number, number] | null => {
                const srgbMatch = raw.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i);
                if (srgbMatch) {
                    const alphaRaw = srgbMatch[4];
                    const a = alphaRaw === undefined
                        ? 1
                        : alphaRaw.endsWith('%')
                            ? Number(alphaRaw.slice(0, -1)) / 100
                            : Number(alphaRaw);
                    return [
                        Math.round(Number(srgbMatch[1]) * 255),
                        Math.round(Number(srgbMatch[2]) * 255),
                        Math.round(Number(srgbMatch[3]) * 255),
                        a,
                    ];
                }
                const match = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)/i);
                if (!match) return null;
                const r = Number(match[1]);
                const g = Number(match[2]);
                const b = Number(match[3]);
                const alphaRaw = match[4];
                const a = alphaRaw === undefined
                    ? 1
                    : alphaRaw.endsWith('%')
                        ? Number(alphaRaw.slice(0, -1)) / 100
                        : Number(alphaRaw);
                return [r, g, b, a];
            };

            const relativeLuminance = (r: number, g: number, b: number): number => {
                const toLinear = (channel: number) => {
                    const s = channel / 255;
                    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                };
                return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
            };

            const contrastRatio = (fg: [number, number, number], bg: [number, number, number]): number => {
                const l1 = relativeLuminance(fg[0], fg[1], fg[2]);
                const l2 = relativeLuminance(bg[0], bg[1], bg[2]);
                const lighter = Math.max(l1, l2);
                const darker = Math.min(l1, l2);
                return (lighter + 0.05) / (darker + 0.05);
            };

            await page.setViewportSize(item.viewport);
            await setupAndroidSession(page, {
                daylight: item.daylight,
                language: 'zh-CN',
                nativeBridge: { safeTop: 28, safeBottom: 20, safeLeft: 0, safeRight: 0 },
            });
            await page.addInitScript(() => {
                localStorage.setItem('command_palette_pinned_commands_v1', JSON.stringify(['playback-prev', 'playback-next', null]));
            });
            await waitForAndroidHome(page);

            await openCommandPalette(page);
            const panel = page.getByTestId('command-palette-panel');
            const pinnedRow = page.getByTestId('command-palette-pinned-row');
            await expect(pinnedRow).toBeVisible();
            await expect.poll(async () => page.evaluate(() => {
                const panelEl = document.querySelector('[data-testid="command-palette-panel"]');
                const animated = panelEl?.parentElement;
                if (!animated) return 'missing';
                const { transform } = getComputedStyle(animated);
                return transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)' ? 'rest' : transform;
            }), { timeout: 5_000 }).toBe('rest');

            const surfaceMetrics = await page.evaluate(() => {
                const panelEl = document.querySelector<HTMLElement>('[data-testid="command-palette-panel"]');
                const pinnedBtn = document.querySelector<HTMLElement>('[data-testid="command-palette-pinned-row"] button');
                const showAllBtn = document.querySelector<HTMLElement>('[data-palette-action="show-all"]');
                const closeBtn = document.querySelector<HTMLElement>('[data-palette-action="close"]');
                const runHint = Array.from(document.querySelectorAll('[data-testid="command-palette-body"] [role="option"] div'))
                    .some(el => el.textContent?.trim() === '执行' || el.textContent?.trim() === 'Run');
                return {
                    panelBg: panelEl ? getComputedStyle(panelEl).backgroundColor : '',
                    pinnedBg: pinnedBtn ? getComputedStyle(pinnedBtn).backgroundColor : '',
                    showAllRect: showAllBtn?.getBoundingClientRect() ?? null,
                    closeRect: closeBtn?.getBoundingClientRect() ?? null,
                    pinnedRect: pinnedBtn?.getBoundingClientRect() ?? null,
                    hasRunHint: runHint,
                };
            });

            const panelRgba = parseRgba(surfaceMetrics.panelBg);
            const pinnedRgba = parseRgba(surfaceMetrics.pinnedBg);
            expect(panelRgba, `${item.name}: panel bg should parse (${surfaceMetrics.panelBg})`).not.toBeNull();
            expect(pinnedRgba, `${item.name}: pinned bg should parse (${surfaceMetrics.pinnedBg})`).not.toBeNull();
            expect(panelRgba?.[3] ?? 0, `${item.name}: panel alpha >= 0.9`).toBeGreaterThanOrEqual(0.9);
            expect(pinnedRgba?.[3] ?? 0, `${item.name}: pinned alpha >= 0.9`).toBeGreaterThanOrEqual(0.9);
            expect(surfaceMetrics.hasRunHint, `${item.name}: touch should hide desktop Run hint`).toBe(false);
            expect(surfaceMetrics.showAllRect?.height ?? 0).toBeGreaterThanOrEqual(44);
            expect(surfaceMetrics.showAllRect?.width ?? 0).toBeGreaterThanOrEqual(44);
            expect(surfaceMetrics.closeRect?.height ?? 0).toBeGreaterThanOrEqual(44);
            expect(surfaceMetrics.closeRect?.width ?? 0).toBeGreaterThanOrEqual(44);
            expect(surfaceMetrics.pinnedRect?.height ?? 0).toBeGreaterThanOrEqual(44);

            // Verify 2-item pinned row has 2 dynamic columns without empty slots or text clipping on 390x844 portrait.
            if (item.name.startsWith('phonePortrait-dark')) {
                await expect(pinnedRow).toHaveAttribute('data-pinned-columns', '2');
                const pinnedCheck = await page.evaluate(() => {
                    const row = document.querySelector<HTMLElement>('[data-testid="command-palette-pinned-row"]');
                    const buttons = Array.from(row?.querySelectorAll('button') ?? []);
                    const emptySlots = Array.from(row?.querySelectorAll('div[aria-hidden="true"]') ?? []);
                    const clipped = buttons.some(btn => {
                        const label = btn.querySelector('span');
                        return label ? label.scrollWidth > label.clientWidth + 1 : false;
                    });
                    return { buttonCount: buttons.length, emptySlotCount: emptySlots.length, clipped };
                });
                expect(pinnedCheck.buttonCount).toBe(2);
                expect(pinnedCheck.emptySlotCount).toBe(0);
                expect(pinnedCheck.clipped).toBe(false);
            }

            // Verify back-to-search button touch target >= 44px.
            await page.locator('[data-palette-action="show-all"]').click();
            const backBtn = page.locator('[data-palette-action="back-to-search"]');
            await expect(backBtn).toBeVisible();
            const backBox = await backBtn.boundingBox();
            expect(backBox?.height ?? 0).toBeGreaterThanOrEqual(44);
            expect(backBox?.width ?? 0).toBeGreaterThanOrEqual(44);
            await backBtn.click();

            // Verify Sleep Timer command copy, presets, touch targets, daylight contrast, and syntax hints overflow.
            if (item.name.startsWith('phonePortrait-daylight')) {
                await queryCommandPalette(page, '睡眠定时');
                const sleepOption = page.locator('[data-testid="command-palette-body"] [role="option"]').filter({ hasText: '睡眠定时' }).first();
                await expect(sleepOption).toBeVisible();
                const optionText = await sleepOption.innerText();
                expect(optionText).not.toContain('桌面端');
                expect(optionText).not.toContain('desktop');
                await sleepOption.click();

                await expect(page.getByTestId('sleep-timer-control')).toBeVisible();
                await expect(page.locator('[data-testid="command-palette-panel"] input').first()).toHaveAttribute('placeholder', '分钟 / --on');

                const clearBox = await page.locator('[data-palette-action="clear-active"]').boundingBox();
                expect(clearBox?.height ?? 0).toBeGreaterThanOrEqual(44);
                expect(clearBox?.width ?? 0).toBeGreaterThanOrEqual(44);

                const toggleHitboxLocator = page.getByTestId('sleep-timer-toggle-hitbox');
                const toggleHitbox = await toggleHitboxLocator.boundingBox();
                expect(toggleHitbox?.height ?? 0).toBeGreaterThanOrEqual(44);
                expect(toggleHitbox?.width ?? 0).toBeGreaterThanOrEqual(44);

                const hoursInput = page.getByLabel('小时');
                const minutesInput = page.getByLabel('分钟');
                expect((await hoursInput.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
                expect((await minutesInput.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

                // Preset buttons: all >= 44px tall and clicking 30 min arms timer + shows readable countdown.
                for (const preset of [15, 30, 45, 60]) {
                    const presetBtn = page.locator(`[data-sleep-timer-preset="${preset}"]`);
                    await expect(presetBtn).toBeVisible();
                    expect((await presetBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
                }
                await page.locator('[data-sleep-timer-preset="30"]').click();
                await expect(page.locator('[data-sleep-timer-preset="30"]')).toHaveAttribute('aria-pressed', 'true');
                await expect(page.getByTestId('sleep-timer-hint')).toHaveAttribute('data-hint-state', 'countdown');

                // Clicking the outer 44x44 hitbox label padding must toggle the inner switch.
                const sleepSwitch = toggleHitboxLocator.locator('[role="switch"]');
                await expect(sleepSwitch).toHaveAttribute('aria-checked', 'true');
                await toggleHitboxLocator.click({ position: { x: 4, y: 4 } });
                await expect(sleepSwitch).toHaveAttribute('aria-checked', 'false');
                await toggleHitboxLocator.click({ position: { x: 4, y: 4 } });
                await expect(sleepSwitch).toHaveAttribute('aria-checked', 'true');

                // Daylight error contrast >= 4.5:1 when typing illegal option `--foo`.
                await queryCommandPalette(page, '--foo');
                await expect(page.getByTestId('sleep-timer-hint')).toHaveAttribute('data-hint-state', 'error');
                const errorColors = await page.evaluate(() => {
                    const resolveCssColor = (cssColor: string): [number, number, number, number] | null => {
                        const canvas = document.createElement('canvas');
                        canvas.width = 1;
                        canvas.height = 1;
                        const ctx = canvas.getContext('2d');
                        if (!ctx) return null;
                        ctx.clearRect(0, 0, 1, 1);
                        ctx.fillStyle = cssColor;
                        ctx.fillRect(0, 0, 1, 1);
                        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
                        return [r, g, b, a / 255];
                    };
                    const hintEl = document.querySelector<HTMLElement>('[data-testid="sleep-timer-hint"]');
                    const panelEl = document.querySelector<HTMLElement>('[data-testid="command-palette-panel"]');
                    const fg = hintEl ? getComputedStyle(hintEl).color : '';
                    const bg = panelEl ? getComputedStyle(panelEl).backgroundColor : '';
                    return {
                        fg,
                        bg,
                        fgRgba: fg ? resolveCssColor(fg) : null,
                        bgRgba: bg ? resolveCssColor(bg) : null,
                    };
                });
                expect(errorColors.fgRgba).not.toBeNull();
                expect(errorColors.bgRgba).not.toBeNull();
                if (errorColors.fgRgba && errorColors.bgRgba) {
                    const ratio = contrastRatio(
                        [errorColors.fgRgba[0], errorColors.fgRgba[1], errorColors.fgRgba[2]],
                        [errorColors.bgRgba[0], errorColors.bgRgba[1], errorColors.bgRgba[2]],
                    );
                    expect(ratio, `daylight error contrast (${errorColors.fg} on ${errorColors.bg}) >= 4.5`).toBeGreaterThanOrEqual(4.5);
                }

                // Expanding `--` syntax hints must not cause vertical overflow in 390x844 portrait.
                await queryCommandPalette(page, '--');
                await expect(page.getByTestId('command-palette-syntax-hints')).toBeVisible();
                const overflowCheck = await page.evaluate(() => {
                    const bodyEl = document.querySelector<HTMLElement>('[data-testid="command-palette-body"]');
                    return {
                        scrollHeight: bodyEl?.scrollHeight ?? 0,
                        clientHeight: bodyEl?.clientHeight ?? 0,
                    };
                });
                expect(overflowCheck.scrollHeight).toBeLessThanOrEqual(overflowCheck.clientHeight + 2);
            }

            await page.locator('[data-palette-action="close"]').click();
            await expect(panel).toHaveCount(0);
        });
    }

    test('debounced command-palette-live-status announces match counts and empty state without moving focus', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            language: 'zh-CN',
            nativeBridge: { safeTop: 44, safeBottom: 24, immersiveCutoutTop: 34 },
        });
        await waitForAndroidHome(page);

        await openCommandPalette(page);
        const input = page.locator('[data-testid="command-palette-panel"] input').first();
        const liveStatus = page.getByTestId('command-palette-live-status');
        await expect(liveStatus).toHaveAttribute('role', 'status');
        await expect(liveStatus).toHaveAttribute('aria-live', 'polite');

        // Focus input before typing; matching query announces result count after debounce while keeping focus inside the input.
        await input.click();
        await expect(input).toBeFocused();
        await input.fill('睡眠定时');
        await expect(liveStatus).not.toHaveText('');
        await expect(liveStatus).toContainText(/\d+/);
        await expect(input).toBeFocused();

        // Zero-match query announces empty state after debounce without moving focus.
        await input.fill('zzz-no-such-command-android-regression');
        await expect(page.locator('[data-testid="command-palette-body"] [role="option"]')).toHaveCount(0);
        await expect(liveStatus).not.toHaveText('');
        await expect(liveStatus).not.toContainText(/\d+/);
        await expect(input).toBeFocused();

        // Clearing query resets the live region text to empty while focus remains on the input.
        await input.fill('');
        await expect(liveStatus).toHaveText('');
        await expect(input).toBeFocused();
    });
});
