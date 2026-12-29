import { expect, test } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    dispatchAndroidBack,
    getLatestBackInterceptionEnabled,
    getLatestImmersiveModeEnabled,
    getLatestSystemBarAppearance,
    setupAndroidSession,
    waitForAndroidHome,
    wakePlayerHud,
    wakePlayerHudAndClick,
} from './helpers/androidFixtures';

// test/ui/android/overlayBridgeAndWallBackLadder.spec.ts
// Verifies global `isOverlayOpen` coordination across `setImmersiveMode`, `setSystemBarAppearance`,
// and `setBackInterceptionEnabled`, as well as multi-layer Android Back interception ladders
// in Lattice Explore Wall and Bravais Library Wall.

test.describe('android-touch: global isOverlayOpen bridge linkage & wall back interception ladders', () => {
    test('root home <-> global overlay <-> player <-> player sheet <-> root home coordinates back interception, immersive mode, and bar polarity', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        // Use daylight mode so Home/Overlay (light: true) vs Player (light: false) bar polarity contrast is explicit.
        await setupAndroidSession(page, {
            daylight: true,
            nativeBridge: { safeTop: 44, safeBottom: 24, immersiveCutoutTop: 34 },
        });
        await waitForAndroidHome(page);

        // 1. Root Home with no overlays: predictive back yielded (`enabled: false`), dark icons on daylight surface (`light: true`).
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);
        await expect.poll(async () => (await getLatestSystemBarAppearance(page))?.light ?? null, { timeout: 10_000 }).toBe(true);

        // 2. Open global Command Palette over Home -> `isOverlayOpen: true` enables back interception.
        await page.keyboard.press('Control+k');
        await page.getByTestId('command-palette-panel').waitFor({ state: 'visible', timeout: 15_000 });
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // Dismiss Command Palette via Android Back -> returns to root Home (`setBackInterceptionEnabled: false`).
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('command-palette-panel')).toHaveCount(0);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);

        // 3. Open collection detail (`hasHomeSubView: true`) -> back interception enabled.
        await page.getByTestId('android-collection-card').first().click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 20_000 });
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // 4. Enter Player -> immersive enabled, dark player stage switches system bar icons to light (`light: false`), back intercepted.
        await page.getByTestId('android-track-row').first().waitFor({ state: 'visible', timeout: 20_000 });
        await page.getByTestId('android-track-row').first().click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });

        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(true);
        await expect.poll(async () => (await getLatestSystemBarAppearance(page))?.light ?? null, { timeout: 10_000 }).toBe(false);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // 5. Open Queue bottom sheet over Player -> `isOverlayOpen: true` restores system bars (`immersive: false`)
        // and daylight bar icon polarity (`light: true`) while keeping back interception enabled.
        const queueBtn = page.getByTestId('android-queue-btn');
        await wakePlayerHudAndClick(page, queueBtn);
        await page.getByTestId('android-queue-sheet').waitFor({ state: 'visible', timeout: 15_000 });

        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(false);
        await expect.poll(async () => (await getLatestSystemBarAppearance(page))?.light ?? null, { timeout: 10_000 }).toBe(true);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // 6. Back #1 dismisses Queue sheet -> Player restores immersive (`true`) & dark-stage polarity (`light: false`).
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('android-queue-sheet')).toHaveCount(0);
        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(true);
        await expect.poll(async () => (await getLatestSystemBarAppearance(page))?.light ?? null, { timeout: 10_000 }).toBe(false);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // 7. Back #2 exits Player to collection detail -> immersive off, daylight polarity on, back still intercepted (subview open).
        await dispatchAndroidBack(page);
        await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden', timeout: 15_000 });
        await expect(page.getByTestId('android-collection-detail')).toBeVisible();
        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(false);
        await expect.poll(async () => (await getLatestSystemBarAppearance(page))?.light ?? null, { timeout: 10_000 }).toBe(true);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // 8. Back #3 exits collection detail back to root Home -> predictive back yielded (`enabled: false`).
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);
    });

    test('Lattice explore wall & Bravais library wall multi-layer back interception ladder', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, {
            nativeBridge: { safeTop: 28, safeBottom: 20, safeLeft: 16, safeRight: 16, immersiveCutoutTop: 24 },
        });
        await waitForAndroidHome(page);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);

        // Seed a play queue so Lattice PosterWall renders interactive posters.
        await page.getByTestId('android-collection-card').first().click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 20_000 });
        await page.getByTestId('android-collection-play-all').click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
        await dispatchAndroidBack(page);
        await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden', timeout: 15_000 });
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);

        // --- Part A: Lattice PosterWall multi-layer Back ladder ---
        await page.getByTestId('android-open-lattice-btn').click();
        await page.locator('.lattice-root').waitFor({ state: 'visible', timeout: 25_000 });
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);
        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(true);

        // Find an in-viewport poster tile (ignoring virtualized overscan tiles outside the viewport) and tap it to expand.
        await expect.poll(async () => page.evaluate(() => {
            const posters = Array.from(document.querySelectorAll<HTMLElement>('.lattice-poster:not(.is-expanded)'));
            return posters.some(el => {
                const rect = el.getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                return rect.width >= 40 && rect.height >= 40
                    && cx >= 80 && cx <= window.innerWidth - 80
                    && cy >= 80 && cy <= window.innerHeight - 80;
            });
        }), { timeout: 15_000 }).toBe(true);

        const posterPoint = await page.evaluate(() => {
            const posters = Array.from(document.querySelectorAll<HTMLElement>('.lattice-poster:not(.is-expanded)'));
            const candidate = posters.find(el => {
                const rect = el.getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                return rect.width >= 40 && rect.height >= 40
                    && cx >= 80 && cx <= window.innerWidth - 80
                    && cy >= 80 && cy <= window.innerHeight - 80;
            });
            if (!candidate) return null;
            const rect = candidate.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        expect(posterPoint).not.toBeNull();
        if (!posterPoint) return;
        await page.touchscreen.tap(posterPoint.x, posterPoint.y);

        const expandedPoster = page.locator('.lattice-poster.is-expanded').first();
        await expect(expandedPoster).toBeVisible({ timeout: 15_000 });

        // Back #1: collapses expanded poster (`PosterWall` useAndroidBackDismiss) while remaining inside Lattice wall.
        await dispatchAndroidBack(page);
        await expect(expandedPoster).toHaveCount(0);
        await expect(page.locator('.lattice-root')).toBeVisible();
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // Back #2: exits Lattice wall back to root Home and yields predictive back (`enabled: false`).
        await dispatchAndroidBack(page);
        await expect(page.locator('.lattice-root')).toHaveCount(0);
        await expect(page.getByTestId('android-home-surface')).toBeVisible();
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);
        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(false);

        // --- Part B: Bravais Library Wall multi-layer Back ladder ---
        await page.getByTestId('android-classic-grid-btn').click();
        await page.locator('[data-library-stage="bravais"]').waitFor({ state: 'visible', timeout: 30_000 });
        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(true);
        // At Bravais root home wall with no internal sub-state, backHandlerCount === 0 so predictive back is yielded (`false`).
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);

        // Tap an in-viewport NetEase playlist card in Bravais -> enters collection layer (`hasCollectionStack: true`).
        await expect.poll(async () => page.evaluate(() => {
            const buttons = Array.from(
                document.querySelectorAll<HTMLElement>('[role="tabpanel"] button, [role="tabpanel"] [role="button"]'),
            );
            return buttons.some(el => {
                if (!(el.textContent ?? '').includes('歌单 ·')) return false;
                const rect = el.getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                return rect.width >= 40 && rect.height >= 40
                    && cx >= 40 && cx <= window.innerWidth - 40
                    && cy >= 40 && cy <= window.innerHeight - 40;
            });
        }), { timeout: 15_000 }).toBe(true);

        const cardPoint = await page.evaluate(() => {
            const buttons = Array.from(
                document.querySelectorAll<HTMLElement>('[role="tabpanel"] button, [role="tabpanel"] [role="button"]'),
            );
            const candidate = buttons.find(el => {
                if (!(el.textContent ?? '').includes('歌单 ·')) return false;
                const rect = el.getBoundingClientRect();
                const cx = rect.left + rect.width / 2;
                const cy = rect.top + rect.height / 2;
                return rect.width >= 40 && rect.height >= 40
                    && cx >= 40 && cx <= window.innerWidth - 40
                    && cy >= 40 && cy <= window.innerHeight - 40;
            });
            if (!candidate) return null;
            const rect = candidate.getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
        expect(cardPoint).not.toBeNull();
        if (!cardPoint) return;
        await page.touchscreen.tap(cardPoint.x, cardPoint.y);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // Open the collection's list panel via seam "列表" button (`panel` step in Bravais back ladder).
        const openListBtn = page.getByRole('region', { name: '信息条' }).getByRole('button', { name: '列表', exact: true });
        await openListBtn.waitFor({ state: 'visible', timeout: 15_000 });
        await openListBtn.click();
        const closeListBtn = page.locator('[data-bravais-seam-action="close-list"]').first();
        await closeListBtn.waitFor({ state: 'visible', timeout: 15_000 });

        // Back #1: closes Bravais list panel (`panel` step) while remaining inside the collection (`enabled: true`).
        await dispatchAndroidBack(page);
        await expect(closeListBtn).toHaveCount(0);
        await expect(page.locator('[data-library-stage="bravais"]')).toBeVisible();
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // Back #2: pops the collection layer back to Bravais root home wall -> predictive back yielded (`enabled: false`).
        await dispatchAndroidBack(page);
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);

        // Return from Bravais to Touch Home via return control -> restores non-immersive Home and keeps predictive back yielded (`false`).
        await wakePlayerHud(page);
        const returnBtn = page.getByTestId('android-touch-library-return');
        await returnBtn.waitFor({ state: 'visible', timeout: 15_000 });
        await returnBtn.click();
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 15_000 });
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(false);
        await expect.poll(() => getLatestImmersiveModeEnabled(page), { timeout: 10_000 }).toBe(false);
    });
});
