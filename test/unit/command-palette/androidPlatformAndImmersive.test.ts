// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { matchesCommandPlatform } from '../../../src/components/command-palette/availability';
import {
    COMMAND_PALETTE_COMMANDS,
    getAvailableCommandPaletteCommands,
    getCommandPaletteMatches,
    isCommandPaletteCommandEnabled,
} from '../../../src/components/command-palette/commandRegistry';

// test/unit/command-palette/androidPlatformAndImmersive.test.ts
// Verifies CommandPlatform's android/web/electron runtime gating, dynamic per-call platform
// resolution, filtering of the 10 desktop/streaming commands on Android, and immersive keywords.

type RuntimeMode = 'android' | 'web' | 'electron-mac' | 'electron-win' | 'electron-linux';

const setRuntimeMode = (mode: RuntimeMode) => {
    const win = window as Window & {
        Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string };
    };
    if (mode === 'android') {
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        Reflect.deleteProperty(win, 'electron');
        document.documentElement.setAttribute('data-android-app', 'true');
        return;
    }
    Reflect.deleteProperty(win, 'Capacitor');
    document.documentElement.removeAttribute('data-android-app');
    if (mode === 'web') {
        Reflect.deleteProperty(win, 'electron');
        return;
    }
    const platform = mode === 'electron-win' ? 'win32' : mode === 'electron-linux' ? 'linux' : 'darwin';
    Reflect.set(win, 'electron', { platform });
};

const ANDROID_HIDDEN_SETTINGS_COMMAND_IDS = [
    'settings-audio-output',
    'settings-stage-mode',
    'settings-discord-presence',
    'settings-obs-browser-source',
    'obs-toggle-track-card',
    'settings-obs-copy-css',
    'settings-toggle-track-switch-buttons',
    'settings-toggle-main-window-titlebar',
    'settings-toggle-cursor-auto-hide',
    'settings-toggle-cursor-idle-hide',
] as const;

const ELECTRON_ONLY_SETTINGS_COMMAND_IDS = [
    'settings-discord-presence',
    'settings-obs-browser-source',
] as const;

const ELECTRON_AND_WEB_SETTINGS_COMMAND_IDS = [
    'settings-audio-output',
    'settings-stage-mode',
    'obs-toggle-track-card',
    'settings-obs-copy-css',
    'settings-toggle-track-switch-buttons',
    'settings-toggle-main-window-titlebar',
    'settings-toggle-cursor-auto-hide',
    'settings-toggle-cursor-idle-hide',
] as const;

afterEach(() => {
    setRuntimeMode('web');
});

describe('command palette Android platform gating', () => {
    it('resolves electron, web, and android dynamically per call without module-level caching', () => {
        setRuntimeMode('electron-mac');
        expect(matchesCommandPlatform(['electron'])).toBe(true);
        expect(matchesCommandPlatform(['mac'])).toBe(true);
        expect(matchesCommandPlatform(['win'])).toBe(false);
        expect(matchesCommandPlatform(['web'])).toBe(false);
        expect(matchesCommandPlatform(['android'])).toBe(false);
        expect(matchesCommandPlatform(['electron', 'web'])).toBe(true);

        setRuntimeMode('web');
        expect(matchesCommandPlatform(['electron'])).toBe(false);
        expect(matchesCommandPlatform(['mac'])).toBe(false);
        expect(matchesCommandPlatform(['web'])).toBe(true);
        expect(matchesCommandPlatform(['android'])).toBe(false);
        expect(matchesCommandPlatform(['electron', 'web'])).toBe(true);

        setRuntimeMode('android');
        expect(matchesCommandPlatform(['electron'])).toBe(false);
        expect(matchesCommandPlatform(['web'])).toBe(false);
        expect(matchesCommandPlatform(['android'])).toBe(true);
        expect(matchesCommandPlatform(['electron', 'web'])).toBe(false);
        expect(matchesCommandPlatform(['android', 'web'])).toBe(true);
        expect(matchesCommandPlatform(undefined)).toBe(true);
        expect(matchesCommandPlatform([])).toBe(true);
    });

    it('hides all 10 desktop and streaming settings commands on Android across listing, enablement, and search', () => {
        setRuntimeMode('android');

        const availableIds = new Set(getAvailableCommandPaletteCommands().map(command => command.id));
        for (const id of ANDROID_HIDDEN_SETTINGS_COMMAND_IDS) {
            const command = COMMAND_PALETTE_COMMANDS.find(item => item.id === id);
            expect(command, `Command ${id} should exist in registry`).toBeDefined();
            expect(availableIds.has(id), `${id} should be excluded on Android`).toBe(false);
            expect(isCommandPaletteCommandEnabled(command!), `${id} should be disabled on Android`).toBe(false);
        }

        const androidSearchQueries = [
            'audio output',
            '输出设备',
            'stage mode',
            '舞台模式',
            'discord',
            'obs',
            'track switch',
            '切歌箭头',
            'titlebar',
            '主窗口标题栏',
            'hide cursor',
            '隐藏鼠标',
        ];
        for (const query of androidSearchQueries) {
            const matchedIds = getCommandPaletteMatches(query).map(match => match.command.id);
            for (const hiddenId of ANDROID_HIDDEN_SETTINGS_COMMAND_IDS) {
                expect(matchedIds, `query "${query}" should not surface ${hiddenId} on Android`).not.toContain(hiddenId);
            }
        }
    });

    it('keeps Electron and Web availability aligned with settings page rules', () => {
        setRuntimeMode('electron-win');
        const electronAvailableIds = new Set(getAvailableCommandPaletteCommands().map(command => command.id));
        for (const id of ANDROID_HIDDEN_SETTINGS_COMMAND_IDS) {
            expect(electronAvailableIds.has(id), `${id} should remain available on Electron`).toBe(true);
        }

        setRuntimeMode('web');
        const webAvailableIds = new Set(getAvailableCommandPaletteCommands().map(command => command.id));
        for (const id of ELECTRON_AND_WEB_SETTINGS_COMMAND_IDS) {
            expect(webAvailableIds.has(id), `${id} should remain available on Web`).toBe(true);
        }
        for (const id of ELECTRON_ONLY_SETTINGS_COMMAND_IDS) {
            expect(webAvailableIds.has(id), `${id} should stay Electron-only on Web`).toBe(false);
        }
    });

    it('surfaces browser-fullscreen via Android immersive keywords as well as fullscreen queries', () => {
        setRuntimeMode('android');

        for (const query of ['immersive', 'immersive mode', '沉浸模式', '系统栏', 'full screen', '全屏']) {
            const matchedIds = getCommandPaletteMatches(query).map(match => match.command.id);
            expect(matchedIds, `query "${query}" should match browser-fullscreen on Android`).toContain('browser-fullscreen');
        }
    });
});
