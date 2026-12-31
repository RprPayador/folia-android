import { expect, test } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    dispatchAndroidBack,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';
import {
    ANDROID_SAFE_INSET_PRESETS,
    auditDialogSafeAreaAndHitbox,
    injectSafeInsets,
} from './helpers/dialogSafeAreaAudit';

// test/ui/android/authAndSubmenu.spec.ts
// Verifies collapsible Streaming source submenus, unified Bandcamp/SoundCloud login dialogs,
// dialog focus management (Tab trap + opener focus restoration), and Escape / Android hardware back dismissal
// across tablet (1024x768), phone landscape (844x390), and phone portrait (390x844).

test.describe('android-touch: auth dialogs & streaming submenu', () => {
    for (const [label, viewport] of [
        ['tablet 1024x768', ANDROID_VIEWPORTS.tabletTouch],
        ['phone landscape 844x390', ANDROID_VIEWPORTS.phoneLandscape],
    ] as const) {
        test(`${label}: rail Streaming submenu, Bandcamp/SoundCloud login dialogs, focus trap, and Escape/hardware back`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await setupAndroidSession(page, {
                bandcampSignedIn: false,
                soundcloudSignedIn: false,
                nativeBridge: true,
            });
            await waitForAndroidHome(page);

            await expect(page.getByTestId('android-streaming-subtabs')).toBeVisible();
            // Confirm legacy cluttered header bars and duplicate footer cookie button are absent.
            await expect(page.getByTestId('android-streaming-source-pills')).toHaveCount(0);
            await expect(page.getByTestId('android-streaming-accounts-bar')).toHaveCount(0);
            await expect(page.getByTestId('android-rail-cookie-btn')).toHaveCount(0);

            // Switch to Recommended so all 3 sources render cleanly in the multi-source accordion.
            await page.getByTestId('android-tab-recommended').first().click();
            await expect(page.getByTestId('android-accordion-header-bandcamp')).toBeVisible();

            // Collapsed state -> expand Left Rail Streaming submenu.
            await expect(page.getByTestId('android-streaming-submenu')).toHaveCount(0);
            await page.getByTestId('android-streaming-submenu-toggle').click();
            await expect(page.getByTestId('android-streaming-submenu')).toBeVisible();
            await expect(page.getByTestId('android-submenu-toggle-netease')).toBeVisible();
            await expect(page.getByTestId('android-submenu-toggle-bandcamp')).toBeVisible();
            await expect(page.getByTestId('android-submenu-toggle-soundcloud')).toBeVisible();

            // Open Bandcamp unified login dialog from submenu row and verify focus trap + Escape restoration.
            const bandcampLoginBtn = page.getByTestId('android-submenu-login-bandcamp');
            await bandcampLoginBtn.focus();
            await bandcampLoginBtn.click();

            const dialog = page.getByTestId('android-cookie-login-dialog');
            await expect(dialog).toBeVisible();
            const dialogPanel = dialog.getByRole('dialog');
            await expect(dialogPanel).toBeVisible();
            await expect(page.getByTestId('android-dialog-weblogin-btn-bandcamp')).toBeVisible();
            await expect(page.getByTestId('android-dialog-external-browser-btn-bandcamp')).toBeVisible();
            await expect(page.getByTestId('android-dialog-verify-link-section')).toBeVisible();

            // Verify focus moved inside the dialog panel and Tab cycles within it without escaping.
            const focusInsideAfterOpen = await dialogPanel.evaluate(panel => panel.contains(document.activeElement));
            expect(focusInsideAfterOpen).toBe(true);
            await page.keyboard.press('Tab');
            await page.keyboard.press('Shift+Tab');
            const focusStillInside = await dialogPanel.evaluate(panel => panel.contains(document.activeElement));
            expect(focusStillInside).toBe(true);

            // Inject non-zero safe-area insets and verify footer, close button, and primary login CTA stay clear & hittable.
            for (const insets of [ANDROID_SAFE_INSET_PRESETS.gestureBar, ANDROID_SAFE_INSET_PRESETS.threeButtonNav]) {
                await injectSafeInsets(page, insets);
                await auditDialogSafeAreaAndHitbox(page, {
                    label: `${label} Bandcamp AndroidCookieLoginDialog`,
                    containerSelector: '[data-testid="android-cookie-login-dialog"] [role="dialog"]',
                    insets,
                    footerSelector: '[data-testid="android-cookie-login-footer"]',
                    touchTargets: [
                        {
                            selector: '[data-testid="android-cookie-login-footer"] button[type="button"]',
                            label: 'cookie-dialog-footer-close',
                            multiPointHitTest: true,
                        },
                        {
                            selector: '[data-testid="android-dialog-weblogin-btn-bandcamp"]',
                            label: 'bandcamp-weblogin-primary-btn',
                        },
                    ],
                });
            }
            await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

            // Dismiss Bandcamp dialog via Escape -> closes dialog and restores focus to opener.
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
            await expect(bandcampLoginBtn).toBeFocused();

            // Open SoundCloud unified login dialog -> verify OAuth primary CTA + collapsible fallback disclosure.
            const soundcloudLoginBtn = page.getByTestId('android-submenu-login-soundcloud');
            await soundcloudLoginBtn.focus();
            await soundcloudLoginBtn.click();
            await expect(dialog).toBeVisible();
            await expect(page.getByTestId('android-dialog-weblogin-btn-soundcloud')).toBeVisible();
            await expect(page.getByTestId('android-dialog-fallback-disclosure')).toBeVisible();
            await page.getByTestId('android-dialog-fallback-summary').click();
            await expect(page.getByTestId('android-dialog-external-browser-btn-soundcloud')).toBeVisible();
            await expect(page.getByTestId('android-dialog-embedded-webview-btn-soundcloud')).toBeVisible();
            await expect(page.getByTestId('android-dialog-verify-link-section')).toBeVisible();

            // Dismiss SoundCloud dialog via Android hardware back event (`folia-android-back`).
            await dispatchAndroidBack(page);
            await expect(dialog).toHaveCount(0);
            await expect(soundcloudLoginBtn).toBeFocused();
        });
    }

    test('phone portrait 390x844: compact Streaming dropdown sheet, backdrop/back dismissal, and login dialog', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.phonePortrait);
        await setupAndroidSession(page, {
            bandcampSignedIn: true,
            soundcloudSignedIn: false,
            nativeBridge: true,
        });
        await waitForAndroidHome(page);

        const trigger = page.getByTestId('android-mobile-streaming-menu-trigger');
        await expect(trigger).toBeVisible();
        await expect(page.getByTestId('android-streaming-source-pills')).toHaveCount(0);
        await expect(page.getByTestId('android-streaming-accounts-bar')).toHaveCount(0);
        await expect(page.getByTestId('android-mobile-streaming-panel')).toHaveCount(0);

        // Open mobile Streaming dropdown panel and dismiss via backdrop click.
        await trigger.click();
        const panel = page.getByTestId('android-mobile-streaming-panel');
        await expect(panel).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-netease')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-bandcamp')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-soundcloud')).toBeVisible();

        await page.getByTestId('android-mobile-streaming-backdrop').click();
        await expect(panel).toHaveCount(0);

        // Re-open mobile Streaming panel and dismiss via Android hardware back.
        await trigger.click();
        await expect(panel).toBeVisible();
        await dispatchAndroidBack(page);
        await expect(panel).toHaveCount(0);

        // Re-open mobile Streaming panel -> open SoundCloud login dialog -> dismiss via Escape.
        await trigger.click();
        await expect(panel).toBeVisible();
        await page.getByTestId('android-submenu-login-soundcloud').click();
        const dialog = page.getByTestId('android-cookie-login-dialog');
        await expect(dialog).toBeVisible();
        await expect(page.getByTestId('android-dialog-weblogin-btn-soundcloud')).toBeVisible();

        for (const insets of [ANDROID_SAFE_INSET_PRESETS.gestureBar, ANDROID_SAFE_INSET_PRESETS.threeButtonNav]) {
            await injectSafeInsets(page, insets);
            await auditDialogSafeAreaAndHitbox(page, {
                label: 'phone portrait 390x844 SoundCloud AndroidCookieLoginDialog',
                containerSelector: '[data-testid="android-cookie-login-dialog"] [role="dialog"]',
                insets,
                footerSelector: '[data-testid="android-cookie-login-footer"]',
                touchTargets: [
                    {
                        selector: '[data-testid="android-cookie-login-footer"] button[type="button"]',
                        label: 'cookie-dialog-footer-close',
                        multiPointHitTest: true,
                    },
                    {
                        selector: '[data-testid="android-dialog-weblogin-btn-soundcloud"]',
                        label: 'soundcloud-weblogin-primary-btn',
                    },
                ],
            });
        }
        await injectSafeInsets(page, ANDROID_SAFE_INSET_PRESETS.zero);

        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
    });
});
