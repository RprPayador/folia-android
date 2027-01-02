import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getCachedThemeState,
    getCachedThemeStateForSong,
    getLastDualTheme,
    getLastLegacyTheme,
} from '@/services/themeCache';
import { getFromCache, getManyFromCache, saveToCache } from '@/services/db';
import type { CacheEntryRecord } from '@/services/repositories/cacheRepository';
import {
    readThemeSyncRegistryRecordsByFingerprints,
    registerThemeSyncRecordForSongIfMissing,
} from '@/services/sync/themeSyncRegistry';
import { FALLBACK_AI_DUAL_THEME, normalizeThemeHexColor, sanitizeDualTheme, sanitizeTheme } from '@/services/themeSanitizer';
import type { DualTheme, SongResult, Theme } from '@/types';

vi.mock('@/services/db', () => ({
    getFromCache: vi.fn(),
    getManyFromCache: vi.fn(),
    saveToCache: vi.fn(),
}));

vi.mock('@/services/sync/themeSyncRegistry', () => ({
    readThemeSyncRegistryRecordsByFingerprints: vi.fn().mockResolvedValue({}),
    registerThemeSyncRecordForSongIfMissing: vi.fn().mockResolvedValue(null),
}));

const createCacheMap = (entries: Record<string, DualTheme | Theme>): Map<string, CacheEntryRecord<DualTheme | Theme>> => (
    new Map(
        Object.entries(entries).map(([key, data]) => [key, { key, data, timestamp: 1 }]),
    )
);

describe('themeCache', () => {
    const getFromCacheMock = vi.mocked(getFromCache);
    const getManyFromCacheMock = vi.mocked(getManyFromCache);
    const saveToCacheMock = vi.mocked(saveToCache);
    const readRegistryByFingerprintsMock = vi.mocked(readThemeSyncRegistryRecordsByFingerprints);
    const registerIfMissingMock = vi.mocked(registerThemeSyncRecordForSongIfMissing);

    const legacyTheme: Theme = {
        name: 'Legacy Theme',
        backgroundColor: '#111111',
        primaryColor: '#ffffff',
        accentColor: '#ff6600',
        secondaryColor: '#999999',
        fontStyle: 'sans',
        animationIntensity: 'normal'
    };

    const dualTheme: DualTheme = {
        light: {
            ...legacyTheme,
            name: 'Light Theme',
            backgroundColor: '#ffffff',
            primaryColor: '#111111'
        },
        dark: {
            ...legacyTheme,
            name: 'Dark Theme'
        }
    };

    const sampleSong: SongResult = {
        id: 42,
        name: 'Night Drive',
        artists: [{ id: 1, name: 'Folia Band' }],
        album: { id: 2, name: 'City Lights' },
        durationMs: 210000,
    };

    beforeEach(() => {
        getFromCacheMock.mockReset();
        getManyFromCacheMock.mockReset();
        saveToCacheMock.mockReset();
        readRegistryByFingerprintsMock.mockReset();
        registerIfMissingMock.mockReset();
        getManyFromCacheMock.mockResolvedValue(new Map());
        saveToCacheMock.mockResolvedValue();
        readRegistryByFingerprintsMock.mockResolvedValue({});
        registerIfMissingMock.mockResolvedValue(null);
    });

    it('prefers cached dual themes over legacy theme entries in a single batch read', async () => {
        getManyFromCacheMock.mockResolvedValueOnce(createCacheMap({
            dual_theme_42: dualTheme,
            theme_42: legacyTheme,
        }));

        await expect(getCachedThemeState(42)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(dualTheme)
        });
        expect(getManyFromCacheMock).toHaveBeenCalledWith(['dual_theme_42', 'theme_42']);
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
        expect(getFromCacheMock).not.toHaveBeenCalled();
    });

    it('falls back to legacy cached themes when dual themes are missing', async () => {
        getManyFromCacheMock.mockResolvedValueOnce(createCacheMap({
            theme_7: legacyTheme,
        }));

        await expect(getCachedThemeState(7)).resolves.toEqual({
            kind: 'legacy',
            theme: sanitizeTheme(legacyTheme, FALLBACK_AI_DUAL_THEME.dark)
        });
        expect(getManyFromCacheMock).toHaveBeenCalledWith(['dual_theme_7', 'theme_7']);
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
    });

    it('returns none when no cached theme exists', async () => {
        getManyFromCacheMock.mockResolvedValueOnce(new Map());

        await expect(getCachedThemeState(9)).resolves.toEqual({ kind: 'none' });
        expect(getManyFromCacheMock).toHaveBeenCalledWith(['dual_theme_9', 'theme_9']);
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
    });

    it('returns synced theme when candidate fingerprint hits the registry without scanning local fallback keys', async () => {
        readRegistryByFingerprintsMock.mockResolvedValueOnce({
            'netease:id:42': {
                fingerprint: 'netease:id:42',
                cacheKey: 'dual_theme_sync_netease_42',
                updatedAt: '2026-07-01T00:00:00.000Z',
                source: 'manual',
            },
        });
        getFromCacheMock.mockResolvedValueOnce(dualTheme);

        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(dualTheme),
        });
        expect(readRegistryByFingerprintsMock).toHaveBeenCalledWith([
            'netease:id:42',
            'netease|night drive|folia band|210',
        ]);
        expect(getFromCacheMock).toHaveBeenCalledWith('dual_theme_sync_netease_42');
        expect(getManyFromCacheMock).not.toHaveBeenCalled();
        expect(registerIfMissingMock).not.toHaveBeenCalled();
    });

    it('falls back to batch local cache lookup when a matched registry cacheKey is missing', async () => {
        readRegistryByFingerprintsMock.mockResolvedValueOnce({
            'netease:id:42': {
                fingerprint: 'netease:id:42',
                cacheKey: 'dual_theme_sync_stale_42',
                updatedAt: '2026-07-01T00:00:00.000Z',
                source: 'manual',
            },
        });
        getFromCacheMock.mockResolvedValueOnce(null);
        getManyFromCacheMock.mockResolvedValueOnce(createCacheMap({
            'dual_theme_online:netease:42': dualTheme,
        }));

        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(dualTheme),
        });
        expect(getFromCacheMock).toHaveBeenCalledWith('dual_theme_sync_stale_42');
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
        expect(registerIfMissingMock).toHaveBeenCalledWith(sampleSong, 'manual');
    });

    it('backfills registry when source-aware dual theme hits locally', async () => {
        getManyFromCacheMock.mockResolvedValueOnce(createCacheMap({
            'dual_theme_online:netease:42': dualTheme,
            dual_theme_42: {
                ...dualTheme,
                dark: { ...dualTheme.dark, name: 'Older Legacy Dual' },
            },
        }));

        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(dualTheme),
        });
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
        expect(getManyFromCacheMock).toHaveBeenCalledWith([
            'dual_theme_online:netease:42',
            'theme_online:netease:42',
            'dual_theme_42',
            'theme_42',
        ]);
        expect(registerIfMissingMock).toHaveBeenCalledWith(sampleSong, 'manual');
        expect(saveToCacheMock).not.toHaveBeenCalled();
    });

    it('prioritizes source-aware legacy theme over song.id dual theme', async () => {
        getManyFromCacheMock.mockResolvedValueOnce(createCacheMap({
            'theme_online:netease:42': legacyTheme,
            dual_theme_42: dualTheme,
        }));

        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'legacy',
            theme: sanitizeTheme(legacyTheme, FALLBACK_AI_DUAL_THEME.dark),
        });
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
        expect(saveToCacheMock).not.toHaveBeenCalled();
        expect(registerIfMissingMock).not.toHaveBeenCalled();
    });

    it('migrates legacy song.id dual theme to source-aware key and backfills registry', async () => {
        getManyFromCacheMock.mockResolvedValueOnce(createCacheMap({
            dual_theme_42: dualTheme,
            theme_42: legacyTheme,
        }));

        const expected = sanitizeDualTheme(dualTheme);
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: expected,
        });
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
        expect(saveToCacheMock).toHaveBeenCalledWith('dual_theme_online:netease:42', expected);
        expect(registerIfMissingMock).toHaveBeenCalledWith(sampleSong, 'manual');
    });

    it('migrates legacy song.id single theme to source-aware key without registering dual sync', async () => {
        getManyFromCacheMock.mockResolvedValueOnce(createCacheMap({
            theme_42: legacyTheme,
        }));

        const expected = sanitizeTheme(legacyTheme, FALLBACK_AI_DUAL_THEME.dark);
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'legacy',
            theme: expected,
        });
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
        expect(saveToCacheMock).toHaveBeenCalledWith('theme_online:netease:42', expected);
        expect(registerIfMissingMock).not.toHaveBeenCalled();
    });

    it('returns none with a single batch cache read when all candidate keys miss', async () => {
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({ kind: 'none' });
        expect(getManyFromCacheMock).toHaveBeenCalledTimes(1);
        expect(getManyFromCacheMock).toHaveBeenCalledWith([
            'dual_theme_online:netease:42',
            'theme_online:netease:42',
            'dual_theme_42',
            'theme_42',
        ]);
        expect(getFromCacheMock).not.toHaveBeenCalled();
        expect(saveToCacheMock).not.toHaveBeenCalled();
        expect(registerIfMissingMock).not.toHaveBeenCalled();
    });

    it('returns none immediately for null songs', async () => {
        await expect(getCachedThemeStateForSong(null)).resolves.toEqual({ kind: 'none' });
        expect(readRegistryByFingerprintsMock).not.toHaveBeenCalled();
        expect(getManyFromCacheMock).not.toHaveBeenCalled();
    });

    it('reads the last dual theme from cache', async () => {
        getFromCacheMock.mockResolvedValueOnce(dualTheme);

        await expect(getLastDualTheme()).resolves.toEqual(sanitizeDualTheme(dualTheme));
        expect(getFromCacheMock).toHaveBeenCalledWith('last_dual_theme');
    });

    it('sanitizes malformed cached AI colors before returning them', async () => {
        getFromCacheMock.mockResolvedValueOnce({
            light: {
                ...dualTheme.light,
                accentColor: '#e9b11',
                wordColors: [
                    { word: 'rain', color: '#12' },
                    { word: '', color: '#ffffff' },
                    { word: 'sky', color: '#abc' }
                ],
                lyricsIcons: ['Moon', null, '']
            },
            dark: {
                ...dualTheme.dark,
                backgroundColor: 'blue',
                primaryColor: '#DEF'
            }
        });

        const cached = await getLastDualTheme();

        expect(cached?.light.accentColor).toBe(FALLBACK_AI_DUAL_THEME.light.accentColor);
        expect(cached?.light.wordColors).toEqual([
            { word: 'rain', color: FALLBACK_AI_DUAL_THEME.light.accentColor },
            { word: 'sky', color: '#aabbcc' }
        ]);
        expect(cached?.light.lyricsIcons).toEqual(['Moon']);
        expect(cached?.dark.backgroundColor).toBe(FALLBACK_AI_DUAL_THEME.dark.backgroundColor);
        expect(cached?.dark.primaryColor).toBe('#ddeeff');
    });

    it('normalizes invalid colors without trusting malformed fallback values', () => {
        expect(normalizeThemeHexColor('#ABC', '#000000')).toBe('#aabbcc');
        expect(normalizeThemeHexColor('#e9b11', '#12345')).toBe('#ffffff');
        expect(normalizeThemeHexColor('#e9b11', '#12345', '#111827')).toBe('#111827');
    });

    it('sanitizes malformed cached legacy AI themes', async () => {
        getFromCacheMock.mockResolvedValueOnce({
            ...legacyTheme,
            secondaryColor: '#12345',
            wordColors: [{ word: 'glow', color: 'orange' }]
        });

        const cached = await getLastLegacyTheme();

        expect(cached?.secondaryColor).toBe(FALLBACK_AI_DUAL_THEME.dark.secondaryColor);
        expect(cached?.wordColors).toEqual([{ word: 'glow', color: legacyTheme.accentColor }]);
    });

    it('preserves fallback optional theme arrays when sanitized input omits them', () => {
        const fallbackTheme: Theme = {
            ...legacyTheme,
            wordColors: [{ word: 'keep', color: '#123456' }],
            lyricsIcons: ['Sparkles']
        };

        expect(sanitizeTheme({
            ...legacyTheme,
            name: 'Partial Edit',
            wordColors: undefined,
            lyricsIcons: undefined
        }, fallbackTheme)).toMatchObject({
            name: 'Partial Edit',
            wordColors: fallbackTheme.wordColors,
            lyricsIcons: fallbackTheme.lyricsIcons
        });
    });
});
