import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    dispatchAndroidBack,
    getLatestBackInterceptionEnabled,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';
import {
    auditDialogAcrossSafeInsets,
    STANDARD_MODAL_SAFE_INSETS,
} from './helpers/dialogSafeAreaAudit';

// test/ui/android/playlistOrderTouchDrag.spec.ts
// Verifies touchscreen Pointer drag reordering, mobile toolbar layout, >= 44px touch hitboxes,
// and safe-area non-occlusion inside `FoliaPlaylistOrderDialog` across tabletTouch (1024x768),
// phonePortrait (390x844), and phoneLandscape (844x390).

const PLAYLIST_ORDER_AUDIT_OPTIONS = {
    name: 'FoliaPlaylistOrderDialog',
    panelSelector: '[data-sheet-panel="true"]',
    footerSelector: 'footer',
    targets: [
        {
            selector: '[data-sheet-close="true"]',
            label: 'sheet-close-btn',
            minWidth: 44,
            minHeight: 44,
        },
        {
            selector: '[data-order-index="0"] [data-order-drag-handle="song"]',
            label: 'song-drag-handle-0',
            minWidth: 44,
            minHeight: 44,
        },
        {
            selector: 'footer [data-sheet-button="fill"]',
            label: 'cancel-btn',
            minWidth: 44,
            minHeight: 44,
        },
        {
            selector: 'footer [data-sheet-button="primary"]',
            label: 'save-btn',
            minWidth: 44,
            minHeight: 44,
            multiPointHitTest: true,
        },
    ],
} as const;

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

async function performTouchDragRow0(page: Page, targetIndex: 1 | 2): Promise<void> {
    const dragOutcome = await page.evaluate((destIdx: number) => {
        const handle = document.querySelector<HTMLElement>('[role="dialog"] [data-order-index="0"] [data-order-drag-handle="song"]');
        const targetRow = document.querySelector<HTMLElement>(`[role="dialog"] [data-order-index="${destIdx}"]`);
        if (!handle || !targetRow) {
            return { ok: false, reason: 'missing-elements', endX: 0, endY: 0 };
        }
        const startRect = handle.getBoundingClientRect();
        const targetRect = targetRow.getBoundingClientRect();
        const startX = startRect.left + startRect.width / 2;
        const startY = startRect.top + startRect.height / 2;
        const endX = targetRect.left + targetRect.width / 2;
        const endY = targetRect.top + targetRect.height * (destIdx === 1 ? 0.65 : 0.85);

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

        return { ok: true, reason: 'moved', endX, endY };
    }, targetIndex);

    expect(dragOutcome.ok).toBe(true);

    // Verify drop indicator line renders while dragging before pointerup.
    await expect.poll(async () => page.evaluate(() => (
        document.querySelectorAll('[role="dialog"] [data-order-index] span[aria-hidden].pointer-events-none').length
    )), { timeout: 5_000 }).toBeGreaterThan(0);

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
    }, [dragOutcome.endX, dragOutcome.endY] as const);
}

async function openReorderDialogFromBravais(page: Page): Promise<void> {
    const directBtn = page.getByRole('button', { name: '调整歌单顺序' }).first();
    if (await directBtn.isVisible().catch(() => false)) {
        await expect(directBtn).toBeEnabled();
        await directBtn.click();
        return;
    }
    const moreBtn = page.locator('[data-library-stage="bravais"]').getByRole('button', { name: '更多' }).first();
    await moreBtn.waitFor({ state: 'visible', timeout: 15_000 });
    await moreBtn.click();
    const menuAction = page.getByRole('menuitem', { name: '调整歌单顺序' })
        .or(page.getByRole('button', { name: '调整歌单顺序' }))
        .first();
    await menuAction.waitFor({ state: 'visible', timeout: 15_000 });
    await expect(menuAction).toBeEnabled();
    await menuAction.click();
}

test.describe('android-touch: FoliaPlaylistOrderDialog touchscreen pointer drag reorder', () => {
    for (const [label, viewport] of [
        ['tablet 1024x768', ANDROID_VIEWPORTS.tabletTouch],
        ['phone portrait 390x844', ANDROID_VIEWPORTS.phonePortrait],
        ['phone landscape 844x390', ANDROID_VIEWPORTS.phoneLandscape],
    ] as const) {
        test(`${label}: touch pointer drag, toolbar layout, >= 44px hitboxes, and safe-area non-occlusion`, async ({ page }) => {
            await page.setViewportSize(viewport);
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

            const foliaTab = page.locator('[data-library-stage="bravais"]').getByRole('tab', { name: 'Folia' }).first();
            await foliaTab.waitFor({ state: 'visible', timeout: 15_000 });
            await foliaTab.click();

            await openReorderDialogFromBravais(page);

            const dialog = page.locator('[role="dialog"]').first();
            await dialog.waitFor({ state: 'visible', timeout: 15_000 });
            await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

            // 3. Verify initial row order, toolbar containment, and drag handle visibility on touch viewport.
            await expect.poll(() => readOrderDialogRowTitles(page), { timeout: 10_000 }).toEqual([
                'Alpha 歌单',
                'Beta 歌单',
                'Gamma 歌单',
            ]);

            const toolbar = dialog.getByTestId('playlist-order-toolbar');
            await expect(toolbar).toBeVisible();
            const toolbarContained = await page.evaluate(() => {
                const panel = document.querySelector<HTMLElement>('[data-sheet-panel="true"]');
                const bar = document.querySelector<HTMLElement>('[data-testid="playlist-order-toolbar"]');
                if (!panel || !bar) return false;
                const p = panel.getBoundingClientRect();
                const b = bar.getBoundingClientRect();
                return b.left >= p.left - 1 && b.right <= p.right + 1 && b.height >= 32;
            });
            expect(toolbarContained).toBe(true);

            const firstHandle = dialog.locator('[data-order-index="0"] [data-order-drag-handle="song"]').first();
            await expect(firstHandle).toBeVisible();
            const handleOpacity = await firstHandle.evaluate(el => Number.parseFloat(getComputedStyle(el).opacity));
            expect(handleOpacity).toBeGreaterThanOrEqual(0.99);

            // 4. Audit safe-area boundaries, >= 44px hitboxes, and elementFromPoint hit-testing across inset matrix.
            await auditDialogAcrossSafeInsets(page, PLAYLIST_ORDER_AUDIT_OPTIONS, STANDARD_MODAL_SAFE_INSETS);

            // 5. Perform real touch PointerEvent drag sequence inside the visible scroll viewport.
            const targetIndex: 1 | 2 = viewport.height < 500 ? 1 : 2;
            await performTouchDragRow0(page, targetIndex);

            let reorderedTitles: string[] = [];
            await expect.poll(async () => {
                reorderedTitles = await readOrderDialogRowTitles(page);
                return reorderedTitles[0];
            }, { timeout: 10_000 }).toBe('Beta 歌单');
            if (targetIndex === 2) {
                expect(reorderedTitles).toEqual(['Beta 歌单', 'Gamma 歌单', 'Alpha 歌单']);
            } else {
                expect(
                    reorderedTitles.join('|') === 'Beta 歌单|Alpha 歌单|Gamma 歌单'
                    || reorderedTitles.join('|') === 'Beta 歌单|Gamma 歌单|Alpha 歌单',
                ).toBe(true);
            }

            // 6. Save and verify dialog closes and persisted order is reflected when reopened.
            const saveBtn = dialog.getByRole('button', { name: '保存' });
            await expect(saveBtn).toBeEnabled();
            await saveBtn.click();
            await expect(dialog).toHaveCount(0);

            await openReorderDialogFromBravais(page);
            await dialog.waitFor({ state: 'visible', timeout: 15_000 });
            await expect.poll(() => readOrderDialogRowTitles(page), { timeout: 10_000 }).toEqual(reorderedTitles);

            // 7. Verify Android hardware back dismisses the reopened dialog cleanly.
            await dispatchAndroidBack(page);
            await expect(dialog).toHaveCount(0);
        });
    }
});
