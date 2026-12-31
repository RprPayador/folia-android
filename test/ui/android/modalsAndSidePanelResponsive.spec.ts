import { expect, test, type Page } from '@playwright/test';
import { GUIDE_VERSION_STORAGE_KEY } from '../../helpers/appState';
import {
    dispatchAndroidBack,
    getLatestBackInterceptionEnabled,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';
import {
    ANDROID_AUDIT_VIEWPORTS,
    ANDROID_SAFE_INSET_PRESETS,
    auditDialogSafeAreaAndHitbox,
    injectSafeInsets,
    type SafeAreaInsets,
} from './helpers/dialogSafeAreaAudit';

// test/ui/android/modalsAndSidePanelResponsive.spec.ts
// Verifies LocalFolderAccessPrompt, UserGuideModal Android trim guardrail, LoginWindow,
// LyricFilterSettingsModal, GlobalLyricOffsetModal, ImportConfirmDialog, and SidePanelList
// across tablet (1024x768), phone landscape (844x390), and phone portrait (390x844) under
// non-zero safe-area insets and Android hardware back (`folia-android-back`) dismissal.

const NON_ZERO_INSET_CASES: readonly SafeAreaInsets[] = [
    ANDROID_SAFE_INSET_PRESETS.gestureBar,
    ANDROID_SAFE_INSET_PRESETS.threeButtonNav,
];

const SYNTHETIC_IMPORT_CONFIG_JSON = JSON.stringify({
    visualizerMode: 'line',
    defaultThemeDaylight: true,
});

/**
 * Installs deterministic Android session overrides before navigation:
 * - Clears `GUIDE_VERSION_STORAGE_KEY` to confirm trimmed `UserGuideModal` never blocks Android startup.
 * - Selects `library_suite = 'grid'` so entering classic grid mounts `GridMap` + `SidePanelList`.
 * - Adds SAF local-library bridge methods on mocked `FoliaAndroid` that report revoked permissions so
 *   `LocalFolderAccessPrompt` opens through the real `useStartupExperienceGate` flow once a local song exists.
 */
async function installResponsiveModalAuditOverrides(page: Page): Promise<void> {
    await page.addInitScript((guideKey: string) => {
        localStorage.removeItem(guideKey);
        localStorage.setItem('library_suite', 'grid');

        const cap = (window as unknown as {
            Capacitor?: { Plugins?: { FoliaAndroid?: Record<string, unknown> } };
        }).Capacitor;
        const plugin = cap?.Plugins?.FoliaAndroid;
        if (plugin) {
            plugin.pickLocalDirectory = () => Promise.resolve({
                treeUri: 'content://com.android.externalstorage.documents/tree/primary%3AMusic',
                displayName: 'MusicArchive',
            });
            plugin.scanLocalDirectory = () => Promise.resolve({
                treeUri: 'content://com.android.externalstorage.documents/tree/primary%3AMusic',
                rootName: 'MusicArchive',
                audioFiles: [],
                lyricFiles: [],
                coverFiles: [],
            });
            plugin.checkLocalDirectoryPermission = () => Promise.resolve({
                granted: false,
                readable: false,
            });
        }
    }, GUIDE_VERSION_STORAGE_KEY);
}

/** Seeds a synthetic Android SAF `LocalSong` in `KineticPlayerDB.local_music` so startup probes it as unreachable. */
async function seedUnreachableAndroidLocalSong(page: Page): Promise<void> {
    await page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open('KineticPlayerDB');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error ?? new Error('Failed to open KineticPlayerDB'));
        });

        try {
            if (!db.objectStoreNames.contains('local_music')) {
                throw new Error('KineticPlayerDB is missing local_music object store');
            }
            await new Promise<void>((resolve, reject) => {
                const tx = db.transaction('local_music', 'readwrite');
                const store = tx.objectStore('local_music');
                store.put({
                    id: 'local_android_audit_song_1',
                    name: 'Offline Tape Prelude',
                    artist: 'Tape Ensemble',
                    artists: [{ id: 'local_artist_1', name: 'Tape Ensemble' }],
                    album: { id: 'local_album_1', name: 'Archive Sessions', picUrl: '' },
                    duration: 185,
                    isLocal: true,
                    folderName: 'MusicArchive',
                    filePath: 'MusicArchive/Offline Tape Prelude.flac',
                    androidTreeUri: 'content://com.android.externalstorage.documents/tree/primary%3AMusic',
                    androidDocumentUri: 'content://com.android.externalstorage.documents/document/primary%3AMusic%2FOffline.flac',
                    importedMetadata: {
                        title: 'Offline Tape Prelude',
                        titleSource: 'embedded',
                        artistNames: ['Tape Ensemble'],
                        albumName: 'Archive Sessions',
                    },
                });
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error ?? new Error('Failed to write synthetic local song'));
            });
        } finally {
            db.close();
        }
    });
}

/** Opens the Settings modal using the viewport-appropriate Android home entry button. */
async function openSettingsModal(page: Page, isPortrait: boolean): Promise<void> {
    const triggerId = isPortrait ? 'android-header-settings-btn' : 'android-rail-settings-btn';
    const trigger = page.getByTestId(triggerId);
    await trigger.waitFor({ state: 'visible', timeout: 15_000 });
    await trigger.click();
    await page.locator('[data-settings-active-section]').first().waitFor({ state: 'visible', timeout: 15_000 });
}

/** Navigates to a Settings section across both wide side-list and compact drawer navigation layouts. */
async function selectSettingsSection(page: Page, sectionId: string): Promise<void> {
    const activeSection = page.locator(`[data-settings-active-section="${sectionId}"]`);
    if (await activeSection.isVisible()) {
        return;
    }

    const navToggle = page.getByTestId('settings-nav-toggle');
    if (await navToggle.isVisible()) {
        await navToggle.click();
    }

    const navItem = page.locator(`[data-settings-nav="${sectionId}"]`).first();
    await navItem.waitFor({ state: 'visible', timeout: 10_000 });
    await navItem.click();
    await activeSection.waitFor({ state: 'visible', timeout: 15_000 });
}

test.describe('android-touch: responsive modals & SidePanelList safe-area audit', () => {
    for (const { name, label, viewport } of ANDROID_AUDIT_VIEWPORTS) {
        const isPortrait = name === 'phonePortrait';
        const isCompactLandscape = name === 'phoneLandscape';

        test(`${label}: LocalFolderAccessPrompt, UserGuideModal guardrail, Settings submodals, LoginWindow & SidePanelList`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await setupAndroidSession(page, {
                neteaseSignedIn: true,
                bandcampSignedIn: false,
                soundcloudSignedIn: false,
                nativeBridge: true,
            });
            await installResponsiveModalAuditOverrides(page);

            // 1. Initial load initializes IndexedDB; seed an unreachable SAF local song and reload to exercise startup gate.
            await waitForAndroidHome(page, { waitForCard: false });
            await seedUnreachableAndroidLocalSong(page);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });

            // UserGuideModal is intentionally trimmed/suppressed in VITE_ANDROID_APP=true builds and must never block Android startup.
            await expect(page.getByTestId('ponder-onboarding')).toHaveCount(0);

            // 2. LocalFolderAccessPrompt opens from real Android startup check -> audit safe area, >= 44px buttons & hardware back.
            const folderPrompt = page.getByTestId('local-folder-access-prompt');
            await folderPrompt.waitFor({ state: 'visible', timeout: 15_000 });
            await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

            for (const insets of NON_ZERO_INSET_CASES) {
                await injectSafeInsets(page, insets);
                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} LocalFolderAccessPrompt`,
                    containerSelector: '[data-testid="local-folder-access-prompt"]',
                    insets,
                    touchTargets: [
                        {
                            selector: '[data-testid="local-folder-access-close"]',
                            label: 'local-folder-access-close',
                            multiPointHitTest: true,
                        },
                        {
                            selector: '[data-testid="local-folder-access-prompt"] li button',
                            label: 'local-folder-access-reauthorize',
                        },
                    ],
                });
            }

            await dispatchAndroidBack(page);
            await expect(folderPrompt).toHaveCount(0);
            await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

            // 3. Open Settings -> Lyrics -> GlobalLyricOffsetModal & LyricFilterSettingsModal.
            await openSettingsModal(page, isPortrait);
            await selectSettingsSection(page, 'lyrics');

            // 3a. GlobalLyricOffsetModal
            const globalOffsetRow = page.locator('[data-settings-active-section="lyrics"]').getByText('全局时间偏移', { exact: true }).first();
            await globalOffsetRow.waitFor({ state: 'visible', timeout: 10_000 });
            await globalOffsetRow.click();

            const sheetPanel = page.locator('[data-sheet-panel="true"]').first();
            await sheetPanel.waitFor({ state: 'visible', timeout: 15_000 });
            if (isCompactLandscape) {
                await expect(sheetPanel.locator('[data-compact-landscape="true"]')).toBeVisible();
            }

            for (const insets of NON_ZERO_INSET_CASES) {
                await injectSafeInsets(page, insets);
                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} GlobalLyricOffsetModal`,
                    containerSelector: '[data-sheet-panel="true"]',
                    insets,
                    footerSelector: '[data-sheet-panel="true"] footer',
                    touchTargets: [
                        {
                            selector: '[data-sheet-panel="true"] [data-sheet-close="true"]',
                            label: 'global-offset-close',
                        },
                        {
                            selector: '[data-sheet-panel="true"] footer [data-sheet-button="fill"]',
                            label: 'global-offset-cancel',
                        },
                        {
                            selector: '[data-sheet-panel="true"] footer [data-sheet-button="primary"]',
                            label: 'global-offset-apply',
                            multiPointHitTest: true,
                        },
                    ],
                });
            }

            await dispatchAndroidBack(page);
            await expect(sheetPanel).toHaveCount(0);
            await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

            // 3b. LyricFilterSettingsModal
            const lyricFilterRow = page.locator('[data-settings-active-section="lyrics"]').getByText('歌词过滤', { exact: true }).first();
            await lyricFilterRow.waitFor({ state: 'visible', timeout: 10_000 });
            await lyricFilterRow.click();

            await sheetPanel.waitFor({ state: 'visible', timeout: 15_000 });
            const expectedFilterLayout = name === 'tabletTouch' ? 'split' : 'stacked';
            await expect(sheetPanel.locator(`[data-lyric-filter-layout="${expectedFilterLayout}"]`)).toBeVisible();

            for (const insets of NON_ZERO_INSET_CASES) {
                await injectSafeInsets(page, insets);
                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} LyricFilterSettingsModal`,
                    containerSelector: '[data-sheet-panel="true"]',
                    insets,
                    footerSelector: '[data-sheet-panel="true"] footer',
                    touchTargets: [
                        {
                            selector: '[data-sheet-panel="true"] [data-sheet-close="true"]',
                            label: 'lyric-filter-close',
                        },
                        {
                            selector: '[data-sheet-panel="true"] footer [data-sheet-button="fill"]',
                            label: 'lyric-filter-cancel',
                        },
                        {
                            selector: '[data-sheet-panel="true"] footer [data-sheet-button="primary"]',
                            label: 'lyric-filter-save',
                            multiPointHitTest: true,
                        },
                    ],
                });
            }

            await dispatchAndroidBack(page);
            await expect(sheetPanel).toHaveCount(0);
            await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

            // 4. Settings -> Storage -> synthetic config JSON -> ImportConfirmDialog.
            await selectSettingsSection(page, 'storage');
            const storageSection = page.locator('[data-settings-active-section="storage"]');
            const backupToggle = storageSection.getByRole('button', { name: '备份与导入' }).last();
            await backupToggle.waitFor({ state: 'visible', timeout: 10_000 });
            await backupToggle.click();

            const importTextarea = storageSection.locator('textarea').first();
            await importTextarea.waitFor({ state: 'visible', timeout: 10_000 });
            await importTextarea.fill(SYNTHETIC_IMPORT_CONFIG_JSON);

            const importBtn = storageSection.getByRole('button', { name: '导入配置' }).first();
            await expect(importBtn).toBeEnabled();
            await importBtn.click();

            await sheetPanel.waitFor({ state: 'visible', timeout: 15_000 });
            for (const insets of NON_ZERO_INSET_CASES) {
                await injectSafeInsets(page, insets);
                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} ImportConfirmDialog`,
                    containerSelector: '[data-sheet-panel="true"]',
                    insets,
                    footerSelector: '[data-sheet-panel="true"] footer',
                    touchTargets: [
                        {
                            selector: '[data-sheet-panel="true"] [data-sheet-close="true"]',
                            label: 'import-confirm-close',
                        },
                        {
                            selector: '[data-sheet-panel="true"] footer [data-sheet-button="fill"]',
                            label: 'import-confirm-cancel',
                        },
                        {
                            selector: '[data-sheet-panel="true"] footer [data-sheet-button="primary"]',
                            label: 'import-confirm-apply',
                            multiPointHitTest: true,
                        },
                    ],
                });
            }

            await dispatchAndroidBack(page);
            await expect(sheetPanel).toHaveCount(0);
            await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

            // 5. Settings -> Sources -> open LoginWindow (`data-ponder="sign-in"`), audit & dismiss via hardware back.
            await selectSettingsSection(page, 'sources');
            const neteaseAuthBtn = page.getByTestId('android-source-auth-btn-netease');
            await neteaseAuthBtn.waitFor({ state: 'visible', timeout: 10_000 });
            await neteaseAuthBtn.click();

            const loginSheet = page.locator('[data-sheet-panel="true"][data-ponder="sign-in"]').first();
            await loginSheet.waitFor({ state: 'visible', timeout: 15_000 });
            await expect.poll(() => getLatestBackInterceptionEnabled(page), { timeout: 10_000 }).toBe(true);

            for (const insets of NON_ZERO_INSET_CASES) {
                await injectSafeInsets(page, insets);
                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} LoginWindow`,
                    containerSelector: '[data-sheet-panel="true"][data-ponder="sign-in"]',
                    insets,
                    touchTargets: [
                        {
                            selector: '[data-sheet-panel="true"][data-ponder="sign-in"] [data-sheet-close="true"]',
                            label: 'login-window-close',
                            multiPointHitTest: true,
                        },
                    ],
                });
            }

            await dispatchAndroidBack(page);
            await expect(loginSheet).toHaveCount(0);
            await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

            // 6. Enter classic grid view (`library_suite = 'grid'`) -> open playlist GridView -> open SidePanelList -> audit & dismiss via hardware back.
            await page.getByTestId('android-classic-grid-btn').click();
            const firstGridCard = page.locator('main [role="tabpanel"] button', { hasText: '深夜书房 · 纯音乐' }).first();
            await firstGridCard.waitFor({ state: 'visible', timeout: 30_000 });
            await firstGridCard.click();

            const listTriggerContainer = page.getByTestId('grid-list-search-button');
            await listTriggerContainer.waitFor({ state: 'visible', timeout: 15_000 });
            await listTriggerContainer.locator('button').last().click();

            const sidePanel = page.getByTestId('side-panel-list');
            await sidePanel.waitFor({ state: 'visible', timeout: 15_000 });

            for (const insets of NON_ZERO_INSET_CASES) {
                await injectSafeInsets(page, insets);
                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} SidePanelList`,
                    containerSelector: '[data-testid="side-panel-list"]',
                    insets,
                    touchTargets: [
                        {
                            selector: '[data-testid="side-panel-list"] [data-side-panel-close="true"]',
                            label: 'side-panel-close-btn',
                            multiPointHitTest: true,
                        },
                    ],
                });
            }

            await dispatchAndroidBack(page);
            await expect(sidePanel).toHaveCount(0);
        });
    }
});
