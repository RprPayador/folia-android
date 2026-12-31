import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// test/component/remoteSheetA11y.spec.ts
// Real-browser Playwright component regression tests for RemoteSheet modal semantics,
// useRovingTablist horizontal arrow navigation, useDialogA11y Tab focus trap, Escape
// dismissal with opener focus restoration, and subview state reset on reopen.

test.use({ viewport: { width: 602, height: 184 } });

const openRemoteSheet = async (page: Page) => {
    await page.mouse.move(301, 92);
    await expect(page.locator('.remote-window')).toHaveAttribute('data-sleeve', 'false');
    await page.evaluate(() => Promise.all(document.getAnimations()
        .filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity)
        .map(animation => animation.finished.catch(() => undefined))));
    const moreBtn = page.getByRole('button', { name: 'Tools', exact: true });
    await moreBtn.focus();
    await moreBtn.click();
    const sheet = page.locator('.remote-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveCSS('transform', 'none');
    return { moreBtn, sheet };
};

const assertFocusStaysInside = async (page: Page, selector: string, forwardTabs: number, backwardTabs: number) => {
    const escaped: string[] = [];
    const check = async (step: string) => {
        const result = await page.evaluate((sel) => {
            const container = document.querySelector(sel);
            const active = document.activeElement;
            if (!container || !active) {
                return { inside: false, desc: `${active?.tagName ?? 'null'}` };
            }
            return {
                inside: container.contains(active),
                desc: `${active.tagName.toLowerCase()}[aria-label="${active.getAttribute('aria-label') ?? ''}"]`,
            };
        }, selector);
        if (!result.inside) escaped.push(`${step}: ${result.desc}`);
    };
    for (let i = 0; i < forwardTabs; i += 1) {
        await page.keyboard.press('Tab');
        await check(`Tab#${i + 1}`);
    }
    for (let i = 0; i < backwardTabs; i += 1) {
        await page.keyboard.press('Shift+Tab');
        await check(`Shift+Tab#${i + 1}`);
    }
    expect(escaped, `Focus escaped ${selector}: ${escaped.join(', ')}`).toEqual([]);
};

test.describe('RemoteSheet dialog accessibility & keyboard regression', () => {
    test('declares dialog semantics, keeps roving tablist arrows, traps Tab, restores focus on Escape, and resets size view', async ({ mount, page }) => {
        await mount('remoteActions');
        await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeVisible();
        await page.evaluate(() => window.remoteActionsProbe.enable());

        const { moreBtn, sheet } = await openRemoteSheet(page);
        await expect(sheet).toHaveAttribute('role', 'dialog');
        await expect(sheet).toHaveAttribute('aria-modal', 'true');
        await expect(sheet).toHaveAttribute('aria-label', 'Remote control views');
        await expect(sheet).toHaveAttribute('tabindex', '-1');

        // Roving tablist left/right arrow navigation remains intact.
        const windowTab = sheet.getByRole('tab', { name: 'Main window', exact: true });
        const exportTab = sheet.getByRole('tab', { name: 'Export video', exact: true });
        const modsTab = sheet.getByRole('tab', { name: 'Mods', exact: true });
        await windowTab.focus();
        await page.keyboard.press('ArrowRight');
        await expect(exportTab).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('ArrowRight');
        await expect(modsTab).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('ArrowLeft');
        await expect(exportTab).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('ArrowLeft');
        await expect(windowTab).toHaveAttribute('aria-selected', 'true');

        // Tab / Shift+Tab stays trapped strictly inside .remote-sheet.
        await assertFocusStaysInside(page, '.remote-sheet', 16, 6);

        // Open Size subview, then press Escape to close and restore focus to More button.
        await sheet.locator('.remote-btn--soft').click();
        await expect(sheet.getByRole('tablist')).toHaveCount(0);

        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
        expect(await moreBtn.evaluate(node => document.activeElement === node)).toBe(true);

        // Reopening resets back to tabs view (not stuck on Size subview).
        const reopened = await openRemoteSheet(page);
        await expect(reopened.sheet.getByRole('tablist')).toBeVisible();
    });
});
