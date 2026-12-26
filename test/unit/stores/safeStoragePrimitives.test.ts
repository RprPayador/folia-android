// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    getStoredBoolean,
    getStoredString,
    listStoredKeysStartingWith,
    readStoredString,
    removeStoredKey,
    setStoredBoolean,
    setStoredString,
} from '../../../src/stores/storagePrimitives';

// test/unit/stores/safeStoragePrimitives.test.ts
// 验证在受限 WebView 或配额耗尽环境中，安全存储原语与设置状态库可正常导入并降级到默认值。

describe('safe storage primitives and store module evaluation under storage errors', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('returns safe fallbacks and degrades writes when localStorage throws SecurityError or QuotaExceededError', () => {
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
        vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
            throw securityError;
        });
        vi.spyOn(Storage.prototype, 'length', 'get').mockReturnValue(2);

        expect(getStoredBoolean('flag', true)).toBe(true);
        expect(getStoredBoolean('flag', false)).toBe(false);
        expect(readStoredString('missing')).toBeNull();
        expect(getStoredString('str', 'fallback')).toBe('fallback');
        expect(listStoredKeysStartingWith(['folia_'])).toEqual([]);
        expect(() => setStoredBoolean('flag', true)).not.toThrow();
        expect(() => setStoredString('str', 'value')).not.toThrow();
        expect(() => removeStoredKey('str')).not.toThrow();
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
});
