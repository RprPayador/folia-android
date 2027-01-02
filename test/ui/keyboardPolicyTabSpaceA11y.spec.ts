import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY, waitForAppMounted } from '../helpers/appState';
import { waitForAnimationFrames, waitForLocatorBoxStable } from '../helpers/deterministicWait';

// test/ui/keyboardPolicyTabSpaceA11y.spec.ts
// Real-browser desktop E2E WCAG 2.2 regression suite for characterKeyShortcutMode three-state gating (SC 2.1.4),
// global Tab/Shift+Tab native focus escape & Alt+[/] tab switching (SC 2.1.2), and focused interactive control Space protection.

const SILENT_WAV_DATA_URL = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const openDesktopApp = async (
    page: Page,
    options: {
        openPlayerOnLaunch?: boolean;
        gridCommandPaletteHotkey?: boolean;
    } = {},
) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(({ version, guideKey, openPlayer, gridHotkey }: {
        version: string;
        guideKey: string;
        openPlayer: boolean;
        gridHotkey: boolean;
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
        localStorage.setItem('character_key_shortcut_mode', 'enabled');
        if (gridHotkey) {
            localStorage.setItem('grid_command_palette_hotkey', 'true');
        }
        localStorage.setItem(guideKey, version);
    }, {
        version: APP_VERSION,
        guideKey: GUIDE_VERSION_STORAGE_KEY,
        openPlayer: Boolean(options.openPlayerOnLaunch),
        gridHotkey: Boolean(options.gridCommandPaletteHotkey),
    });

    await page.route('**/__mock_netease__/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto('/');
    await waitForAppMounted(page);
};

const setCharacterShortcutMode = async (page: Page, mode: 'enabled' | 'require-modifier' | 'disabled') => {
    await page.evaluate(async (nextMode) => {
        const storeModulePath = '/src/stores/useInteractionSettingsStore.ts';
        const { useInteractionSettingsStore } = await import(storeModulePath);
        useInteractionSettingsStore.getState().setCharacterKeyShortcutMode(nextMode);
    }, mode);
};

const readActiveElementInfo = (page: Page) => page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body || active === document.documentElement) {
        return { isBody: true, key: 'body', hasVisibleFocusStyle: false };
    }
    const style = getComputedStyle(active);
    const hasOutline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    const hasBoxShadow = style.boxShadow !== 'none' && style.boxShadow.length > 0;
    const matchesFocusVisible = active.matches(':focus-visible');
    const key = [
        active.tagName.toLowerCase(),
        active.id ? `#${active.id}` : '',
        active.getAttribute('role') ?? '',
        active.getAttribute('aria-label') ?? '',
        active.getAttribute('data-testid') ?? '',
        (active.textContent ?? '').trim().slice(0, 24),
    ].join('|');
    return {
        isBody: false,
        key,
        hasVisibleFocusStyle: matchesFocusVisible && (hasOutline || hasBoxShadow),
    };
});

test.describe('WCAG 2.2 Keyboard Policy, Tab Escape & Space Activation Protection', () => {
    test('characterKeyShortcutMode gates bare single-character shortcuts on Grid home and Player view while keeping Ctrl+K active', async ({ page }) => {
        await openDesktopApp(page, { openPlayerOnLaunch: false, gridCommandPaletteHotkey: true });
        await expect(page.locator('[data-ponder-page-scope="grid-page"]')).toBeVisible({ timeout: 15_000 });

        const palette = page.getByTestId('command-palette-panel');

        // Handshake: ensure global command palette listener is mounted.
        await expect.poll(async () => {
            await page.keyboard.press('Control+k');
            return palette.count();
        }, { timeout: 10_000 }).toBeGreaterThan(0);
        await page.keyboard.press('Escape');
        await expect(palette).toHaveCount(0);

        // 1. enabled: bare 's' and ':' open command palette.
        await page.keyboard.press('s');
        await expect(palette).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette).toHaveCount(0);

        await page.keyboard.press(':');
        await expect(palette).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette).toHaveCount(0);

        // 2. require-modifier: bare 's' and ':' are blocked; Alt+s and Control+k still open.
        await setCharacterShortcutMode(page, 'require-modifier');
        await page.keyboard.press('s');
        await page.keyboard.press(':');
        await waitForAnimationFrames(page, 4);
        await expect(palette).toHaveCount(0);

        await page.keyboard.press('Alt+s');
        await expect(palette).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette).toHaveCount(0);

        // 3. disabled: bare 's', ':', and 'Alt+s' are all blocked; Control+k remains active.
        await setCharacterShortcutMode(page, 'disabled');
        await page.keyboard.press('s');
        await page.keyboard.press(':');
        await page.keyboard.press('Alt+s');
        await waitForAnimationFrames(page, 4);
        await expect(palette).toHaveCount(0);

        await page.keyboard.press('Control+k');
        await expect(palette).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(palette).toHaveCount(0);

        // 4. Player view: test 'p' (toggle player panel) across enabled / require-modifier / disabled.
        await page.evaluate(async () => {
            const viewPath = '/src/stores/useAppViewStore.ts';
            const { useAppViewStore } = await import(viewPath);
            useAppViewStore.getState().setView('player');
        });
        await expect(page.getByTestId('panel-toggle')).toBeVisible({ timeout: 15_000 });

        const controlsTab = page.getByRole('tab', { name: 'Controls', exact: true });

        await setCharacterShortcutMode(page, 'enabled');
        await page.keyboard.press('p');
        await expect(controlsTab).toBeVisible();
        await page.keyboard.press('p');
        await expect(controlsTab).toBeHidden();

        await setCharacterShortcutMode(page, 'require-modifier');
        await page.keyboard.press('p');
        await waitForAnimationFrames(page, 4);
        await expect(controlsTab).toBeHidden();
        await page.keyboard.press('Alt+p');
        await expect(controlsTab).toBeVisible();
        await page.keyboard.press('Alt+p');
        await expect(controlsTab).toBeHidden();

        await setCharacterShortcutMode(page, 'disabled');
        await page.keyboard.press('p');
        await page.keyboard.press('Alt+p');
        await waitForAnimationFrames(page, 4);
        await expect(controlsTab).toBeHidden();
    });

    test('Tab and Shift+Tab follow native focus order with visible focus rings across Grid3D, ScratchpadHost (floating & expanded), and Player panel while Alt+[/] switches Scratchpad tabs', async ({ page }) => {
        await openDesktopApp(page, { openPlayerOnLaunch: false });
        await expect(page.locator('[data-ponder-page-scope="grid-page"]')).toBeVisible({ timeout: 15_000 });

        // 1. Grid3D home: Tab / Shift+Tab advances natively across distinct controls with visible focus-visible styling.
        const gridVisited = new Set<string>();
        let gridRingCount = 0;
        for (let i = 0; i < 6; i += 1) {
            await page.keyboard.press('Tab');
            const info = await readActiveElementInfo(page);
            if (!info.isBody) {
                gridVisited.add(info.key);
                if (info.hasVisibleFocusStyle) gridRingCount += 1;
            }
        }
        expect(gridVisited.size, 'Grid3D Tab should traverse multiple focusable elements').toBeGreaterThanOrEqual(3);
        expect(gridRingCount, 'Grid3D Tab should display visible focus-visible rings').toBeGreaterThanOrEqual(1);

        const beforeShiftTab = await readActiveElementInfo(page);
        await page.keyboard.press('Shift+Tab');
        const afterShiftTab = await readActiveElementInfo(page);
        expect(afterShiftTab.key).not.toBe(beforeShiftTab.key);

        // 2. ScratchpadHost floating sidebar: Tab does NOT hijack tabs; Alt+] / Alt+[ cycles tabs.
        const readScratchpadTab = () => page.evaluate(async () => {
            const path = '/src/stores/useScratchpadStore.ts';
            const { useScratchpadStore } = await import(path);
            return useScratchpadStore.getState().tab as string;
        });

        await page.evaluate(async () => {
            const path = '/src/stores/useScratchpadStore.ts';
            const { useScratchpadStore } = await import(path);
            useScratchpadStore.getState().setTab('notes');
            useScratchpadStore.getState().setExpanded(false);
            useScratchpadStore.getState().setOpen(true);
        });

        const scratchpadPanel = page.locator('#scratchpad-panel');
        await expect(scratchpadPanel).toBeVisible({ timeout: 10_000 });
        await waitForLocatorBoxStable(page, scratchpadPanel);
        await scratchpadPanel.focus();

        const floatingVisited = new Set<string>();
        for (let i = 0; i < 5; i += 1) {
            await page.keyboard.press('Tab');
            const info = await readActiveElementInfo(page);
            if (!info.isBody) floatingVisited.add(info.key);
        }
        expect(floatingVisited.size, 'Scratchpad floating panel Tab should advance focus natively').toBeGreaterThanOrEqual(2);
        expect(await readScratchpadTab(), 'Unmodified Tab must not switch Scratchpad tab').toBe('notes');

        // Re-focus inside Scratchpad after verifying Tab escapes natively, then test Alt+] / Alt+[ tab switching.
        await scratchpadPanel.focus();
        await page.keyboard.press('Alt+BracketRight');
        await expect.poll(readScratchpadTab).not.toBe('notes');
        const nextTab = await readScratchpadTab();
        await page.keyboard.press('Alt+BracketLeft');
        await expect.poll(readScratchpadTab).toBe('notes');
        expect(nextTab).not.toBe('notes');

        // 3. ScratchpadHost expanded full-page: Tab advances natively without switching tabs; Alt+] / Alt+[ cycles tabs.
        await page.evaluate(async () => {
            const path = '/src/stores/useScratchpadStore.ts';
            const { useScratchpadStore } = await import(path);
            useScratchpadStore.getState().setExpanded(true);
        });
        await waitForAnimationFrames(page, 4);

        const expandedVisited = new Set<string>();
        for (let i = 0; i < 5; i += 1) {
            await page.keyboard.press('Tab');
            const info = await readActiveElementInfo(page);
            if (!info.isBody) expandedVisited.add(info.key);
        }
        expect(expandedVisited.size, 'Scratchpad expanded sheet Tab should traverse controls natively').toBeGreaterThanOrEqual(2);
        expect(await readScratchpadTab(), 'Unmodified Tab in expanded Scratchpad must not switch tab').toBe('notes');

        await page.locator('.scratchpad-root button').first().focus();
        await page.keyboard.press('Alt+BracketRight');
        await expect.poll(readScratchpadTab).not.toBe('notes');
        await page.keyboard.press('Alt+BracketLeft');
        await expect.poll(readScratchpadTab).toBe('notes');

        // Close Scratchpad before checking Player panel.
        await page.evaluate(async () => {
            const path = '/src/stores/useScratchpadStore.ts';
            const { useScratchpadStore } = await import(path);
            useScratchpadStore.getState().setExpanded(false);
            useScratchpadStore.getState().setOpen(false);
        });

        // 4. Player panel: Tab / Shift+Tab navigates natively without hijacking panel tabs.
        await page.evaluate(async () => {
            const viewPath = '/src/stores/useAppViewStore.ts';
            const { useAppViewStore } = await import(viewPath);
            useAppViewStore.getState().setView('player');
        });
        const panelToggle = page.getByTestId('panel-toggle');
        await expect(panelToggle).toBeVisible({ timeout: 15_000 });
        await panelToggle.locator('button:not([data-panel-handle-command-palette])').last().click();

        const controlsTab = page.getByRole('tab', { name: 'Controls', exact: true });
        await expect(controlsTab).toBeVisible();
        await controlsTab.focus();
        const initialSelectedTab = await page.locator('[role="tab"][aria-selected="true"]').first().textContent();

        const panelVisited = new Set<string>();
        for (let i = 0; i < 5; i += 1) {
            await page.keyboard.press('Tab');
            const info = await readActiveElementInfo(page);
            if (!info.isBody) panelVisited.add(info.key);
        }
        expect(panelVisited.size, 'Player panel Tab should traverse controls natively').toBeGreaterThanOrEqual(2);
        const afterSelectedTab = await page.locator('[role="tab"][aria-selected="true"]').first().textContent();
        expect(afterSelectedTab).toBe(initialSelectedTab);
    });

    test('Space activates focused button and switch controls without hijacking playback in Player view, and restores play/pause when focus is on non-interactive area; Ponder session also preserves Space on focused buttons', async ({ page }) => {
        await openDesktopApp(page, { openPlayerOnLaunch: true });
        await expect(page.getByTestId('panel-toggle')).toBeVisible({ timeout: 15_000 });

        // Seed a playable track with a silent WAV audioSrc so global Space playback toggle is active.
        await page.evaluate(async (wavUrl) => {
            const playbackPath = '/src/stores/usePlaybackStore.ts';
            const { usePlaybackStore } = await import(playbackPath);
            const song = {
                id: 'wcag-space-track-1',
                name: 'Space Guard Track',
                artists: [{ id: 'artist-1', name: 'Keyboard Quartet' }],
                album: { id: 'album-1', name: 'Focus Suite' },
                durationMs: 180_000,
                isLocal: true,
                localRef: { songId: 'wcag-space-track-1' },
                sourceRef: { kind: 'local', mediaId: 'wcag-space-track-1' },
            };
            usePlaybackStore.setState({
                currentSong: song,
                playQueue: [song],
                audioSrc: wavUrl,
                playerState: 'paused',
            });
        }, SILENT_WAV_DATA_URL);

        const readPlayerState = () => page.evaluate(async () => {
            const playbackPath = '/src/stores/usePlaybackStore.ts';
            const { usePlaybackStore } = await import(playbackPath);
            return usePlaybackStore.getState().playerState as string;
        });

        // Open player panel Controls tab so we have both native <button> and [role="switch"] controls.
        const panelToggleBtn = page.getByTestId('panel-toggle').locator('button:not([data-panel-handle-command-palette])').last();
        await panelToggleBtn.click();
        const controlsTab = page.getByRole('tab', { name: 'Controls', exact: true });
        await expect(controlsTab).toBeVisible();
        await controlsTab.click();
        await expect(controlsTab).toHaveAttribute('aria-selected', 'true');

        // 1. Focus a [role="switch"] inside the Controls tab and press Space -> switch toggles, playback state does NOT flip.
        const firstSwitch = page.locator('[role="switch"]').first();
        await expect(firstSwitch).toBeVisible({ timeout: 10_000 });
        const initialChecked = await firstSwitch.getAttribute('aria-checked');
        const stateBeforeSwitch = await readPlayerState();

        await firstSwitch.focus();
        await page.keyboard.press('Space');
        await expect(firstSwitch).toHaveAttribute('aria-checked', initialChecked === 'true' ? 'false' : 'true');
        await waitForAnimationFrames(page, 3);
        expect(await readPlayerState(), 'Space on focused switch must not toggle playback').toBe(stateBeforeSwitch);

        // 2. Focus a native <button> (the Panel toggle button) and press Space -> button activates (closes panel), playback state does NOT flip.
        await panelToggleBtn.focus();
        await page.keyboard.press('Space');
        await expect(controlsTab).toBeHidden({ timeout: 5000 });
        await waitForAnimationFrames(page, 3);
        expect(await readPlayerState(), 'Space on focused native button must not toggle playback').toBe(stateBeforeSwitch);

        // 3. Blur to non-interactive area (document.body) and press Space -> global playback toggles!
        await page.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
        });
        await waitForAnimationFrames(page, 2);
        await page.keyboard.press('Space');
        await expect.poll(readPlayerState, { timeout: 5000 }).not.toBe(stateBeforeSwitch);

        // 4. Ponder session: Space on focused button activates the button rather than toggling Ponder pause state;
        // Space on non-interactive stage toggles Ponder pause state.
        await page.evaluate(async () => {
            const ponderPath = '/src/stores/usePonderStore.ts';
            const { usePonderStore } = await import(ponderPath);
            usePonderStore.getState().openNavigation();
        });
        const navDialog = page.getByTestId('ponder-navigation');
        await expect(navDialog).toBeVisible({ timeout: 10_000 });
        await navDialog.locator('[data-ponder-nav-target]').first().click();

        const stage = page.getByTestId('ponder-stage');
        await expect(stage).toBeVisible({ timeout: 10_000 });

        const readPonderPaused = () => page.evaluate(async () => {
            const ponderPath = '/src/stores/usePonderStore.ts';
            const { usePonderStore } = await import(ponderPath);
            return usePonderStore.getState().isPaused as boolean;
        });

        // Focus a non-pause interactive button in PonderStage (close button) and press Space -> activates close instead of pausing.
        const closePonderBtn = stage.getByRole('button', { name: /Close|Exit|关闭|退出/i }).first();
        await expect(closePonderBtn).toBeVisible();
        await closePonderBtn.focus();
        await page.keyboard.press('Space');
        await expect(stage).toBeHidden({ timeout: 5000 });

        // Reopen PonderStage, blur focus to non-interactive stage, and verify Space toggles Ponder paused state.
        await navDialog.locator('[data-ponder-nav-target]').first().click();
        await expect(stage).toBeVisible({ timeout: 10_000 });
        await page.evaluate(() => {
            const stageEl = document.querySelector<HTMLElement>('[data-testid="ponder-stage"]');
            stageEl?.focus();
        });
        const pausedBefore = await readPonderPaused();
        await page.keyboard.press('Space');
        await expect.poll(readPonderPaused, { timeout: 5000 }).toBe(!pausedBefore);
    });
});
