import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DualTheme } from '@/types';
import { appDatabase } from '@/services/appDatabase';
import { buildThemeBucketSummaries } from '@/services/sync/syncMerkle';
import { SYNC_SCHEMA_VERSION } from '@/services/sync/syncTypes';

// test/unit/sync/syncRepositoryBatchIdb.test.ts
// Verifies cold-start steady-state zero-deserialization and lazy legacy theme hydration against real fake-indexeddb.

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
        setItem: vi.fn((key: string, value: string) => values.set(key, value)),
        removeItem: vi.fn((key: string) => values.delete(key)),
        clear: vi.fn(() => values.clear()),
        key: vi.fn((index: number) => Array.from(values.keys())[index] ?? null),
        get length() {
            return values.size;
        },
    } satisfies Storage;
};

const makeTheme = (index: number): DualTheme => ({
    light: { name: `Theme ${index} Light`, backgroundColor: '#ffffff', primaryColor: '#111111', secondaryColor: '#333333', accentColor: '#555555', fontStyle: 'sans', animationIntensity: 'normal' },
    dark: { name: `Theme ${index} Dark`, backgroundColor: '#111111', primaryColor: '#ffffff', secondaryColor: '#dddddd', accentColor: '#aaaaaa', fontStyle: 'sans', animationIntensity: 'normal' },
});

const TABLES = ['api_cache', 'user_cache', 'media_cache', 'metadata_cache', 'theme_registry'] as const;

describe('syncRepository IndexedDB cold-start and legacy hydration', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;

    beforeEach(async () => {
        vi.restoreAllMocks();
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        vi.stubGlobal('window', { localStorage });
        vi.stubGlobal('localStorage', localStorage);
        await Promise.all(TABLES.map(name => appDatabase.table(name).clear()));
    });

    it('cold-start steady-state with 1000 registered themes scans only api_cache primary keys, calls bulkGet 0 times, and skips remote scan', async () => {
        const count = 1000;
        const baseUpdatedAt = '2026-07-01T00:00:00.000Z';
        const cacheRows = Array.from({ length: count }, (_, i) => ({
            key: `dual_theme_${1000 + i}`,
            data: makeTheme(i),
            timestamp: 1751328000000 + i,
        }));
        const registryRows = Array.from({ length: count }, (_, i) => ({
            fingerprint: `netease:id:${1000 + i}`,
            cacheKey: `dual_theme_${1000 + i}`,
            updatedAt: baseUpdatedAt,
            source: 'manual' as const,
        }));

        await appDatabase.api_cache.bulkPut(cacheRows);
        await appDatabase.theme_registry.bulkPut(registryRows);

        const remoteState = {
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: baseUpdatedAt,
            themeCount: count,
        };
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            themesUpdatedAt: baseUpdatedAt,
            themeCount: count,
            buckets: buildThemeBucketSummaries(registryRows),
        });

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        // First run populates the local watermark
        const initialResult = await pushMissingLocalThemesToRemote(remoteState);
        expect(initialResult.skippedRemoteThemeScan).toBe(true);

        // Spy on all 4 cache tables for the steady-state cold start
        const apiWhereSpy = vi.spyOn(appDatabase.api_cache, 'where');
        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const apiGetSpy = vi.spyOn(appDatabase.api_cache, 'get');
        const apiToArraySpy = vi.spyOn(appDatabase.api_cache, 'toArray');
        const userWhereSpy = vi.spyOn(appDatabase.user_cache, 'where');
        const userToCollectionSpy = vi.spyOn(appDatabase.user_cache, 'toCollection');
        const mediaWhereSpy = vi.spyOn(appDatabase.media_cache, 'where');
        const mediaToCollectionSpy = vi.spyOn(appDatabase.media_cache, 'toCollection');
        const metadataWhereSpy = vi.spyOn(appDatabase.metadata_cache, 'where');
        const metadataToCollectionSpy = vi.spyOn(appDatabase.metadata_cache, 'toCollection');
        syncClientMocks.getRemoteThemeManifest.mockClear();

        const coldResult = await pushMissingLocalThemesToRemote(remoteState);

        expect(coldResult).toEqual({
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: count,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        });
        expect(apiWhereSpy).toHaveBeenCalledWith('key');
        expect(apiBulkGetSpy).not.toHaveBeenCalled();
        expect(apiGetSpy).not.toHaveBeenCalled();
        expect(apiToArraySpy).not.toHaveBeenCalled();
        expect(userWhereSpy).not.toHaveBeenCalled();
        expect(userToCollectionSpy).not.toHaveBeenCalled();
        expect(mediaWhereSpy).not.toHaveBeenCalled();
        expect(mediaToCollectionSpy).not.toHaveBeenCalled();
        expect(metadataWhereSpy).not.toHaveBeenCalled();
        expect(metadataToCollectionSpy).not.toHaveBeenCalled();
        expect(syncClientMocks.getRemoteThemeManifest).not.toHaveBeenCalled();
    });

    it('hydrates only the 5 unregistered legacy dual_theme_<id> entries out of 1005 with one bulkGet and one theme_registry bulkPut', async () => {
        const registeredCount = 1000;
        const missingCount = 5;
        const baseUpdatedAt = '2026-07-01T00:00:00.000Z';

        const cacheRows = Array.from({ length: registeredCount + missingCount }, (_, i) => ({
            key: `dual_theme_${2000 + i}`,
            data: makeTheme(i),
            timestamp: 1751328000000 + i,
        }));
        const registryRows = Array.from({ length: registeredCount }, (_, i) => ({
            fingerprint: `netease:id:${2000 + i}`,
            cacheKey: `dual_theme_${2000 + i}`,
            updatedAt: baseUpdatedAt,
            source: 'manual' as const,
        }));

        await appDatabase.api_cache.bulkPut(cacheRows);
        await appDatabase.theme_registry.bulkPut(registryRows);

        const expectedMissingKeys = Array.from({ length: missingCount }, (_, i) => `dual_theme_${2000 + registeredCount + i}`);
        const expectedHydratedRows = Array.from({ length: missingCount }, (_, i) => ({
            fingerprint: `netease:id:${2000 + registeredCount + i}`,
            cacheKey: `dual_theme_${2000 + registeredCount + i}`,
            updatedAt: new Date(1751328000000 + registeredCount + i).toISOString(),
            source: 'manual' as const,
        }));

        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            themesUpdatedAt: baseUpdatedAt,
            themeCount: registeredCount + missingCount,
            buckets: buildThemeBucketSummaries([...registryRows, ...expectedHydratedRows]),
        });

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const registryBulkPutSpy = vi.spyOn(appDatabase.theme_registry, 'bulkPut');
        const userWhereSpy = vi.spyOn(appDatabase.user_cache, 'where');
        const mediaWhereSpy = vi.spyOn(appDatabase.media_cache, 'where');
        const metadataWhereSpy = vi.spyOn(appDatabase.metadata_cache, 'where');

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        const result = await pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: baseUpdatedAt,
            themeCount: registeredCount + missingCount,
        });

        expect(result.checkedLocalThemeCount).toBe(registeredCount + missingCount);
        expect(apiBulkGetSpy).toHaveBeenCalledTimes(1);
        expect(apiBulkGetSpy).toHaveBeenCalledWith(expectedMissingKeys);
        expect(registryBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(registryBulkPutSpy).toHaveBeenCalledWith(expectedHydratedRows);
        expect(userWhereSpy).not.toHaveBeenCalled();
        expect(mediaWhereSpy).not.toHaveBeenCalled();
        expect(metadataWhereSpy).not.toHaveBeenCalled();
    });
});
