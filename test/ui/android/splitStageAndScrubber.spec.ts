import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    setupAndroidSession,
    waitForAndroidHome,
    wakePlayerHud,
    wakePlayerHudAndClick,
} from './helpers/androidFixtures';

// test/ui/android/splitStageAndScrubber.spec.ts
// Verifies tablet landscape split-stage 3.5s idle hide & touch-wake anti-passthrough,
// split <-> fullscreen toggle with 220ms exit-window inert isolation, AndroidScrubber
// pointer drag & out-of-bounds pointerup/pointercancel release without focus stickiness,
// visualizer safe-area zero-overlap geometry, compact split scroll stack (<720px height),
// and tablet portrait fullscreen default.

const SPLIT_IDLE_ADVANCE_MS = 3800;
const FULLSCREEN_EXIT_ADVANCE_MS = 260;

async function openFirstTrackInPlayer(page: Page): Promise<void> {
    await page.getByTestId('android-collection-card').first().click();
    await page.getByTestId('android-collection-detail').waitFor({ state: 'visible' });
    await page.getByTestId('android-track-row').first().waitFor({ state: 'visible' });
    await page.getByTestId('android-track-row').first().click();
    await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
}

const SPLIT_CONTROL_TEST_IDS = [
    'android-split-top-bar',
    'android-split-like-row',
    'android-split-transport',
    'android-split-action-bar',
] as const;

async function inspectSplitLeftPanel(page: Page) {
    return page.evaluate((controlTestIds) => {
        const root = document.documentElement;
        const aside = document.querySelector<HTMLElement>('[data-testid="android-split-stage-left"]');
        if (!aside) {
            return {
                stage: root.getAttribute('data-android-stage'),
                present: false,
                splitIdle: null,
                compactSplit: null,
                inert: null,
                ariaHidden: null,
                opacity: null,
                pointerEvents: null,
                visibility: null,
                backgroundColor: null,
                cover: null,
                title: null,
                subtitle: null,
                controls: [] as Array<{
                    testId: string;
                    opacity: string | null;
                    pointerEvents: string | null;
                    inert: boolean;
                    ariaHidden: string | null;
                    idleHidden: string | null;
                }>,
                backHitLandsOnButton: false,
                backPointerEvents: null,
            };
        }

        const asideStyle = getComputedStyle(aside);
        const readInfoNode = (el: HTMLElement | null) => {
            if (!el) return null;
            return {
                opacity: getComputedStyle(el).opacity,
                inert: el.inert || Boolean(el.closest('[inert]')),
                ariaHidden: el.closest('[aria-hidden="true"]') ? 'true' : null,
            };
        };
        const controls = controlTestIds.map(testId => {
            const el = aside.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
            if (!el) {
                return {
                    testId,
                    opacity: null,
                    pointerEvents: null,
                    inert: false,
                    ariaHidden: null,
                    idleHidden: null,
                };
            }
            const style = getComputedStyle(el);
            return {
                testId,
                opacity: style.opacity,
                pointerEvents: style.pointerEvents,
                inert: el.inert || el.hasAttribute('inert'),
                ariaHidden: el.getAttribute('aria-hidden'),
                idleHidden: el.getAttribute('data-idle-hidden'),
            };
        });
        const backBtn = aside.querySelector<HTMLElement>('[data-testid="android-player-back"]');
        let backHitLandsOnButton = false;
        let backPointerEvents: string | null = null;
        if (backBtn) {
            const rect = backBtn.getBoundingClientRect();
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            const inViewport = cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight;
            const topHit = inViewport ? document.elementFromPoint(cx, cy) : null;
            backHitLandsOnButton = Boolean(topHit && (topHit === backBtn || backBtn.contains(topHit)));
            backPointerEvents = getComputedStyle(backBtn).pointerEvents;
        }

        return {
            stage: root.getAttribute('data-android-stage'),
            present: true,
            splitIdle: aside.getAttribute('data-split-idle'),
            compactSplit: aside.getAttribute('data-compact-split'),
            inert: aside.inert || aside.hasAttribute('inert'),
            ariaHidden: aside.getAttribute('aria-hidden'),
            opacity: asideStyle.opacity,
            pointerEvents: asideStyle.pointerEvents,
            visibility: asideStyle.visibility,
            backgroundColor: asideStyle.backgroundColor,
            cover: readInfoNode(aside.querySelector<HTMLElement>('.android-cover-frame')),
            title: readInfoNode(aside.querySelector<HTMLElement>('h2')),
            subtitle: readInfoNode(aside.querySelector<HTMLElement>('.android-player-subtitle')),
            controls,
            backHitLandsOnButton,
            backPointerEvents,
        };
    }, SPLIT_CONTROL_TEST_IDS);
}

async function inspectFullscreenHud(page: Page) {
    return page.evaluate(() => {
        const readBar = (testId: string) => {
            const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
            if (!el) return null;
            const firstBtn = el.querySelector<HTMLElement>('button');
            const style = getComputedStyle(el);
            return {
                hudExiting: el.getAttribute('data-hud-exiting'),
                inert: el.inert || el.hasAttribute('inert'),
                ariaHidden: el.getAttribute('aria-hidden'),
                pointerEvents: style.pointerEvents,
                backgroundColor: style.backgroundColor,
                backgroundImage: style.backgroundImage,
                firstButtonPointerEvents: firstBtn ? getComputedStyle(firstBtn).pointerEvents : null,
            };
        };

        return {
            stage: document.documentElement.getAttribute('data-android-stage'),
            header: readBar('android-player-header'),
            footer: readBar('android-player-footer'),
        };
    });
}

async function measureSplitSafeAreaGeometry(page: Page) {
    const leftBox = await page.getByTestId('android-split-stage-left').boundingBox();
    const safeAreaLocator = page.locator('[data-testid="player-visual-surface"] [data-visualizer-safe-area="true"]').first();
    await safeAreaLocator.waitFor({ state: 'attached', timeout: 15_000 });
    const safeBox = await safeAreaLocator.boundingBox();
    return { leftBox, safeBox };
}

test.describe('android-touch: split-stage idle, mode toggle, scrubber & viewport boundaries', () => {
    for (const [label, viewport] of [
        ['tablet 1024x768', ANDROID_VIEWPORTS.tabletTouch],
        ['tablet large landscape 1480x924', ANDROID_VIEWPORTS.tabletLargeLandscape],
    ] as const) {
        test(`${label}: split-stage 3.5s idle hide blocks clicks, touch wake restores controls, and safe area has zero overlap`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await setupAndroidSession(page, { nativeBridge: true });
            await page.clock.install();
            await waitForAndroidHome(page);

            await openFirstTrackInPlayer(page);

            // Confirm split-landscape stage is active and left panel is interactive and transparent.
            await expect.poll(async () => {
                const snap = await inspectSplitLeftPanel(page);
                return {
                    stage: snap.stage,
                    splitIdle: snap.splitIdle,
                    inert: snap.inert,
                    ariaHidden: snap.ariaHidden,
                    backgroundColor: snap.backgroundColor,
                    backHitLandsOnButton: snap.backHitLandsOnButton,
                };
            }, { timeout: 10_000 }).toEqual({
                stage: 'split-landscape',
                splitIdle: 'false',
                inert: false,
                ariaHidden: null,
                backgroundColor: 'rgba(0, 0, 0, 0)',
                backHitLandsOnButton: true,
            });

            // Verify right visualizer safe-area has zero horizontal overlap with the 42% left panel.
            await expect.poll(async () => {
                const { leftBox, safeBox } = await measureSplitSafeAreaGeometry(page);
                if (!leftBox || !safeBox) return false;
                const leftRightEdge = leftBox.x + leftBox.width;
                return leftBox.width > 0 && safeBox.width > 0 && safeBox.x >= leftRightEdge - 1;
            }, { timeout: 10_000 }).toBe(true);

            // Record cover vertical position before idle to verify zero vertical layout shift (< 1px).
            const coverLocator = page.locator('[data-testid="android-split-stage-left"] .android-cover-frame');
            const activeCoverBox = await coverLocator.boundingBox();
            expect(activeCoverBox).not.toBeNull();

            // Deterministically advance past 3500ms idle threshold -> only the 4 control containers hide & lock;
            // outer aside, cover frame, and track metadata stay visible and accessible without vertical shift.
            await page.clock.fastForward(SPLIT_IDLE_ADVANCE_MS);

            await expect.poll(async () => {
                const snap = await inspectSplitLeftPanel(page);
                return {
                    stage: snap.stage,
                    splitIdle: snap.splitIdle,
                    inert: snap.inert,
                    ariaHidden: snap.ariaHidden,
                    opacity: snap.opacity,
                    cover: snap.cover,
                    title: snap.title,
                    subtitle: snap.subtitle,
                    controls: snap.controls,
                    backPointerEvents: snap.backPointerEvents,
                    backHitLandsOnButton: snap.backHitLandsOnButton,
                };
            }, { timeout: 5_000 }).toEqual({
                stage: 'split-landscape',
                splitIdle: 'true',
                inert: false,
                ariaHidden: null,
                opacity: '1',
                cover: { opacity: '1', inert: false, ariaHidden: null },
                title: { opacity: '1', inert: false, ariaHidden: null },
                subtitle: { opacity: '1', inert: false, ariaHidden: null },
                controls: SPLIT_CONTROL_TEST_IDS.map(testId => ({
                    testId,
                    opacity: '0',
                    pointerEvents: 'none',
                    inert: true,
                    ariaHidden: 'true',
                    idleHidden: 'true',
                })),
                backPointerEvents: 'none',
                backHitLandsOnButton: false,
            });

            const idleCoverBox = await coverLocator.boundingBox();
            expect(idleCoverBox).not.toBeNull();
            if (activeCoverBox && idleCoverBox) {
                expect(Math.abs(idleCoverBox.y - activeCoverBox.y)).toBeLessThan(1);
            }

            // Touch wake on the right visual canvas -> all 4 control containers restore full interactivity.
            await page.touchscreen.tap(Math.round(viewport.width * 0.72), Math.round(viewport.height * 0.5));

            await expect.poll(async () => {
                const snap = await inspectSplitLeftPanel(page);
                return {
                    splitIdle: snap.splitIdle,
                    inert: snap.inert,
                    ariaHidden: snap.ariaHidden,
                    controls: snap.controls,
                    backPointerEvents: snap.backPointerEvents,
                    backHitLandsOnButton: snap.backHitLandsOnButton,
                };
            }, { timeout: 5_000 }).toEqual({
                splitIdle: 'false',
                inert: false,
                ariaHidden: null,
                controls: SPLIT_CONTROL_TEST_IDS.map(testId => ({
                    testId,
                    opacity: '1',
                    pointerEvents: 'auto',
                    inert: false,
                    ariaHidden: null,
                    idleHidden: 'false',
                })),
                backPointerEvents: 'auto',
                backHitLandsOnButton: true,
            });

            const wokeCoverBox = await coverLocator.boundingBox();
            expect(wokeCoverBox).not.toBeNull();
            if (activeCoverBox && wokeCoverBox) {
                expect(Math.abs(wokeCoverBox.y - activeCoverBox.y)).toBeLessThan(1);
            }
        });
    }

    test('tablet 1024x768: split <-> fullscreen toggle enforces 220ms exit-window inert isolation and safe-area geometry transition', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, { nativeBridge: true });
        await page.clock.install();
        await waitForAndroidHome(page);

        await openFirstTrackInPlayer(page);
        await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'split-landscape');

        // Confirm split-stage safe area starts at or right of the left panel's right edge.
        await expect.poll(async () => {
            const { leftBox, safeBox } = await measureSplitSafeAreaGeometry(page);
            if (!leftBox || !safeBox) return false;
            return safeBox.x >= leftBox.x + leftBox.width - 1;
        }, { timeout: 10_000 }).toBe(true);

        // Toggle split -> fullscreen.
        await wakePlayerHudAndClick(page, page.getByTestId('android-stage-mode-toggle'));

        await expect.poll(async () => {
            const hud = await inspectFullscreenHud(page);
            const left = await inspectSplitLeftPanel(page);
            return {
                stage: hud.stage,
                headerExiting: hud.header?.hudExiting,
                headerInert: hud.header?.inert,
                headerBgColor: hud.header?.backgroundColor,
                footerExiting: hud.footer?.hudExiting,
                footerInert: hud.footer?.inert,
                footerHasGradient: hud.footer?.backgroundImage?.includes('linear-gradient') ?? false,
                leftInert: left.inert,
                leftAriaHidden: left.ariaHidden,
                leftBgColor: left.backgroundColor,
            };
        }, { timeout: 5_000 }).toEqual({
            stage: 'fullscreen',
            headerExiting: 'false',
            headerInert: false,
            headerBgColor: 'rgba(0, 0, 0, 0)',
            footerExiting: 'false',
            footerInert: false,
            footerHasGradient: true,
            leftInert: true,
            leftAriaHidden: 'true',
            leftBgColor: 'rgba(0, 0, 0, 0)',
        });

        // Wait for 420ms CSS transition -> safe area left edge returns to 0 in fullscreen mode.
        await expect.poll(async () => {
            const { safeBox } = await measureSplitSafeAreaGeometry(page);
            return safeBox ? Math.abs(safeBox.x) <= 1 : false;
        }, { timeout: 5_000 }).toBe(true);

        // Pause fake clock before toggling fullscreen -> split so the 220ms exit timer is held deterministically.
        await wakePlayerHud(page);
        const now = await page.evaluate(() => Date.now());
        await page.clock.pauseAt(now + 500);

        await page.evaluate(() => {
            const toggle = document.querySelector<HTMLButtonElement>('[data-testid="android-stage-mode-toggle"]');
            toggle?.click();
        });

        // Within the 220ms exit window, header & footer stay mounted but are immediately inert & pointer-events: none.
        await expect.poll(async () => {
            const hud = await inspectFullscreenHud(page);
            return {
                stage: hud.stage,
                headerExiting: hud.header?.hudExiting,
                headerInert: hud.header?.inert,
                headerPointerEvents: hud.header?.pointerEvents,
                headerBtnPointerEvents: hud.header?.firstButtonPointerEvents,
                footerExiting: hud.footer?.hudExiting,
                footerInert: hud.footer?.inert,
                footerPointerEvents: hud.footer?.pointerEvents,
                footerBtnPointerEvents: hud.footer?.firstButtonPointerEvents,
            };
        }, { timeout: 5_000 }).toEqual({
            stage: 'split-landscape',
            headerExiting: 'true',
            headerInert: true,
            headerPointerEvents: 'none',
            headerBtnPointerEvents: 'none',
            footerExiting: 'true',
            footerInert: true,
            footerPointerEvents: 'none',
            footerBtnPointerEvents: 'none',
        });

        // Advance past FULLSCREEN_HUD_EXIT_MS (220ms) -> fullscreen header & footer cleanly unmount.
        await page.clock.fastForward(FULLSCREEN_EXIT_ADVANCE_MS);
        await page.clock.resume();

        await expect(page.getByTestId('android-player-header')).toHaveCount(0);
        await expect(page.getByTestId('android-player-footer')).toHaveCount(0);

        // Safe area returns to right of left panel after switching back to split-landscape.
        await expect.poll(async () => {
            const { leftBox, safeBox } = await measureSplitSafeAreaGeometry(page);
            if (!leftBox || !safeBox) return false;
            return safeBox.x >= leftBox.x + leftBox.width - 1;
        }, { timeout: 5_000 }).toBe(true);
    });

    test('tablet 1024x768: AndroidScrubber real pointer drag & out-of-bounds pointerup/pointercancel release without focus stickiness', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);

        await openFirstTrackInPlayer(page);
        await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'split-landscape');
        await wakePlayerHud(page);

        const splitPanel = page.getByTestId('android-split-stage-left');
        const scrubber = splitPanel.locator('.android-scrubber').first();
        const input = splitPanel.locator('.android-scrubber-input').first();
        const bubble = splitPanel.getByTestId('android-scrubber-bubble').first();

        await input.waitFor({ state: 'visible' });
        const box = await input.boundingBox();
        expect(box).not.toBeNull();
        if (!box) return;

        const trackY = box.y + box.height / 2;
        const startX = box.x + box.width * 0.25;
        const dragX = box.x + box.width * 0.62;
        const outsideX = ANDROID_VIEWPORTS.tabletTouch.width - 60;
        const outsideY = 120;

        // 1. Out-of-bounds pointerup: drag on scrubber -> verify active bubble & scrubbing state -> release outside track.
        await page.mouse.move(startX, trackY);
        await page.mouse.down();
        await page.mouse.move(dragX, trackY, { steps: 6 });

        await expect(scrubber).toHaveAttribute('data-scrubbing', 'true');
        await expect(bubble).toHaveAttribute('data-visible', 'true');

        await page.mouse.move(outsideX, outsideY, { steps: 4 });
        await page.mouse.up();

        await expect(scrubber).toHaveAttribute('data-scrubbing', 'false');
        await expect(bubble).toHaveAttribute('data-visible', 'false');

        const activeIsScrubberAfterUp = await page.evaluate(() => {
            const el = document.querySelector('[data-testid="android-split-stage-left"] .android-scrubber-input');
            return document.activeElement === el;
        });
        expect(activeIsScrubberAfterUp).toBe(false);

        // 2. Out-of-bounds pointercancel: capture real active pointerId on pointerdown, drag, move outside, dispatch pointercancel.
        await page.evaluate(() => {
            const el = document.querySelector<HTMLInputElement>('[data-testid="android-split-stage-left"] .android-scrubber-input');
            if (!el) return;
            const win = window as unknown as { __lastScrubberPointerId?: number };
            el.addEventListener('pointerdown', (event: PointerEvent) => {
                win.__lastScrubberPointerId = event.pointerId;
            }, { capture: true, once: true });
        });

        await page.mouse.move(box.x + box.width * 0.3, trackY);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.72, trackY, { steps: 6 });

        await expect(scrubber).toHaveAttribute('data-scrubbing', 'true');
        await expect(bubble).toHaveAttribute('data-visible', 'true');

        await page.mouse.move(outsideX, outsideY, { steps: 4 });
        await page.evaluate(([clientX, clientY]) => {
            const win = window as unknown as { __lastScrubberPointerId?: number };
            const pointerId = win.__lastScrubberPointerId ?? 1;
            document.body.dispatchEvent(new PointerEvent('pointercancel', {
                bubbles: true,
                cancelable: false,
                pointerId,
                pointerType: 'mouse',
                clientX,
                clientY,
            }));
        }, [outsideX, outsideY] as const);
        await page.mouse.up();

        await expect(scrubber).toHaveAttribute('data-scrubbing', 'false');
        await expect(bubble).toHaveAttribute('data-visible', 'false');

        const activeIsScrubberAfterCancel = await page.evaluate(() => {
            const el = document.querySelector('[data-testid="android-split-stage-left"] .android-scrubber-input');
            return document.activeElement === el;
        });
        expect(activeIsScrubberAfterCancel).toBe(false);
    });

    test('tablet compact split 1024x640: compact scroll layout reaches bottom action bar without clipping and keeps safe area non-overlapping', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletCompactSplit);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);

        await openFirstTrackInPlayer(page);
        await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'split-landscape');
        await wakePlayerHud(page);

        const leftPanel = page.getByTestId('android-split-stage-left');
        await expect(leftPanel).toHaveAttribute('data-compact-split', 'true');

        // Scroll the compact stack container to the bottom and verify action bar is fully reachable & hittable.
        const scrollAudit = await page.evaluate(() => {
            const aside = document.querySelector<HTMLElement>('[data-testid="android-split-stage-left"]');
            const scroller = aside?.querySelector<HTMLElement>('.android-scroll') ?? null;
            const actionBar = aside?.querySelector<HTMLElement>('[data-testid="android-split-action-bar"]') ?? null;
            const toggleBtn = aside?.querySelector<HTMLElement>('[data-testid="android-stage-mode-toggle"]') ?? null;
            if (!aside || !scroller || !actionBar || !toggleBtn) {
                return { ok: false, reason: 'missing compact split elements' };
            }
            const overflowY = getComputedStyle(scroller).overflowY;
            scroller.scrollTop = scroller.scrollHeight;
            const actionRect = actionBar.getBoundingClientRect();
            const toggleRect = toggleBtn.getBoundingClientRect();
            const cx = toggleRect.left + toggleRect.width / 2;
            const cy = toggleRect.top + toggleRect.height / 2;
            const topHit = document.elementFromPoint(cx, cy);
            return {
                ok: true,
                overflowY,
                actionBottom: Math.round(actionRect.bottom),
                viewportHeight: window.innerHeight,
                toggleHitSelf: Boolean(topHit && (topHit === toggleBtn || toggleBtn.contains(topHit))),
            };
        });

        expect(scrollAudit.ok).toBe(true);
        expect(['auto', 'scroll']).toContain(scrollAudit.overflowY);
        expect(scrollAudit.actionBottom).toBeLessThanOrEqual((scrollAudit.viewportHeight ?? 640) + 1);
        expect(scrollAudit.toggleHitSelf).toBe(true);

        // Safe area still has zero overlap with left panel at compact split height.
        await expect.poll(async () => {
            const { leftBox, safeBox } = await measureSplitSafeAreaGeometry(page);
            if (!leftBox || !safeBox) return false;
            return safeBox.x >= leftBox.x + leftBox.width - 1;
        }, { timeout: 5_000 }).toBe(true);
    });

    test('tablet portrait 924x1480: defaults to fullscreen lyrics with inert and hidden split left panel', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletPortrait);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);

        await openFirstTrackInPlayer(page);
        await wakePlayerHud(page);

        await expect.poll(async () => {
            const left = await inspectSplitLeftPanel(page);
            const hud = await inspectFullscreenHud(page);
            return {
                stage: left.stage,
                leftInert: left.inert,
                leftAriaHidden: left.ariaHidden,
                leftVisibility: left.visibility,
                headerExiting: hud.header?.hudExiting,
                footerExiting: hud.footer?.hudExiting,
            };
        }, { timeout: 10_000 }).toEqual({
            stage: 'fullscreen',
            leftInert: true,
            leftAriaHidden: 'true',
            leftVisibility: 'hidden',
            headerExiting: 'false',
            footerExiting: 'false',
        });

        // Mode toggle is not offered in tablet portrait since canSplitLandscape is false.
        await expect(page.getByTestId('android-stage-mode-toggle')).toHaveCount(0);
    });
});
