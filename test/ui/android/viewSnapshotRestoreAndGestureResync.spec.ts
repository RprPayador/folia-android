import { expect, test } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    armAndroidActivityRecreation,
    clearNativeCalls,
    dispatchAndroidBack,
    dispatchGestureExclusionResync,
    getGestureExclusionRectCalls,
    getLatestGestureExclusionRects,
    getNativeCalls,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';

// test/ui/android/viewSnapshotRestoreAndGestureResync.spec.ts
// Real-browser regression suite for Android `savedInstanceState` view snapshot persistence &
// reload restoration (`activeSection`, `activeTab`, `selectedCollection`, `useClassicGrid`),
// cold-start stale-snapshot clearing, and post-reload `useAndroidGestureExclusion` resync.

test.describe('android-touch: savedInstanceState view snapshot restore & gesture exclusion resync', () => {
    test('Activity recreation restores activeTab, selectedCollection, and useClassicGrid across real reloads', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);

        // 1. Switch to Albums sub-tab and open a collection detail pane to persist an Android UI snapshot.
        const albumsTab = page.getByTestId('android-tab-albums');
        await albumsTab.click();
        await expect(albumsTab).toHaveAttribute('aria-selected', 'true');

        await page.getByTestId('android-collection-card').first().waitFor({ state: 'visible', timeout: 20_000 });
        await page.getByTestId('android-collection-card').first().click();
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 20_000 });

        await expect.poll(async () => page.evaluate(() => {
            const raw = localStorage.getItem('android_ui_session_snapshot_v1');
            if (!raw) return null;
            const parsed = JSON.parse(raw) as {
                activeSection?: string;
                activeTab?: string;
                selectedCollection?: { id?: string | number; name?: string } | null;
                useClassicGrid?: boolean;
            };
            return {
                activeSection: parsed.activeSection,
                activeTab: parsed.activeTab,
                hasCollection: Boolean(parsed.selectedCollection?.name),
                useClassicGrid: parsed.useClassicGrid,
            };
        }), { timeout: 10_000 }).toEqual({
            activeSection: 'streaming',
            activeTab: 'albums',
            hasCollection: true,
            useClassicGrid: false,
        });

        // 2. Simulate Activity recreation (early savedInstanceState global) and reload the page.
        await armAndroidActivityRecreation(page, {
            restoredFromSavedState: true,
            preserveSnapshots: true,
            launchContextMode: 'global',
        });
        await page.reload({ waitUntil: 'domcontentloaded' });

        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
        await expect(page.getByTestId('android-home-surface')).toHaveAttribute('data-android-section', 'streaming');
        await expect(page.getByTestId('android-tab-albums')).toHaveAttribute('aria-selected', 'true');
        await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 20_000 });

        // 3. Dismiss detail pane, switch into classic grid / 3D wall (`useClassicGrid: true`), and verify reload restore via plugin `getLaunchContext()`.
        await dispatchAndroidBack(page);
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);

        await page.getByTestId('android-classic-grid-btn').click();
        await page.getByTestId('android-touch-library-return').waitFor({ state: 'visible', timeout: 20_000 });

        await expect.poll(async () => page.evaluate(() => {
            const raw = localStorage.getItem('android_ui_session_snapshot_v1');
            return raw ? (JSON.parse(raw) as { useClassicGrid?: boolean }).useClassicGrid : null;
        }), { timeout: 10_000 }).toBe(true);

        await armAndroidActivityRecreation(page, {
            restoredFromSavedState: true,
            preserveSnapshots: true,
            launchContextMode: 'plugin',
        });
        await page.reload({ waitUntil: 'domcontentloaded' });

        await page.getByTestId('android-touch-library-return').waitFor({ state: 'visible', timeout: 30_000 });
        await expect.poll(async () => (await getNativeCalls(page, 'getLaunchContext')).length, { timeout: 10_000 })
            .toBeGreaterThanOrEqual(1);
    });

    test('cold start clears stale session snapshots and lands on default Android home instead of classic grid', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);

        await page.getByTestId('android-classic-grid-btn').click();
        await page.getByTestId('android-touch-library-return').waitFor({ state: 'visible', timeout: 20_000 });

        await expect.poll(async () => page.evaluate(() => {
            const raw = localStorage.getItem('android_ui_session_snapshot_v1');
            return raw ? (JSON.parse(raw) as { useClassicGrid?: boolean }).useClassicGrid : null;
        }), { timeout: 10_000 }).toBe(true);

        // Reload with `restoredFromSavedState: false` (cold start) while stale snapshots are still in localStorage.
        await armAndroidActivityRecreation(page, {
            restoredFromSavedState: false,
            preserveSnapshots: true,
            launchContextMode: 'plugin',
        });
        await page.reload({ waitUntil: 'domcontentloaded' });

        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
        await expect(page.getByTestId('android-touch-library-return')).toHaveCount(0);
        await expect(page.getByTestId('android-collection-detail')).toHaveCount(0);
        await expect.poll(async () => page.evaluate(() => {
            const raw = localStorage.getItem('android_ui_session_snapshot_v1');
            return raw ? (JSON.parse(raw) as { useClassicGrid?: boolean }).useClassicGrid : false;
        }), { timeout: 10_000 }).toBe(false);
    });

    test('post-reload Activity recreation re-synchronizes useAndroidGestureExclusion rects and handles resync events', async ({ page }) => {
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

        await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel"]').waitFor({
            state: 'visible',
            timeout: 25_000,
        });
        await page.locator('.android-carousel-row').first().waitFor({ state: 'visible', timeout: 15_000 });

        await expect.poll(async () => {
            const latest = await getLatestGestureExclusionRects(page);
            return Boolean(latest && latest.some(rect => rect.priority === 50));
        }, { timeout: 10_000 }).toBe(true);

        // Reload as an Activity recreation and verify gesture exclusion rects are re-reported on the fresh WebView instance.
        await armAndroidActivityRecreation(page, {
            restoredFromSavedState: true,
            preserveSnapshots: true,
            launchContextMode: 'global',
        });
        await page.reload({ waitUntil: 'domcontentloaded' });

        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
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

        // Clearing recorded calls and dispatching a native resync event after reload must immediately re-report rects.
        await clearNativeCalls(page);
        await dispatchGestureExclusionResync(page);
        await expect.poll(async () => {
            const calls = await getGestureExclusionRectCalls(page);
            const latest = calls[calls.length - 1];
            return calls.length >= 1 && Boolean(latest?.some(rect => rect.priority === 50));
        }, { timeout: 10_000 }).toBe(true);
    });
});
