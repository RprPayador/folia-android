import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    preserveLocalStorageKeysOnNextReload,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';
import {
    ANDROID_AUDIT_VIEWPORTS,
    ANDROID_SAFE_INSET_PRESETS,
    auditDialogSafeAreaAndHitbox,
    injectSafeInsets,
} from './helpers/dialogSafeAreaAudit';

// test/ui/android/aiThemeDecorationsSettings.spec.ts
// Dedicated `android-touch` regression suite covering AiProviderSettings `aiThemeDecorations`
// dual switches (`aiThemeWordColorsEnabled` & `aiThemeLyricsIconsEnabled`) rendering, toggling,
// reload persistence, >= 44px touch hitboxes under tablet/phone viewports with `gestureBar` and
// `threeButtonNav` non-zero safe insets, and the `ImportConfirmDialog` synthetic import flow.

const AI_THEME_DECORATION_STORAGE_KEYS = [
    'ai_theme_word_colors_enabled',
    'ai_theme_lyrics_icons_enabled',
] as const;

const NON_ZERO_INSET_CASES = [
    ANDROID_SAFE_INSET_PRESETS.gestureBar,
    ANDROID_SAFE_INSET_PRESETS.threeButtonNav,
] as const;

const SYNTHETIC_AI_THEME_DECORATIONS_IMPORT_JSON = JSON.stringify({
    version: 2,
    aiThemeWordColorsEnabled: false,
    aiThemeLyricsIconsEnabled: false,
});

async function openSettingsFromHome(page: Page): Promise<void> {
    const railBtn = page.getByTestId('android-rail-settings-btn');
    if (await railBtn.isVisible().catch(() => false)) {
        await railBtn.click();
    } else {
        const headerBtn = page.getByTestId('android-header-settings-btn');
        await headerBtn.waitFor({ state: 'visible', timeout: 15_000 });
        await headerBtn.click();
    }
    await page.locator('[data-android-settings="true"]').waitFor({ state: 'visible', timeout: 15_000 });
}

async function navigateSettingsSection(page: Page, sectionId: string): Promise<void> {
    const directNav = page.locator(`[data-settings-nav="${sectionId}"]`).first();
    const drawer = page.getByTestId('settings-nav-drawer');
    const usedDrawer = !(await directNav.isVisible().catch(() => false));
    if (usedDrawer) {
        const toggle = page.getByTestId('settings-nav-toggle');
        await toggle.waitFor({ state: 'visible', timeout: 10_000 });
        await toggle.click();
        await drawer.waitFor({ state: 'visible', timeout: 10_000 });
    }
    await directNav.waitFor({ state: 'visible', timeout: 10_000 });
    await directNav.click();
    if (usedDrawer) {
        await drawer.waitFor({ state: 'hidden', timeout: 10_000 });
    }
    await page.locator(`[data-settings-active-section="${sectionId}"]`).waitFor({ state: 'visible', timeout: 10_000 });
}

async function openAiThemeDecorationsGroup(page: Page) {
    await navigateSettingsSection(page, 'ai');
    const group = page.locator('[data-settings-anchor="aiThemeDecorations"]').first();
    await group.waitFor({ state: 'visible', timeout: 10_000 });
    await group.scrollIntoViewIfNeeded();
    const wordColorsSwitch = group.locator('[data-settings-row="aiThemeWordColors"] button[role="switch"]').first();
    const lyricsIconsSwitch = group.locator('[data-settings-row="aiThemeLyricsIcons"] button[role="switch"]').first();
    await wordColorsSwitch.waitFor({ state: 'visible', timeout: 10_000 });
    await lyricsIconsSwitch.waitFor({ state: 'visible', timeout: 10_000 });
    return { group, wordColorsSwitch, lyricsIconsSwitch };
}

test.describe('android-touch: AiProviderSettings lyrics decorations dual switches & ImportConfirmDialog', () => {
    test('renders aiThemeDecorations switches, persists toggle state to localStorage across reload', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);

        await openSettingsFromHome(page);
        const { group, wordColorsSwitch, lyricsIconsSwitch } = await openAiThemeDecorationsGroup(page);

        await expect(group).toContainText('歌词装饰');
        await expect(group).toContainText('关键词着色');
        await expect(group).toContainText('歌词图标');

        // Defaults are both enabled.
        await expect(wordColorsSwitch).toHaveAttribute('aria-checked', 'true');
        await expect(lyricsIconsSwitch).toHaveAttribute('aria-checked', 'true');

        // Toggle both switches off and verify storage updates immediately.
        await wordColorsSwitch.click();
        await expect(wordColorsSwitch).toHaveAttribute('aria-checked', 'false');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('ai_theme_word_colors_enabled'))).toBe('false');

        await lyricsIconsSwitch.click();
        await expect(lyricsIconsSwitch).toHaveAttribute('aria-checked', 'false');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('ai_theme_lyrics_icons_enabled'))).toBe('false');

        // Re-enable wordColors only to verify independent persistence of a mixed pair (true / false).
        await wordColorsSwitch.click();
        await expect(wordColorsSwitch).toHaveAttribute('aria-checked', 'true');
        await expect.poll(() => page.evaluate(() => ({
            wordColors: localStorage.getItem('ai_theme_word_colors_enabled'),
            lyricsIcons: localStorage.getItem('ai_theme_lyrics_icons_enabled'),
        }))).toEqual({
            wordColors: 'true',
            lyricsIcons: 'false',
        });

        // Reload with real persisted localStorage values and verify hydrated UI state matches.
        await preserveLocalStorageKeysOnNextReload(page, AI_THEME_DECORATION_STORAGE_KEYS);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 25_000 });

        await openSettingsFromHome(page);
        const reloaded = await openAiThemeDecorationsGroup(page);
        await expect(reloaded.wordColorsSwitch).toHaveAttribute('aria-checked', 'true');
        await expect(reloaded.lyricsIconsSwitch).toHaveAttribute('aria-checked', 'false');
    });

    for (const { label, viewport } of ANDROID_AUDIT_VIEWPORTS) {
        test(`${label}: aiThemeDecorations switches clear gestureBar & threeButtonNav safe areas with >= 44px hitboxes`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await setupAndroidSession(page, { nativeBridge: true });
            await waitForAndroidHome(page);

            await openSettingsFromHome(page);
            const { wordColorsSwitch, lyricsIconsSwitch } = await openAiThemeDecorationsGroup(page);

            for (const insets of NON_ZERO_INSET_CASES) {
                await injectSafeInsets(page, insets);
                // Scroll the Settings content scroller to the bottom so the trailing `aiThemeDecorations`
                // group sits inside the padded safe-area viewport rather than stopped at the raw bottom edge.
                await page.evaluate(() => {
                    const group = document.querySelector<HTMLElement>('[data-settings-anchor="aiThemeDecorations"]');
                    let scroller: HTMLElement | null = group?.parentElement ?? null;
                    while (scroller && scroller !== document.body) {
                        const style = getComputedStyle(scroller);
                        if (/(auto|scroll)/.test(style.overflowY) && scroller.scrollHeight > scroller.clientHeight + 1) {
                            scroller.scrollTop = scroller.scrollHeight;
                            break;
                        }
                        scroller = scroller.parentElement;
                    }
                });
                await wordColorsSwitch.waitFor({ state: 'visible', timeout: 5_000 });
                await lyricsIconsSwitch.waitFor({ state: 'visible', timeout: 5_000 });

                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} AiProviderSettings aiThemeDecorations`,
                    containerSelector: '[data-android-settings="true"]',
                    insets,
                    checkContainerSafeArea: false,
                    touchTargets: [
                        {
                            selector: '[data-settings-row="aiThemeWordColors"] button[role="switch"]',
                            label: 'aiThemeWordColors-switch',
                            minWidth: 44,
                            minHeight: 44,
                        },
                        {
                            selector: '[data-settings-row="aiThemeLyricsIcons"] button[role="switch"]',
                            label: 'aiThemeLyricsIcons-switch',
                            minWidth: 44,
                            minHeight: 44,
                        },
                    ],
                });
            }

            await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);
        });
    }

    test('ImportConfirmDialog displays and applies aiThemeWordColorsEnabled & aiThemeLyricsIconsEnabled from synthetic config', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, { nativeBridge: true });
        await waitForAndroidHome(page);

        await openSettingsFromHome(page);

        // Navigate to Storage -> expand 备份与导入 -> fill synthetic config JSON -> trigger import.
        await navigateSettingsSection(page, 'storage');
        const settingsSurface = page.locator('[data-android-settings="true"]');
        const backupGroupBtn = settingsSurface.locator('button[aria-expanded]', { hasText: '备份与导入' }).first();
        await backupGroupBtn.scrollIntoViewIfNeeded();
        if ((await backupGroupBtn.getAttribute('aria-expanded')) !== 'true') {
            await backupGroupBtn.click();
        }

        const importTextarea = settingsSurface.locator('textarea').first();
        await importTextarea.waitFor({ state: 'visible', timeout: 10_000 });
        await importTextarea.scrollIntoViewIfNeeded();
        await importTextarea.fill(SYNTHETIC_AI_THEME_DECORATIONS_IMPORT_JSON);

        const importTrigger = settingsSurface.getByRole('button', { name: '导入配置', exact: true })
            .or(settingsSurface.getByRole('button', { name: /^导入$/ }))
            .first();
        await expect(importTrigger).toBeEnabled();
        await importTrigger.click();

        const importPanel = page.locator('[data-sheet-panel="true"]').first();
        await importPanel.waitFor({ state: 'visible', timeout: 15_000 });

        // Verify both lyrics decoration fields are listed and selected by default in ImportConfirmDialog.
        await expect(importPanel).toContainText('关键词着色');
        await expect(importPanel).toContainText('歌词图标');
        const wordColorsCheckbox = importPanel.locator('[role="checkbox"][aria-label*="关键词着色"]').first();
        const lyricsIconsCheckbox = importPanel.locator('[role="checkbox"][aria-label*="歌词图标"]').first();
        await expect(wordColorsCheckbox).toHaveAttribute('aria-checked', 'true');
        await expect(lyricsIconsCheckbox).toHaveAttribute('aria-checked', 'true');

        // Audit ImportConfirmDialog safe-area and confirm button hitbox under gestureBar insets before confirming.
        await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.gestureBar);
        await auditDialogSafeAreaAndHitbox(page, {
            label: 'tablet ImportConfirmDialog aiThemeDecorations',
            containerSelector: '[data-sheet-panel="true"]',
            insets: ANDROID_SAFE_INSET_PRESETS.gestureBar,
            footerSelector: '[data-sheet-panel="true"] footer',
            touchTargets: [
                {
                    selector: '[data-sheet-panel="true"] footer [data-sheet-button="primary"]',
                    label: 'import-confirm-apply',
                    minWidth: 44,
                    minHeight: 44,
                },
            ],
        });

        await importPanel.locator('footer [data-sheet-button="primary"]').click();
        await expect(importPanel).toHaveCount(0);
        await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

        // Verify storage and AiProviderSettings switches reflect imported values.
        await expect.poll(() => page.evaluate(() => ({
            wordColors: localStorage.getItem('ai_theme_word_colors_enabled'),
            lyricsIcons: localStorage.getItem('ai_theme_lyrics_icons_enabled'),
        }))).toEqual({
            wordColors: 'false',
            lyricsIcons: 'false',
        });

        const afterImport = await openAiThemeDecorationsGroup(page);
        await expect(afterImport.wordColorsSwitch).toHaveAttribute('aria-checked', 'false');
        await expect(afterImport.lyricsIconsSwitch).toHaveAttribute('aria-checked', 'false');

        // Reload and verify imported values persist.
        await preserveLocalStorageKeysOnNextReload(page, AI_THEME_DECORATION_STORAGE_KEYS);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 25_000 });

        await openSettingsFromHome(page);
        const afterReload = await openAiThemeDecorationsGroup(page);
        await expect(afterReload.wordColorsSwitch).toHaveAttribute('aria-checked', 'false');
        await expect(afterReload.lyricsIconsSwitch).toHaveAttribute('aria-checked', 'false');
    });
});
