// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveInitialThemeSettings } from '../../../src/stores/useThemeSettingsStore';
import { createFakeFoliaAndroidPlugin } from '../android/fakeFoliaAndroidPlugin';

// test/unit/stores/themeSettingsInit.test.ts
// 覆盖 resolveInitialThemeSettings 全分支矩阵与 Android 首次安装默认跟随系统的启动同步行为。

type WindowWithSystemTheme = Window & {
    __foliaSystemTheme?: {
        mode?: 'light' | 'dark' | 'system';
        systemIsDaylight?: boolean;
        effectiveIsDaylight?: boolean;
        surfaceColorHex?: string;
        seq?: number;
    } | null;
};

describe('resolveInitialThemeSettings', () => {
    it('defaults Android first install (both keys missing) to follow system and resolves daylight priority', () => {
        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: null,
            isAndroid: true,
            nativeEffectiveIsDaylight: true,
            systemMediaIsDaylight: false,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: true,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: null,
            isAndroid: true,
            nativeEffectiveIsDaylight: false,
            systemMediaIsDaylight: true,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: false,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: null,
            isAndroid: true,
            nativeEffectiveIsDaylight: null,
            systemMediaIsDaylight: true,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: true,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: null,
            isAndroid: true,
            nativeEffectiveIsDaylight: null,
            systemMediaIsDaylight: false,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: false,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: null,
            isAndroid: true,
            nativeEffectiveIsDaylight: null,
            systemMediaIsDaylight: null,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: false,
        });
    });

    it('preserves existing users without implicit migration when either storage key is present on Android', () => {
        // Existing user explicitly disabled follow_system_theme
        expect(resolveInitialThemeSettings({
            storedFollowSystem: 'false',
            storedDaylight: null,
            isAndroid: true,
            nativeEffectiveIsDaylight: true,
            systemMediaIsDaylight: true,
        })).toEqual({
            followSystemTheme: false,
            isDaylight: false,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: 'false',
            storedDaylight: 'false',
            isAndroid: true,
            nativeEffectiveIsDaylight: true,
            systemMediaIsDaylight: true,
        })).toEqual({
            followSystemTheme: false,
            isDaylight: false,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: 'false',
            storedDaylight: 'true',
            isAndroid: true,
            nativeEffectiveIsDaylight: false,
            systemMediaIsDaylight: false,
        })).toEqual({
            followSystemTheme: false,
            isDaylight: true,
        });

        // Legacy user who only has default_theme_daylight stored
        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: 'false',
            isAndroid: true,
            nativeEffectiveIsDaylight: true,
            systemMediaIsDaylight: true,
        })).toEqual({
            followSystemTheme: false,
            isDaylight: false,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: 'true',
            isAndroid: true,
            nativeEffectiveIsDaylight: false,
            systemMediaIsDaylight: false,
        })).toEqual({
            followSystemTheme: false,
            isDaylight: true,
        });

        // Existing user with follow_system_theme enabled
        expect(resolveInitialThemeSettings({
            storedFollowSystem: 'true',
            storedDaylight: 'false',
            isAndroid: true,
            nativeEffectiveIsDaylight: true,
            systemMediaIsDaylight: false,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: true,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: 'true',
            storedDaylight: 'true',
            isAndroid: true,
            nativeEffectiveIsDaylight: null,
            systemMediaIsDaylight: null,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: true,
        });
    });

    it('keeps non-Android defaults unchanged (followSystemTheme: false, isDaylight: false)', () => {
        expect(resolveInitialThemeSettings({
            storedFollowSystem: null,
            storedDaylight: null,
            isAndroid: false,
            nativeEffectiveIsDaylight: true,
            systemMediaIsDaylight: true,
        })).toEqual({
            followSystemTheme: false,
            isDaylight: false,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: 'true',
            storedDaylight: 'false',
            isAndroid: false,
            nativeEffectiveIsDaylight: null,
            systemMediaIsDaylight: true,
        })).toEqual({
            followSystemTheme: true,
            isDaylight: true,
        });

        expect(resolveInitialThemeSettings({
            storedFollowSystem: 'false',
            storedDaylight: 'true',
            isAndroid: false,
            nativeEffectiveIsDaylight: null,
            systemMediaIsDaylight: false,
        })).toEqual({
            followSystemTheme: false,
            isDaylight: true,
        });
    });
});

describe('useThemeSettingsStore Android startup initialization and native sync', () => {
    const originalMatchMedia = window.matchMedia;
    let fake: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;

    beforeEach(() => {
        vi.resetModules();
        localStorage.clear();
        delete (window as WindowWithSystemTheme).__foliaSystemTheme;
    });

    afterEach(() => {
        fake?.restore();
        fake = null;
        localStorage.clear();
        delete (window as WindowWithSystemTheme).__foliaSystemTheme;
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            writable: true,
            value: originalMatchMedia,
        });
        vi.restoreAllMocks();
        vi.resetModules();
    });

    const mockLightMatchMedia = (matches: boolean) => {
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            writable: true,
            value: vi.fn().mockImplementation((query: string) => ({
                matches: query === '(prefers-color-scheme: light)' ? matches : false,
                media: query,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                addListener: vi.fn(),
                removeListener: vi.fn(),
            })),
        });
    };

    it('initializes Android first install in light mode with followSystemTheme=true and syncs mode=system instead of dark', async () => {
        mockLightMatchMedia(false);
        (window as WindowWithSystemTheme).__foliaSystemTheme = {
            mode: 'system',
            systemIsDaylight: true,
            effectiveIsDaylight: true,
            surfaceColorHex: '#fafaf9',
            seq: 1,
        };
        fake = createFakeFoliaAndroidPlugin({
            setNativeTheme: vi.fn(async ({ mode }) => ({
                mode,
                systemIsDaylight: true,
                effectiveIsDaylight: true,
                surfaceColorHex: '#fafaf9',
                seq: 2,
            })),
        });
        fake.install();

        const mod = await import('../../../src/stores/useThemeSettingsStore');
        await Promise.resolve();
        await Promise.resolve();

        expect(mod.useThemeSettingsStore.getState().followSystemTheme).toBe(true);
        expect(mod.useThemeSettingsStore.getState().isDaylight).toBe(true);
        expect(fake.plugin.setNativeTheme).toHaveBeenCalledWith({ mode: 'system' });
        expect(fake.plugin.setNativeTheme).not.toHaveBeenCalledWith({ mode: 'dark' });
        expect(localStorage.getItem('follow_system_theme')).toBe('true');
        expect(localStorage.getItem('default_theme_daylight')).toBe('true');
    });

    it('keeps existing dark user preference on Android startup without migrating to followSystemTheme', async () => {
        mockLightMatchMedia(true);
        localStorage.setItem('follow_system_theme', 'false');
        localStorage.setItem('default_theme_daylight', 'false');
        (window as WindowWithSystemTheme).__foliaSystemTheme = {
            mode: 'system',
            systemIsDaylight: true,
            effectiveIsDaylight: true,
            surfaceColorHex: '#fafaf9',
            seq: 1,
        };
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const mod = await import('../../../src/stores/useThemeSettingsStore');
        await Promise.resolve();

        expect(mod.useThemeSettingsStore.getState().followSystemTheme).toBe(false);
        expect(mod.useThemeSettingsStore.getState().isDaylight).toBe(false);
        expect(fake.plugin.setNativeTheme).toHaveBeenCalledWith({ mode: 'dark' });
    });

    it('keeps legacy user with only default_theme_daylight=false in dark mode without migrating', async () => {
        mockLightMatchMedia(true);
        localStorage.setItem('default_theme_daylight', 'false');
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const mod = await import('../../../src/stores/useThemeSettingsStore');
        await Promise.resolve();

        expect(mod.useThemeSettingsStore.getState().followSystemTheme).toBe(false);
        expect(mod.useThemeSettingsStore.getState().isDaylight).toBe(false);
        expect(fake.plugin.setNativeTheme).toHaveBeenCalledWith({ mode: 'dark' });
    });
});
