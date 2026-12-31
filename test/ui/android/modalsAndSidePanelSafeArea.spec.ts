import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    dispatchAndroidBack,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';
import {
    auditDialogAcrossSafeInsets,
    installRevokedAndroidSafBridge,
    seedLibrarySuite,
    seedUnreachableAndroidLocalFolder,
    STANDARD_MODAL_SAFE_INSETS,
} from './helpers/dialogSafeAreaAudit';

// test/ui/android/modalsAndSidePanelSafeArea.spec.ts
// Reuses a single Android session per viewport (tabletTouch 1024x768, phoneLandscape 844x390,
// phonePortrait 390x844) to audit safe-area non-occlusion, >= 44px touch hitboxes,
// document.elementFromPoint hit-testing, horizontal zero-overflow, and `folia-android-back`
// dismissal across LocalFolderAccessPrompt, LyricFilterSettingsModal, GlobalLyricOffsetModal,
// ImportConfirmDialog, ReleaseNotesDialog, LoginWindow, and SidePanelList.

const VIEWPORT_CASES = [
    ['tablet 1024x768', ANDROID_VIEWPORTS.tabletTouch, 'tablet'] as const,
    ['phone landscape 844x390', ANDROID_VIEWPORTS.phoneLandscape, 'landscape'] as const,
    ['phone portrait 390x844', ANDROID_VIEWPORTS.phonePortrait, 'portrait'] as const,
];

const SYNTHETIC_APPEARANCE_JSON = JSON.stringify({
    version: 2,
    visualizerMode: 'cadenza',
    staticMode: true,
    showTimeRemaining: true,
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
}

test.describe('android-touch: modals & side-panel safe-area, >= 44px hitbox, and hardware back audit', () => {
    for (const [label, viewport, mode] of VIEWPORT_CASES) {
        test(`${label}: LocalFolderAccessPrompt, Lyrics/Import/ReleaseNotes/Login modals, and SidePanelList`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await setupAndroidSession(page, {
                bandcampSignedIn: false,
                soundcloudSignedIn: false,
                nativeBridge: true,
            });
            await seedLibrarySuite(page, 'grid');
            await installRevokedAndroidSafBridge(page);
            await waitForAndroidHome(page);
            await seedUnreachableAndroidLocalFolder(page);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 25_000 });

            // 1. LocalFolderAccessPrompt (auto-opened on startup when SAF folder is unreachable).
            const folderPrompt = page.getByTestId('local-folder-access-prompt');
            await folderPrompt.waitFor({ state: 'visible', timeout: 15_000 });
            await auditDialogAcrossSafeInsets(page, {
                name: 'LocalFolderAccessPrompt',
                panelSelector: '[data-testid="local-folder-access-prompt"]',
                targets: [
                    {
                        selector: '[data-testid="local-folder-access-close"]',
                        label: 'close-btn',
                        minWidth: 44,
                        minHeight: 44,
                    },
                    {
                        selector: 'li[data-folder] button',
                        label: 'pick-folder-btn',
                        minWidth: 44,
                        minHeight: 44,
                        scrollIntoView: true,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);
            await dispatchAndroidBack(page);
            await expect(folderPrompt).toHaveCount(0);

            // Open Settings once and reuse it for Lyrics, Storage, Help, and Sources modals.
            await openSettingsFromHome(page);

            // 2. LyricFilterSettingsModal (Settings -> Lyrics).
            await navigateSettingsSection(page, 'lyrics');
            const settingsSurface = page.locator('[data-android-settings="true"]');
            const lyricFilterRow = settingsSurface.getByRole('button', { name: '歌词过滤', exact: true }).first();
            await lyricFilterRow.scrollIntoViewIfNeeded();
            await lyricFilterRow.click({ force: true });

            const lyricFilterLayout = page.locator('[data-sheet-panel="true"] [data-lyric-filter-layout]').first();
            await lyricFilterLayout.waitFor({ state: 'visible', timeout: 15_000 });
            await expect(lyricFilterLayout).toHaveAttribute(
                'data-lyric-filter-layout',
                mode === 'tablet' ? 'split' : 'stacked',
            );
            await auditDialogAcrossSafeInsets(page, {
                name: 'LyricFilterSettingsModal',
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
                        selector: 'footer [data-sheet-button="primary"]',
                        label: 'save-btn',
                        minWidth: 44,
                        minHeight: 44,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);
            await dispatchAndroidBack(page);
            await expect(lyricFilterLayout).toHaveCount(0);

            // 3. GlobalLyricOffsetModal (Settings -> Lyrics).
            const globalOffsetRow = settingsSurface.getByRole('button', { name: '全局时间偏移', exact: true }).first();
            await globalOffsetRow.scrollIntoViewIfNeeded();
            await globalOffsetRow.click({ force: true });

            const offsetPanel = page.locator('[data-sheet-panel="true"]').first();
            await offsetPanel.waitFor({ state: 'visible', timeout: 15_000 });
            if (mode === 'landscape') {
                await expect(offsetPanel.locator('[data-compact-landscape="true"]')).toHaveCount(1);
            }
            await auditDialogAcrossSafeInsets(page, {
                name: 'GlobalLyricOffsetModal',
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
                        selector: 'footer [data-sheet-button="primary"]',
                        label: 'apply-btn',
                        minWidth: 44,
                        minHeight: 44,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);
            await dispatchAndroidBack(page);
            await expect(offsetPanel).toHaveCount(0);

            // 4. ImportConfirmDialog (Settings -> Storage -> expand 备份与导入).
            await navigateSettingsSection(page, 'storage');
            const backupGroupBtn = settingsSurface.locator('button[aria-expanded]', { hasText: '备份与导入' }).first();
            await backupGroupBtn.scrollIntoViewIfNeeded();
            if ((await backupGroupBtn.getAttribute('aria-expanded')) !== 'true') {
                await backupGroupBtn.click();
            }
            const importTextarea = settingsSurface.locator('textarea').first();
            await importTextarea.waitFor({ state: 'visible', timeout: 10_000 });
            await importTextarea.scrollIntoViewIfNeeded();
            await importTextarea.fill(SYNTHETIC_APPEARANCE_JSON);
            const importTrigger = settingsSurface.getByRole('button', { name: '导入配置', exact: true })
                .or(settingsSurface.getByRole('button', { name: /^导入$/ }))
                .first();
            await expect(importTrigger).toBeEnabled();
            await importTrigger.click();

            const importPanel = page.locator('[data-sheet-panel="true"]').first();
            await importPanel.waitFor({ state: 'visible', timeout: 15_000 });
            await auditDialogAcrossSafeInsets(page, {
                name: 'ImportConfirmDialog',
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
                        selector: '[role="checkbox"]',
                        label: 'group-checkbox',
                        minWidth: 44,
                        minHeight: 44,
                        scrollIntoView: true,
                    },
                    {
                        selector: 'footer [data-sheet-button="primary"]',
                        label: 'confirm-import-btn',
                        minWidth: 44,
                        minHeight: 44,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);
            await dispatchAndroidBack(page);
            await expect(importPanel).toHaveCount(0);

            // 5. ReleaseNotesDialog (Settings -> Help).
            await navigateSettingsSection(page, 'help');
            const releaseNotesBtn = page.getByTestId('help-release-notes');
            await releaseNotesBtn.scrollIntoViewIfNeeded();
            await releaseNotesBtn.click();

            const releaseNotesDialog = page.getByTestId('release-notes-dialog');
            await releaseNotesDialog.waitFor({ state: 'visible', timeout: 15_000 });
            await auditDialogAcrossSafeInsets(page, {
                name: 'ReleaseNotesDialog',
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
                        selector: '[data-testid="release-notes-close"]',
                        label: 'release-notes-close-btn',
                        minWidth: 44,
                        minHeight: 44,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);
            await dispatchAndroidBack(page);
            await expect(releaseNotesDialog).toHaveCount(0);

            // 6. LoginWindow (Settings -> Sources -> NetEase sign-in).
            await navigateSettingsSection(page, 'sources');
            const neteaseAuthBtn = page.getByTestId('android-source-auth-btn-netease');
            await neteaseAuthBtn.scrollIntoViewIfNeeded();
            await neteaseAuthBtn.click();
            const loginSheet = page.locator('[data-sheet-panel="true"][data-ponder="sign-in"]').first();
            await loginSheet.waitFor({ state: 'visible', timeout: 15_000 });
            await auditDialogAcrossSafeInsets(page, {
                name: 'LoginWindow',
                panelSelector: '[data-sheet-panel="true"][data-ponder="sign-in"]',
                targets: [
                    {
                        selector: '[data-sheet-close="true"]',
                        label: 'login-sheet-close-btn',
                        minWidth: 44,
                        minHeight: 44,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);
            await dispatchAndroidBack(page);
            await expect(loginSheet).toHaveCount(0);

            // Close Settings back to Android home surface if still mounted.
            if (await settingsSurface.isVisible().catch(() => false)) {
                await dispatchAndroidBack(page);
                await expect(settingsSurface).toHaveCount(0);
            }

            // 7. SidePanelList (classic Grid library -> open playlist GridView -> grid-list-search-button).
            await page.getByTestId('android-classic-grid-btn').click();
            const firstGridPlaylist = page.locator('main button', { hasText: '深夜书房 · 纯音乐' }).first();
            await firstGridPlaylist.waitFor({ state: 'visible', timeout: 20_000 });
            const gridListBtn = page.getByTestId('grid-list-search-button');
            await expect(async () => {
                if (!(await gridListBtn.isVisible())) {
                    await firstGridPlaylist.click();
                }
                await expect(gridListBtn).toBeVisible({ timeout: 2_500 });
            }).toPass({ timeout: 20_000 });
            await gridListBtn.click();

            const sidePanel = page.getByTestId('side-panel-list');
            await sidePanel.waitFor({ state: 'visible', timeout: 15_000 });
            await auditDialogAcrossSafeInsets(page, {
                name: 'SidePanelList',
                panelSelector: '[data-testid="side-panel-list"]',
                targets: [
                    {
                        selector: '[data-side-panel-close="true"]',
                        label: 'side-panel-close-btn',
                        minWidth: 44,
                        minHeight: 44,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);
            await dispatchAndroidBack(page);
            await expect(sidePanel).toHaveCount(0);
        });
    }
});
