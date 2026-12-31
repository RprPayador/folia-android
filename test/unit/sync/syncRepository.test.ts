import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DualTheme } from '@/types';
import { SYNC_SCHEMA_VERSION, type SyncLibraryExportBundle } from '@/services/sync/syncTypes';

// test/unit/sync/syncRepository.test.ts
// Verifies full replacement semantics and rollback behavior for saveSyncLibraryBundleToLocalCache.

const WATERMARK_KEY = 'folia_sync_theme_watermark_v1';

const dbMocks = vi.hoisted(() => ({
    getCacheEntriesByPrefix: vi.fn(),
    getFromCache: vi.fn(),
    getManyFromCache: vi.fn(),
    readCacheKeysByPrefix: vi.fn(),
    removeCacheEntriesByPrefix: vi.fn(),
    saveManyToCache: vi.fn(),
    saveToCache: vi.fn(),
}));

const registryMocks = vi.hoisted(() => ({
    createLegacyNeteaseThemeSyncRecord: vi.fn((cacheKey: string, timestamp: number) => {
        const match = /^dual_theme_(\d+)$/.exec(cacheKey);
        if (!match) return null;
        return {
            fingerprint: `netease:id:${match[1]}`,
            cacheKey,
            updatedAt: new Date(timestamp || 1).toISOString(),
            source: 'manual' as const,
        };
    }),
    readThemeSyncRegistry: vi.fn(),
    getThemeCacheKeyFromFingerprint: vi.fn((fingerprint: string) => {
        const match = /^netease:id:(\d+)$/.exec(fingerprint);
        return match ? `dual_theme_${match[1]}` : `dual_theme_sync_${encodeURIComponent(fingerprint)}`;
    }),
    getThemeSyncRegistryRecords: vi.fn(),
    registerThemeSyncRecordForSong: vi.fn(),
    replaceThemeSyncRecords: vi.fn(),
    upsertThemeSyncRecord: vi.fn(),
    upsertThemeSyncRecords: vi.fn(),
}));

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

vi.mock('@/services/db', () => dbMocks);
vi.mock('@/services/sync/themeSyncRegistry', () => registryMocks);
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

const makeTheme = (name: string): DualTheme => ({
    light: { name: `${name} Light`, backgroundColor: '#ffffff', primaryColor: '#111111', secondaryColor: '#333333', accentColor: '#555555', fontStyle: 'sans', animationIntensity: 'normal' },
    dark: { name: `${name} Dark`, backgroundColor: '#111111', primaryColor: '#ffffff', secondaryColor: '#dddddd', accentColor: '#aaaaaa', fontStyle: 'sans', animationIntensity: 'normal' },
});

describe('syncRepository saveSyncLibraryBundleToLocalCache', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        vi.stubGlobal('window', { localStorage });
        vi.stubGlobal('localStorage', localStorage);

        dbMocks.getCacheEntriesByPrefix.mockResolvedValue([]);
        dbMocks.getManyFromCache.mockResolvedValue(new Map());
        dbMocks.readCacheKeysByPrefix.mockResolvedValue([]);
        dbMocks.removeCacheEntriesByPrefix.mockResolvedValue(undefined);
        dbMocks.saveManyToCache.mockResolvedValue(undefined);
        dbMocks.saveToCache.mockResolvedValue(undefined);
        registryMocks.readThemeSyncRegistry.mockResolvedValue({});
        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue([]);
        registryMocks.replaceThemeSyncRecords.mockResolvedValue(undefined);
        registryMocks.upsertThemeSyncRecords.mockResolvedValue(undefined);
    });

    it('clears stale dual_theme_ cache entries, clears watermark, writes imported themes, and replaces the registry', async () => {
        localStorage.setItem(WATERMARK_KEY, JSON.stringify({
            remoteThemesUpdatedAt: '2026-07-01T00:00:00.000Z',
            remoteThemeCount: 2,
            localRegistrySignature: 'old-sig',
        }));
        const staleTheme = makeTheme('Stale');
        dbMocks.getCacheEntriesByPrefix.mockResolvedValue([
            { key: 'dual_theme_999', data: staleTheme, timestamp: 100 },
        ]);
        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue([
            { fingerprint: 'netease:id:999', cacheKey: 'dual_theme_999', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' },
        ]);

        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes: [{
                fingerprint: 'netease:id:123',
                theme: makeTheme('Imported'),
                updatedAt: '2026-07-08T00:00:00.000Z',
                source: 'edited',
            }],
        };

        const { saveSyncLibraryBundleToLocalCache } = await import('@/services/sync/syncRepository');
        await saveSyncLibraryBundleToLocalCache(bundle);

        expect(dbMocks.removeCacheEntriesByPrefix).toHaveBeenCalledWith(['dual_theme_']);
        expect(localStorage.getItem(WATERMARK_KEY)).toBeNull();
        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache).toHaveBeenCalledWith([
            { key: 'dual_theme_123', data: expect.any(Object) },
        ]);
        expect(registryMocks.replaceThemeSyncRecords).toHaveBeenCalledWith([
            {
                fingerprint: 'netease:id:123',
                cacheKey: 'dual_theme_123',
                updatedAt: '2026-07-08T00:00:00.000Z',
                source: 'edited',
            },
        ]);
        expect(registryMocks.upsertThemeSyncRecords).not.toHaveBeenCalled();
    });

    it('clears the registry even when importing a bundle with zero themes', async () => {
        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes: [],
        };

        const { saveSyncLibraryBundleToLocalCache } = await import('@/services/sync/syncRepository');
        await saveSyncLibraryBundleToLocalCache(bundle);

        expect(dbMocks.removeCacheEntriesByPrefix).toHaveBeenCalledWith(['dual_theme_']);
        expect(registryMocks.replaceThemeSyncRecords).toHaveBeenCalledWith([]);
    });

    it('restores previous cache entries, registry records, and watermark when replacement fails', async () => {
        const oldWatermark = {
            remoteThemesUpdatedAt: '2026-07-01T00:00:00.000Z',
            remoteThemeCount: 1,
            localRegistrySignature: 'old-sig',
        };
        localStorage.setItem(WATERMARK_KEY, JSON.stringify(oldWatermark));

        const oldTheme = makeTheme('Old');
        const oldRegistry = [
            { fingerprint: 'netease:id:77', cacheKey: 'dual_theme_77', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const },
        ];
        dbMocks.getCacheEntriesByPrefix.mockResolvedValue([
            { key: 'dual_theme_77', data: oldTheme, timestamp: 100 },
        ]);
        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue(oldRegistry);
        registryMocks.replaceThemeSyncRecords
            .mockRejectedValueOnce(new Error('IndexedDB quota exceeded'))
            .mockResolvedValueOnce(undefined);

        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes: [{
                fingerprint: 'netease:id:123',
                theme: makeTheme('New'),
                updatedAt: '2026-07-08T00:00:00.000Z',
                source: 'manual',
            }],
        };

        const { saveSyncLibraryBundleToLocalCache } = await import('@/services/sync/syncRepository');
        await expect(saveSyncLibraryBundleToLocalCache(bundle)).rejects.toThrow('IndexedDB quota exceeded');

        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache).toHaveBeenLastCalledWith([
            { key: 'dual_theme_77', data: oldTheme },
        ]);
        expect(registryMocks.replaceThemeSyncRecords).toHaveBeenLastCalledWith(oldRegistry);
        expect(JSON.parse(localStorage.getItem(WATERMARK_KEY) ?? 'null')).toEqual(oldWatermark);
    });

    it('writes multiple imported themes in one batch instead of one saveToCache per theme', async () => {
        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes: Array.from({ length: 20 }, (_, index) => ({
                fingerprint: `netease:id:${index + 1}`,
                theme: makeTheme(`Imported ${index + 1}`),
                updatedAt: '2026-07-08T00:00:00.000Z',
                source: 'manual' as const,
            })),
        };

        const { saveSyncLibraryBundleToLocalCache } = await import('@/services/sync/syncRepository');
        await saveSyncLibraryBundleToLocalCache(bundle);

        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache.mock.calls[0][0]).toHaveLength(20);
    });

    it('writes multiple imported themes and restores multiple snapshot entries in single batch calls', async () => {
        const snapshotEntries = [
            { key: 'dual_theme_1', data: makeTheme('Prev 1'), timestamp: 10 },
            { key: 'dual_theme_2', data: makeTheme('Prev 2'), timestamp: 20 },
            { key: 'dual_theme_3', data: makeTheme('Prev 3'), timestamp: 30 },
        ];
        const snapshotRegistry = [
            { fingerprint: 'netease:id:1', cacheKey: 'dual_theme_1', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const },
            { fingerprint: 'netease:id:2', cacheKey: 'dual_theme_2', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const },
            { fingerprint: 'netease:id:3', cacheKey: 'dual_theme_3', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const },
        ];
        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes: [
                { fingerprint: 'netease:id:10', theme: makeTheme('Import 10'), updatedAt: '2026-07-08T00:00:00.000Z', source: 'manual' },
                { fingerprint: 'netease:id:11', theme: makeTheme('Import 11'), updatedAt: '2026-07-08T00:00:00.000Z', source: 'edited' },
                { fingerprint: 'netease:id:12', theme: makeTheme('Import 12'), updatedAt: '2026-07-08T00:00:00.000Z', source: 'auto' },
            ],
        };

        const { saveSyncLibraryBundleToLocalCache, restoreLocalThemeCache } = await import('@/services/sync/syncRepository');
        await saveSyncLibraryBundleToLocalCache(bundle);

        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache.mock.calls[0][0]).toHaveLength(3);

        dbMocks.saveManyToCache.mockClear();
        await restoreLocalThemeCache({
            entries: snapshotEntries,
            registryRecords: snapshotRegistry,
            watermark: null,
        });

        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache).toHaveBeenCalledWith(
            snapshotEntries.map(entry => ({ key: entry.key, data: entry.data })),
        );
        expect(registryMocks.replaceThemeSyncRecords).toHaveBeenLastCalledWith(snapshotRegistry);
    });
});

describe('syncRepository batch diff collection, remote download, and bounded HTTP concurrency', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        vi.stubGlobal('window', { localStorage });
        vi.stubGlobal('localStorage', localStorage);

        syncConfigMocks.isSyncConfigured.mockReturnValue(true);
        dbMocks.getCacheEntriesByPrefix.mockResolvedValue([]);
        dbMocks.getManyFromCache.mockResolvedValue(new Map());
        dbMocks.readCacheKeysByPrefix.mockResolvedValue([]);
        dbMocks.removeCacheEntriesByPrefix.mockResolvedValue(undefined);
        dbMocks.saveManyToCache.mockResolvedValue(undefined);
        dbMocks.saveToCache.mockResolvedValue(undefined);
        registryMocks.readThemeSyncRegistry.mockResolvedValue({});
        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue([]);
        registryMocks.upsertThemeSyncRecords.mockResolvedValue(undefined);
        syncClientMocks.putRemoteThemes.mockResolvedValue({ ok: true, savedCount: 1 });
        syncClientMocks.getRemoteThemesByBuckets.mockResolvedValue([]);
    });

    it('uses batched reads and batched registry alignment in collectLocalThemeUploadEntries (via mergeLocalThemesIntoRecords)', async () => {
        const sameTheme = makeTheme('Same');
        const changedTheme = makeTheme('Changed Local');
        const newLocalTheme = makeTheme('New Local');

        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue([
            { fingerprint: 'netease:id:1', cacheKey: 'dual_theme_1', updatedAt: '2026-07-08T00:00:05.000Z', source: 'manual' },
            { fingerprint: 'netease:id:2', cacheKey: 'dual_theme_2', updatedAt: '2026-07-08T00:00:05.000Z', source: 'manual' },
            { fingerprint: 'netease:id:3', cacheKey: 'dual_theme_3', updatedAt: '2026-07-08T00:00:05.000Z', source: 'edited' },
            { fingerprint: 'netease:id:4', cacheKey: 'dual_theme_4', updatedAt: '2026-07-08T00:00:01.000Z', source: 'manual' },
        ]);
        dbMocks.getManyFromCache.mockResolvedValue(new Map([
            ['dual_theme_1', { key: 'dual_theme_1', data: sameTheme, timestamp: 100 }],
            ['dual_theme_2', { key: 'dual_theme_2', data: changedTheme, timestamp: 200 }],
            ['dual_theme_3', { key: 'dual_theme_3', data: newLocalTheme, timestamp: 300 }],
        ]));

        const { mergeLocalThemesIntoRecords } = await import('@/services/sync/syncRepository');
        const merged = await mergeLocalThemesIntoRecords([
            { fingerprint: 'netease:id:1', theme: sameTheme, updatedAt: '2026-07-08T00:00:02.000Z', source: 'auto' },
            { fingerprint: 'netease:id:2', theme: makeTheme('Old Remote'), updatedAt: '2026-07-08T00:00:02.000Z', source: 'manual' },
            { fingerprint: 'netease:id:4', theme: makeTheme('Remote Newer'), updatedAt: '2026-07-08T00:00:10.000Z', source: 'manual' },
        ]);

        expect(dbMocks.getFromCache).not.toHaveBeenCalled();
        expect(dbMocks.getManyFromCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.getManyFromCache).toHaveBeenCalledWith(['dual_theme_1', 'dual_theme_2', 'dual_theme_3']);
        expect(registryMocks.upsertThemeSyncRecord).not.toHaveBeenCalled();
        expect(registryMocks.upsertThemeSyncRecords).toHaveBeenCalledTimes(1);
        expect(registryMocks.upsertThemeSyncRecords).toHaveBeenCalledWith([
            {
                fingerprint: 'netease:id:1',
                cacheKey: 'dual_theme_1',
                updatedAt: '2026-07-08T00:00:02.000Z',
                source: 'auto',
            },
        ]);
        expect(merged.map(item => item.fingerprint)).toEqual([
            'netease:id:1',
            'netease:id:2',
            'netease:id:3',
            'netease:id:4',
        ]);
    });

    it('batches remote theme downloads in pushMissingLocalThemesToRemote and caps concurrent bucket fetches at 4 in order', async () => {
        const diffBuckets = Array.from({ length: 256 }, (_, bucketId) => ({
            bucketId,
            count: 1,
            hash: `remote-${bucketId}`,
            updatedAt: '2026-07-08T00:00:10.000Z',
        }));
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            themesUpdatedAt: '2026-07-08T00:00:10.000Z',
            themeCount: 8,
            bucketCount: 256,
            buckets: diffBuckets,
        });

        let inFlight = 0;
        let maxInFlight = 0;
        const batchDelayMs = 25;
        syncClientMocks.getRemoteThemesByBuckets.mockImplementation(async (_config: unknown, bucketIds: number[]) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const firstBucketId = bucketIds[0];
            // Make earlier batches slightly slower to verify original batch merge order is preserved.
            const extraDelay = firstBucketId === 0 ? 15 : 0;
            await new Promise<void>(resolve => {
                setTimeout(resolve, batchDelayMs + extraDelay);
            });
            inFlight -= 1;
            return [{
                fingerprint: `netease:id:${firstBucketId + 1}`,
                theme: makeTheme(`Remote ${firstBucketId + 1}`),
                updatedAt: '2026-07-08T00:00:10.000Z',
                source: 'manual' as const,
            }];
        });

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        const startedAt = performance.now();
        const result = await pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: '2026-07-08T00:00:10.000Z',
            themeCount: 8,
        });
        const elapsedMs = performance.now() - startedAt;

        // 256 buckets / 32 per batch = 8 batches; with concurrency 4, max in-flight must be 4 and elapsed << 8 * 25ms.
        expect(syncClientMocks.getRemoteThemesByBuckets).toHaveBeenCalledTimes(8);
        expect(maxInFlight).toBe(4);
        expect(elapsedMs).toBeLessThan(8 * batchDelayMs);
        expect(result.downloadedCount).toBe(8);
        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        const writtenKeys = (dbMocks.saveManyToCache.mock.calls[0][0] as Array<{ key: string }>).map(entry => entry.key);
        expect(writtenKeys).toEqual([
            'dual_theme_1',
            'dual_theme_33',
            'dual_theme_65',
            'dual_theme_97',
            'dual_theme_129',
            'dual_theme_161',
            'dual_theme_193',
            'dual_theme_225',
        ]);
        expect(registryMocks.upsertThemeSyncRecords).toHaveBeenCalledTimes(1);
    });

    it('propagates rejection when any concurrent bucket fetch batch fails', async () => {
        const diffBuckets = Array.from({ length: 256 }, (_, bucketId) => ({
            bucketId,
            count: 1,
            hash: `remote-${bucketId}`,
            updatedAt: '2026-07-08T00:00:10.000Z',
        }));
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            themesUpdatedAt: '2026-07-08T00:00:10.000Z',
            themeCount: 8,
            bucketCount: 256,
            buckets: diffBuckets,
        });
        syncClientMocks.getRemoteThemesByBuckets.mockImplementation(async (_config: unknown, bucketIds: number[]) => {
            await new Promise<void>(resolve => {
                setTimeout(resolve, 10);
            });
            if (bucketIds[0] === 64) {
                throw new Error('Bucket batch 64 failed');
            }
            return [];
        });

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        await expect(pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: '2026-07-08T00:00:10.000Z',
            themeCount: 8,
        })).rejects.toThrow('Bucket batch 64 failed');
    });

    it('caps concurrent putRemoteThemes batches at 4 and rejects when any upload batch fails', async () => {
        const themes = Array.from({ length: 1000 }, (_, index) => ({
            fingerprint: `netease:id:${index + 1}`,
            theme: makeTheme(`Theme ${index + 1}`),
            updatedAt: '2026-07-08T00:00:00.000Z',
            source: 'manual' as const,
        }));
        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes,
        };

        let inFlight = 0;
        let maxInFlight = 0;
        const batchDelayMs = 25;
        syncClientMocks.putRemoteThemes.mockImplementation(async (_config: unknown, batch: unknown[]) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise<void>(resolve => {
                setTimeout(resolve, batchDelayMs);
            });
            inFlight -= 1;
            return { ok: true, savedCount: batch.length };
        });

        const { pushSyncLibraryBundleToRemote } = await import('@/services/sync/syncRepository');
        const startedAt = performance.now();
        await expect(pushSyncLibraryBundleToRemote(bundle)).resolves.toBe(true);
        const elapsedMs = performance.now() - startedAt;

        // 1000 themes / 100 per batch = 10 batches; with concurrency 4, max in-flight is 4 and elapsed << 10 * 25ms.
        expect(syncClientMocks.putRemoteThemes).toHaveBeenCalledTimes(10);
        expect(maxInFlight).toBe(4);
        expect(elapsedMs).toBeLessThan(10 * batchDelayMs);

        // Single-batch failure propagates cleanly.
        let callIndex = 0;
        syncClientMocks.putRemoteThemes.mockImplementation(async () => {
            const current = callIndex;
            callIndex += 1;
            await new Promise<void>(resolve => {
                setTimeout(resolve, 10);
            });
            if (current === 2) {
                throw new Error('Upload batch 2 failed');
            }
            return { ok: true, savedCount: 100 };
        });

        await expect(pushSyncLibraryBundleToRemote(bundle)).rejects.toThrow('Upload batch 2 failed');
    });
});

describe('syncRepository pushSyncLibraryBundleToRemote', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        syncConfigMocks.isSyncConfigured.mockReturnValue(true);
        syncClientMocks.putRemoteSettings.mockResolvedValue({ ok: true });
        syncClientMocks.putRemoteThemes.mockResolvedValue({ ok: true, savedCount: 1 });
    });

    it('forwards refreshed settings and theme updatedAt timestamps to remote endpoints', async () => {
        const refreshedAt = '2026-12-29T00:00:00.001Z';
        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: {
                schemaVersion: SYNC_SCHEMA_VERSION,
                updatedAt: refreshedAt,
                data: { visualizerMode: 'monet' },
            },
            themes: [{
                fingerprint: 'netease:id:123',
                theme: makeTheme('Imported'),
                updatedAt: refreshedAt,
                source: 'manual',
            }],
        };

        const { pushSyncLibraryBundleToRemote } = await import('@/services/sync/syncRepository');
        await expect(pushSyncLibraryBundleToRemote(bundle)).resolves.toBe(true);

        expect(syncClientMocks.putRemoteSettings).toHaveBeenCalledWith(
            expect.objectContaining({ workerBaseUrl: 'https://sync.example.com' }),
            expect.objectContaining({ updatedAt: refreshedAt }),
        );
        expect(syncClientMocks.putRemoteThemes).toHaveBeenCalledWith(
            expect.objectContaining({ workerBaseUrl: 'https://sync.example.com' }),
            [expect.objectContaining({ fingerprint: 'netease:id:123', updatedAt: refreshedAt })],
        );
    });

    it('uploads 10 theme batches with bounded concurrency of 4 and propagates failures', async () => {
        const themes = Array.from({ length: 1000 }, (_, index) => ({
            fingerprint: `netease:id:${index + 1}`,
            theme: makeTheme(`Theme ${index + 1}`),
            updatedAt: '2026-12-29T00:00:00.001Z',
            source: 'manual' as const,
        }));
        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes,
        };

        let inFlight = 0;
        let maxInFlight = 0;
        syncClientMocks.putRemoteThemes.mockImplementation(async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, 25));
            inFlight -= 1;
            return { ok: true, savedCount: 100 };
        });

        const { pushSyncLibraryBundleToRemote } = await import('@/services/sync/syncRepository');
        const startedAt = Date.now();
        await expect(pushSyncLibraryBundleToRemote(bundle)).resolves.toBe(true);
        const elapsedMs = Date.now() - startedAt;

        expect(syncClientMocks.putRemoteThemes).toHaveBeenCalledTimes(10);
        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(4);
        // 10 sequential 25ms batches would take >= 250ms; concurrency 4 completes in ~3 rounds (~75ms).
        expect(elapsedMs).toBeLessThan(200);

        syncClientMocks.putRemoteThemes.mockReset();
        let attempt = 0;
        syncClientMocks.putRemoteThemes.mockImplementation(async () => {
            attempt += 1;
            if (attempt === 3) {
                throw new Error('batch upload failed');
            }
            return { ok: true, savedCount: 100 };
        });

        await expect(pushSyncLibraryBundleToRemote(bundle)).rejects.toThrow('batch upload failed');
    });
});

describe('syncRepository pushMissingLocalThemesToRemote batching and concurrency', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        vi.stubGlobal('window', { localStorage });
        vi.stubGlobal('localStorage', localStorage);

        syncConfigMocks.isSyncConfigured.mockReturnValue(true);
        dbMocks.readCacheKeysByPrefix.mockResolvedValue([]);
        dbMocks.getManyFromCache.mockResolvedValue(new Map());
        dbMocks.saveManyToCache.mockResolvedValue(undefined);
        registryMocks.readThemeSyncRegistry.mockResolvedValue({});
        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue([]);
        registryMocks.upsertThemeSyncRecords.mockResolvedValue(undefined);
        syncClientMocks.putRemoteThemes.mockResolvedValue({ ok: true, savedCount: 0 });
    });

    it('uses batch cache reads/writes for downloads, uploads, and metadata alignment', async () => {
        const { getThemeBucketId } = await import('@/services/sync/syncMerkle');
        const equalTheme = makeTheme('Equal');
        const localNewerTheme = makeTheme('LocalNewer');
        const remoteNewerTheme = makeTheme('RemoteNewer');

        const localRecords = [
            { fingerprint: 'netease:id:1', cacheKey: 'dual_theme_1', updatedAt: '2026-07-09T00:00:00.000Z', source: 'manual' as const },
            { fingerprint: 'netease:id:2', cacheKey: 'dual_theme_2', updatedAt: '2026-07-09T00:00:00.000Z', source: 'edited' as const },
            { fingerprint: 'netease:id:3', cacheKey: 'dual_theme_3', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const },
        ];
        const remoteRecords = [
            { fingerprint: 'netease:id:1', theme: equalTheme, updatedAt: '2026-07-08T00:00:00.000Z', source: 'auto' as const },
            { fingerprint: 'netease:id:3', theme: remoteNewerTheme, updatedAt: '2026-07-10T00:00:00.000Z', source: 'edited' as const },
            { fingerprint: 'netease:id:4', theme: makeTheme('RemoteOnly'), updatedAt: '2026-07-10T00:00:00.000Z', source: 'manual' as const },
        ];

        const diffBucketIds = Array.from(new Set([
            ...localRecords.map(record => getThemeBucketId(record.fingerprint)),
            ...remoteRecords.map(record => getThemeBucketId(record.fingerprint)),
        ]));

        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue(localRecords);
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            bucketCount: 64,
            themeCount: 3,
            themesUpdatedAt: '2026-07-10T00:00:00.000Z',
            buckets: diffBucketIds.map(bucketId => ({
                bucketId,
                count: 99,
                hash: `remote-${bucketId}`,
                updatedAt: '2026-07-10T00:00:00.000Z',
            })),
        });
        syncClientMocks.getRemoteThemesByBuckets.mockResolvedValue(remoteRecords);
        dbMocks.getManyFromCache.mockResolvedValue(new Map([
            ['dual_theme_1', { key: 'dual_theme_1', data: equalTheme, timestamp: 1 }],
            ['dual_theme_2', { key: 'dual_theme_2', data: localNewerTheme, timestamp: 2 }],
        ]));

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        const result = await pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: '2026-07-10T00:00:00.000Z',
            themeCount: 3,
        });

        expect(result.downloadedCount).toBe(2);
        expect(result.uploadedCount).toBe(1);
        expect(dbMocks.getFromCache).not.toHaveBeenCalled();
        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(registryMocks.upsertThemeSyncRecord).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache.mock.calls[0][0]).toHaveLength(2);
        expect(dbMocks.getManyFromCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.getManyFromCache).toHaveBeenCalledWith(['dual_theme_1', 'dual_theme_2']);
        // One batch upsert for downloaded records + one batch upsert for aligned equal-theme record.
        expect(registryMocks.upsertThemeSyncRecords).toHaveBeenCalledTimes(2);
        expect(syncClientMocks.putRemoteThemes).toHaveBeenCalledTimes(1);
        expect(syncClientMocks.putRemoteThemes.mock.calls[0][1]).toEqual([
            expect.objectContaining({ fingerprint: 'netease:id:2' }),
        ]);
    });

    it('fetches bucket batches with bounded concurrency of 4 and preserves batch order', async () => {
        const diffBuckets = Array.from({ length: 64 }, (_, bucketId) => ({
            bucketId,
            count: 1,
            hash: `remote-${bucketId}`,
            updatedAt: '2026-07-10T00:00:00.000Z',
        }));

        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            bucketCount: 64,
            themeCount: 64,
            themesUpdatedAt: '2026-07-10T00:00:00.000Z',
            buckets: diffBuckets,
        });

        let inFlight = 0;
        let maxInFlight = 0;
        syncClientMocks.getRemoteThemesByBuckets.mockImplementation(async (_config: unknown, batch: number[]) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            // Make earlier batches slower to prove ordering is preserved by batch index.
            await new Promise(resolve => setTimeout(resolve, batch[0] === 0 ? 30 : 10));
            inFlight -= 1;
            return [{
                fingerprint: `netease:id:${batch[0] + 1}`,
                theme: makeTheme(`Bucket ${batch[0]}`),
                updatedAt: '2026-07-10T00:00:00.000Z',
                source: 'manual' as const,
            }];
        });

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        const result = await pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: '2026-07-10T00:00:00.000Z',
            themeCount: 64,
        });

        expect(syncClientMocks.getRemoteThemesByBuckets).toHaveBeenCalledTimes(2);
        expect(maxInFlight).toBe(2);
        expect(result.downloadedCount).toBe(2);
        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache.mock.calls[0][0].map((entry: { key: string }) => entry.key)).toEqual([
            'dual_theme_1',
            'dual_theme_33',
        ]);
    });
});
