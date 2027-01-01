import { expect, test, type Page } from '@playwright/test';
import {
    ANDROID_VIEWPORTS,
    dispatchAndroidBack,
    setupAndroidSession,
    waitForAndroidHome,
} from './helpers/androidFixtures';

// test/ui/android/visPlaygroundNarrowLayout.spec.ts
// Multi-viewport Android Playwright regression suite for narrow-screen `VisPlayground` layout:
// verifies `SampleBox` `data-portrait-wide="true"` aspect ratio clamping on portrait phones and
// `VisPlaygroundPreviewHotspots` >= 44px touch targets, viewport visibility, occlusion-free hitboxes,
// and `aria-pressed` section switching.

const HOTSPOT_SECTIONS = ['background', 'visualizer', 'subtitle'] as const;

async function openVisPlaygroundFromSettings(page: Page, isPortrait: boolean): Promise<void> {
    const settingsBtn = page.getByTestId(isPortrait ? 'android-header-settings-btn' : 'android-rail-settings-btn');
    await settingsBtn.waitFor({ state: 'visible', timeout: 20_000 });
    await settingsBtn.click();
    await page.locator('[data-settings-active-section="appearance"]').waitFor({ state: 'visible', timeout: 15_000 });

    const lyricsRow = page.locator('[data-settings-row="lyricsAnimationAdjust"]');
    await lyricsRow.waitFor({ state: 'visible', timeout: 15_000 });
    await lyricsRow.click();

    await page.locator('[data-hotspot-badge="background"]').waitFor({ state: 'attached', timeout: 20_000 });
}

test.describe('android-touch: VisPlayground narrow portrait stage & preview hotspots', () => {
    const portraitCases = [
        { name: 'phonePortrait (390x844)', viewport: ANDROID_VIEWPORTS.phonePortrait },
        { name: 'narrowPhone (360x740)', viewport: { width: 360, height: 740 } },
    ] as const;

    for (const testCase of portraitCases) {
        test(`${testCase.name}: SampleBox clamps portraitWide ratio and all 3 hotspots keep >=44px unobstructed hitboxes`, async ({ page }) => {
            await page.setViewportSize(testCase.viewport);
            await setupAndroidSession(page, {
                language: 'zh-CN',
                nativeBridge: { safeTop: 44, safeBottom: 24, immersiveCutoutTop: 34 },
            });
            await waitForAndroidHome(page);

            await openVisPlaygroundFromSettings(page, true);

            // 1. SampleBox must opt into wide portrait clamping (`data-portrait-wide="true"`).
            const sampleBox = page.locator('[data-portrait-wide="true"]').first();
            await expect(sampleBox).toBeVisible({ timeout: 15_000 });

            await expect.poll(async () => {
                const box = await sampleBox.boundingBox();
                if (!box || box.height <= 0) return null;
                return {
                    ratio: box.width / box.height,
                    width: box.width,
                    inViewport: box.x >= -1
                        && box.y >= -1
                        && (box.x + box.width) <= testCase.viewport.width + 1
                        && (box.y + box.height) <= testCase.viewport.height + 1,
                };
            }, { timeout: 10_000 }).toEqual(expect.objectContaining({
                inViewport: true,
            }));

            const stageBox = await sampleBox.boundingBox();
            expect(stageBox).not.toBeNull();
            if (stageBox) {
                expect(stageBox.width / stageBox.height, `${testCase.name} portraitWide aspect ratio`).toBeGreaterThanOrEqual(1.6);
                expect(stageBox.width, `${testCase.name} portraitWide width`).toBeGreaterThanOrEqual(testCase.viewport.width * 0.75);
            }

            // 2. All three preview hotspots must be >= 44px tall, inside the viewport, and unobstructed.
            const hotspotAudit = await page.evaluate((sections) => {
                const failures: string[] = [];
                for (const section of sections) {
                    const badge = document.querySelector<HTMLElement>(`[data-hotspot-badge="${section}"]`);
                    const button = badge?.closest<HTMLButtonElement>('button') ?? null;
                    if (!button) {
                        failures.push(`missing:${section}`);
                        continue;
                    }
                    const rect = button.getBoundingClientRect();
                    if (rect.height < 43.5 || rect.width < 43.5) {
                        failures.push(`size:${section}=${Math.round(rect.width)}x${Math.round(rect.height)}`);
                    }
                    if (rect.left < -1 || rect.top < -1 || rect.right > window.innerWidth + 1 || rect.bottom > window.innerHeight + 1) {
                        failures.push(`offscreen:${section}`);
                        continue;
                    }
                    const cx = section === 'background'
                        ? rect.left + Math.min(24, rect.width / 4)
                        : rect.left + rect.width / 2;
                    const cy = rect.top + rect.height / 2;
                    const hit = document.elementFromPoint(cx, cy);
                    if (!hit || (hit !== button && !button.contains(hit))) {
                        failures.push(`occluded:${section}->${hit?.tagName ?? 'null'}`);
                    }
                }
                return { ok: failures.length === 0, failures };
            }, HOTSPOT_SECTIONS);
            expect(hotspotAudit.ok, `${testCase.name} hotspot audit: ${JSON.stringify(hotspotAudit.failures)}`).toBe(true);

            // 3. Clicking each hotspot toggles `aria-pressed="true"` on the selected hotspot and clears others.
            for (const targetSection of HOTSPOT_SECTIONS) {
                const targetBtn = page.locator('button').filter({
                    has: page.locator(`[data-hotspot-badge="${targetSection}"]`),
                }).first();
                if (targetSection === 'background') {
                    await targetBtn.click({ position: { x: 24, y: 22 } });
                } else {
                    await targetBtn.click();
                }
                await expect(targetBtn).toHaveAttribute('aria-pressed', 'true');

                for (const otherSection of HOTSPOT_SECTIONS) {
                    if (otherSection === targetSection) continue;
                    const otherBtn = page.locator('button').filter({
                        has: page.locator(`[data-hotspot-badge="${otherSection}"]`),
                    }).first();
                    await expect(otherBtn).toHaveAttribute('aria-pressed', 'false');
                }
            }

            // Dismiss VisPlayground cleanly via Android Back.
            await dispatchAndroidBack(page);
        });
    }

    test('tabletTouch landscape (1024x768) does not apply portraitWide clamping while keeping hotspots interactive', async ({ page }) => {
        await page.setViewportSize(ANDROID_VIEWPORTS.tabletTouch);
        await setupAndroidSession(page, {
            language: 'zh-CN',
            nativeBridge: { safeTop: 28, safeBottom: 20, safeLeft: 16, safeRight: 16 },
        });
        await waitForAndroidHome(page);

        await openVisPlaygroundFromSettings(page, false);

        await expect(page.locator('[data-portrait-wide="true"]')).toHaveCount(0);

        const subtitleBtn = page.locator('button').filter({
            has: page.locator('[data-hotspot-badge="subtitle"]'),
        }).first();
        await expect(subtitleBtn).toBeVisible();
        await subtitleBtn.click();
        await expect(subtitleBtn).toHaveAttribute('aria-pressed', 'true');
    });
});
