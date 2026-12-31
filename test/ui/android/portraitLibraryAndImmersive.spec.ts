import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    dispatchAndroidBack,
    setupAndroidSession,
    waitForAndroidHome,
    wakePlayerHud,
    wakePlayerHudAndClick,
    type AndroidNativeCall,
} from './helpers/androidFixtures';

// test/ui/android/portraitLibraryAndImmersive.spec.ts
// Verifies phone portrait bottom nav, Bravais 3D library entry/return, player back button hit-test,
// 3.5s idle fade-out & touch-wake, mini-player clearance, open_player_on_launch empty-track return,
// Lattice entry/return, and mocked Capacitor native immersive contract with player sheets & back stack.

const inspectPlayerBack = async (page: Page) => page.evaluate(() => {
    const root = document.documentElement;
    const nodes = [...document.querySelectorAll<HTMLElement>('[data-testid="android-player-back"]')];
    const backButtons = nodes.map((el, idx) => {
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
            rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
            opacity: cs.opacity,
            pointerEvents: cs.pointerEvents,
            inertAncestor,
            inViewport,
            hitLandsOnSelf: Boolean(topHit && (topHit === el || el.contains(topHit))),
        };
    });
    const aside = document.querySelector<HTMLElement>('[data-testid="android-split-stage-left"]');
    return {
        stage: root.getAttribute('data-android-stage'),
        immersive: root.getAttribute('data-android-immersive'),
        asideInert: aside ? aside.inert : null,
        asideVisibility: aside ? getComputedStyle(aside).visibility : null,
        backButtons,
    };
});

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
            rect: { x: Math.round(rect.left), y: Math.round(rect.top), right: Math.round(rect.right), w: Math.round(rect.width), h: Math.round(rect.height) },
            truncated: span ? span.scrollWidth > span.clientWidth + 1 : false,
            hitSelf: Boolean(hit && (hit === btn || btn.contains(hit))),
        };
    });
    return {
        navRect: nav ? { top: Math.round(nav.getBoundingClientRect().top), bottom: Math.round(nav.getBoundingClientRect().bottom) } : null,
        headingTruncated: heading ? heading.scrollWidth > heading.clientWidth + 1 : false,
        classicGridTotalCount: document.querySelectorAll('[data-testid="android-classic-grid-btn"]').length,
        buttons,
    };
});

test.describe('android-touch: portrait library, player back hitbox & immersive contract', () => {
    test('phone portrait 390x844: bottom nav, Bravais return, player back hit-test, idle/wake, mini-player clearance, and Lattice', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            nativeBridge: { safeTop: 44, safeBottom: 24, immersiveCutoutTop: 34 },
        });
        await waitForAndroidHome(page);

        // 1. Verify all 5 bottom nav destinations including Bravais「书库」.
        const navAudit = await inspectBottomNav(page);
        expect(navAudit.classicGridTotalCount).toBe(1);
        expect(navAudit.headingTruncated).toBe(false);
        expect(navAudit.buttons.map(b => b.testId)).toEqual([
            'android-nav-folia',
            'android-nav-local',
            'android-nav-streaming',
            'android-open-lattice-btn',
            'android-classic-grid-btn',
        ]);
        for (const btn of navAudit.buttons) {
            expect(btn.rect.w).toBeGreaterThanOrEqual(48);
            expect(btn.rect.h).toBeGreaterThanOrEqual(44);
            expect(btn.rect.right).toBeLessThanOrEqual(390);
            expect(btn.truncated).toBe(false);
            expect(btn.hitSelf).toBe(true);
        }

        // Verify sub-tab switching across all three library tabs.
        await page.getByTestId('android-tab-albums').first().click();
        await expect(page.getByTestId('android-tab-albums').first()).toHaveAttribute('aria-selected', 'true');
        await page.getByTestId('android-tab-recommended').first().click();
        await expect(page.getByTestId('android-tab-recommended').first()).toHaveAttribute('aria-selected', 'true');
        await page.getByTestId('android-tab-playlists').first().click();
        await expect(page.getByTestId('android-tab-playlists').first()).toHaveAttribute('aria-selected', 'true');

        // 2. Enter Bravais 3D library from bottom nav and return via safe-top-cleared button.
        const classicBtnBox = await page.getByTestId('android-classic-grid-btn').boundingBox();
        expect(classicBtnBox).not.toBeNull();
        await page.touchscreen.tap(classicBtnBox!.x + classicBtnBox!.width / 2, classicBtnBox!.y + classicBtnBox!.height / 2);
        await page.locator('[data-library-stage="bravais"]').waitFor({ state: 'visible', timeout: 30_000 });

        const returnToTouch = page.getByTestId('android-touch-library-return');
        await returnToTouch.waitFor({ state: 'visible' });
        const returnBox = await returnToTouch.boundingBox();
        expect(returnBox).not.toBeNull();
        expect(returnBox!.y).toBeGreaterThanOrEqual(44);
        await page.touchscreen.tap(returnBox!.x + returnBox!.width / 2, returnBox!.y + returnBox!.height / 2);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible' });

        // 3. Playlist detail -> Player -> hit-test fresh, 3.5s idle fade, touch-wake, and tap back.
        await page.getByTestId('android-collection-card').first().click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible' });
        await page.getByTestId('android-track-row').first().waitFor({ state: 'visible' });

        const detailBack = page.getByTestId('android-collection-detail-back');
        const detailBackBox = await detailBack.boundingBox();
        expect(detailBackBox).not.toBeNull();
        expect(detailBackBox!.y).toBeGreaterThanOrEqual(44);

        await page.getByTestId('android-track-row').first().click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible' });
        await wakePlayerHud(page);

        await expect.poll(async () => {
            const snap = await inspectPlayerBack(page);
            const btn = snap.backButtons.find(b => b.inViewport);
            return btn ? {
                stage: snap.stage,
                asideInert: snap.asideInert,
                asideVisibility: snap.asideVisibility,
                opacity: btn.opacity,
                pointerEvents: btn.pointerEvents,
                inertAncestor: btn.inertAncestor,
                hitLandsOnSelf: btn.hitLandsOnSelf,
            } : null;
        }, { timeout: 3000 }).toEqual({
            stage: 'fullscreen',
            asideInert: true,
            asideVisibility: 'hidden',
            opacity: '1',
            pointerEvents: 'auto',
            inertAncestor: null,
            hitLandsOnSelf: true,
        });

        const fresh = await inspectPlayerBack(page);
        const visibleBack = fresh.backButtons.find(b => b.inViewport);
        expect(visibleBack).toBeDefined();
        expect(visibleBack!.rect.y).toBeGreaterThanOrEqual(34);
        expect(visibleBack!.rect.w).toBeGreaterThanOrEqual(48);
        expect(visibleBack!.rect.h).toBeGreaterThanOrEqual(48);

        // Verify 390x844 player header stays transparent (PR #257) and bottom 4 utility buttons follow 1A frameless dock.
        const portraitHudAudit = await page.evaluate(() => {
            const header = document.querySelector<HTMLElement>('[data-testid="android-player-header"]');
            const actions = document.querySelector<HTMLElement>('[data-testid="android-player-bottom-actions"]');
            const buttons = [...(actions?.querySelectorAll<HTMLButtonElement>('button') ?? [])].map(btn => {
                const cs = getComputedStyle(btn);
                const rect = btn.getBoundingClientRect();
                return {
                    testId: btn.dataset.testid ?? null,
                    backgroundColor: cs.backgroundColor,
                    borderTopWidth: cs.borderTopWidth,
                    height: rect.height,
                };
            });
            return {
                headerBackgroundColor: header ? getComputedStyle(header).backgroundColor : null,
                actionsBackgroundColor: actions ? getComputedStyle(actions).backgroundColor : null,
                actionsBorderTopWidth: actions ? getComputedStyle(actions).borderTopWidth : null,
                buttons,
            };
        });
        expect(portraitHudAudit.headerBackgroundColor).toBe('rgba(0, 0, 0, 0)');
        expect(portraitHudAudit.actionsBackgroundColor).toBe('rgba(0, 0, 0, 0)');
        expect(portraitHudAudit.actionsBorderTopWidth).toBe('0px');
        expect(portraitHudAudit.buttons.length).toBe(4);
        for (const btn of portraitHudAudit.buttons) {
            expect(btn.backgroundColor, `${btn.testId} backgroundColor`).toBe('rgba(0, 0, 0, 0)');
            expect(btn.borderTopWidth, `${btn.testId} borderTopWidth`).toBe('0px');
            expect(btn.height, `${btn.testId} height`).toBeGreaterThanOrEqual(44);
        }

        // Verify fullscreen HUD foreground safe-area avoids header/footer with zero overlap while background stays 100% full-bleed.
        const inspectFullscreenSafeArea = () => page.evaluate(() => {
            const root = document.documentElement;
            const header = document.querySelector<HTMLElement>('[data-testid="android-player-header"]');
            const footer = document.querySelector<HTMLElement>('[data-testid="android-player-footer"]');
            const safeArea = document.querySelector<HTMLElement>('[data-testid="player-visual-surface"] [data-visualizer-safe-area="true"]');
            const subtitle = document.querySelector<HTMLElement>('[data-testid="player-visual-surface"] [data-visualizer-subtitle-overlay="true"]');
            const bgStyle = document.querySelector<HTMLElement>('[data-testid="player-visual-surface"] [data-visualizer-style]');
            const toBox = (el: HTMLElement | null) => {
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
            };
            return {
                hudVisibleAttr: root.getAttribute('data-android-fullscreen-hud-visible'),
                hudTopVar: root.style.getPropertyValue('--android-fullscreen-hud-top').trim(),
                hudBottomVar: root.style.getPropertyValue('--android-fullscreen-hud-bottom').trim(),
                headerBg: header ? getComputedStyle(header).backgroundColor : null,
                headerBox: toBox(header),
                footerBox: toBox(footer),
                safeAreaBox: toBox(safeArea),
                subtitleBox: toBox(subtitle),
                bgStyleBox: toBox(bgStyle),
                viewport: { width: window.innerWidth, height: window.innerHeight },
            };
        });

        await expect.poll(async () => {
            const metrics = await inspectFullscreenSafeArea();
            if (!metrics.headerBox || !metrics.footerBox || !metrics.safeAreaBox || !metrics.bgStyleBox) return false;
            const safeAreaClearsFooter = metrics.safeAreaBox.bottom <= metrics.footerBox.top + 1;
            const safeAreaClearsHeader = metrics.safeAreaBox.top >= metrics.headerBox.bottom - 1;
            const subtitleClearsFooter = !metrics.subtitleBox || metrics.subtitleBox.height === 0
                || metrics.subtitleBox.bottom <= metrics.footerBox.top + 1;
            const bgFullBleed = metrics.bgStyleBox.width >= metrics.viewport.width - 1
                && metrics.bgStyleBox.height >= metrics.viewport.height - 1;
            return metrics.hudVisibleAttr === 'true'
                && safeAreaClearsFooter
                && safeAreaClearsHeader
                && subtitleClearsFooter
                && bgFullBleed;
        }, { timeout: 3000 }).toBe(true);

        const visibleSafeMetrics = await inspectFullscreenSafeArea();
        expect(visibleSafeMetrics.headerBg).toBe('rgba(0, 0, 0, 0)');
        expect(parseFloat(visibleSafeMetrics.hudTopVar)).toBeGreaterThan(0);
        expect(parseFloat(visibleSafeMetrics.hudBottomVar)).toBeGreaterThan(100);
        expect(visibleSafeMetrics.safeAreaBox!.bottom).toBeLessThanOrEqual(visibleSafeMetrics.footerBox!.top + 1);
        expect(visibleSafeMetrics.safeAreaBox!.top).toBeGreaterThanOrEqual(visibleSafeMetrics.headerBox!.bottom - 1);
        expect(visibleSafeMetrics.bgStyleBox!.width).toBeGreaterThanOrEqual(visibleSafeMetrics.viewport.width - 1);
        expect(visibleSafeMetrics.bgStyleBox!.height).toBeGreaterThanOrEqual(visibleSafeMetrics.viewport.height - 1);

        // Verify phone-portrait dual-like row uses centered compact pills (not full-width 2-col grid boxes).
        const dualLikeAudit = await page.evaluate(() => {
            const row = document.querySelector<HTMLElement>('[data-testid="android-dual-like-row"]');
            if (!row) return null;
            const rowRect = row.getBoundingClientRect();
            const rowStyle = getComputedStyle(row);
            const buttons = [...row.querySelectorAll<HTMLButtonElement>('button')].map(btn => {
                const rect = btn.getBoundingClientRect();
                const cs = getComputedStyle(btn);
                return {
                    testId: btn.dataset.testid ?? null,
                    width: Math.round(rect.width),
                    height: Math.round(rect.height),
                    left: Math.round(rect.left),
                    right: Math.round(rect.right),
                    borderRadius: parseFloat(cs.borderTopLeftRadius) || 0,
                    disabled: btn.disabled,
                    ariaPressed: btn.getAttribute('aria-pressed'),
                    className: btn.className,
                };
            });
            return {
                display: rowStyle.display,
                justifyContent: rowStyle.justifyContent,
                rowWidth: Math.round(rowRect.width),
                rowLeft: Math.round(rowRect.left),
                rowRight: Math.round(rowRect.right),
                buttons,
            };
        });
        expect(dualLikeAudit).not.toBeNull();
        expect(dualLikeAudit!.display).toBe('flex');
        expect(dualLikeAudit!.justifyContent).toBe('center');
        expect(dualLikeAudit!.buttons.length).toBeGreaterThanOrEqual(1);
        for (const btn of dualLikeAudit!.buttons) {
            expect(btn.height).toBeGreaterThanOrEqual(44);
            expect(btn.borderRadius).toBeGreaterThanOrEqual(20);
            expect(btn.left).toBeGreaterThanOrEqual(0);
            expect(btn.right).toBeLessThanOrEqual(390);
            expect(btn.width).toBeLessThan(dualLikeAudit!.rowWidth - 24);
        }
        if (dualLikeAudit!.buttons.length >= 2) {
            const totalButtonsWidth = dualLikeAudit!.buttons.reduce((sum, btn) => sum + btn.width, 0);
            expect(totalButtonsWidth).toBeLessThan(dualLikeAudit!.rowWidth - 16);
        }

        // Verify local like pill toggles active highlight state cleanly and toggles back.
        const localLikeBtn = page.getByTestId('android-local-like-btn');
        await expect(localLikeBtn).toHaveAttribute('aria-pressed', 'false');
        await wakePlayerHudAndClick(page, localLikeBtn);
        await expect(localLikeBtn).toHaveAttribute('aria-pressed', 'true');
        await expect(localLikeBtn).toHaveClass(/is-liked-local/);
        await wakePlayerHudAndClick(page, localLikeBtn);
        await expect(localLikeBtn).toHaveAttribute('aria-pressed', 'false');
        await expect(localLikeBtn).not.toHaveClass(/is-liked-local/);

        // Wait past 3.5s idle threshold -> HUD fades out, disables pointer-events, and safe-area expands to full viewport.
        await expect.poll(async () => {
            const snap = await inspectPlayerBack(page);
            const btn = snap.backButtons.find(b => b.inViewport);
            const metrics = await inspectFullscreenSafeArea();
            return btn && metrics.safeAreaBox && metrics.bgStyleBox ? {
                opacity: btn.opacity,
                pointerEvents: btn.pointerEvents,
                hitLandsOnSelf: btn.hitLandsOnSelf,
                hudVisibleAttr: metrics.hudVisibleAttr,
                safeAreaExpanded: metrics.safeAreaBox.top <= 1 && metrics.safeAreaBox.bottom >= metrics.viewport.height - 1,
                bgFullBleed: metrics.bgStyleBox.width >= metrics.viewport.width - 1 && metrics.bgStyleBox.height >= metrics.viewport.height - 1,
            } : null;
        }, { timeout: 8000 }).toEqual({
            opacity: '0',
            pointerEvents: 'none',
            hitLandsOnSelf: false,
            hudVisibleAttr: 'false',
            safeAreaExpanded: true,
            bgFullBleed: true,
        });

        // Touch wake by tapping lyric area -> HUD restores visibility and hit-test.
        await page.touchscreen.tap(195, 422);
        await expect.poll(async () => {
            const snap = await inspectPlayerBack(page);
            const btn = snap.backButtons.find(b => b.inViewport);
            return btn ? {
                opacity: btn.opacity,
                pointerEvents: btn.pointerEvents,
                hitLandsOnSelf: btn.hitLandsOnSelf,
            } : null;
        }, { timeout: 3000 }).toEqual({
            opacity: '1',
            pointerEvents: 'auto',
            hitLandsOnSelf: true,
        });
        const woken = await inspectPlayerBack(page);
        const wokenBack = woken.backButtons.find(b => b.inViewport);
        expect(wokenBack).toBeDefined();

        // Tap back button -> returns to playlist detail -> tap back to 3-tab library.
        await page.touchscreen.tap(wokenBack!.rect.x + wokenBack!.rect.w / 2, wokenBack!.rect.y + wokenBack!.rect.h / 2);
        await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden' });
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible' });
        await detailBack.click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'hidden' });

        // 4. Mini-player clearance above bottom nav & hardware back from mini-player-opened player.
        const miniRect = await page.getByTestId('android-mini-player').boundingBox();
        const bottomNavNow = await inspectBottomNav(page);
        expect(miniRect).not.toBeNull();
        expect(bottomNavNow.navRect).not.toBeNull();
        expect(miniRect!.y + miniRect!.height).toBeLessThanOrEqual(bottomNavNow.navRect!.top + 1);

        await page.locator('[data-testid="android-mini-player"] button').first().click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible' });
        await dispatchAndroidBack(page);
        await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden' });
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);
        const navAfterMiniBack = await inspectBottomNav(page);
        expect(navAfterMiniBack.buttons.every(b => b.hitSelf)).toBe(true);

        // 5. Lattice in portrait -> back button clears safe-top and returns to home.
        await page.getByTestId('android-open-lattice-btn').click();
        await page.locator('.lattice-root').waitFor({ state: 'visible', timeout: 20_000 });
        await wakePlayerHud(page);
        const latticeBackBox = await page.locator('.lattice-back').first().boundingBox();
        expect(latticeBackBox).not.toBeNull();
        expect(latticeBackBox!.y).toBeGreaterThanOrEqual(44);
        await page.touchscreen.tap(latticeBackBox!.x + latticeBackBox!.width / 2, latticeBackBox!.y + latticeBackBox!.height / 2);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible' });
    });

    test('phone portrait 390x844: open_player_on_launch empty-track state returns cleanly to library', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            openPlayerOnLaunch: true,
            nativeBridge: { safeTop: 44, safeBottom: 24, immersiveCutoutTop: 34 },
        });

        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
        await wakePlayerHud(page);

        const launchInfo = await inspectPlayerBack(page);
        const launchBack = launchInfo.backButtons.find(b => b.inViewport);
        expect(launchBack).toBeDefined();
        expect(launchBack!.pointerEvents).toBe('auto');
        expect(launchBack!.hitLandsOnSelf).toBe(true);

        await page.touchscreen.tap(launchBack!.rect.x + launchBack!.rect.w / 2, launchBack!.rect.y + launchBack!.rect.h / 2);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible' });
        await expect(page.getByTestId('android-classic-grid-btn')).toBeVisible();
    });

    for (const [label, viewport] of [
        ['tablet 1024x768', ANDROID_VIEWPORTS.tabletTouch],
        ['phone landscape 844x390', ANDROID_VIEWPORTS.phoneLandscape],
    ] as const) {
        test(`${label}: immersive native contract, player sheets (style/quality/queue), and LIFO back stack`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await setupAndroidSession(page, { nativeBridge: true });
            await waitForAndroidHome(page);

            const readImmersiveCalls = () => page.evaluate(() => (
                ((window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls ?? [])
                    .filter(call => call.method === 'setImmersiveMode')
            ));

            // Open playlist -> Play All -> enters player overlay & enables immersive mode.
            await page.getByTestId('android-collection-card').first().click();
            await page.getByTestId('android-collection-detail').waitFor({ state: 'visible' });
            await page.getByTestId('android-collection-play-all').click();
            await page.getByTestId('android-player-overlay').waitFor({ state: 'visible' });

            await expect.poll(async () => {
                const calls = await readImmersiveCalls();
                return calls.at(-1)?.args;
            }).toEqual([{ enabled: true }]);

            const focusAndOpenPlayerSheet = async (trigger: ReturnType<typeof page.getByTestId>) => {
                await wakePlayerHud(page);
                await expect.poll(() => trigger.evaluate(el => getComputedStyle(el).pointerEvents)).not.toBe('none');
                await trigger.focus();
                await expect(trigger).toBeFocused();
                await wakePlayerHudAndClick(page, trigger);
            };

            const verifySheetFocusTrap = async (sheetPanel: ReturnType<typeof page.getByTestId>) => {
                await expect(sheetPanel).toBeVisible();
                await expect(sheetPanel).toHaveAttribute('role', 'dialog');
                await expect.poll(() => sheetPanel.evaluate(panel => panel.contains(document.activeElement))).toBe(true);
                await page.keyboard.press('Tab');
                await expect.poll(() => sheetPanel.evaluate(panel => panel.contains(document.activeElement))).toBe(true);
                await page.keyboard.press('Shift+Tab');
                await expect.poll(() => sheetPanel.evaluate(panel => panel.contains(document.activeElement))).toBe(true);
            };

            // Open Lyric Style sheet, verify focus trap, and dismiss via Android hardware back (focus returns to trigger).
            const lyricStyleBtn = page.getByTestId('android-lyric-style-btn');
            const lyricStyleSheet = page.getByTestId('android-lyric-style-sheet');
            await focusAndOpenPlayerSheet(lyricStyleBtn);
            await verifySheetFocusTrap(lyricStyleSheet);
            await dispatchAndroidBack(page);
            await expect(lyricStyleSheet).toHaveCount(0);
            await expect(page.getByTestId('android-player-overlay')).toBeVisible();
            await expect(lyricStyleBtn).toBeFocused();

            // Open Quality sheet, verify focus trap, and dismiss via close button (focus returns to trigger).
            const qualityBtn = page.getByTestId('android-quality-btn');
            const qualitySheet = page.getByTestId('android-quality-sheet');
            await focusAndOpenPlayerSheet(qualityBtn);
            await verifySheetFocusTrap(qualitySheet);
            await page.locator('[data-testid="android-quality-sheet"] button[aria-label="关闭"]').first().click();
            await expect(qualitySheet).toHaveCount(0);
            await expect(qualityBtn).toBeFocused();

            // Open Queue sheet, verify focus trap, and dismiss via Android hardware back (focus returns to trigger).
            const queueBtn = page.getByTestId('android-queue-btn');
            const queueSheet = page.getByTestId('android-queue-sheet');
            await focusAndOpenPlayerSheet(queueBtn);
            await verifySheetFocusTrap(queueSheet);
            await expect(page.getByTestId('android-queue-row').first()).toBeVisible();
            await dispatchAndroidBack(page);
            await expect(queueSheet).toHaveCount(0);
            await expect(queueBtn).toBeFocused();

            // Next hardware back exits player overlay back to home and restores system bars (`enabled: false`).
            await dispatchAndroidBack(page);
            await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden' });
            await expect.poll(async () => {
                const calls = await readImmersiveCalls();
                return calls.at(-1)?.args;
            }).toEqual([{ enabled: false }]);
        });
    }
});
