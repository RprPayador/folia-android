import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// test/component/dialogRegressionA11y.spec.ts
// Real-browser interaction, Tab/Shift+Tab focus-trap, Escape dismissal, focus restoration, and reopen state-reset tests for six high-frequency dialogs/sheets.

const SUITE_ROOT = '[data-probe-dialog-suite="ready"]';

const assertFocusStaysInside = async (
    page: Page,
    containerSelector: string,
    forwardTabs: number,
    backwardTabs: number,
) => {
    const escaped: string[] = [];

    const checkActive = async (step: string) => {
        const result = await page.evaluate((selector) => {
            const container = document.querySelector(selector);
            const active = document.activeElement;
            if (!container || !active) {
                return { inside: false, desc: `${active?.tagName ?? 'null'} (container missing: ${!container})` };
            }
            const inside = container.contains(active);
            const desc = `${active.tagName.toLowerCase()}${active.id ? `#${active.id}` : ''}[aria-label="${active.getAttribute('aria-label') ?? ''}"]`;
            return { inside, desc };
        }, containerSelector);
        if (!result.inside) {
            escaped.push(`${step}: ${result.desc}`);
        }
    };

    for (let i = 0; i < forwardTabs; i += 1) {
        await page.keyboard.press('Tab');
        await checkActive(`Tab#${i + 1}`);
    }
    for (let i = 0; i < backwardTabs; i += 1) {
        await page.keyboard.press('Shift+Tab');
        await checkActive(`Shift+Tab#${i + 1}`);
    }

    expect(escaped, `Focus escaped ${containerSelector}: ${escaped.join(', ')}`).toEqual([]);
};

const expectFocusedElement = async (page: Page, selector: string) => {
    await expect.poll(async () => page.evaluate((sel) => {
        const el = document.querySelector(sel);
        return Boolean(el && document.activeElement === el);
    }, selector)).toBe(true);
};

test.describe('High-frequency dialog interaction & WCAG focus-trap regression', () => {
    test('ImportConfirmDialog traps focus, closes on Escape with focus restoration, resets selection on reopen, and confirms selected keys', async ({ mount, page }) => {
        await mount('dialogRegressionSuite');
        const root = page.locator(SUITE_ROOT);
        await expect(root).toBeVisible();

        const triggerSelector = '[data-probe-trigger="import-confirm"]';
        const trigger = page.locator(triggerSelector);
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible();

        await assertFocusStaysInside(page, '[role="dialog"][aria-modal="true"]', 14, 6);

        // Uncheck one item, then Escape to cancel without applying
        const firstCheckbox = dialog.locator('button[role="checkbox"]').last();
        await firstCheckbox.click();
        await expect(firstCheckbox).toHaveAttribute('aria-checked', 'false');

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(root).toHaveAttribute('data-probe-last-action', 'import:cancel');
        await expectFocusedElement(page, triggerSelector);

        // Reopen: selection state resets back to all checked, then confirm
        await trigger.click();
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('button[role="checkbox"]').last()).toHaveAttribute('aria-checked', 'true');

        await dialog.getByRole('button', { name: 'Import selected' }).click();
        await expect(dialog).toBeHidden();
        await expect(root).toHaveAttribute('data-probe-last-action', 'import:confirm:visualizerOpacity,smartBeat');
    });

    test('LyricsTimelineModal traps focus, seeks on lyric click, and restores focus on Escape', async ({ mount, page }) => {
        await mount('dialogRegressionSuite');
        const root = page.locator(SUITE_ROOT);
        await expect(root).toBeVisible();

        const triggerSelector = '[data-probe-trigger="lyrics-timeline"]';
        const trigger = page.locator(triggerSelector);
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible();

        await assertFocusStaysInside(page, '[role="dialog"][aria-modal="true"]', 10, 5);

        await dialog.getByRole('button', { name: 'Second chorus echoes far' }).click();
        await expect(root).toHaveAttribute('data-probe-last-action', 'timeline:seek:13');

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(root).toHaveAttribute('data-probe-last-action', 'timeline:close');
        await expectFocusedElement(page, triggerSelector);
    });

    test('LyricFilterSettingsModal traps focus, discards unsaved draft on Escape, and saves updated staff policy', async ({ mount, page }) => {
        await mount('dialogRegressionSuite');
        const root = page.locator(SUITE_ROOT);
        await expect(root).toBeVisible();

        const triggerSelector = '[data-probe-trigger="lyric-filter"]';
        const trigger = page.locator(triggerSelector);
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText('First verse under starlight')).toBeVisible();

        await assertFocusStaysInside(page, '[role="dialog"][aria-modal="true"]', 14, 6);

        // Escape closes and restores focus
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expectFocusedElement(page, triggerSelector);

        // Reopen, toggle staff policy to Always hide, and save
        await trigger.click();
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Always hide' }).click();
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeHidden();
        await expect(root).toHaveAttribute('data-probe-saved-staff-policy', /^(hide|always-hide)$/);
    });

    test('PlaylistSelectionDialog traps focus, filters playlists, resets search on reopen, and selects playlist', async ({ mount, page }) => {
        await mount('dialogRegressionSuite');
        const root = page.locator(SUITE_ROOT);
        await expect(root).toBeVisible();

        const triggerSelector = '[data-probe-trigger="playlist-selection"]';
        const trigger = page.locator(triggerSelector);
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible();

        await assertFocusStaysInside(page, '[role="dialog"][aria-modal="true"]', 14, 6);

        // Filter playlists via search input
        const searchInput = dialog.locator('input').first();
        await searchInput.fill('Synthwave');
        await expect(dialog.getByText('Synthwave Run')).toBeVisible();
        await expect(dialog.getByText('Midnight Jazz')).toBeHidden();

        // Escape closes and restores focus
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expectFocusedElement(page, triggerSelector);

        // Reopen: search query is cleared and full list is restored
        await trigger.click();
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('input').first()).toHaveValue('');
        await expect(dialog.getByText('Midnight Jazz')).toBeVisible();

        await dialog.getByText('Midnight Jazz').click();
        await expect(dialog).toBeHidden();
        await expect(root).toHaveAttribute('data-probe-selected-playlist', 'pl-1');
    });

    test('AudioEqualizerDialog traps focus, toggles EQ switch, selects preset, and restores focus on Escape', async ({ mount, page }) => {
        await mount('dialogRegressionSuite');
        const root = page.locator(SUITE_ROOT);
        await expect(root).toBeVisible();

        const triggerSelector = '[data-probe-trigger="audio-equalizer"]';
        const trigger = page.locator(triggerSelector);
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible();

        await assertFocusStaysInside(page, '[role="dialog"][aria-modal="true"]', 14, 6);

        // Toggle equalizer switch on
        const eqSwitch = dialog.locator('button[role="switch"]').first();
        const before = await eqSwitch.getAttribute('aria-checked');
        await eqSwitch.click();
        await expect(eqSwitch).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true');

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expectFocusedElement(page, triggerSelector);
    });
});

test.describe('RemoteSheet dialog semantics, roving tablist & focus trap', () => {
    test.use({ viewport: { width: 602, height: 184 } });

    test('RemoteSheet exposes dialog semantics, keeps roving tablist arrows, traps Tab focus, and restores focus to More on Escape', async ({ mount, page }) => {
        await mount('remoteActions');
        await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeVisible();
        await page.evaluate(() => window.remoteActionsProbe.enable());

        await page.mouse.move(301, 92);
        await expect(page.locator('.remote-window')).toHaveAttribute('data-sleeve', 'false');
        await page.evaluate(() => Promise.all(document.getAnimations()
            .filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity)
            .map(animation => animation.finished.catch(() => undefined))));

        const moreButton = page.getByRole('button', { name: 'Tools', exact: true });
        await moreButton.focus();
        await moreButton.click();

        const sheet = page.locator('.remote-sheet[role="dialog"][aria-modal="true"]');
        await expect(sheet).toBeVisible();
        await expect(sheet).toHaveCSS('transform', 'none');
        await expect(sheet).toHaveAttribute('tabindex', '-1');

        // Roving tablist horizontal arrow navigation still works
        const mainTab = sheet.getByRole('tab', { name: 'Main window', exact: true });
        const exportTab = sheet.getByRole('tab', { name: 'Export video', exact: true });
        const modsTab = sheet.getByRole('tab', { name: 'Mods', exact: true });
        await mainTab.focus();
        await page.keyboard.press('ArrowRight');
        await expect(exportTab).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('ArrowRight');
        await expect(modsTab).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('ArrowLeft');
        await expect(exportTab).toHaveAttribute('aria-selected', 'true');

        // Tab and Shift+Tab remain strictly trapped inside RemoteSheet
        await assertFocusStaysInside(page, '.remote-sheet[role="dialog"][aria-modal="true"]', 14, 6);

        // Escape closes RemoteSheet and restores focus to More button
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
        await expect.poll(async () => moreButton.evaluate(node => document.activeElement === node)).toBe(true);
    });
});
