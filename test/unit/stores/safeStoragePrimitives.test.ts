// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getStoredBoolean,
    getStoredString,
    listStoredKeysStartingWith,
    readStoredJson,
    readStoredString,
    removeStoredKey,
    setStoredBoolean,
    setStoredJson,
    setStoredString,
} from '../../../src/stores/storagePrimitives';
import type { Theme } from '../../../src/types';

// test/unit/stores/safeStoragePrimitives.test.ts
// 验证在受限 WebView 或配额耗尽环境中，安全存储原语与设置状态库可正常导入并降级到默认值。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_THEME: Theme = {
    name: 'Default',
    description: '',
    backgroundColor: '#111111',
    primaryColor: '#ffffff',
    accentColor: '#3b82f6',
    secondaryColor: '#888888',
    fontStyle: 'sans',
    animationIntensity: 'normal',
    wordColors: [],
    lyricsIcons: [],
};

const createThrowingStorage = () => {
    const securityError = new DOMException('storage denied', 'SecurityError');
    const quotaError = new DOMException('quota exceeded', 'QuotaExceededError');
    return {
        get length() {
            return 2;
        },
        getItem: vi.fn(() => {
            throw securityError;
        }),
        setItem: vi.fn(() => {
            throw quotaError;
        }),
        removeItem: vi.fn(() => {
            throw securityError;
        }),
        key: vi.fn(() => {
            throw securityError;
        }),
        clear: vi.fn(() => {
            throw securityError;
        }),
    };
};

describe('safe storage primitives and store module evaluation under storage errors', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');

    const installThrowingLocalStorage = () => {
        const throwing = createThrowingStorage();
        Object.defineProperty(window, 'localStorage', {
            configurable: true,
            value: throwing,
        });
        return throwing;
    };

    afterEach(() => {
        if (originalDescriptor) {
            Object.defineProperty(window, 'localStorage', originalDescriptor);
        }
        window.localStorage.clear();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('reads and writes JSON safely in normal storage and degrades on malformed JSON or storage errors', () => {
        setStoredJson('json_key', { count: 3, ok: true });
        expect(readStoredJson('json_key')).toEqual({ count: 3, ok: true });

        localStorage.setItem('broken_json', '{invalid');
        const parseErrorSpy = vi.fn();
        expect(readStoredJson('broken_json', parseErrorSpy)).toBeNull();
        expect(parseErrorSpy).toHaveBeenCalledTimes(1);

        const throwing = installThrowingLocalStorage();

        expect(getStoredBoolean('flag', true)).toBe(true);
        expect(getStoredBoolean('flag', false)).toBe(false);
        expect(readStoredString('missing')).toBeNull();
        expect(getStoredString('str', 'fallback')).toBe('fallback');
        expect(readStoredJson('json_key')).toBeNull();
        expect(listStoredKeysStartingWith(['folia_'])).toEqual([]);
        expect(() => setStoredBoolean('flag', true)).not.toThrow();
        expect(() => setStoredString('str', 'value')).not.toThrow();
        expect(() => setStoredJson('json_key', { a: 1 })).not.toThrow();
        expect(() => removeStoredKey('str')).not.toThrow();
        expect(throwing.getItem).toHaveBeenCalled();
        expect(throwing.setItem).toHaveBeenCalled();
        expect(throwing.removeItem).toHaveBeenCalled();
    });

    it('allows importing all 5 target settings stores and startup hook when localStorage throws', async () => {
        const securityError = new DOMException('storage denied', 'SecurityError');
        const quotaError = new DOMException('quota exceeded', 'QuotaExceededError');

        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw securityError;
        });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw quotaError;
        });
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw securityError;
        });

        const [
            audioMod,
            lyricMod,
            homeLayoutMod,
            accountMod,
            startupGateMod,
        ] = await Promise.all([
            import('../../../src/stores/useAudioSettingsStore'),
            import('../../../src/stores/useLyricSettingsStore'),
            import('../../../src/stores/useHomeLayoutSettingsStore'),
            import('../../../src/stores/useOnlineProviderAccountStore'),
            import('../../../src/hooks/useStartupExperienceGate'),
        ]);

        expect(audioMod.useAudioSettingsStore.getState().audioQuality).toBe('high');
        expect(audioMod.useAudioSettingsStore.getState().volume).toBe(1);
        expect(audioMod.useAudioSettingsStore.getState().loopMode).toBe('off');
        expect(() => audioMod.useAudioSettingsStore.getState().setAudioQuality('lossless')).not.toThrow();
        expect(audioMod.useAudioSettingsStore.getState().audioQuality).toBe('lossless');

        expect(lyricMod.useLyricSettingsStore.getState().localLyricsPriority).toBe('local');
        expect(lyricMod.useLyricSettingsStore.getState().globalLyricTimelineOffsetMs).toBe(0);
        expect(() => lyricMod.useLyricSettingsStore.getState().handleSetLocalLyricsPriority('online')).not.toThrow();

        expect(homeLayoutMod.useHomeLayoutSettingsStore.getState().homeLayoutStyle).toBe('grid');
        expect(homeLayoutMod.useHomeLayoutSettingsStore.getState().grid3dCardStyle).toBe('card');
        expect(() => homeLayoutMod.useHomeLayoutSettingsStore.getState().handleToggleHomeTabLocal(false)).not.toThrow();

        expect(accountMod.useOnlineProviderAccountStore.getState().activeProviderId).toBe('');
        expect(() => accountMod.useOnlineProviderAccountStore.getState().setActiveProviderId('netease')).not.toThrow();
        expect(accountMod.useOnlineProviderAccountStore.getState().activeProviderId).toBe('netease');

        expect(typeof startupGateMod.useStartupExperienceGate).toBe('function');
    }, 15_000);

    it('imports useLibraryStore, navidromeService, and themePreferences without throwing when localStorage throws', async () => {
        const throwing = installThrowingLocalStorage();

        const [
            libraryMod,
            navidromeMod,
            themePrefsMod,
        ] = await Promise.all([
            import('../../../src/stores/useLibraryStore'),
            import('../../../src/services/navidromeService'),
            import('../../../src/services/themePreferences'),
        ]);

        // Importing useLibraryStore must not touch localStorage at module evaluation time.
        expect(throwing.getItem).not.toHaveBeenCalled();
        expect(libraryMod.useLibraryStore.getState().navidromeEnabled).toBe(false);

        expect(navidromeMod.isNavidromeEnabled()).toBe(false);
        expect(navidromeMod.hasNavidromeEnabledPreference()).toBe(false);
        expect(navidromeMod.getNavidromeConfig()).toBeNull();
        expect(navidromeMod.getNavidromeConfigOrigin()).toBe('manual');
        expect(navidromeMod.isNavidromeServerPresetDismissed()).toBe(false);
        expect(navidromeMod.getCachedNavidromeServerProfile()).toBeNull();
        expect(() => navidromeMod.setNavidromeEnabled(true)).not.toThrow();
        expect(() => navidromeMod.saveNavidromeConfig({ serverUrl: 'https://demo.test', username: 'u', passwordHash: 'p' })).not.toThrow();
        expect(() => navidromeMod.dismissNavidromeServerPreset()).not.toThrow();
        expect(() => navidromeMod.clearNavidromeConfig()).not.toThrow();

        expect(themePrefsMod.readStoredThemeGenerationSource()).toBe('ai');
        expect(themePrefsMod.readStoredAnimationIntensity()).toBe('normal');
        expect(themePrefsMod.readStoredThemeAutoSwitchEnabled()).toBe(true);
        expect(themePrefsMod.readStoredThemeAutoGenerateEnabled()).toBe(false);
        expect(themePrefsMod.readStoredLastAppliedThemePointer()).toBe('default');
        expect(() => themePrefsMod.saveStoredThemeGenerationSource('cover')).not.toThrow();
        expect(() => themePrefsMod.saveStoredAnimationIntensity('calm')).not.toThrow();
        expect(() => themePrefsMod.saveStoredThemeAutoSwitchEnabled(false)).not.toThrow();
        expect(() => themePrefsMod.saveStoredThemeAutoGenerateEnabled(true)).not.toThrow();
        expect(() => themePrefsMod.saveStoredLastAppliedThemePointer('custom')).not.toThrow();
        expect(throwing.getItem).toHaveBeenCalled();
        expect(throwing.setItem).toHaveBeenCalled();
        expect(throwing.removeItem).toHaveBeenCalled();
    }, 15_000);

    it('mounts useAppNavigation, useThemeController, and usePlayerChromeAutoHide safely when localStorage throws', async () => {
        installThrowingLocalStorage();

        const [
            { useAppNavigation },
            { useThemeController },
            { usePlayerChromeAutoHide },
        ] = await Promise.all([
            import('../../../src/hooks/useAppNavigation'),
            import('../../../src/hooks/useThemeController'),
            import('../../../src/hooks/usePlayerChromeAutoHide'),
        ]);

        const navResult: { current: ReturnType<typeof useAppNavigation> | null } = { current: null };
        const themeResult: { current: ReturnType<typeof useThemeController> | null } = { current: null };
        const chromeResult: { current: ReturnType<typeof usePlayerChromeAutoHide> | null } = { current: null };
        const setDaylightPreference = vi.fn();
        const setIsPlayerChromeHidden = vi.fn();
        const setAutoHidePlayerChromePreference = vi.fn();
        const translate = (key: string) => key;

        const Probe: React.FC = () => {
            navResult.current = useAppNavigation();
            themeResult.current = useThemeController({
                defaultTheme: BASE_THEME,
                daylightTheme: BASE_THEME,
                isDaylight: false,
                setDaylightPreference,
                t: translate,
            });
            chromeResult.current = usePlayerChromeAutoHide({
                autoHidePlayerChrome: false,
                initialPlayerChromeHidden: false,
                setIsPlayerChromeHidden,
                setAutoHidePlayerChromePreference,
            });
            return null;
        };

        const container = document.createElement('div');
        document.body.appendChild(container);
        let root: Root | null = createRoot(container);

        try {
            await act(async () => {
                root?.render(React.createElement(Probe));
            });

            expect(navResult.current?.currentView).toBe('home');
            expect(themeResult.current?.bgMode).toBe('default');
            expect(themeResult.current?.themeGenerationSource).toBe('ai');
            expect(chromeResult.current?.playerChromeVisibilityMode).toBe('always-visible');

            await act(async () => {
                chromeResult.current?.setPlayerChromeVisibilityModeTo('always-hidden');
            });
            expect(chromeResult.current?.playerChromeVisibilityMode).toBe('always-hidden');
        } finally {
            await act(async () => {
                root?.unmount();
            });
            root = null;
            container.remove();
        }
    }, 15_000);
});
