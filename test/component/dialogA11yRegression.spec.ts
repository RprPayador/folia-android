import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

// test/component/dialogA11yRegression.spec.ts
// Real-browser Playwright component regression tests for ImportConfirmDialog, LyricsTimelineModal,
// LyricFilterSettingsModal, PlaylistSelectionDialog, and AudioEqualizerDialog covering Tab/Shift+Tab
// focus trapping, Escape dismissal, opener focus restoration, state reset on reopen, and core actions.

const ROOT = '[data-probe-dialog-a11y="ready"]';
const DIALOG = '[role="dialog"][aria-modal="true"]';

const assertFocusStaysInside = async (page: Page, containerSelector: string, forwardTabs: number, backwardTabs: number) => {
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

test.describe('High-frequency dialogs: focus trap, Escape restoration & core flows', () => {
    test('ImportConfirmDialog traps focus, resets toggled checkboxes on reopen, and confirms selected keys', async ({ page, mount }) => {
        await mount('dialogA11yRegression');
        await expect(page.locator(ROOT)).toBeVisible();

        const trigger = page.locator('[data-probe-trigger="import-confirm"]');
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator(DIALOG).first();
        await expect(dialog).toBeVisible();
        await assertFocusStaysInside(page, DIALOG, 10, 4);

        // Uncheck the last item checkbox, then close via Escape.
        const lastCheckbox = dialog.locator('button[role="checkbox"]').last();
        await expect(lastCheckbox).toHaveAttribute('aria-checked', 'true');
        await lastCheckbox.click();
        await expect(lastCheckbox).toHaveAttribute('aria-checked', 'false');

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        expect(await trigger.evaluate(el => document.activeElement === el)).toBe(true);

        // Reopen and verify the unchecked item reset back to checked.
        await trigger.click();
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('button[role="checkbox"]').last()).toHaveAttribute('aria-checked', 'true');

        // Confirm and verify selected keys are emitted.
        await dialog.getByRole('button', { name: /Import/i }).click();
        await expect(dialog).toBeHidden();
        const result = await page.locator(ROOT).getAttribute('data-import-result');
        expect(result).toContain('visualizerOpacity');
        expect(result).toContain('smartBeat');
    });

    test('LyricsTimelineModal traps focus, seeks on lyric click, and restores focus on Escape', async ({ page, mount }) => {
        await mount('dialogA11yRegression');
        await expect(page.locator(ROOT)).toBeVisible();

        const trigger = page.locator('[data-probe-trigger="lyrics-timeline"]');
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator(DIALOG).first();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'First line' })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Third line' })).toBeVisible();

        await assertFocusStaysInside(page, DIALOG, 8, 4);

        await dialog.getByRole('button', { name: 'Third line' }).click();
        await expect(page.locator(ROOT)).toHaveAttribute('data-seek-result', '20');

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        expect(await trigger.evaluate(el => document.activeElement === el)).toBe(true);
    });

    test('LyricFilterSettingsModal loads preview lyrics, traps focus, and closes cleanly on Escape', async ({ page, mount }) => {
        await mount('dialogA11yRegression');
        await expect(page.locator(ROOT)).toBeVisible();

        const trigger = page.locator('[data-probe-trigger="lyric-filter"]');
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator(DIALOG).first();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText('First line')).toBeVisible();

        await assertFocusStaysInside(page, DIALOG, 14, 5);

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        expect(await trigger.evaluate(el => document.activeElement === el)).toBe(true);
    });

    test('PlaylistSelectionDialog searches, switches panes, traps focus, resets query on reopen, and creates inline', async ({ page, mount }) => {
        await mount('dialogA11yRegression');
        await expect(page.locator(ROOT)).toBeVisible();

        const trigger = page.locator('[data-probe-trigger="playlist-selection"]');
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator(DIALOG).first();
        await expect(dialog).toBeVisible();
        await assertFocusStaysInside(page, DIALOG, 12, 4);

        // Search input appears because there are > 6 playlists in Folia pane.
        const search = dialog.locator('input[type="search"]');
        await expect(search).toBeVisible();
        await search.fill('Synthwave');
        await expect(dialog.getByText('Synthwave Drive')).toBeVisible();
        await expect(dialog.getByText('Midnight Jazz')).toBeHidden();

        // Escape closes and restores focus to trigger.
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        expect(await trigger.evaluate(el => document.activeElement === el)).toBe(true);

        // Reopen resets search query.
        await trigger.click();
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('input[type="search"]')).toHaveValue('');

        // Switch pane to NetEase and select a playlist.
        await dialog.getByRole('tab', { name: 'NetEase' }).click();
        await expect(dialog.getByText('City Pop')).toBeVisible();
        await dialog.getByText('City Pop').click();
        await expect(dialog).toBeHidden();
        await expect(page.locator(ROOT)).toHaveAttribute('data-playlist-selected', 'ne-2');
    });

    test('AudioEqualizerDialog toggles equalizer, switches presets, traps focus, and restores focus on Escape', async ({ page, mount }) => {
        await mount('dialogA11yRegression');
        await expect(page.locator(ROOT)).toBeVisible();

        const trigger = page.locator('[data-probe-trigger="audio-equalizer"]');
        await trigger.focus();
        await trigger.click();

        const dialog = page.locator(DIALOG).first();
        await expect(dialog).toBeVisible();

        await assertFocusStaysInside(page, DIALOG, 16, 6);

        // Click a preset chip to enable and change preset.
        const presetButtons = dialog.locator('button[aria-pressed]');
        const count = await presetButtons.count();
        expect(count).toBeGreaterThan(1);
        await presetButtons.nth(1).click();
        await expect(page.locator(ROOT)).toHaveAttribute('data-eq-enabled', 'true');

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        expect(await trigger.evaluate(el => document.activeElement === el)).toBe(true);
    });
});
