import { expect, test, type Page } from '@playwright/test';
import { installBaseState, mockNeteaseApi, openApp } from './helpers/appFixtures';

// test/ui/a11yPositionNudgeAndLiveStatus.spec.ts
// Desktop WCAG 2.2 accessibility regression suite verifying real-browser geometry & boundary
// disabling for `PositionNudgeControls` (`NowPlayingCardPositioner`, `PlayerBottomBarPositioner`),
// single-pointer & keyboard card reordering in `ScratchpadCanvas`, and debounced `LiveStatus`
// announcements with focus retention in `CommandPalette` and Settings `PageHeader`.

test.use({ serviceWorkers: 'block', screenshot: 'only-on-failure' });

const bootDesktopApp = async (page: Page) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installBaseState(page, { neteaseMode: 'logged-in', preserveNativeMediaQueries: true });
    await page.addInitScript(() => {
        Object.assign(window.electron!, {
            getSettings: async () => ({}),
            getCacheDirectory: async () => ({ path: '', isDefault: true }),
        });
    });
    await mockNeteaseApi(page, 'logged-in');
    await openApp(page);
};

const seedTrackAndEnterPlayer = async (page: Page) => {
    await page.evaluate(async () => {
        const playbackPath = '/src/stores/usePlaybackStore.ts';
        const viewPath = '/src/stores/useAppViewStore.ts';
        const stageSettingsPath = '/src/stores/useStageSettingsStore.ts';
        const { usePlaybackStore } = await import(playbackPath);
        const { useAppViewStore } = await import(viewPath);
        const { useStageSettingsStore } = await import(stageSettingsPath);

        useStageSettingsStore.getState().handleSetStageTrackPillMode('always');
        useStageSettingsStore.getState().handleSetStageTrackPillPosition(null);

        const sampleSong = {
            id: 990001,
            name: 'Accessibility Test Track',
            artists: [{ id: 1, name: 'Test Ensemble' }],
            album: { id: 10, name: 'A11y Suite', picUrl: '' },
            duration: 210_000,
        };
        usePlaybackStore.setState({
            playQueue: [sampleSong],
            currentSong: sampleSong,
        });
        useAppViewStore.getState().setView('player');
    });
};

test.describe('Desktop A11y: PositionNudgeControls, ScratchpadCanvas reorder & debounced LiveStatus', () => {
    test('NowPlayingCardPositioner: single-pointer nudge, Shift coarse step, boundary disable & polite live status', async ({ page }) => {
        await bootDesktopApp(page);
        await seedTrackAndEnterPlayer(page);

        await page.evaluate(async () => {
            const path = '/src/components/app/overlays/now-playing-toast/nowPlayingCardLayoutStore.ts';
            const { useNowPlayingCardLayoutStore } = await import(path);
            useNowPlayingCardLayoutStore.getState().requestPositioning();
        });

        const toolbar = page.locator('[role="toolbar"]').first();
        await expect(toolbar).toBeVisible({ timeout: 15_000 });

        const card = page.locator('[data-card-yield="off"]').first();
        await expect(card).toBeVisible({ timeout: 15_000 });

        const rightBtn = toolbar.locator('button[data-position-nudge="right"]');
        const leftBtn = toolbar.locator('button[data-position-nudge="left"]');
        const upBtn = toolbar.locator('button[data-position-nudge="up"]');
        const statusRegion = toolbar.locator('[role="status"][aria-live="polite"]');

        const initialBox = await card.boundingBox();
        expect(initialBox).not.toBeNull();
        if (!initialBox) return;

        // Single-pointer fine nudge right (+16px) and up (-16px).
        await rightBtn.click();
        await expect.poll(async () => {
            const box = await card.boundingBox();
            return box ? Math.round(box.x - initialBox.x) : 0;
        }).toBeGreaterThanOrEqual(14);
        await expect(statusRegion).not.toHaveText('');

        const afterFineRight = await card.boundingBox();
        expect(afterFineRight).not.toBeNull();
        if (!afterFineRight) return;

        await upBtn.click();
        await expect.poll(async () => {
            const box = await card.boundingBox();
            return box ? Math.round(afterFineRight.y - box.y) : 0;
        }).toBeGreaterThanOrEqual(14);

        // Shift+click produces a coarse step (+48px), strictly larger than fine step.
        const beforeCoarseRight = await card.boundingBox();
        expect(beforeCoarseRight).not.toBeNull();
        if (!beforeCoarseRight) return;

        await rightBtn.click({ modifiers: ['Shift'] });
        await expect.poll(async () => {
            const box = await card.boundingBox();
            return box ? Math.round(box.x - beforeCoarseRight.x) : 0;
        }).toBeGreaterThanOrEqual(44);

        // Repeated coarse nudges left reach the left boundary and disable the left nudge button.
        for (let i = 0; i < 6; i += 1) {
            if (await leftBtn.isDisabled()) break;
            await leftBtn.click({ modifiers: ['Shift'] });
        }
        await expect(leftBtn).toBeDisabled();
    });

    test('PlayerBottomBarPositioner: single-pointer vertical nudge, Shift coarse step, and min-boundary disable', async ({ page }) => {
        await bootDesktopApp(page);
        await seedTrackAndEnterPlayer(page);

        await page.evaluate(async () => {
            const path = '/src/stores/usePlayerBottomBarLayoutStore.ts';
            const { usePlayerBottomBarLayoutStore } = await import(path);
            usePlayerBottomBarLayoutStore.getState().requestPositioning();
        });

        const toolbar = page.locator('[data-player-positioner-toolbar="true"]');
        await expect(toolbar).toBeVisible({ timeout: 15_000 });

        const upBtn = toolbar.locator('button[data-position-nudge="up"]');
        const downBtn = toolbar.locator('button[data-position-nudge="down"]');
        const statusRegion = toolbar.locator('[role="status"][aria-live="polite"]');

        // At default minimum offset, down button starts disabled.
        await expect(downBtn).toBeDisabled();
        await expect(upBtn).toBeEnabled();

        const barLocator = page.locator('[data-player-bottom-bar="true"], [data-testid="floating-player-controls"]').first();
        const readBarTop = async () => page.evaluate(() => {
            const toolbarEl = document.querySelector('[data-player-positioner-toolbar="true"]');
            const buttons = Array.from(document.querySelectorAll<HTMLElement>('div.fixed'));
            const candidate = buttons.find(el => (
                el !== toolbarEl
                && !el.contains(toolbarEl)
                && el.getBoundingClientRect().bottom > window.innerHeight * 0.5
                && el.getBoundingClientRect().height >= 40
                && el.getBoundingClientRect().height <= 140
                && el.getBoundingClientRect().width >= 200
            ));
            return candidate ? Math.round(candidate.getBoundingClientRect().top) : null;
        });

        const initialTop = (await barLocator.count()) > 0
            ? Math.round((await barLocator.boundingBox())?.y ?? 0)
            : await readBarTop();

        // Single-pointer fine nudge up enables down button and announces offset.
        await upBtn.click();
        await expect(downBtn).toBeEnabled();
        await expect(statusRegion).not.toHaveText('');
        const afterFineText = await statusRegion.innerText();

        // Shift+click moves by coarse step and updates status text.
        await upBtn.click({ modifiers: ['Shift'] });
        await expect(statusRegion).not.toHaveText(afterFineText);

        if (initialTop !== null) {
            const movedTop = (await barLocator.count()) > 0
                ? Math.round((await barLocator.boundingBox())?.y ?? initialTop)
                : await readBarTop();
            if (movedTop !== null) {
                expect(movedTop).toBeLessThan(initialTop);
            }
        }

        // Nudging back down to the minimum boundary disables the down button again.
        for (let i = 0; i < 6; i += 1) {
            if (await downBtn.isDisabled()) break;
            await downBtn.click({ modifiers: ['Shift'] });
        }
        await expect(downBtn).toBeDisabled();
    });

    test('ScratchpadCanvas: Alt+Arrow keyboard reorder & single-pointer selection toolbar move-prev/move-next with boundary disable', async ({ page }) => {
        await bootDesktopApp(page);

        await page.evaluate(async () => {
            const path = '/src/stores/useScratchpadStore.ts';
            const { useScratchpadStore } = await import(path);
            const store = useScratchpadStore.getState();
            store.clear();
            store.add([
                {
                    id: 501,
                    name: 'Card Alpha',
                    artists: [{ id: 1, name: 'Artist A' }],
                    album: { id: 1, name: 'Album A', picUrl: '' },
                    duration: 180_000,
                },
                {
                    id: 502,
                    name: 'Card Beta',
                    artists: [{ id: 2, name: 'Artist B' }],
                    album: { id: 2, name: 'Album B', picUrl: '' },
                    duration: 190_000,
                },
                {
                    id: 503,
                    name: 'Card Gamma',
                    artists: [{ id: 3, name: 'Artist C' }],
                    album: { id: 3, name: 'Album C', picUrl: '' },
                    duration: 200_000,
                },
            ], { kind: 'playlist', label: 'A11y Group' });
            store.setTab('notes');
            store.setExpanded(true);
            store.setOpen(true);
        });

        const canvas = page.getByTestId('scratchpad-canvas');
        await expect(canvas).toBeVisible({ timeout: 15_000 });
        await expect(canvas).toHaveAttribute('role', 'region');

        const readCardOrder = async () => canvas.locator('button[data-scratchpad-card-button]').evaluateAll(
            nodes => nodes.map(node => ({
                key: node.getAttribute('data-scratchpad-card-button') ?? '',
                x: Math.round(node.getBoundingClientRect().x),
            })),
        );

        const initialOrder = await readCardOrder();
        expect(initialOrder).toHaveLength(3);
        const firstKey = initialOrder[0].key;
        const secondKey = initialOrder[1].key;

        // Focus first card and move right via Alt+ArrowRight.
        const firstCard = canvas.locator(`button[data-scratchpad-card-button="${firstKey}"]`);
        await firstCard.focus();
        await page.keyboard.press('Alt+ArrowRight');

        await expect.poll(async () => (await readCardOrder()).map(item => item.key)).toEqual([
            secondKey,
            firstKey,
            initialOrder[2].key,
        ]);

        // Focus stays on the moved card and polite status region announces the new position.
        expect(await firstCard.evaluate(el => document.activeElement === el)).toBe(true);
        const liveStatus = canvas.locator('[role="status"][aria-live="polite"]').first();
        await expect(liveStatus).not.toHaveText('');

        // Press Space to select the focused card -> selection menu exposes move-prev / move-next buttons.
        await page.keyboard.press('Space');
        const selectionMenu = page.getByTestId('scratchpad-selection-menu');
        await expect(selectionMenu).toBeVisible({ timeout: 10_000 });

        const movePrev = selectionMenu.locator('button[data-scratchpad-selection-action="move-prev"]');
        const moveNext = selectionMenu.locator('button[data-scratchpad-selection-action="move-next"]');
        await expect(movePrev).toBeEnabled();
        await expect(moveNext).toBeEnabled();

        // Single-pointer click on move-prev moves the card back to index 0 and disables move-prev at the start boundary.
        await movePrev.click();
        await expect.poll(async () => (await readCardOrder()).map(item => item.key)).toEqual([
            firstKey,
            secondKey,
            initialOrder[2].key,
        ]);
        await expect(movePrev).toBeDisabled();
    });

    test('CommandPalette and Settings PageHeader announce debounced LiveStatus results while keeping input focus', async ({ page }) => {
        await bootDesktopApp(page);

        // 1. CommandPalette debounced live status + focus retention.
        await page.keyboard.press('Control+k');
        const palettePanel = page.getByTestId('command-palette-panel');
        await expect(palettePanel).toBeVisible({ timeout: 15_000 });

        const paletteInput = palettePanel.locator('input').first();
        const paletteLiveStatus = page.getByTestId('command-palette-live-status');
        await expect(paletteLiveStatus).toHaveAttribute('role', 'status');
        await expect(paletteLiveStatus).toHaveAttribute('aria-live', 'polite');

        await paletteInput.fill('theme');
        await expect(paletteLiveStatus).not.toHaveText('');
        await expect(paletteLiveStatus).toContainText(/\d+/);
        expect(await paletteInput.evaluate(el => document.activeElement === el)).toBe(true);

        await paletteInput.fill('zzz-no-such-command-desktop-a11y');
        await expect(palettePanel.locator('[role="option"]')).toHaveCount(0);
        await expect(paletteLiveStatus).not.toHaveText('');
        await expect(paletteLiveStatus).not.toContainText(/\d+/);
        expect(await paletteInput.evaluate(el => document.activeElement === el)).toBe(true);

        await page.keyboard.press('Escape');
        await expect(palettePanel).toHaveCount(0);

        // 2. Settings PageHeader debounced search live status + focus retention.
        await page.evaluate(async () => {
            const path = '/src/stores/useSettingsModalStore.ts';
            const { useSettingsModalStore } = await import(path);
            useSettingsModalStore.getState().openSettings('options', 'appearance');
        });

        const settingsDialog = page.locator('[role="dialog"][aria-modal="true"]').first();
        await expect(settingsDialog).toBeVisible({ timeout: 15_000 });

        const searchInput = settingsDialog.locator('input[type="search"], input[role="searchbox"], input[placeholder*="Search" i]').first();
        await expect(searchInput).toBeVisible({ timeout: 10_000 });

        const settingsLiveStatus = page.getByTestId('settings-search-live-status');
        await expect(settingsLiveStatus).toHaveAttribute('role', 'status');
        await expect(settingsLiveStatus).toHaveAttribute('aria-live', 'polite');

        await searchInput.focus();
        await searchInput.fill('theme');
        await expect(settingsLiveStatus).not.toHaveText('');
        expect(await searchInput.evaluate(el => document.activeElement === el)).toBe(true);

        await searchInput.fill('zzz-no-matching-settings-option');
        await expect(settingsLiveStatus).not.toHaveText('');
        expect(await searchInput.evaluate(el => document.activeElement === el)).toBe(true);

        await searchInput.fill('');
        await expect(settingsLiveStatus).toHaveText('');
        expect(await searchInput.evaluate(el => document.activeElement === el)).toBe(true);
    });
});
