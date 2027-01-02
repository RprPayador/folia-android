import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { assertUnoccludedHitTarget } from '../helpers/targetSizeGeometry';
import { waitForAnimationFrames, waitForLocatorBoxStable } from '../helpers/deterministicWait';

// test/component/wcagTargetSizeGeometry.spec.ts
// Verifies WCAG 2.2 SC 2.5.8 >=24x24px effective hit boxes and unoccluded hit-testing in real Chromium
// across PlayerControlLayoutEditor, PolaroidCard, WallToolsQueueIsland, RemoteSheet, RemoteQueue, and Ponder timeline ticks.

const VIEWPORTS = [
    { name: 'desktop 1280x800', width: 1280, height: 800 },
    { name: 'compact 480x800', width: 480, height: 800 },
] as const;

const assertProbeGeometryAtViewport = async (
    page: Page,
    viewport: { name: string; width: number; height: number },
) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await waitForAnimationFrames(page, 3);

    // 1. PlayerControlLayoutEditor remove buttons (16px badge + ::after -inset-1 => 24x24px)
    const removeButtons = page.locator('[data-probe-section="player-control-layout-editor"] [data-control-remove]');
    const removeCount = await removeButtons.count();
    expect(removeCount, `${viewport.name}: remove buttons rendered`).toBeGreaterThan(0);
    for (let i = 0; i < removeCount; i += 1) {
        const btn = removeButtons.nth(i);
        await btn.scrollIntoViewIfNeeded();
        await assertUnoccludedHitTarget(btn, {
            label: `${viewport.name} PlayerControlLayoutEditor remove#${i}`,
        });
    }

    // 2. PolaroidCard metadata edit & album buttons in both full-bleed and framed layouts
    for (const layout of ['full-bleed', 'framed'] as const) {
        const card = page.locator(`[data-probe-polaroid="${layout}"]`);
        const editBtn = card.locator('button[data-ponder="local-metadata-match"]');
        await expect(editBtn).toBeVisible();
        await editBtn.scrollIntoViewIfNeeded();
        await assertUnoccludedHitTarget(editBtn, {
            label: `${viewport.name} PolaroidCard(${layout}) editMetadataButton`,
        });

        const albumBtn = card.getByRole('button', { name: 'Nocturne' });
        await expect(albumBtn).toBeVisible();
        await albumBtn.scrollIntoViewIfNeeded();
        await assertUnoccludedHitTarget(albumBtn, {
            label: `${viewport.name} PolaroidCard(${layout}) openAlbum`,
        });
    }

    // 3. RemoteSheet tabs (::after expanded), segmented cells (::after expanded), and row action buttons
    const remoteSheet = page.locator('[data-probe-section="remote-sheet"] .remote-sheet');
    await expect(remoteSheet).toBeVisible();
    await remoteSheet.scrollIntoViewIfNeeded();
    const sheetTabs = remoteSheet.locator('button.remote-sheet__tab');
    const tabCount = await sheetTabs.count();
    expect(tabCount, `${viewport.name}: RemoteSheet tabs rendered`).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < tabCount; i += 1) {
        await assertUnoccludedHitTarget(sheetTabs.nth(i), {
            label: `${viewport.name} RemoteSheet tab#${i}`,
        });
    }

    const segCells = remoteSheet.locator('button.remote-seg__cell');
    const segCount = await segCells.count();
    expect(segCount, `${viewport.name}: RemoteSheet segmented cells rendered`).toBeGreaterThan(0);
    for (let i = 0; i < segCount; i += 1) {
        await assertUnoccludedHitTarget(segCells.nth(i), {
            label: `${viewport.name} RemoteSheet segCell#${i}`,
        });
    }

    const rowButtons = remoteSheet.locator('.remote-row button.remote-btn');
    const rowBtnCount = await rowButtons.count();
    for (let i = 0; i < rowBtnCount; i += 1) {
        await assertUnoccludedHitTarget(rowButtons.nth(i), {
            label: `${viewport.name} RemoteSheet rowBtn#${i}`,
        });
    }

    // 4. RemoteQueue search clear button (20px visual + ::after inset:-2px => 24x24px)
    const queueClearBtn = page.locator('[data-probe-section="remote-queue"] .remote-queue-search__clear');
    await expect(queueClearBtn).toBeVisible();
    await queueClearBtn.scrollIntoViewIfNeeded();
    await assertUnoccludedHitTarget(queueClearBtn, {
        label: `${viewport.name} RemoteQueue clear button`,
    });

    // 5. PonderChapterTimeline ticks (24x24px hit box with 6px ::before visual dot)
    const ponderTicks = page.locator('[data-probe-section="ponder-timeline"] [data-testid="ponder-keyframe-tick"]');
    const tickCount = await ponderTicks.count();
    expect(tickCount, `${viewport.name}: Ponder ticks rendered`).toBe(4);
    for (let i = 0; i < tickCount; i += 1) {
        const tick = ponderTicks.nth(i);
        await tick.scrollIntoViewIfNeeded();
        await assertUnoccludedHitTarget(tick, {
            label: `${viewport.name} Ponder tick#${i}`,
        });
    }
};

test.describe('WCAG 2.2 SC 2.5.8 Real-Browser Target Size Geometry (Components)', () => {
    for (const viewport of VIEWPORTS) {
        test(`${viewport.name}: PlayerControlLayoutEditor, PolaroidCard, RemoteSheet, RemoteQueue, and Ponder ticks meet >=24x24px unoccluded hit targets`, async ({ mount, page }) => {
            await mount('wcagTargetSizeGeometry');
            await expect(page.locator('[data-probe-wcag-target-size="ready"]')).toBeVisible();
            await assertProbeGeometryAtViewport(page, viewport);
        });

        test(`${viewport.name}: WallToolsQueueIsland search close and drag handle meet >=24x24px unoccluded hit targets`, async ({ mount, page }) => {
            await page.setViewportSize({ width: viewport.width, height: viewport.height });
            await page.addInitScript(() => {
                localStorage.setItem('wall_tools_queue_island_open', 'true');
            });
            await mount('wallToolsIsland');

            await page.getByRole('button', { name: 'Wall tools', exact: true }).click();
            const island = page.getByRole('region', { name: 'Play queue', exact: true });
            await expect(island).toBeVisible({ timeout: 15_000 });
            await waitForLocatorBoxStable(page, island);

            // Drag handle is 24x32px directly.
            const firstHandle = island.locator('.lattice-tools-island-handle').first();
            await expect(firstHandle).toBeVisible();
            await assertUnoccludedHitTarget(firstHandle, {
                label: `${viewport.name} WallToolsQueueIsland drag handle`,
            });

            // Open queue search to render `.lattice-tools-island-search-close` (20px visual + ::after inset:-2px => 24x24px).
            const searchToggle = island.locator('[data-queue-island-action="search"]');
            await expect(searchToggle).toBeVisible();
            await searchToggle.click();

            const searchClose = island.locator('.lattice-tools-island-search-close');
            await expect(searchClose).toBeVisible();
            await waitForLocatorBoxStable(page, searchClose);
            await assertUnoccludedHitTarget(searchClose, {
                label: `${viewport.name} WallToolsQueueIsland search close`,
            });
        });
    }
});
