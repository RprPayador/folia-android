// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY,
    useDisplaySleepStore,
} from '../../../src/stores/useDisplaySleepStore';
import { useDesktopSettingsStore } from '../../../src/stores/useDesktopSettingsStore';

// Verifies cross-platform display-sleep preference persistence, Electron IPC sync, and Android bridge decoupling.

const ROOT = path.resolve(import.meta.dirname, '../../..');

const clearElectronGlobal = () => {
    (window as unknown as Record<string, unknown>).electron = undefined;
};

describe('src/stores/useDisplaySleepStore', () => {
    beforeEach(() => {
        clearElectronGlobal();
        window.localStorage.clear();
        useDisplaySleepStore.getState().setPreventDisplaySleepDuringPlayback(false);
        useDesktopSettingsStore.setState({ preventDisplaySleepDuringPlayback: false });
    });

    afterEach(() => {
        clearElectronGlobal();
        window.localStorage.clear();
    });

    it('persists under PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY and mirrors to useDesktopSettingsStore', () => {
        useDisplaySleepStore.getState().setPreventDisplaySleepDuringPlayback(true);

        expect(window.localStorage.getItem(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY)).toBe('true');
        expect(useDisplaySleepStore.getState().preventDisplaySleepDuringPlayback).toBe(true);
        expect(useDesktopSettingsStore.getState().preventDisplaySleepDuringPlayback).toBe(true);

        useDisplaySleepStore.getState().setPreventDisplaySleepDuringPlayback(false);

        expect(window.localStorage.getItem(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY)).toBe('false');
        expect(useDisplaySleepStore.getState().preventDisplaySleepDuringPlayback).toBe(false);
        expect(useDesktopSettingsStore.getState().preventDisplaySleepDuringPlayback).toBe(false);
    });

    it('syncs to Electron IPC when toggling on Electron runtime', () => {
        const saveSettings = vi.fn().mockResolvedValue({});
        (window as unknown as { electron?: unknown }).electron = { saveSettings };

        useDisplaySleepStore.getState().handleTogglePreventDisplaySleepDuringPlayback(true);

        expect(saveSettings).toHaveBeenCalledTimes(1);
        expect(saveSettings).toHaveBeenCalledWith('PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK', true);
        expect(useDisplaySleepStore.getState().preventDisplaySleepDuringPlayback).toBe(true);
        expect(useDesktopSettingsStore.getState().preventDisplaySleepDuringPlayback).toBe(true);
    });

    it('does not require Electron bridge when toggling on Android/Web runtime', () => {
        useDisplaySleepStore.getState().handleTogglePreventDisplaySleepDuringPlayback(true);

        expect(window.localStorage.getItem(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY)).toBe('true');
        expect(useDisplaySleepStore.getState().preventDisplaySleepDuringPlayback).toBe(true);
    });

    it('remains synchronized with legacy useDesktopSettingsStore actions and snapshots', () => {
        useDesktopSettingsStore.getState().setDesktopPreferenceSnapshot({
            PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK: true,
        });
        expect(useDisplaySleepStore.getState().preventDisplaySleepDuringPlayback).toBe(true);
        expect(window.localStorage.getItem(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY)).toBe('true');

        useDesktopSettingsStore.getState().handleTogglePreventDisplaySleepDuringPlayback(false);
        expect(useDisplaySleepStore.getState().preventDisplaySleepDuringPlayback).toBe(false);
        expect(window.localStorage.getItem(PREVENT_DISPLAY_SLEEP_DURING_PLAYBACK_STORAGE_KEY)).toBe('false');
    });

    it('decouples src/hooks/useAndroidNativeBridge.ts from useDesktopSettingsStore', () => {
        const bridgeSource = fs.readFileSync(
            path.join(ROOT, 'src/hooks/useAndroidNativeBridge.ts'),
            'utf8',
        );
        expect(bridgeSource).not.toMatch(/useDesktopSettingsStore/);
        expect(bridgeSource).toMatch(/useDisplaySleepStore/);
    });
});
