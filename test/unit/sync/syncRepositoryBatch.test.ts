import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DualTheme } from '@/types';
import { appDatabase } from '@/services/appDatabase';
import { SYNC_SCHEMA_VERSION } from '@/services/sync/syncTypes';

// test/unit/sync/syncRepositoryBatch.test.ts
// Verifies cold-start watermark fast-path and legacy NetEase theme hydration against real fake-indexeddb.

const WATERMARK_KEY = 'folia_sync_theme_watermark_v1';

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

const makeTheme = (id: number): DualTheme => ({
    light: { name: `Theme ${id} Light`, backgroundColor: '#ffffff', primaryColor: '#111111', secondaryColor: '#333333', accentColor: '#555555', fontStyle: 'sans', animationIntensity: 'normal' },
    dark: { name: `Theme ${id} Dark`, backgroundColor: '#111111', primaryColor: '#ffffff', secondaryColor: '#dddddd', accentColor: '#aaaaaa', fontStyle: 'sans', animationIntensity: 'normal' },
});

const TABLES = ['api_cache', 'user_cache', 'media_cache', 'metadata_cache', 'theme_registry'] as const;

describe('syncRepository cold-start and legacy hydration with IndexedDB', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;

    beforeEach(async () => {
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        vi.stubGlobal('window', { localStorage });
        vi.stubGlobal('localStorage', localStorage);
        await Promise.all(TABLES.map(name => appDatabase.table(name).clear()));
    });

    it('cold-start steady state scans only api_cache primary keys with 0 bulkGet calls and never touches other 3 tables', async () => {
        const count = 1000;
        const themeRows = Array.from({ length: count }, (_, index) => ({
            key: `dual_theme_${index + 1}`,
            data: makeTheme(index + 1),
            timestamp: 1700000000000 + index,
        }));
        const registryRows = Array.from({ length: count }, (_, index) => ({
            fingerprint: `netease:id:${index + 1}`,
            cacheKey: `dual_theme_${index + 1}`,
            updatedAt: new Date(1700000000000 + index).toISOString(),
            source: 'manual' as const,
        }));
        await appDatabase.api_cache.bulkPut(themeRows);
        await appDatabase.theme_registry.bulkPut(registryRows);

        const remoteState = {
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: '2026-07-10T00:00:00.000Z',
            themeCount: count,
        };

        // First call establishes the watermark when local buckets match remote manifest.
        const { buildThemeBucketSummaries } = await import('@/services/sync/syncMerkle');
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            bucketCount: 64,
            themeCount: count,
            themesUpdatedAt: remoteState.themesUpdatedAt,
            buckets: buildThemeBucketSummaries(registryRows),
        });

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        const warmup = await pushMissingLocalThemesToRemote(remoteState);
        expect(warmup.skippedRemoteThemeScan).toBe(true);
        expect(localStorage.getItem(WATERMARK_KEY)).not.toBeNull();

        // Now spy on all 4 cache tables during steady-state cold start.
        const apiWhereSpy = vi.spyOn(appDatabase.api_cache, 'where');
        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const userWhereSpy = vi.spyOn(appDatabase.user_cache, 'where');
        const mediaWhereSpy = vi.spyOn(appDatabase.media_cache, 'where');
        const metadataWhereSpy = vi.spyOn(appDatabase.metadata_cache, 'where');
        const userToCollectionSpy = vi.spyOn(appDatabase.user_cache, 'toCollection');
        const mediaToCollectionSpy = vi.spyOn(appDatabase.media_cache, 'toCollection');
        const metadataToCollectionSpy = vi.spyOn(appDatabase.metadata_cache, 'toCollection');

        const steadyResult = await pushMissingLocalThemesToRemote(remoteState);

        expect(steadyResult.skippedRemoteThemeScan).toBe(true);
        expect(steadyResult.checkedLocalThemeCount).toBe(count);
        expect(apiWhereSpy).toHaveBeenCalledWith('key');
        expect(apiBulkGetSpy).toHaveBeenCalledTimes(0);
        expect(userWhereSpy).not.toHaveBeenCalled();
        expect(mediaWhereSpy).not.toHaveBeenCalled();
        expect(metadataWhereSpy).not.toHaveBeenCalled();
        expect(userToCollectionSpy).not.toHaveBeenCalled();
        expect(mediaToCollectionSpy).not.toHaveBeenCalled();
        expect(metadataToCollectionSpy).not.toHaveBeenCalled();
    });

    it('hydrates only the 5 unregistered legacy dual_theme_* entries via one bulkGet and one theme_registry bulkPut', async () => {
        const registeredCount = 1000;
        const missingCount = 5;
        const total = registeredCount + missingCount;

        await appDatabase.api_cache.bulkPut(
            Array.from({ length: total }, (_, index) => ({
                key: `dual_theme_${index + 1}`,
                data: makeTheme(index + 1),
                timestamp: 1700000000000 + index,
            })),
        );
        await appDatabase.theme_registry.bulkPut(
            Array.from({ length: registeredCount }, (_, index) => ({
                fingerprint: `netease:id:${index + 1}`,
                cacheKey: `dual_theme_${index + 1}`,
                updatedAt: new Date(1700000000000 + index).toISOString(),
                source: 'manual' as const,
            })),
        );

        const apiBulkGetSpy = vi.spyOn(appDatabase.api_cache, 'bulkGet');
        const registryBulkPutSpy = vi.spyOn(appDatabase.theme_registry, 'bulkPut');

        const { mergeLocalThemesIntoRecords } = await import('@/services/sync/syncRepository');
        // Pass matching remote records for all 1005 themes so collectLocalThemeUploadEntries does no extra cache reads.
        const remoteThemes = Array.from({ length: total }, (_, index) => ({
            fingerprint: `netease:id:${index + 1}`,
            theme: makeTheme(index + 1),
            updatedAt: '2099-01-01T00:00:00.000Z',
            source: 'manual' as const,
        }));

        await mergeLocalThemesIntoRecords(remoteThemes);

        expect(apiBulkGetSpy).toHaveBeenCalledTimes(1);
        expect(apiBulkGetSpy).toHaveBeenCalledWith([
            'dual_theme_1001',
            'dual_theme_1002',
            'dual_theme_1003',
            'dual_theme_1004',
            'dual_theme_1005',
        ]);
        expect(registryBulkPutSpy).toHaveBeenCalledTimes(1);
        expect(registryBulkPutSpy.mock.calls[0][0]).toHaveLength(5);
        expect(await appDatabase.theme_registry.count()).toBe(total);
    });
});
