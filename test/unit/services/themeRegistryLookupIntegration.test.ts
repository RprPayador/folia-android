import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '@/services/appDatabase';
import {
    getFromCache,
    getThemeRegistryEntriesByFingerprints,
    getThemeRegistryEntry,
    saveToCache,
    upsertThemeRegistryEntries,
} from '@/services/db';
import { sanitizeDualTheme, sanitizeTheme, FALLBACK_AI_DUAL_THEME } from '@/services/themeSanitizer';
import type { DualTheme, SongResult, Theme } from '@/types';

// test/unit/services/themeRegistryLookupIntegration.test.ts
// Verifies Dexie primary-key lookups and batch cache reads end-to-end without scanning theme_registry.

const LEGACY_KEY = 'folia_sync_theme_registry_v1';

const createLocalStorageMock = () => {
    const values = new Map<string, string>();
    return {
        getItem: vi.fn((key: string) => values.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => values.set(key, value)),
        removeItem: vi.fn((key: string) => values.delete(key)),
        clear: vi.fn(() => values.clear()),
        key: vi.fn((index: number) => Array.from(values.keys())[index] ?? null),
        get length() {
            return values.size;
        },
    } satisfies Storage;
};

const baseTheme: Theme = {
    name: 'Nocturne',
    backgroundColor: '#10141c',
    primaryColor: '#f5f7fa',
    accentColor: '#58a6ff',
    secondaryColor: '#8b949e',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const sampleDualTheme: DualTheme = {
    light: {
        ...baseTheme,
        name: 'Nocturne Light',
        backgroundColor: '#f5f7fa',
        primaryColor: '#10141c',
    },
    dark: {
        ...baseTheme,
        name: 'Nocturne Dark',
    },
};

const sampleSong: SongResult = {
    id: 1001,
    name: 'Moonlit Street',
    artists: [{ id: 1, name: 'Folia Ensemble' }],
    album: { id: 2, name: 'Midnight' },
    durationMs: 185000,
};

describe('theme registry primary-key lookup and batch cache integration', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;

    beforeEach(async () => {
        vi.resetModules();
        localStorage = createLocalStorageMock();
        vi.stubGlobal('window', { localStorage });
        vi.stubGlobal('localStorage', localStorage);
        await appDatabase.delete();
        await appDatabase.open();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await appDatabase.delete();
    });

    it('supports single and batch primary-key lookups on theme_registry without changing schema version', async () => {
        expect(appDatabase.verno).toBe(3);

        await upsertThemeRegistryEntries([
            {
                fingerprint: 'netease:id:1001',
                cacheKey: 'dual_theme_online:netease:1001',
                updatedAt: '2026-07-01T00:00:00.000Z',
                source: 'manual',
            },
            {
                fingerprint: 'netease:id:2002',
                cacheKey: 'dual_theme_online:netease:2002',
                updatedAt: '2026-07-01T00:00:00.000Z',
                source: 'auto',
            },
        ]);

        const single = await getThemeRegistryEntry<{ fingerprint: string; cacheKey: string }>('netease:id:1001');
        expect(single?.cacheKey).toBe('dual_theme_online:netease:1001');
        expect(await getThemeRegistryEntry('missing:id')).toBeNull();

        const batch = await getThemeRegistryEntriesByFingerprints<{ fingerprint: string; cacheKey: string }>([
            'netease:id:2002',
            'missing:id',
            'netease:id:1001',
        ]);
        expect(Array.from(batch.keys())).toEqual(['netease:id:2002', 'netease:id:1001']);
        expect(batch.get('netease:id:2002')?.cacheKey).toBe('dual_theme_online:netease:2002');
    });

    it('never calls theme_registry.toArray across registry hit, local backfill, legacy migration, and full miss', async () => {
        const toArraySpy = vi.spyOn(appDatabase.theme_registry, 'toArray');
        const { getCachedThemeStateForSong } = await import('@/services/themeCache');

        // 1. Full miss
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({ kind: 'none' });
        expect(toArraySpy).not.toHaveBeenCalled();

        // 2. Legacy song.id key migration + registry backfill
        await saveToCache('dual_theme_1001', sampleDualTheme);
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(sampleDualTheme),
        });
        expect(await getFromCache('dual_theme_online:netease:1001')).toEqual(sanitizeDualTheme(sampleDualTheme));
        expect(await getThemeRegistryEntry('netease:id:1001')).toMatchObject({
            fingerprint: 'netease:id:1001',
            cacheKey: 'dual_theme_online:netease:1001',
        });
        expect(toArraySpy).not.toHaveBeenCalled();

        // 3. Registry hit on subsequent song switch
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(sampleDualTheme),
        });
        expect(toArraySpy).not.toHaveBeenCalled();

        // 4. Local source-aware hit when registry entry is absent
        await appDatabase.theme_registry.clear();
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(sampleDualTheme),
        });
        expect(await getThemeRegistryEntry('netease:id:1001')).not.toBeNull();
        expect(toArraySpy).not.toHaveBeenCalled();

        // 5. Legacy single theme migration
        const legacyOnlySong: SongResult = { ...sampleSong, id: 1002, name: 'Quiet Rain' };
        await saveToCache('theme_1002', baseTheme);
        await expect(getCachedThemeStateForSong(legacyOnlySong)).resolves.toEqual({
            kind: 'legacy',
            theme: sanitizeTheme(baseTheme, FALLBACK_AI_DUAL_THEME.dark),
        });
        expect(await getFromCache('theme_online:netease:1002')).toEqual(
            sanitizeTheme(baseTheme, FALLBACK_AI_DUAL_THEME.dark),
        );
        expect(toArraySpy).not.toHaveBeenCalled();
    });

    it('migrates legacy localStorage registry on first song theme lookup and resolves the synced theme', async () => {
        localStorage.setItem(
            LEGACY_KEY,
            JSON.stringify({
                'netease:id:1001': {
                    fingerprint: 'netease:id:1001',
                    cacheKey: 'dual_theme_sync_legacy_1001',
                    updatedAt: '2026-07-01T00:00:00.000Z',
                    source: 'manual',
                },
            }),
        );
        await saveToCache('dual_theme_sync_legacy_1001', sampleDualTheme);

        const { getCachedThemeStateForSong } = await import('@/services/themeCache');
        await expect(getCachedThemeStateForSong(sampleSong)).resolves.toEqual({
            kind: 'dual',
            theme: sanitizeDualTheme(sampleDualTheme),
        });
        expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
        expect(await getThemeRegistryEntry('netease:id:1001')).toMatchObject({
            fingerprint: 'netease:id:1001',
            cacheKey: 'dual_theme_sync_legacy_1001',
        });
    });
});
