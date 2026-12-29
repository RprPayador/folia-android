import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    getLatestBackInterceptionEnabled,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';

// test/ui/android/playlistOrderTouchDrag.spec.ts
// Verifies touchscreen Pointer drag reordering inside `FoliaPlaylistOrderDialog`:
// coarse-pointer drag handle visibility (`data-order-drag-handle="song"`), real touch PointerEvent
// down/move/up sequence with live drop indicator, DOM `[data-order-index]` reorder, and persisted save.

async function createFoliaPlaylistOnAndroid(page: Page, name: string): Promise<void> {
    const createBtn = page.getByTestId('android-folia-create-btn');
    await createBtn.waitFor({ state: 'visible', timeout: 15_000 });
    if ((await createBtn.getAttribute('aria-expanded')) !== 'true') {
        await createBtn.click();
    }
    const input = page.locator('[data-testid="android-folia-view"] form input[type="text"]').first();
    await input.waitFor({ state: 'visible', timeout: 10_000 });
    await input.fill(name);
    await page.locator('[data-testid="android-folia-view"] form button[type="submit"]').first().click();
    await expect(page.getByTestId('android-folia-view')).toContainText(name, { timeout: 15_000 });
}

async function readOrderDialogRowTitles(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"] [data-order-index]'));
        rows.sort((a, b) => Number(a.dataset.orderIndex) - Number(b.dataset.orderIndex));
        return rows.map(row => row.querySelector<HTMLElement>('[role="checkbox"]')?.getAttribute('aria-label') ?? '');
    });
}

test.describe('android-touch: FoliaPlaylistOrderDialog touchscreen pointer drag reorder', () => {
    test('touch pointer drag on data-order-drag-handle="song" updates drop line, DOM order, and persists on Save', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, {
            nativeBridge: { safeTop: 28, safeBottom: 20, safeLeft: 16, safeRight: 16, immersiveCutoutTop: 24 },
        });
        await waitForAndroidHome(page);

        // 1. Switch to Folia tab and create three custom playlists so reorder is enabled.
        await page.getByTestId('android-nav-folia').click();
        await page.getByTestId('android-folia-view').waitFor({ state: 'visible', timeout: 15_000 });

        await createFoliaPlaylistOnAndroid(page, 'Alpha 歌单');
        await createFoliaPlaylistOnAndroid(page, 'Beta 歌单');
        await createFoliaPlaylistOnAndroid(page, 'Gamma 歌单');

        // 2. Enter Bravais library wall -> Folia tab -> open `FoliaPlaylistOrderDialog` via `folia-reorder-playlists`.
        await page.getByTestId('android-classic-grid-btn').click();
        await page.locator('[data-library-stage="bravais"]').waitFor({ state: 'visible', timeout: 30_000 });

        // Switch Bravais home tab to Folia if not already active.
        const foliaTab = page.locator('[data-library-stage="bravais"] [role="tab"]', { hasText: 'Folia' }).first();
        await foliaTab.waitFor({ state: 'visible', timeout: 15_000 });
        await foliaTab.click();

        const reorderAction = page.getByRole('button', { name: '调整歌单顺序' }).first();
        await reorderAction.waitFor({ state: 'visible', timeout: 15_000 });
        await expect(reorderAction).toBeEnabled();
        await reorderAction.click();

        const dialog = page.locator('[role="dialog"]').first();
        await dialog.waitFor({ state: 'visible', timeout: 15_000 });
        await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

        // 3. Verify initial row order and that `data-order-drag-handle="song"` is visible on touch viewport.
        await expect.poll(() => readOrderDialogRowTitles(page), { timeout: 10_000 }).toEqual([
            'Alpha 歌单',
            'Beta 歌单',
            'Gamma 歌单',
        ]);

        const firstHandle = dialog.locator('[data-order-index="0"] [data-order-drag-handle="song"]').first();
        await expect(firstHandle).toBeVisible();
        const handleOpacity = await firstHandle.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity));
        expect(handleOpacity).toBeGreaterThanOrEqual(0.99);

        // 4. Perform real touch PointerEvent drag sequence: drag row 0 ("Alpha 歌单") past the bottom half of row 2 ("Gamma 歌单").
        const dragOutcome = await page.evaluate(() => {
            const handle = document.querySelector<HTMLElement>('[role="dialog"] [data-order-index="0"] [data-order-drag-handle="song"]');
            const targetRow = document.querySelector<HTMLElement>('[role="dialog"] [data-order-index="2"]');
            if (!handle || !targetRow) {
                return { ok: false, reason: 'missing-elements', dropLineCount: 0 };
            }
            const startRect = handle.getBoundingClientRect();
            const targetRect = targetRow.getBoundingClientRect();
            const startX = startRect.left + startRect.width / 2;
            const startY = startRect.top + startRect.height / 2;
            const endX = targetRect.left + targetRect.width / 2;
            const endY = targetRect.top + targetRect.height * 0.85;

            handle.dispatchEvent(new PointerEvent('pointerdown', {
                bubbles: true,
                cancelable: true,
                pointerId: 7,
                pointerType: 'touch',
                isPrimary: true,
                clientX: startX,
                clientY: startY,
            }));
            handle.dispatchEvent(new PointerEvent('pointermove', {
                bubbles: true,
                cancelable: true,
                pointerId: 7,
                pointerType: 'touch',
                isPrimary: true,
                clientX: endX,
                clientY: endY,
            }));

            return {
                ok: true,
                reason: 'moved',
                endX,
                endY,
            };
        });

        expect(dragOutcome.ok).toBe(true);

        // Verify drop indicator line renders while dragging before pointerup.
        await expect.poll(async () => page.evaluate(() => (
            document.querySelectorAll('[role="dialog"] [data-order-index] span[aria-hidden].pointer-events-none').length
        )), { timeout: 5_000 }).toBeGreaterThan(0);

        // Complete the touch drag with pointerup.
        await page.evaluate(([x, y]) => {
            const handle = document.querySelector<HTMLElement>('[role="dialog"] [data-order-index="0"] [data-order-drag-handle="song"]');
            if (!handle) return;
            handle.dispatchEvent(new PointerEvent('pointerup', {
                bubbles: true,
                cancelable: true,
                pointerId: 7,
                pointerType: 'touch',
                isPrimary: true,
                clientX: x,
                clientY: y,
            }));
        }, [dragOutcome.endX ?? 0, dragOutcome.endY ?? 0] as const);

        // 5. Verify DOM order immediately updates to ['Beta 歌单', 'Gamma 歌单', 'Alpha 歌单'].
        await expect.poll(() => readOrderDialogRowTitles(page), { timeout: 10_000 }).toEqual([
            'Beta 歌单',
            'Gamma 歌单',
            'Alpha 歌单',
        ]);

        // 6. Save and verify dialog closes and persisted order is reflected when reopened.
        const saveBtn = dialog.getByRole('button', { name: '保存' });
        await expect(saveBtn).toBeEnabled();
        await saveBtn.click();
        await expect(dialog).toHaveCount(0);

        // Re-open `FoliaPlaylistOrderDialog` to verify saved order persisted in store/IndexedDB.
        await reorderAction.click();
        await dialog.waitFor({ state: 'visible', timeout: 15_000 });
        await expect.poll(() => readOrderDialogRowTitles(page), { timeout: 10_000 }).toEqual([
            'Beta 歌单',
            'Gamma 歌单',
            'Alpha 歌单',
        ]);
    });
});
