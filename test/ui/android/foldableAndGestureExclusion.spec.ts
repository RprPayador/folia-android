import { expect, test, type Page } from '@playwright/test';
import { waitForAnimationFrames } from '../../helpers/deterministicWait';
import {
    ANDROID_FOLD_PRESETS,
    ANDROID_VIEWPORTS,
    applyFoldPosture,
    applySafeInsets,
    clearNativeCalls,
    dispatchAndroidBack,
    dispatchGestureExclusionResync,
    getGestureExclusionRectCalls,
    getLatestGestureExclusionRects,
    setupAndroidSession,
    waitForAndroidHome,
    wakePlayerHud,
    wakePlayerHudAndClick,
} from './helpers/androidFixtures';

// test/ui/android/foldableAndGestureExclusion.spec.ts
// Dedicated `android-touch` regression suite covering foldable Flat/Book/Tabletop posture transitions,
// home even-column hinge alignment, tabletop upper/lower split & 44px hitboxes, real-browser
// `useAndroidGestureExclusion` collection/clamping/priority/modal-filtering/deduplication/resync,
// and high-frequency touch panels (player bottom sheets & classic grid / wall chrome idle + Back exit).

const WALL_RETURN_IDLE_ADVANCE_MS = 4700;

async function openFirstTrackInPlayer(page: Page): Promise<void> {
    await page.getByTestId('android-collection-card').first().click();
    await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByTestId('android-track-row').first().waitFor({ state: 'visible', timeout: 20_000 });
    await page.getByTestId('android-track-row').first().click();
    await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
}

async function auditControlsHitAndSize(page: Page, testIds: readonly string[], minSizePx = 44) {
    return page.evaluate(([ids, minPx]) => {
        const failures: string[] = [];
        for (const id of ids) {
            const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
            if (!el) {
                failures.push(`missing:${id}`);
                continue;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width < minPx - 0.5 || rect.height < minPx - 0.5) {
                failures.push(`size:${id}=${Math.round(rect.width)}x${Math.round(rect.height)}`);
            }
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) {
                failures.push(`offscreen:${id}`);
                continue;
            }
            const hit = document.elementFromPoint(cx, cy);
            if (!hit || (hit !== el && !el.contains(hit))) {
                failures.push(`occluded:${id}->${hit?.getAttribute?.('data-testid') || hit?.tagName || 'null'}`);
            }
        }
        return { ok: failures.length === 0, failures };
    }, [testIds, minSizePx] as const);
}

async function readFirstGalleryGridColumnCount(page: Page): Promise<number> {
    return page.evaluate(() => {
        const grid = document.querySelector<HTMLElement>('.android-gallery-grid');
        if (!grid) return 0;
        const template = getComputedStyle(grid).gridTemplateColumns.trim();
        if (!template || template === 'none') return 0;
        return template.split(/\s+/).length;
    });
}

test.describe('android-touch: foldable postures, gesture exclusion & touch panels', () => {
    test('foldable Book cold-start: even-column home grid, hinge-aligned split detail pane, and Flat posture cleanup', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.foldableBook);
        await setupAndroidSession(page, {
            nativeBridge: true,
            foldPosture: ANDROID_FOLD_PRESETS.book,
        });
        await waitForAndroidHome(page);

        // Cold-start Book posture must sync documentElement and home surface attributes on first paint.
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-posture', 'book');
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-orientation', 'vertical');
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-separating', 'true');
        await expect(page.getByTestId('android-home-surface')).toHaveAttribute('data-android-fold-posture', 'book');

        // Unopened Book posture prefers an even column count (4 cols at 900px) so no card straddles the hinge.
        await expect.poll(() => readFirstGalleryGridColumnCount(page), { timeout: 10_000 }).toBe(4);

        // Opening a collection card aligns the detail pane to the right half with an explicit 24px hinge gap.
        await page.getByTestId('android-collection-card').first().click();
        const hingeGap = page.getByTestId('android-fold-hinge-gap');
        const detailSlot = page.getByTestId('android-collection-detail-slot');
        await hingeGap.waitFor({ state: 'visible', timeout: 15_000 });
        await detailSlot.waitFor({ state: 'visible', timeout: 15_000 });

        await expect(detailSlot).toHaveAttribute('data-layout-mode', 'split');
        await expect(detailSlot).toHaveAttribute('data-fold-aligned', 'book');

        const hingeBox = await hingeGap.boundingBox();
        const detailBox = await detailSlot.boundingBox();
        expect(hingeBox).not.toBeNull();
        expect(detailBox).not.toBeNull();
        expect(Math.round(hingeBox!.width)).toBe(ANDROID_FOLD_PRESETS.book.width);
        expect(detailBox!.x).toBeGreaterThanOrEqual(hingeBox!.x + hingeBox!.width - 1);
        expect(Math.round(detailBox!.width)).toBe(ANDROID_VIEWPORTS.foldableBook.width - ANDROID_FOLD_PRESETS.book.right);

        // Transitioning back to Flat cleans up fold attributes, removes hinge gap, and restores 5-column grid.
        await applyFoldPosture(page, ANDROID_FOLD_PRESETS.flat);
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-posture', 'flat');
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-orientation', 'none');
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-separating', 'false');
        await expect(page.getByTestId('android-home-surface')).toHaveAttribute('data-android-fold-posture', 'flat');
        await expect(hingeGap).toHaveCount(0);
        await expect(detailSlot).not.toHaveAttribute('data-fold-aligned', 'book');

        // Dismiss detail pane via Back and confirm grid column count returns to tablet-landscape default (5 cols).
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);
        await expect.poll(() => readFirstGalleryGridColumnCount(page), { timeout: 10_000 }).toBe(5);
    });

    test('foldable Book narrow left-pane anti-collapse: bottom nav, 2-col grid, mini-player >= 300px & reachable subtabs across 884x737 / 768x884 / 680x760', async ({ page }) => {
        const bookCases = [
            {
                name: 'Fold6 884x737',
                viewport: { width: 884, height: 737 },
                fold: {
                    posture: 'book' as const,
                    orientation: 'vertical' as const,
                    isSeparating: true,
                    occlusionType: 'none' as const,
                    left: 434,
                    top: 0,
                    right: 450,
                    bottom: 737,
                    width: 16,
                    height: 737,
                },
            },
            {
                name: 'Narrow Book 768x884',
                viewport: { width: 768, height: 884 },
                fold: {
                    posture: 'book' as const,
                    orientation: 'vertical' as const,
                    isSeparating: true,
                    occlusionType: 'none' as const,
                    left: 376,
                    top: 0,
                    right: 392,
                    bottom: 884,
                    width: 16,
                    height: 884,
                },
            },
            {
                name: 'Dual-screen 680x760',
                viewport: { width: 680, height: 760 },
                fold: {
                    posture: 'book' as const,
                    orientation: 'vertical' as const,
                    isSeparating: true,
                    occlusionType: 'full' as const,
                    left: 332,
                    top: 0,
                    right: 348,
                    bottom: 760,
                    width: 16,
                    height: 760,
                },
            },
        ];

        await page.setViewportSize(bookCases[0].viewport);
        await setupAndroidSession(page, {
            nativeBridge: true,
            foldPosture: bookCases[0].fold,
        });
        await waitForAndroidHome(page);

        // Start playback once so the floating mini-player is mounted on Home.
        await openFirstTrackInPlayer(page);
        await dispatchAndroidBack(page);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });
        await page.getByTestId('android-mini-player').waitFor({ state: 'visible', timeout: 15_000 });

        for (const testCase of bookCases) {
            await page.setViewportSize(testCase.viewport);
            await applyFoldPosture(page, testCase.fold);

            // Ensure detail split pane is open.
            if (await page.getByTestId('android-collection-detail-slot').count() === 0) {
                await page.getByTestId('android-collection-card').first().click();
            }
            const detailSlot = page.getByTestId('android-collection-detail-slot');
            const hingeGap = page.getByTestId('android-fold-hinge-gap');
            await detailSlot.waitFor({ state: 'visible', timeout: 15_000 });
            await hingeGap.waitFor({ state: 'visible', timeout: 15_000 });
            await expect(detailSlot).toHaveAttribute('data-layout-mode', 'split');
            await expect(detailSlot).toHaveAttribute('data-fold-aligned', 'book');

            // Narrow book split must disable left rail and constrain bottom nav + mini-player to left pane.
            await expect(page.getByTestId('android-left-rail')).toHaveCount(0);
            const metrics = await page.evaluate(() => {
                const main = document.querySelector<HTMLElement>('#main-content');
                const bottomNav = document.querySelector<HTMLElement>('.android-bottom-nav');
                const miniPlayer = document.querySelector<HTMLElement>('[data-testid="android-mini-player"]');
                const hinge = document.querySelector<HTMLElement>('[data-testid="android-fold-hinge-gap"]');
                const subtabsStrip = document.querySelector<HTMLElement>('[data-testid="android-mobile-subtabs-strip"]');
                const subtabs = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="android-mobile-subtabs-strip"] .android-subtab'));
                const miniButtons = miniPlayer
                    ? Array.from(miniPlayer.querySelectorAll<HTMLButtonElement>('button')).map(btn => {
                        const rect = btn.getBoundingClientRect();
                        return { left: rect.left, right: rect.right, width: rect.width, height: rect.height };
                    })
                    : [];
                return {
                    mainWidth: main ? Math.round(main.getBoundingClientRect().width) : 0,
                    hingeLeft: hinge ? Math.round(hinge.getBoundingClientRect().left) : 0,
                    bottomNavRight: bottomNav ? Math.round(bottomNav.getBoundingClientRect().right) : 0,
                    miniPlayerWidth: miniPlayer ? Math.round(miniPlayer.getBoundingClientRect().width) : 0,
                    miniPlayerRight: miniPlayer ? Math.round(miniPlayer.getBoundingClientRect().right) : 0,
                    miniButtons,
                    subtabsStripScrollable: subtabsStrip ? subtabsStrip.scrollWidth >= subtabsStrip.clientWidth : false,
                    subtabsCount: subtabs.length,
                    subtabsMinHeight: subtabs.length > 0 ? Math.min(...subtabs.map(el => Math.round(el.getBoundingClientRect().height))) : 0,
                };
            });

            expect(metrics.mainWidth, `${testCase.name} main width`).toBeGreaterThanOrEqual(testCase.fold.left - 2);
            expect(metrics.bottomNavRight, `${testCase.name} bottom nav right`).toBeLessThanOrEqual(metrics.hingeLeft + 1);
            expect(metrics.miniPlayerWidth, `${testCase.name} mini-player width`).toBeGreaterThanOrEqual(300);
            expect(metrics.miniPlayerRight, `${testCase.name} mini-player right`).toBeLessThanOrEqual(metrics.hingeLeft + 1);
            expect(metrics.miniButtons.length, `${testCase.name} mini-player buttons`).toBeGreaterThanOrEqual(2);
            for (let i = 0; i < metrics.miniButtons.length; i += 1) {
                const btn = metrics.miniButtons[i];
                expect(btn.width, `${testCase.name} mini button ${i} width`).toBeGreaterThanOrEqual(43.5);
                expect(btn.height, `${testCase.name} mini button ${i} height`).toBeGreaterThanOrEqual(43.5);
                if (i > 0) {
                    expect(btn.left, `${testCase.name} mini button ${i} non-overlap`).toBeGreaterThanOrEqual(metrics.miniButtons[i - 1].right - 1);
                }
            }
            expect(metrics.subtabsCount, `${testCase.name} compact subtabs count`).toBeGreaterThanOrEqual(2);
            expect(metrics.subtabsMinHeight, `${testCase.name} compact subtabs hit height`).toBeGreaterThanOrEqual(44);
            expect(metrics.subtabsStripScrollable, `${testCase.name} subtabs strip`).toBe(true);
            await expect.poll(() => readFirstGalleryGridColumnCount(page), { timeout: 10_000 }).toBe(2);
        }
    });

    test('foldable Player dynamic transitions: Book hinge split -> Tabletop upper/lower decks with 44px hitboxes -> Flat cleanup', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.foldableBook);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);
        await openFirstTrackInPlayer(page);

        // 1. Switch to Book posture: left panel aligns to fold-left (430px), visual safe area starts at fold-right (454px).
        await applyFoldPosture(page, ANDROID_FOLD_PRESETS.book);
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-posture', 'book');
        await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'split-landscape');
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-aligned', 'book');
        await expect(page.getByTestId('android-split-stage-left')).toHaveAttribute('data-fold-aligned', 'book');
        const darkBookSplitBg = await page.getByTestId('android-split-stage-left').evaluate(
            el => getComputedStyle(el).backgroundColor,
        );
        expect(darkBookSplitBg).toBe('rgba(0, 0, 0, 0)');

        await expect.poll(async () => {
            const leftBox = await page.getByTestId('android-split-stage-left').boundingBox();
            const safeBox = await page.locator('[data-testid="player-visual-surface"] [data-visualizer-safe-area="true"]').first().boundingBox();
            if (!leftBox || !safeBox) return null;
            return {
                leftRightEdge: Math.round(leftBox.x + leftBox.width),
                safeLeftEdge: Math.round(safeBox.x),
            };
        }, { timeout: 10_000 }).toEqual({
            leftRightEdge: ANDROID_FOLD_PRESETS.book.left,
            safeLeftEdge: ANDROID_FOLD_PRESETS.book.right,
        });

        // 2. Switch to Tabletop posture: upper visual stage <= fold-top (410px), lower control deck >= fold-bottom (430px).
        await applyFoldPosture(page, ANDROID_FOLD_PRESETS.tabletop);
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-posture', 'tabletop');
        await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'tabletop');
        await expect(page.locator('html')).not.toHaveAttribute('data-android-fold-aligned', /.+/);

        const tabletopHeader = page.getByTestId('android-tabletop-header');
        const tabletopControls = page.getByTestId('android-tabletop-controls');
        await tabletopHeader.waitFor({ state: 'visible', timeout: 10_000 });
        await tabletopControls.waitFor({ state: 'visible', timeout: 10_000 });

        const darkTabletopSurface = await page.evaluate(() => {
            const header = document.querySelector<HTMLElement>('[data-testid="android-tabletop-header"]');
            const controls = document.querySelector<HTMLElement>('[data-testid="android-tabletop-controls"]');
            return {
                headerBg: header ? getComputedStyle(header).backgroundColor : '',
                controlsBgImage: controls ? getComputedStyle(controls).backgroundImage : '',
            };
        });
        expect(darkTabletopSurface.headerBg).toBe('rgba(0, 0, 0, 0)');
        expect(darkTabletopSurface.controlsBgImage).toContain('linear-gradient');

        await expect.poll(async () => {
            const controlsBox = await tabletopControls.boundingBox();
            const safeBox = await page.locator('[data-testid="player-visual-surface"] [data-visualizer-safe-area="true"]').first().boundingBox();
            if (!controlsBox || !safeBox) return false;
            return (
                controlsBox.y >= ANDROID_FOLD_PRESETS.tabletop.bottom - 1
                && (safeBox.y + safeBox.height) <= ANDROID_FOLD_PRESETS.tabletop.top + 1
            );
        }, { timeout: 10_000 }).toBe(true);

        // Verify all core tabletop controls are unobstructed by elementFromPoint and meet the 44px touch target floor.
        const tabletopAudit = await auditControlsHitAndSize(page, [
            'android-player-back',
            'android-player-toggle-play',
            'android-queue-btn',
            'android-lyric-style-btn',
            'android-quality-btn',
        ]);
        expect(tabletopAudit.ok, `Tabletop hitbox failures: ${JSON.stringify(tabletopAudit.failures)}`).toBe(true);

        // 3. Restore Flat posture: tabletop deck unmounts, fold-aligned clears, stage falls back to split-landscape.
        await applyFoldPosture(page, ANDROID_FOLD_PRESETS.flat);
        await expect(page.locator('html')).toHaveAttribute('data-android-fold-posture', 'flat');
        await expect(page.locator('html')).toHaveAttribute('data-android-stage', 'split-landscape');
        await expect(page.locator('html')).not.toHaveAttribute('data-android-fold-aligned', /.+/);
        await expect(tabletopControls).toHaveCount(0);
    });

    test('useAndroidGestureExclusion: priority ordering, viewport clamping, aria-modal filtering, deduplication & resync', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await page.addInitScript(() => {
            sessionStorage.setItem('android_test_streaming_layout', 'carousel');
        });
        await setupAndroidSession(page, {
            nativeBridge: true,
            bandcampSignedIn: true,
            soundcloudSignedIn: true,
        });
        await waitForAndroidHome(page);

        // 1. Home carousel view reports clamped priority-50 rects for visible `.android-carousel-row` containers.
        await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel"]').waitFor({
            state: 'visible',
            timeout: 25_000,
        });
        await page.locator('.android-carousel-row').first().waitFor({ state: 'visible', timeout: 15_000 });

        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            if (!latest || latest.length === 0) return false;
            const hasCarousel = latest.some(rect => rect.priority === 50);
            const allClamped = latest.every(rect => (
                rect.left >= 0
                && rect.top >= 0
                && rect.right <= ANDROID_VIEWPORTS.tabletTouch.width
                && rect.bottom <= ANDROID_VIEWPORTS.tabletTouch.height
                && rect.right > rect.left
                && rect.bottom > rect.top
            ));
            return hasCarousel && allClamped;
        }, { timeout: 10_000 }).toBe(true);

        // 2. Opening a top-level `[aria-modal="true"]` Settings modal filters out underlying carousel rects.
        await page.getByTestId('android-rail-settings-btn').click();
        await page.locator('[aria-modal="true"]').first().waitFor({ state: 'visible', timeout: 10_000 });
        await expect.poll(async () => getLatestGestureExclusionRects(page), { timeout: 10_000 }).toEqual([]);

        // Closing Settings restores home carousel gesture exclusion rects.
        await dispatchAndroidBack(page);
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached', timeout: 10_000 });
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(latest && latest.some(rect => rect.priority === 50));
        }, { timeout: 10_000 }).toBe(true);

        // 3. Entering Player reports descending priority rects starting with `.android-scrubber` (priority 100).
        await openFirstTrackInPlayer(page);
        await wakePlayerHud(page);

        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            if (!latest || latest.length === 0) return false;
            const prioritiesDescending = latest.every((rect, idx) => (
                idx === 0 || (latest[idx - 1].priority ?? 0) >= (rect.priority ?? 0)
            ));
            const allClamped = latest.every(rect => (
                rect.left >= 0
                && rect.top >= 0
                && rect.right <= ANDROID_VIEWPORTS.tabletTouch.width
                && rect.bottom <= ANDROID_VIEWPORTS.tabletTouch.height
                && rect.right > rect.left
                && rect.bottom > rect.top
            ));
            return latest[0].priority === 100 && prioritiesDescending && allClamped;
        }, { timeout: 10_000 }).toBe(true);

        // 4. Deduplication: unchanged layout + repeated resize events must not re-invoke setGestureExclusionRects.
        await clearNativeCalls(page);
        await page.evaluate(() => {
            window.dispatchEvent(new Event('resize'));
            window.dispatchEvent(new Event('resize'));
        });
        await waitForAnimationFrames(page, 8);
        expect(await getGestureExclusionRectCalls(page)).toHaveLength(0);

        // 5. Forced resync: dispatching `folia-android-gesture-exclusion-resync` immediately re-reports scrubber rects.
        await dispatchGestureExclusionResync(page);
        await expect.poll(async () => {
            const calls = await getGestureExclusionRectCalls(page);
            const latest = calls[calls.length - 1];
            return calls.length >= 1 && Boolean(latest?.some(rect => rect.priority === 100));
        }, { timeout: 5_000 }).toBe(true);

        // 6. Player modal filtering: opening PlayQueueSheet (`[aria-modal="true"]`) filters out underlying scrubber.
        await wakePlayerHudAndClick(page, page.getByTestId('android-queue-btn'));
        await page.getByTestId('android-queue-sheet').waitFor({ state: 'visible', timeout: 10_000 });
        await expect.poll(async () => getLatestGestureExclusionRects(page), { timeout: 10_000 }).toEqual([]);

        await dispatchAndroidBack(page);
        await page.getByTestId('android-queue-sheet').waitFor({ state: 'detached', timeout: 10_000 });
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(latest && latest.some(rect => rect.priority === 100));
        }, { timeout: 10_000 }).toBe(true);
    });

    test('useAndroidGestureExclusion: priority 80 slider & 60 surface dynamic mount/hide/unmount, clamping, descending order & modal isolation', async ({ page }) => {
        const viewport = ANDROID_VIEWPORTS.tabletTouch;
        await page.setViewportSize(viewport);
        await page.addInitScript(() => {
            sessionStorage.setItem('android_test_streaming_layout', 'carousel');
        });
        await setupAndroidSession(page, {
            nativeBridge: true,
            bandcampSignedIn: true,
            soundcloudSignedIn: true,
        });
        await waitForAndroidHome(page);

        const assertRectsValidAndDescending = (
            rects: NonNullable<Awaited<ReturnType<typeof getLatestGestureExclusionRects>>>,
        ): boolean => rects.every((rect, idx) => (
            rect.left >= 0
            && rect.top >= 0
            && rect.right <= viewport.width
            && rect.bottom <= viewport.height
            && rect.right > rect.left
            && rect.bottom > rect.top
            && (idx === 0 || (rects[idx - 1].priority ?? 0) >= (rect.priority ?? 0))
        ));

        // 1. Confirm underlying home carousel reports priority 50 before opening Settings modal.
        await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel"]').waitFor({
            state: 'visible',
            timeout: 25_000,
        });
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(latest && latest.some(rect => rect.priority === 50) && assertRectsValidAndDescending(latest));
        }, { timeout: 10_000 }).toBe(true);

        // 2. Open Settings (`[aria-modal="true"]`) and switch to `player` section:
        //    underlying priority-50 rects must be isolated while in-modal slider (80) & surface (60) are collected.
        await page.getByTestId('android-rail-settings-btn').click();
        await page.locator('[data-android-settings="true"]').waitFor({ state: 'visible', timeout: 15_000 });
        await page.locator('[data-settings-nav="player"]').first().click();
        await page.locator('[data-settings-active-section="player"]').waitFor({ state: 'visible', timeout: 10_000 });

        const tintToggle = page.locator('[data-settings-row="latticePosterTint"] button[role="switch"]').first();
        await tintToggle.scrollIntoViewIfNeeded();
        const tintSlider = page.locator('[data-settings-row="latticePosterTintIntensity"] [data-android-gesture-exclusion="slider"]').first();

        // If poster tint starts enabled, verify its in-modal slider (80) is collected while home carousel (50) is isolated,
        // then turn it off to verify dynamic unmount clears priority 80 before testing fresh dynamic mount.
        if ((await tintToggle.getAttribute('aria-checked')) === 'true') {
            await tintSlider.waitFor({ state: 'visible', timeout: 10_000 });
            await tintSlider.scrollIntoViewIfNeeded();
            await expect.poll(async () => {
                const latest = await getLatestGestureExclusionRects(page);
                return Boolean(
                    latest
                    && latest.some(rect => rect.priority === 80)
                    && !latest.some(rect => rect.priority === 50)
                    && assertRectsValidAndDescending(latest),
                );
            }, { timeout: 10_000 }).toBe(true);

            await clearNativeCalls(page);
            await tintToggle.click();
            await expect(tintToggle).toHaveAttribute('aria-checked', 'false');
            await tintSlider.waitFor({ state: 'detached', timeout: 10_000 });
        }

        // Without tint enabled, modal has no visible slider/surface and underlying priority-50 is filtered out.
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(
                latest
                && !latest.some(rect => rect.priority === 80)
                && !latest.some(rect => rect.priority === 50),
            );
        }, { timeout: 10_000 }).toBe(true);

        // 3. Dynamic mount of Slider (`data-android-gesture-exclusion="slider"`, priority 80) via Reveal:
        //    MutationObserver relevance filter must trigger `setGestureExclusionRects` automatically without manual resync.
        await clearNativeCalls(page);
        await tintToggle.click();
        await expect(tintToggle).toHaveAttribute('aria-checked', 'true');

        await tintSlider.waitFor({ state: 'visible', timeout: 10_000 });
        await tintSlider.scrollIntoViewIfNeeded();

        await expect.poll(async () => {
            const calls = await getGestureExclusionRectCalls(page);
            const latest = calls[calls.length - 1];
            if (!latest || latest.length === 0) return false;
            return (
                latest.some(rect => rect.priority === 80)
                && !latest.some(rect => rect.priority === 50)
                && assertRectsValidAndDescending(latest)
            );
        }, { timeout: 10_000 }).toBe(true);

        // 4. Dynamic mount of FastColorPicker (`data-android-gesture-exclusion="surface"`, priority 60) via Reveal:
        //    Both priority 80 (slider) and priority 60 (surface) must be reported in descending order (80 >= 60).
        const customColorToggle = page.locator('[data-settings-row="latticePosterTintCustomColor"] button[role="switch"]').first();
        await customColorToggle.scrollIntoViewIfNeeded();
        await clearNativeCalls(page);
        await customColorToggle.click();
        await expect(customColorToggle).toHaveAttribute('aria-checked', 'true');

        const fastColorPicker = page.locator('[data-settings-row="latticePosterTintColor"] [data-android-gesture-exclusion="surface"]').first();
        await fastColorPicker.waitFor({ state: 'visible', timeout: 10_000 });
        // Scroll the trailing tint slider into view so both FastColorPicker (above) and Slider (below)
        // sit simultaneously within the 768px viewport without the slider being pushed below the fold.
        await tintSlider.scrollIntoViewIfNeeded();

        await expect.poll(async () => {
            const calls = await getGestureExclusionRectCalls(page);
            const latest = calls[calls.length - 1];
            if (!latest || latest.length < 2) return false;
            const firstSliderIdx = latest.findIndex(rect => rect.priority === 80);
            const firstSurfaceIdx = latest.findIndex(rect => rect.priority === 60);
            return (
                firstSliderIdx !== -1
                && firstSurfaceIdx !== -1
                && firstSliderIdx < firstSurfaceIdx
                && !latest.some(rect => rect.priority === 50)
                && assertRectsValidAndDescending(latest)
            );
        }, { timeout: 10_000 }).toBe(true);

        // 5. Hiding the surface via `hidden` attribute must trigger MutationObserver recalculation and drop priority 60,
        //    then unhiding must restore priority 60.
        await clearNativeCalls(page);
        await fastColorPicker.evaluate(el => el.setAttribute('hidden', ''));
        await expect.poll(async () => {
            const calls = await getGestureExclusionRectCalls(page);
            const latest = calls[calls.length - 1];
            return Boolean(
                latest
                && latest.some(rect => rect.priority === 80)
                && !latest.some(rect => rect.priority === 60)
                && assertRectsValidAndDescending(latest),
            );
        }, { timeout: 10_000 }).toBe(true);

        await clearNativeCalls(page);
        await fastColorPicker.evaluate(el => el.removeAttribute('hidden'));
        await tintSlider.scrollIntoViewIfNeeded();
        await expect.poll(async () => {
            const calls = await getGestureExclusionRectCalls(page);
            const latest = calls[calls.length - 1];
            return Boolean(
                latest
                && latest.some(rect => rect.priority === 80)
                && latest.some(rect => rect.priority === 60)
                && assertRectsValidAndDescending(latest),
            );
        }, { timeout: 10_000 }).toBe(true);

        // 6. Unmounting FastColorPicker & Slider via Reveal toggles must automatically remove priority 60 and 80.
        await clearNativeCalls(page);
        await customColorToggle.click();
        await expect(customColorToggle).toHaveAttribute('aria-checked', 'false');
        await fastColorPicker.waitFor({ state: 'detached', timeout: 10_000 });
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(
                latest
                && latest.some(rect => rect.priority === 80)
                && !latest.some(rect => rect.priority === 60)
                && assertRectsValidAndDescending(latest),
            );
        }, { timeout: 10_000 }).toBe(true);

        await clearNativeCalls(page);
        await tintToggle.click();
        await expect(tintToggle).toHaveAttribute('aria-checked', 'false');
        await tintSlider.waitFor({ state: 'detached', timeout: 10_000 });
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(
                latest
                && !latest.some(rect => rect.priority === 80)
                && !latest.some(rect => rect.priority === 60),
            );
        }, { timeout: 10_000 }).toBe(true);

        // 7. Closing Settings modal restores underlying home carousel priority-50 rects.
        await dispatchAndroidBack(page);
        await page.locator('[data-settings-active-section]').waitFor({ state: 'detached', timeout: 10_000 });
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(latest && latest.some(rect => rect.priority === 50) && assertRectsValidAndDescending(latest));
        }, { timeout: 10_000 }).toBe(true);

        // 8. Non-modal WallToolsRows slider (priority 80) on Classic Grid / 3D Wall:
        //    Opening WallTools panel dynamically mounts the range slider and ranks priority 80 ahead of `.lattice-field` (20).
        await page.getByTestId('android-classic-grid-btn').click();
        await page.getByTestId('android-touch-library-return').waitFor({ state: 'visible', timeout: 15_000 });
        await page.locator('.lattice-field').first().waitFor({ state: 'visible', timeout: 15_000 });

        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(latest && latest.some(rect => rect.priority === 20) && assertRectsValidAndDescending(latest));
        }, { timeout: 10_000 }).toBe(true);

        const wallToolsTrigger = page.locator('.lattice-tools button').last();
        await wallToolsTrigger.waitFor({ state: 'visible', timeout: 10_000 });
        await clearNativeCalls(page);
        await wallToolsTrigger.click();

        const wallToolsSlider = page.locator('.lattice-tools-panel [data-wall-tools-slider] input[data-android-gesture-exclusion="slider"]').first();
        await wallToolsSlider.waitFor({ state: 'visible', timeout: 10_000 });

        await expect.poll(async () => {
            const calls = await getGestureExclusionRectCalls(page);
            const latest = calls[calls.length - 1];
            if (!latest || latest.length === 0) return false;
            const firstSliderIdx = latest.findIndex(rect => rect.priority === 80);
            const firstFieldIdx = latest.findIndex(rect => rect.priority === 20);
            return (
                firstSliderIdx !== -1
                && (firstFieldIdx === -1 || firstSliderIdx < firstFieldIdx)
                && assertRectsValidAndDescending(latest)
            );
        }, { timeout: 10_000 }).toBe(true);

        // Dismissing WallTools panel unmounts the slider and drops priority 80 automatically.
        await clearNativeCalls(page);
        await dispatchAndroidBack(page);
        await page.locator('.lattice-tools-panel').waitFor({ state: 'detached', timeout: 10_000 });
        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(
                latest
                && !latest.some(rect => rect.priority === 80)
                && latest.some(rect => rect.priority === 20)
                && assertRectsValidAndDescending(latest),
            );
        }, { timeout: 10_000 }).toBe(true);
    });

    test('high-frequency touch panels: player sheets, classic grid return-pill idle hide/restore & hardware Back dismissal', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, { nativeBridge: true });
        await page.clock.install();
        await waitForAndroidHome(page);

        await openFirstTrackInPlayer(page);

        // 1. Player bottom sheets: PlayQueueSheet, LyricStyleSheet, AudioQualitySheet open unobstructed & dismiss via Back.
        for (const [triggerId, sheetId] of [
            ['android-queue-btn', 'android-queue-sheet'],
            ['android-lyric-style-btn', 'android-lyric-style-sheet'],
            ['android-quality-btn', 'android-quality-sheet'],
        ] as const) {
            await wakePlayerHudAndClick(page, page.getByTestId(triggerId));
            const sheet = page.getByTestId(sheetId);
            await sheet.waitFor({ state: 'visible', timeout: 10_000 });

            const sheetAudit = await page.evaluate((id: string) => {
                const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
                if (!el) return { ok: false, reason: 'missing sheet' };
                const closeBtn = el.querySelector<HTMLButtonElement>('button[aria-label]');
                if (!closeBtn) return { ok: false, reason: 'missing close button' };
                const rect = closeBtn.getBoundingClientRect();
                const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                return {
                    ok: Boolean(hit && (hit === closeBtn || closeBtn.contains(hit)))
                        && rect.width >= 44
                        && rect.height >= 44,
                    width: Math.round(rect.width),
                    height: Math.round(rect.height),
                };
            }, sheetId);
            expect(sheetAudit.ok, `${sheetId} close button audit failed: ${JSON.stringify(sheetAudit)}`).toBe(true);

            await dispatchAndroidBack(page);
            await sheet.waitFor({ state: 'detached', timeout: 10_000 });
        }

        // Exit Player back to Home via hardware Back.
        await dispatchAndroidBack(page);
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });

        // 2. Classic grid / 3D wall: verify return pill idle hide/touch restore & WallTools hardware Back exit.
        await page.getByTestId('android-classic-grid-btn').click();
        const returnPill = page.getByTestId('android-touch-library-return');
        await returnPill.waitFor({ state: 'visible', timeout: 15_000 });
        await expect(returnPill).toHaveAttribute('data-idle', 'false');

        const activePillAudit = await auditControlsHitAndSize(page, ['android-touch-library-return']);
        expect(activePillAudit.ok, `Return pill active hitbox: ${JSON.stringify(activePillAudit.failures)}`).toBe(true);

        // Fast-forward past 4.5s idle window -> return pill hides and becomes inert so wall cards stay unobstructed.
        await page.clock.fastForward(WALL_RETURN_IDLE_ADVANCE_MS);
        await expect(returnPill).toHaveAttribute('data-idle', 'true');
        const isPillInert = await returnPill.evaluate(el => (el as HTMLElement).inert || el.hasAttribute('inert'));
        expect(isPillInert).toBe(true);

        // Touch wake restores return pill visibility and unobstructed hit target.
        await page.touchscreen.tap(512, 384);
        await expect(returnPill).toHaveAttribute('data-idle', 'false');
        const restoredPillAudit = await auditControlsHitAndSize(page, ['android-touch-library-return']);
        expect(restoredPillAudit.ok, `Return pill restored hitbox: ${JSON.stringify(restoredPillAudit.failures)}`).toBe(true);

        // Open WallTools panel, verify panel menu is unobstructed, and dismiss via hardware Back.
        const wallToolsTrigger = page.locator('.lattice-tools button').last();
        await wallToolsTrigger.waitFor({ state: 'visible', timeout: 10_000 });
        await wallToolsTrigger.click();
        const wallToolsPanel = page.locator('.lattice-tools-panel');
        await wallToolsPanel.waitFor({ state: 'visible', timeout: 10_000 });

        const panelHitOk = await page.evaluate(() => {
            const panel = document.querySelector<HTMLElement>('.lattice-tools-panel');
            if (!panel) return false;
            const item = panel.querySelector<HTMLElement>('button.lattice-tools-action, button.lattice-tools-quick-action, button[role="switch"]');
            if (!item) return false;
            const rect = item.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return Boolean(hit && (hit === item || item.contains(hit)));
        });
        expect(panelHitOk).toBe(true);

        await dispatchAndroidBack(page);
        await wallToolsPanel.waitFor({ state: 'detached', timeout: 10_000 });

        // Wake wall chrome if idle, then return to Android touch library via return pill.
        await page.touchscreen.tap(512, 384);
        await expect(returnPill).toHaveAttribute('data-idle', 'false');
        await returnPill.click();
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });
    });

    test('foldable player safe-area net height, zero top-clip/topbar-overlap, 16px zero-crease hinge gap & daylight scrim/tabletop contrast', async ({ page }) => {
        // 1. 日光模式下验证手机竖屏底栏与折叠屏半折底栏渐变遮罩、Keep Screen On 激活色与 1A 无底框工具栏。
        await page.setViewportSize({ width: 390, height: 844 });
        await setupAndroidSession(page, { nativeBridge: true, daylight: true });
        await waitForAndroidHome(page);
        await openFirstTrackInPlayer(page);
        await wakePlayerHud(page);

        const portraitHeaderBg = await page.getByTestId('android-player-header').evaluate(
            el => getComputedStyle(el).backgroundColor,
        );
        expect(portraitHeaderBg).toBe('rgba(0, 0, 0, 0)');

        const portraitScrimBg = await page.getByTestId('android-player-footer').evaluate(
            el => getComputedStyle(el).backgroundImage,
        );
        expect(portraitScrimBg).toContain('linear-gradient');

        // 切换至 840x900 折叠屏 Tabletop 日光态，激活 Keep Screen On 并验证底栏渐变遮罩与激活文字色。
        await page.setViewportSize({ width: 840, height: 900 });
        await applyFoldPosture(page, {
            posture: 'tabletop',
            orientation: 'horizontal',
            isSeparating: true,
            occlusionType: 'none',
            left: 0,
            top: 450,
            right: 840,
            bottom: 450,
            width: 840,
            height: 0,
        });
        const tabletopControls = page.getByTestId('android-tabletop-controls');
        await tabletopControls.waitFor({ state: 'visible', timeout: 10_000 });
        await page.getByTestId('android-keep-screen-on-btn').click();
        await expect(page.getByTestId('android-keep-screen-on-btn')).toHaveAttribute('aria-pressed', 'true');

        const tabletopDaylightAudit = await page.evaluate(() => {
            const header = document.querySelector<HTMLElement>('[data-testid="android-tabletop-header"]');
            const controls = document.querySelector<HTMLElement>('[data-testid="android-tabletop-controls"]');
            const keepBtn = document.querySelector<HTMLElement>('[data-testid="android-keep-screen-on-btn"]');
            const dock = controls?.querySelector<HTMLElement>('.android-utility-dock');
            return {
                headerBg: header ? getComputedStyle(header).backgroundColor : '',
                scrimBg: controls ? getComputedStyle(controls).backgroundImage : '',
                keepBtnColor: keepBtn ? getComputedStyle(keepBtn).color : '',
                dockBg: dock ? getComputedStyle(dock).backgroundColor : '',
                dockBorderWidth: dock ? getComputedStyle(dock).borderTopWidth : '',
                dockBackdropFilter: dock ? getComputedStyle(dock).backdropFilter : '',
            };
        });
        expect(tabletopDaylightAudit.headerBg).toBe('rgba(0, 0, 0, 0)');
        expect(tabletopDaylightAudit.scrimBg).toContain('linear-gradient');
        // 日光态 Keep Screen On 激活项不得退回暗色浅黄 rgb(253, 230, 138)。
        expect(tabletopDaylightAudit.keepBtnColor).not.toBe('rgb(253, 230, 138)');
        expect(tabletopDaylightAudit.dockBg).toBe('rgba(0, 0, 0, 0)');
        expect(tabletopDaylightAudit.dockBorderWidth).toBe('0px');
        expect(tabletopDaylightAudit.dockBackdropFilter === 'none' || tabletopDaylightAudit.dockBackdropFilter === '').toBe(true);

        // 2. 竖折机桌面态（412x540 与 390x600，真实安全区 + 0px 折痕）：scrollTop=0 顶部裁切为 0px，且维持 >=16px 对称折痕缓冲。
        const flipTabletopCases = [
            { name: 'Flip 412x540', width: 412, height: 540, safeTop: 28, safeBottom: 24, foldY: 270 },
            { name: 'Flip 390x600', width: 390, height: 600, safeTop: 32, safeBottom: 34, foldY: 300 },
        ];
        for (const item of flipTabletopCases) {
            await page.setViewportSize({ width: item.width, height: item.height });
            await applySafeInsets(page, { top: item.safeTop, bottom: item.safeBottom });
            await applyFoldPosture(page, {
                posture: 'tabletop',
                orientation: 'horizontal',
                isSeparating: true,
                occlusionType: 'none',
                left: 0,
                top: item.foldY,
                right: item.width,
                bottom: item.foldY,
                width: item.width,
                height: 0,
            });
            await expect.poll(async () => page.evaluate(() => {
                const controls = document.querySelector<HTMLElement>('[data-testid="android-tabletop-controls"]');
                const safeArea = document.querySelector<HTMLElement>('[data-testid="player-visual-surface"] [data-visualizer-safe-area="true"]');
                const title = controls?.querySelector<HTMLElement>('h2');
                if (!controls || !safeArea || !title) return null;
                controls.scrollTop = 0;
                const cRect = controls.getBoundingClientRect();
                const tRect = title.getBoundingClientRect();
                const sRect = safeArea.getBoundingClientRect();
                return {
                    topClipPx: Math.max(0, cRect.top - tRect.top),
                    hingeGapPx: Math.round(cRect.top - sRect.bottom),
                };
            }), { timeout: 10_000 }).toEqual({
                topClipPx: 0,
                hingeGapPx: 16,
            });
        }

        // 3. 书本态（884x737、768x730）与横屏平板（1280x730）真实安全区下：封面与顶栏重叠为 0px，按钮 100% 可命中，0px 书本折痕维持 16px 缓冲。
        const splitCases = [
            { name: 'Book 884x737', width: 884, height: 737, safeTop: 28, safeBottom: 24, bookFoldX: 442 },
            { name: 'Book 768x730', width: 768, height: 730, safeTop: 28, safeBottom: 24, bookFoldX: 384 },
            { name: 'Tablet 1280x730', width: 1280, height: 730, safeTop: 28, safeBottom: 24, bookFoldX: null },
        ];
        for (const item of splitCases) {
            await page.setViewportSize({ width: item.width, height: item.height });
            await applySafeInsets(page, { top: item.safeTop, bottom: item.safeBottom });
            if (item.bookFoldX !== null) {
                await applyFoldPosture(page, {
                    posture: 'book',
                    orientation: 'vertical',
                    isSeparating: true,
                    occlusionType: 'none',
                    left: item.bookFoldX,
                    top: 0,
                    right: item.bookFoldX,
                    bottom: item.height,
                    width: 0,
                    height: item.height,
                });
            } else {
                await applyFoldPosture(page, ANDROID_FOLD_PRESETS.flat);
            }
            await wakePlayerHud(page);
            await expect(page.getByTestId('android-split-stage-left')).toHaveAttribute('data-compact-split', 'true');
            const daylightSplitLeftBg = await page.getByTestId('android-split-stage-left').evaluate(
                el => getComputedStyle(el).backgroundColor,
            );
            expect(daylightSplitLeftBg, `${item.name} split left backgroundColor`).toBe('rgba(0, 0, 0, 0)');

            await expect.poll(async () => page.evaluate(() => {
                const leftPane = document.querySelector<HTMLElement>('[data-testid="android-split-stage-left"]');
                const topBar = leftPane?.querySelector<HTMLElement>('[data-testid="android-split-top-bar"]');
                const cover = leftPane?.querySelector<HTMLElement>('.android-cover-frame');
                const safeArea = document.querySelector<HTMLElement>('[data-testid="player-visual-surface"] [data-visualizer-safe-area="true"]');
                if (!leftPane || !topBar || !cover || !safeArea) return null;
                const topBarRect = topBar.getBoundingClientRect();
                const coverRect = cover.getBoundingClientRect();
                const leftRect = leftPane.getBoundingClientRect();
                const safeRect = safeArea.getBoundingClientRect();
                return {
                    overlapPx: Math.max(0, Math.round(topBarRect.bottom - coverRect.top)),
                    hingeGapPx: Math.round(safeRect.left - leftRect.right),
                };
            }), { timeout: 10_000 }).toEqual({
                overlapPx: 0,
                hingeGapPx: item.bookFoldX !== null ? 16 : 0,
            });

            const hitAudit = await auditControlsHitAndSize(page, ['android-player-back']);
            expect(hitAudit.ok, `${item.name} back button hitbox: ${JSON.stringify(hitAudit.failures)}`).toBe(true);
        }
    });
});
