import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY, waitForAppMounted } from '../helpers/appState';

// test/ui/wcagFocusAndTooltipA11y.spec.ts
// End-to-end WCAG 2.2 keyboard & focus accessibility regression tests for SettingsModal,
// SettingsCompactNav, PonderStage, PonderNavigationPage, Grid3D compact search, and Tooltip.

const openGridHome = async (page: Page, viewport: { width: number; height: number }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(({ version, guideKey }: { version: string; guideKey: string }) => {
        localStorage.clear();
        localStorage.setItem('library_suite', 'grid');
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_library_suite_picker_seen', 'true');
        localStorage.setItem('folia_user_guide_seen', 'true');
        localStorage.setItem('folia_release_notes_seen_version', version);
        localStorage.setItem('folia_app_language', 'en');
        localStorage.setItem('last_app_view', 'home');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'true');
        localStorage.setItem(guideKey, version);
    }, { version: APP_VERSION, guideKey: GUIDE_VERSION_STORAGE_KEY });

    await page.route('**/__mock_netease__/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/');
    await waitForAppMounted(page);
    await page.locator('[data-ponder-page-scope="grid-page"]').waitFor({ state: 'visible', timeout: 15_000 });
};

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
            const classDesc = typeof active.className === 'string' && active.className.trim()
                ? `.${active.className.trim().split(/\s+/).slice(0, 3).join('.')}`
                : '';
            const desc = `${active.tagName.toLowerCase()}${active.id ? `#${active.id}` : ''}${classDesc}[aria-label="${active.getAttribute('aria-label') ?? ''}"]`;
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

test.describe('WCAG 2.2 Focus Trap, Inert Isolation & Tooltip A11y', () => {
    test('SettingsModal traps Tab/Shift+Tab at 1280x800 and restores focus on Escape', async ({ page }) => {
        await openGridHome(page, { width: 1280, height: 800 });

        const settingsButton = page.getByRole('button', { name: 'Options' });
        await settingsButton.focus();
        await settingsButton.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible({ timeout: 15_000 });

        await assertFocusStaysInside(page, '[role="dialog"][aria-modal="true"]', 42, 10);

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden({ timeout: 10_000 });

        const restoredToTrigger = await settingsButton.evaluate(node => document.activeElement === node);
        expect(restoredToTrigger).toBe(true);
    });

    test('SettingsModal compact (390x844) traps Tab and SettingsCompactNav drawer consumes Escape first', async ({ page }) => {
        await openGridHome(page, { width: 390, height: 844 });

        const settingsButton = page.getByRole('button', { name: 'Options' });
        await settingsButton.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible({ timeout: 15_000 });

        await assertFocusStaysInside(page, '[role="dialog"][aria-modal="true"]', 42, 8);

        // Open compact nav drawer and verify Escape closes only the drawer.
        const navToggle = page.getByTestId('settings-nav-toggle');
        await navToggle.click();
        const drawer = page.getByTestId('settings-nav-drawer');
        await expect(drawer).toBeVisible({ timeout: 5000 });

        await assertFocusStaysInside(page, '[data-testid="settings-nav-drawer"]', 14, 4);

        await page.keyboard.press('Escape');
        await expect(drawer).toBeHidden({ timeout: 5000 });
        await expect(dialog).toBeVisible();

        const restoredToMenu = await navToggle.evaluate(node => document.activeElement === node);
        expect(restoredToMenu).toBe(true);

        // Second Escape closes SettingsModal.
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden({ timeout: 10_000 });
    });

    test('PonderNavigationPage and PonderStage trap Tab and layer Escape properly', async ({ page }) => {
        await openGridHome(page, { width: 1280, height: 800 });

        await page.evaluate(async () => {
            const storePath = '/src/stores/usePonderStore.ts';
            const { usePonderStore } = await import(storePath);
            usePonderStore.getState().openNavigation();
        });

        const navDialog = page.getByTestId('ponder-navigation');
        await expect(navDialog).toBeVisible({ timeout: 10_000 });
        await assertFocusStaysInside(page, '[data-testid="ponder-navigation"]', 16, 4);

        // Open PonderStage on top of PonderNavigationPage by clicking the first lesson row.
        const firstLesson = navDialog.locator('[data-ponder-nav-target]').first();
        await firstLesson.click();

        const stage = page.getByTestId('ponder-stage');
        await expect(stage).toBeVisible({ timeout: 10_000 });
        await assertFocusStaysInside(page, '[data-testid="ponder-stage"]', 18, 6);

        // Escape closes PonderStage without closing PonderNavigationPage.
        await page.keyboard.press('Escape');
        await expect(stage).toBeHidden({ timeout: 10_000 });
        await expect(navDialog).toBeVisible();

        // Second Escape closes PonderNavigationPage.
        await page.keyboard.press('Escape');
        await expect(navDialog).toBeHidden({ timeout: 10_000 });
    });

    test('Grid3D compact search marks off-screen main nav inert and restores focusability on close', async ({ page }) => {
        await openGridHome(page, { width: 390, height: 844 });

        const menuToggle = page.getByTestId('home-tabs-menu-toggle');
        await expect(menuToggle).toBeVisible();

        const openSearchBtn = page.getByTestId('home-search-toggle');
        await openSearchBtn.click();

        const navContainerState = await menuToggle.evaluate((node) => {
            const navContainer = node.closest('header > div > div');
            return {
                inert: navContainer?.hasAttribute('inert') ?? false,
                ariaHidden: navContainer?.getAttribute('aria-hidden') ?? null,
            };
        });
        expect(navContainerState).toEqual({ inert: true, ariaHidden: 'true' });

        // Tabbing while search is open must never focus the off-screen menu toggle.
        for (let i = 0; i < 12; i += 1) {
            await page.keyboard.press('Tab');
            const isOnOffscreenNav = await menuToggle.evaluate(node => {
                const navContainer = node.closest('header > div > div');
                return Boolean(navContainer && document.activeElement && navContainer.contains(document.activeElement));
            });
            expect(isOnOffscreenNav).toBe(false);
        }

        // Close compact search and confirm inert is removed.
        const closeSearchBtn = page.locator('[data-home-search-layer] button').last();
        await closeSearchBtn.click();

        await expect.poll(async () => menuToggle.evaluate((node) => {
            const navContainer = node.closest('header > div > div');
            return {
                inert: navContainer?.hasAttribute('inert') ?? false,
                ariaHidden: navContainer?.getAttribute('aria-hidden') ?? null,
            };
        })).toEqual({ inert: false, ariaHidden: 'false' });
    });

    test('Tooltip stays open when pointer moves onto it and Escape closes only the Tooltip', async ({ page }) => {
        await openGridHome(page, { width: 1280, height: 800 });

        const settingsButton = page.getByRole('button', { name: 'Options' });
        await settingsButton.click();

        const dialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(dialog).toBeVisible({ timeout: 15_000 });

        // Switch to Player page where the bar-offset reset Button is wrapped in Tooltip.
        await dialog.getByRole('button', { name: 'Player page' }).click();

        const tipBtn = dialog.locator('button[aria-label*="Reset"], button[aria-label*="reset"]').first();
        await expect(tipBtn).toBeVisible({ timeout: 5000 });
        await tipBtn.scrollIntoViewIfNeeded();
        // Hover the Tooltip wrapper span (works even when the button itself is disabled).
        await tipBtn.locator('..').hover();
        await page.waitForTimeout(550);

        const tooltip = page.locator('[role="tooltip"]').first();
        await expect(tooltip).toBeVisible({ timeout: 5000 });
        const tooltipId = await tooltip.getAttribute('id');
        expect(tooltipId).toBeTruthy();

        // Move pointer across the 6px gap onto the tooltip itself; it must remain visible.
        const box = (await tooltip.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.waitForTimeout(300);
        await expect(tooltip).toBeVisible();

        // Escape closes only the Tooltip, keeping SettingsModal open.
        await page.keyboard.press('Escape');
        await expect(tooltip).toBeHidden({ timeout: 5000 });
        await expect(dialog).toBeVisible();
    });

    test('ScratchpadSheet expanded view exposes modal dialog semantics, traps Tab/Shift+Tab, and collapses on Escape', async ({ page }) => {
        await openGridHome(page, { width: 1280, height: 800 });

        await page.evaluate(async () => {
            const storePath = '/src/stores/useScratchpadStore.ts';
            const { useScratchpadStore } = await import(storePath);
            useScratchpadStore.setState({
                isOpen: true,
                isExpanded: true,
                tab: 'history',
            });
        });

        const sheetDialog = page.locator('.scratchpad-f[role="dialog"][aria-modal="true"]');
        await expect(sheetDialog).toBeVisible({ timeout: 10_000 });

        await assertFocusStaysInside(page, '.scratchpad-f[role="dialog"][aria-modal="true"]', 14, 5);

        await page.keyboard.press('Escape');
        await expect(sheetDialog).toBeHidden({ timeout: 10_000 });
    });
});
