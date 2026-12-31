import { expect, test } from './fixtures';
import { ANDROID_VIEWPORTS } from '../ui/android/helpers/androidFixtures';
import {
    auditDialogAcrossSafeInsets,
    STANDARD_MODAL_SAFE_INSETS,
} from '../ui/android/helpers/dialogSafeAreaAudit';

// test/component/userGuideModalSafeArea.spec.ts
// Verifies UserGuideModal safe-area inset containment, >= 44px touch hitboxes, elementFromPoint
// hit-testing, horizontal zero-overflow, and Escape / close-button dismissal across
// tabletTouch (1024x768), phoneLandscape (844x390), and phonePortrait (390x844).
// (UserGuideModal is intentionally trimmed from VITE_ANDROID_APP=true bundles, so it is verified
// via the dev probe harness with the shared Android safe-area audit helper.)

const VIEWPORT_CASES = [
    ['tablet 1024x768', ANDROID_VIEWPORTS.tabletTouch] as const,
    ['phone landscape 844x390', ANDROID_VIEWPORTS.phoneLandscape] as const,
    ['phone portrait 390x844', ANDROID_VIEWPORTS.phonePortrait] as const,
];

test.describe('component: UserGuideModal safe-area & >= 44px touch hitbox audit', () => {
    for (const [label, viewport] of VIEWPORT_CASES) {
        test(`${label}: safe-area boundaries, >= 44px buttons, hit-test, and Escape/close dismissal`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await page.goto('/dev-probe.html?probe=userGuideModal');

            const dialog = page.getByTestId('ponder-onboarding');
            await dialog.waitFor({ state: 'visible', timeout: 15_000 });

            await auditDialogAcrossSafeInsets(page, {
                name: 'UserGuideModal',
                panelSelector: '[data-testid="ponder-onboarding"] > div',
                targets: [
                    {
                        selector: '[data-testid="ponder-onboarding-open-button"]',
                        label: 'open-ponder-btn',
                        minWidth: 44,
                        minHeight: 44,
                        scrollIntoView: true,
                    },
                    {
                        selector: '[data-testid="ponder-onboarding-close-button"]',
                        label: 'close-guide-btn',
                        minWidth: 44,
                        minHeight: 44,
                        scrollIntoView: true,
                    },
                ],
            }, STANDARD_MODAL_SAFE_INSETS);

            // Dismiss via Escape.
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);

            // Reopen and dismiss via the >= 44px close button.
            await page.getByTestId('probe-reopen-user-guide').click();
            await dialog.waitFor({ state: 'visible', timeout: 10_000 });
            await page.getByTestId('ponder-onboarding-close-button').click();
            await expect(dialog).toHaveCount(0);
        });
    }
});
