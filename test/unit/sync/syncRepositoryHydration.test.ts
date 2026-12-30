import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DualTheme } from '@/types';
import { appDatabase } from '@/services/appDatabase';
import { SYNC_SCHEMA_VERSION } from '@/services/sync/syncTypes';
import { buildThemeBucketSummaries } from '@/services/sync/syncMerkle';

// test/unit/sync/syncRepositoryHydration.test.ts
// Verifies cold-start watermark steady state and lazy legacy theme hydration against real fake-indexeddb tables.

const syncConfigMocks = vi.hoisted(() => ({
    getSyncConfig: vi.fn(() => ({
        provider: 'sync-server' as const,
        enabled: true,
        workerBaseUrl: 'https://sync.example.com',
        authToken: 'secret-token',
    })),
    isSyncConfigured: vi.fn(() => true),
    setSyncStatus: vi.fn(),
}));

const syncClientMocks = vi.hoisted(() => ({
    getRemoteState: vi.fn(),
    getRemoteSettings: vi.fn(),
    getRemoteThemes: vi.fn(),
    getRemoteThemeManifest: vi.fn(),
    getRemoteThemesByBuckets: vi.fn(),
    listRemoteThemes: vi.fn(),
    putRemoteSettings: vi.fn(),
    putRemoteThemes: vi.fn(),
}));

vi.mock('@/services/sync/syncConfig', () => syncConfigMocks);
vi.mock('@/services/sync/syncClient', () => syncClientMocks);

const createLocalStorageMock = () => {
    const values = new Map<string, string>();
    return {
        getItem: vi.fn((key: string) => values.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
            values.set(key, value);
        }),
        removeItem: vi.fn((key: string) => {
            values.delete(key);
        }),
        clear: vi.fn(() => {
            values.clear();
        }),
        key: vi.fn((index: number) => Array.from(values.keys())[index] ?? null),
        get length() {
            return values.size;
        },
    } satisfies Storage;
};

const makeTheme = (id: number): DualTheme => ({
    light: { name: `Theme ${id} Light`, backgroundColor: '#ffffff', primaryColor: '#111111', secondaryColor: '#333333', accentColor: '#555555', fontStyle: 'sans', animationIntensity: 'normal' },
    dark: { name: `Theme ${id} Dark`, backgroundColor: '#111111', primaryColor: '#ffffff', secondaryColor: '#dddddd', accentColor: '#aaaaaa', fontStyle: 'sans', animationIntensity: 'normal' },
});

describe('syncRepository cold-start hydration against IndexedDB', () => {
    beforeEach(async () => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
        const storage = createLocalStorageMock();
        vi.stubGlobal('window', { localStorage: storage });
        vi.stubGlobal('localStorage', storage);
        await Promise.all([
            appDatabase.api_cache.clear(),
            appDatabase.user_cache.clear(),
            appDatabase.media_cache.clear(),
            appDatabase.metadata_cache.clear(),
            appDatabase.theme_registry.clear(),
        ]);
    });

    it('performs zero bulkGet calls and never touches non-api cache tables on a warm watermark cold start with 1000 themes', async () => {
        const now = 1_780_000_000_000;
        const updatedAt = new Date(now).toISOString();
        const registeredCount = 1000;

        await appDatabase.api_cache.bulkPut(
            Array.from({ length: registeredCount }, (_, index) => ({
                key: `dual_theme_${index + 1}`,
                data: makeTheme(index + 1),
                timestamp: now,
            })),
        );
        const registryRows = Array.from({ length: registeredCount }, (_, index) => ({
            fingerprint: `netease:id:${index + 1}`,
            cacheKey: `dual_theme_${index + 1}`,
            updatedAt,
            source: 'manual' as const,
        }));
        await appDatabase.theme_registry.bulkPut(registryRows);

        const remoteState = {
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: updatedAt,
            themeCount: registeredCount,
        };
        const buckets = buildThemeBucketSummaries(registryRows);
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            themesUpdatedAt: updatedAt,
            themeCount: registeredCount,
            bucketCount: buckets.length,
            buckets,
        });

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');

        // Prime the watermark on initial sync.
        const initialResult = await pushMissingLocalThemesToRemote(remoteState);
        expect(initialResult.skippedRemoteThemeScan).toBe(true);

        const apiWhereSpy = vi.spyOn(appDatabase.api_cache, 'where');
        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const userWhereSpy = vi.spyOn(appDatabase.user_cache, 'where');
        const userCollectionSpy = vi.spyOn(appDatabase.user_cache, 'toCollection');
        const mediaWhereSpy = vi.spyOn(appDatabase.media_cache, 'where');
        const mediaCollectionSpy = vi.spyOn(appDatabase.media_cache, 'toCollection');
        const metadataWhereSpy = vi.spyOn(appDatabase.metadata_cache, 'where');
        const metadataCollectionSpy = vi.spyOn(appDatabase.metadata_cache, 'toCollection');

        const steadyResult = await pushMissingLocalThemesToRemote(remoteState);

        expect(steadyResult.skippedRemoteThemeScan).toBe(true);
        expect(steadyResult.checkedLocalThemeCount).toBe(registeredCount);
        expect(apiWhereSpy).toHaveBeenCalledWith('key');
        expect(apiBulkGetSpy).not.toHaveBeenCalled();
        expect(userWhereSpy).not.toHaveBeenCalled();
        expect(userCollectionSpy).not.toHaveBeenCalled();
        expect(mediaWhereSpy).not.toHaveBeenCalled();
        expect(mediaCollectionSpy).not.toHaveBeenCalled();
        expect(metadataWhereSpy).not.toHaveBeenCalled();
        expect(metadataCollectionSpy).not.toHaveBeenCalled();
    });

    it('reads only the 5 missing legacy dual_theme keys in a single bulkGet and writes them to theme_registry in one batch', async () => {
        const baseTs = 1_780_000_000_000;
        const registeredCount = 1000;
        const missingIds = [2001, 2002, 2003, 2004, 2005];

        await appDatabase.api_cache.bulkPut([
            ...Array.from({ length: registeredCount }, (_, index) => ({
                key: `dual_theme_${index + 1}`,
                data: makeTheme(index + 1),
                timestamp: baseTs,
            })),
            ...missingIds.map((id, offset) => ({
                key: `dual_theme_${id}`,
                data: makeTheme(id),
                timestamp: baseTs + (offset + 1) * 1000,
            })),
        ]);

        const existingRegistryRows = Array.from({ length: registeredCount }, (_, index) => ({
            fingerprint: `netease:id:${index + 1}`,
            cacheKey: `dual_theme_${index + 1}`,
            updatedAt: new Date(baseTs).toISOString(),
            source: 'manual' as const,
        }));
        await appDatabase.theme_registry.bulkPut(existingRegistryRows);

        const expectedAllRegistryRows = [
            ...existingRegistryRows,
            ...missingIds.map((id, offset) => ({
                fingerprint: `netease:id:${id}`,
                cacheKey: `dual_theme_${id}`,
                updatedAt: new Date(baseTs + (offset + 1) * 1000).toISOString(),
                source: 'manual' as const,
            })),
        ];
        const buckets = buildThemeBucketSummaries(expectedAllRegistryRows);
        const remoteUpdatedAt = new Date(baseTs + 5000).toISOString();
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            themesUpdatedAt: remoteUpdatedAt,
            themeCount: expectedAllRegistryRows.length,
            bucketCount: buckets.length,
            buckets,
        });

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const registryBulkPutSpy = vi.spyOn(appDatabase.theme_registry, 'bulkPut');

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        const result = await pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: remoteUpdatedAt,
            themeCount: expectedAllRegistryRows.length,
        });

        expect(result.checkedLocalThemeCount).toBe(registeredCount + missingIds.length);
        expect(apiBulkGetSpy).toHaveBeenCalledTimes(1);
        expect(apiBulkGetSpy).toHaveBeenCalledWith(missingIds.map(id => `dual_theme_${id}`));
        expect(registryBulkPutSpy).toHaveBeenCalledTimes(1);

        const hydratedRows = await appDatabase.theme_registry.bulkGet(
            missingIds.map(id => `netease:id:${id}`),
        );
        expect(hydratedRows.map(row => row?.fingerprint)).toEqual(missingIds.map(id => `netease:id:${id}`));
        expect(hydratedRows[0]?.updatedAt).toBe(new Date(baseTs + 1000).toISOString());
        expect(hydratedRows[4]?.updatedAt).toBe(new Date(baseTs + 5000).toISOString());
    });
});
