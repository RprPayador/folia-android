import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY, waitForAppMounted } from '../helpers/appState';
import { waitForAnimationFrames, waitForLocatorBoxStable } from '../helpers/deterministicWait';
import { assertUnoccludedHitTarget } from '../helpers/targetSizeGeometry';

// test/ui/wcagPointerTargetAndPopoverA11y.spec.ts
// Real-browser desktop E2E WCAG 2.2 regression suite for PanelHandle single-pointer command palette button (SC 2.5.7),
// Grid3D scan progress hover popover persistence & Escape dismissal (SC 1.4.13), and Grid3D search / comments timeline 24px targets (SC 2.5.8).

const seedBaseDesktopApp = async (
    page: Page,
    options: { openPlayerOnLaunch?: boolean; viewport?: { width: number; height: number } } = {},
) => {
    const viewport = options.viewport ?? { width: 1280, height: 800 };
    await page.setViewportSize(viewport);
    await page.addInitScript(({ version, guideKey, openPlayer }: {
        version: string;
        guideKey: string;
        openPlayer: boolean;
    }) => {
        localStorage.clear();
        localStorage.setItem('library_suite', 'grid');
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_library_suite_picker_seen', 'true');
        localStorage.setItem('folia_user_guide_seen', 'true');
        localStorage.setItem('folia_release_notes_seen_version', version);
        localStorage.setItem('folia_app_language', 'en');
        localStorage.setItem('last_app_view', openPlayer ? 'player' : 'home');
        localStorage.setItem('open_player_on_launch', openPlayer ? 'true' : 'false');
        localStorage.setItem('static_mode', 'true');
        localStorage.setItem(guideKey, version);
    }, {
        version: APP_VERSION,
        guideKey: GUIDE_VERSION_STORAGE_KEY,
        openPlayer: Boolean(options.openPlayerOnLaunch),
    });

    await page.route('**/__mock_netease__/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/');
    await waitForAppMounted(page);
};

test.describe('WCAG 2.2 Pointer Target Size, PanelHandle & Scan Popover A11y', () => {
    test('PanelHandle single-pointer command palette button reveals on hover and focus, meets >=24x24px unoccluded hit box, and opens command palette', async ({ page }) => {
        await seedBaseDesktopApp(page, { openPlayerOnLaunch: true });

        const panelToggle = page.getByTestId('panel-toggle');
        await expect(panelToggle).toBeVisible({ timeout: 15_000 });
        await waitForLocatorBoxStable(page, panelToggle);

        const commandPaletteBtn = panelToggle.locator('[data-panel-handle-command-palette]');
        await expect(commandPaletteBtn).toBeAttached();

        const readSecondaryStyle = () => commandPaletteBtn.evaluate((button) => {
            const track = button.parentElement;
            const trackOpacity = track ? getComputedStyle(track).opacity : '0';
            const btnPointerEvents = getComputedStyle(button).pointerEvents;
            return { trackOpacity, btnPointerEvents };
        });

        // Default resting state: pointer away from PanelHandle -> secondary track hidden and non-interactive.
        await page.mouse.move(10, 10);
        await expect.poll(readSecondaryStyle).toEqual({
            trackOpacity: '0',
            btnPointerEvents: 'none',
        });

        // Hover PanelHandle -> track transitions to opacity 1 and button becomes pointer-events: auto.
        await panelToggle.hover();
        await expect.poll(readSecondaryStyle).toEqual({
            trackOpacity: '1',
            btnPointerEvents: 'auto',
        });

        await assertUnoccludedHitTarget(commandPaletteBtn, {
            label: 'PanelHandle command palette button (hover)',
        });

        await commandPaletteBtn.click();
        const commandPalette = page.getByTestId('command-palette-panel');
        await expect(commandPalette).toBeVisible({ timeout: 10_000 });

        // Dismiss command palette and move pointer away so PanelHandle returns to resting hidden state.
        await page.keyboard.press('Escape');
        await expect(commandPalette).toBeHidden();
        await page.mouse.move(10, 10);
        await page.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
        });
        await expect.poll(readSecondaryStyle).toEqual({
            trackOpacity: '0',
            btnPointerEvents: 'none',
        });

        // Keyboard focus inside PanelHandle -> track reveals and button becomes clickable via focus-within.
        const mainToggleBtn = panelToggle.locator('button:not([data-panel-handle-command-palette])').last();
        await mainToggleBtn.focus();
        await expect.poll(readSecondaryStyle).toEqual({
            trackOpacity: '1',
            btnPointerEvents: 'auto',
        });

        await assertUnoccludedHitTarget(commandPaletteBtn, {
            label: 'PanelHandle command palette button (focus-within)',
        });

        await commandPaletteBtn.click();
        await expect(commandPalette).toBeVisible({ timeout: 10_000 });
    });

    test('Grid3D scan progress hover popover persists across 150ms grace period when hovered, dismisses independently on Escape, and auto-hides on pointer leave', async ({ page }) => {
        await seedBaseDesktopApp(page, { openPlayerOnLaunch: false });
        const gridPage = page.locator('[data-ponder-page-scope="grid-page"]');
        await expect(gridPage).toBeVisible({ timeout: 15_000 });

        // Inject active scanProgress via the local music scan progress event consumed by createLibraryHomePort.
        await page.evaluate(() => {
            window.dispatchEvent(new CustomEvent('folia-local-music-scan-progress', {
                detail: {
                    active: true,
                    folderName: 'Studio Masters',
                    completedSongs: 12,
                    totalSongs: 40,
                },
            }));
        });

        const scanTrigger = page.locator('button[aria-controls]', { hasText: '30%' });
        await expect(scanTrigger).toBeVisible({ timeout: 10_000 });

        const popoverId = await scanTrigger.getAttribute('aria-controls');
        expect(popoverId).toBeTruthy();
        const popover = page.locator(`[id="${popoverId ?? ''}"]`);

        // Hover trigger to expand scan details popover.
        await scanTrigger.hover();
        await expect(popover).toBeVisible({ timeout: 5000 });
        await waitForLocatorBoxStable(page, popover);

        // Move pointer across the pt-2 gap into the popover body and confirm it persists past 150ms grace period.
        const popoverBox = await popover.boundingBox();
        expect(popoverBox).not.toBeNull();
        if (popoverBox) {
            await page.mouse.move(popoverBox.x + popoverBox.width / 2, popoverBox.y + popoverBox.height / 2);
        }

        const enteredAt = await page.evaluate(() => performance.now());
        await expect.poll(async () => {
            await waitForAnimationFrames(page, 2);
            const isVisible = await popover.isVisible();
            const elapsed = await page.evaluate((start) => performance.now() - start, enteredAt);
            return { isVisible, pastGrace: elapsed >= 220 };
        }, { timeout: 5000, intervals: [20, 30, 40] }).toEqual({ isVisible: true, pastGrace: true });
        await expect(popover).toBeVisible();

        // Escape closes only the scan popover while Grid3D home stays active.
        await page.keyboard.press('Escape');
        await expect(popover).toBeHidden({ timeout: 5000 });
        await expect(gridPage).toBeVisible();

        // Re-hover trigger, then move pointer away -> popover auto-hides after the 150ms grace period.
        await page.mouse.move(10, 10);
        await scanTrigger.hover();
        await expect(popover).toBeVisible({ timeout: 5000 });
        await page.mouse.move(10, 10);
        await expect.poll(() => popover.isVisible(), { timeout: 5000 }).toBe(false);
    });

    test('Grid3D search submit button and Scratchpad comments timeline marks meet >=24x24px unoccluded hit targets', async ({ page }) => {
        await seedBaseDesktopApp(page, { openPlayerOnLaunch: false });
        const gridPage = page.locator('[data-ponder-page-scope="grid-page"]');
        await expect(gridPage).toBeVisible({ timeout: 15_000 });

        // 1. Grid3D desktop search submit button
        const searchSubmitBtn = page.locator('header button[type="submit"][aria-label="Search"]').first();
        await expect(searchSubmitBtn).toBeVisible({ timeout: 10_000 });
        await assertUnoccludedHitTarget(searchSubmitBtn, {
            label: 'Grid3D search submit button',
        });

        // 2. Seed a playing song and timestamped comment, then open Scratchpad comments tab to check comments.css timeline marks.
        await page.evaluate(async () => {
            const playbackPath = '/src/stores/usePlaybackStore.ts';
            const scratchpadPath = '/src/stores/useScratchpadStore.ts';
            const songNotesPath = '/src/components/song-notes/songNotesService.ts';
            const [{ usePlaybackStore }, { useScratchpadStore }, { addSongComment }] = await Promise.all([
                import(playbackPath),
                import(scratchpadPath),
                import(songNotesPath),
            ]);

            const song = {
                id: 'wcag-comment-song-1',
                name: 'Nocturne in C Minor',
                artists: [{ id: 'artist-1', name: 'Folia Quartet' }],
                album: { id: 'album-1', name: 'Evening Sessions' },
                durationMs: 240_000,
                isLocal: true,
                localRef: { songId: 'wcag-comment-song-1' },
                sourceRef: { kind: 'local', mediaId: 'wcag-comment-song-1' },
            };

            usePlaybackStore.setState({
                currentSong: song,
                playQueue: [song],
            });
            await addSongComment(song, { text: 'Strings enter cleanly', at: 60 });
            await addSongComment(song, { text: 'Bridge modulation', at: 150 });
            useScratchpadStore.getState().setTab('comments');
            useScratchpadStore.getState().setOpen(true);
        });

        const timelineMarks = page.locator('.scratchpad-comments-timeline-mark');
        await expect(timelineMarks).toHaveCount(2, { timeout: 15_000 });
        await waitForLocatorBoxStable(page, timelineMarks.first());

        for (let i = 0; i < 2; i += 1) {
            const mark = timelineMarks.nth(i);
            await assertUnoccludedHitTarget(mark, {
                label: `Scratchpad comments timeline mark#${i}`,
            });
        }

        // Confirm mark is genuinely clickable without pointer interception.
        await timelineMarks.first().click();
    });
});
