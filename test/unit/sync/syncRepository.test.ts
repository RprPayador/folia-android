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

    it('uses saveManyToCache once for multi-theme import and restoreLocalThemeCache instead of per-item saveToCache', async () => {
        const themes = Array.from({ length: 20 }, (_, i) => ({
            fingerprint: `netease:id:${300 + i}`,
            theme: makeTheme(`Imported ${i}`),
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

        const { saveSyncLibraryBundleToLocalCache, restoreLocalThemeCache } = await import('@/services/sync/syncRepository');
        await saveSyncLibraryBundleToLocalCache(bundle);

        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache.mock.calls[0][0]).toHaveLength(20);
        expect(dbMocks.saveToCache).not.toHaveBeenCalled();

        dbMocks.saveManyToCache.mockClear();
        await restoreLocalThemeCache({
            entries: themes.map((item, i) => ({ key: `dual_theme_${300 + i}`, data: item.theme, timestamp: 100 + i })),
            registryRecords: [],
            watermark: null,
        });

        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveManyToCache.mock.calls[0][0]).toHaveLength(20);
        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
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

    it('uploads 10 batches with bounded concurrency <= 4, faster than serial sum, and propagates batch errors', async () => {
        const delayMs = 25;
        let inFlight = 0;
        let maxInFlight = 0;

        syncClientMocks.putRemoteThemes.mockImplementation(async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise(resolve => setTimeout(resolve, delayMs));
            inFlight -= 1;
            return { ok: true, savedCount: 100 };
        });

        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: '2026-07-08T00:00:00.000Z',
            settings: null,
            themes: Array.from({ length: 1000 }, (_, i) => ({
                fingerprint: `netease:id:${5000 + i}`,
                theme: makeTheme(`Theme ${i}`),
                updatedAt: '2026-07-08T00:00:00.000Z',
                source: 'manual' as const,
            })),
        };

        const { pushSyncLibraryBundleToRemote } = await import('@/services/sync/syncRepository');
        const startedAt = performance.now();
        await expect(pushSyncLibraryBundleToRemote(bundle)).resolves.toBe(true);
        const elapsedMs = performance.now() - startedAt;

        expect(syncClientMocks.putRemoteThemes).toHaveBeenCalledTimes(10);
        expect(maxInFlight).toBeLessThanOrEqual(4);
        expect(maxInFlight).toBeGreaterThan(1);
        // 10 serial batches would take >= 250ms; with concurrency 4 (3 waves) it takes ~75ms
        expect(elapsedMs).toBeLessThan(delayMs * 10 * 0.75);

        // Error propagation on single batch failure
        let callIndex = 0;
        syncClientMocks.putRemoteThemes.mockImplementation(async () => {
            callIndex += 1;
            const currentCall = callIndex;
            await new Promise(resolve => setTimeout(resolve, 5));
            if (currentCall === 3) {
                throw new Error('Batch 3 failed');
            }
            return { ok: true, savedCount: 100 };
        });

        await expect(pushSyncLibraryBundleToRemote(bundle)).rejects.toThrow('Batch 3 failed');
    });
});

describe('syncRepository batch diff collection, remote download, and bucket fetch concurrency', () => {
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
        syncClientMocks.putRemoteThemes.mockResolvedValue({ ok: true, savedCount: 1 });
    });

    it('collectLocalThemeUploadEntries uses getManyFromCache once and batches aligned registry updates via upsertThemeSyncRecords', async () => {
        const themeSame = makeTheme('Same');
        const themeChanged = makeTheme('Changed Local');
        const themeRemoteOlder = makeTheme('Changed Remote');
        const themeNew = makeTheme('Local Only');

        const localRecords = [
            { fingerprint: 'netease:id:1', cacheKey: 'dual_theme_1', updatedAt: '2026-07-05T00:00:00.000Z', source: 'manual' as const },
            { fingerprint: 'netease:id:2', cacheKey: 'dual_theme_2', updatedAt: '2026-07-05T00:00:00.000Z', source: 'manual' as const },
            { fingerprint: 'netease:id:3', cacheKey: 'dual_theme_3', updatedAt: '2026-07-05T00:00:00.000Z', source: 'edited' as const },
            { fingerprint: 'netease:id:4', cacheKey: 'dual_theme_4', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const },
        ];
        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue(localRecords);
        dbMocks.getManyFromCache.mockResolvedValue(new Map([
            ['dual_theme_1', { key: 'dual_theme_1', data: themeSame, timestamp: 100 }],
            ['dual_theme_2', { key: 'dual_theme_2', data: themeChanged, timestamp: 200 }],
            ['dual_theme_3', { key: 'dual_theme_3', data: themeNew, timestamp: 300 }],
        ]));

        const remoteThemes = [
            // Same content as local, older remote timestamp -> should align metadata, not upload
            { fingerprint: 'netease:id:1', theme: themeSame, updatedAt: '2026-07-02T00:00:00.000Z', source: 'auto' as const },
            // Different content, older remote timestamp -> should upload
            { fingerprint: 'netease:id:2', theme: themeRemoteOlder, updatedAt: '2026-07-02T00:00:00.000Z', source: 'manual' as const },
            // Newer remote timestamp -> filtered out before cache read
            { fingerprint: 'netease:id:4', theme: makeTheme('Newer Remote'), updatedAt: '2026-07-09T00:00:00.000Z', source: 'manual' as const },
        ];

        const { mergeLocalThemesIntoRecords } = await import('@/services/sync/syncRepository');
        const merged = await mergeLocalThemesIntoRecords(remoteThemes);

        expect(dbMocks.getManyFromCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.getManyFromCache).toHaveBeenCalledWith(['dual_theme_1', 'dual_theme_2', 'dual_theme_3']);
        expect(dbMocks.getFromCache).not.toHaveBeenCalled();
        expect(registryMocks.upsertThemeSyncRecords).toHaveBeenCalledTimes(1);
        expect(registryMocks.upsertThemeSyncRecords).toHaveBeenCalledWith([
            {
                fingerprint: 'netease:id:1',
                cacheKey: 'dual_theme_1',
                updatedAt: '2026-07-02T00:00:00.000Z',
                source: 'auto',
            },
        ]);
        expect(registryMocks.upsertThemeSyncRecord).not.toHaveBeenCalled();
        expect(merged.map(item => item.fingerprint)).toEqual(['netease:id:1', 'netease:id:2', 'netease:id:3', 'netease:id:4']);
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

    it('batches remote downloads via saveManyToCache and fetches buckets with bounded concurrency <= 4 in order', async () => {
        const delayMs = 20;
        let inFlight = 0;
        let maxInFlight = 0;

        // 256 diff buckets -> 8 batches of 32
        const remoteBuckets = Array.from({ length: 256 }, (_, bucketId) => ({
            bucketId,
            count: 1,
            hash: String(bucketId + 1),
            updatedAt: '2026-07-08T00:00:00.000Z',
        }));
        syncClientMocks.getRemoteThemeManifest.mockResolvedValue({
            themesUpdatedAt: '2026-07-08T00:00:00.000Z',
            themeCount: 8,
            buckets: remoteBuckets,
        });

        syncClientMocks.getRemoteThemesByBuckets.mockImplementation(async (_cfg: unknown, bucketIds: number[]) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const batchIndex = Math.floor(bucketIds[0] / 32);
            // Reverse latency slightly so later batches finish earlier; result order must still match batch order
            await new Promise(resolve => setTimeout(resolve, delayMs + (7 - batchIndex) * 2));
            inFlight -= 1;
            return [{
                fingerprint: `netease:id:${9000 + batchIndex}`,
                theme: makeTheme(`Remote ${batchIndex}`),
                updatedAt: '2026-07-08T00:00:00.000Z',
                source: 'manual' as const,
            }];
        });

        const { pushMissingLocalThemesToRemote } = await import('@/services/sync/syncRepository');
        const startedAt = performance.now();
        const result = await pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: '2026-07-08T00:00:00.000Z',
            themeCount: 8,
        });
        const elapsedMs = performance.now() - startedAt;

        expect(result.downloadedCount).toBe(8);
        expect(syncClientMocks.getRemoteThemesByBuckets).toHaveBeenCalledTimes(8);
        expect(maxInFlight).toBeLessThanOrEqual(4);
        expect(maxInFlight).toBeGreaterThan(1);
        expect(elapsedMs).toBeLessThan(delayMs * 8 * 0.75);

        expect(dbMocks.saveManyToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveToCache).not.toHaveBeenCalled();
        expect(dbMocks.saveManyToCache.mock.calls[0][0].map((e: { key: string }) => e.key)).toEqual(
            Array.from({ length: 8 }, (_, i) => `dual_theme_${9000 + i}`),
        );
        expect(registryMocks.upsertThemeSyncRecords).toHaveBeenCalledTimes(1);
        expect(registryMocks.upsertThemeSyncRecord).not.toHaveBeenCalled();

        // Error propagation on bucket fetch failure
        syncClientMocks.getRemoteThemesByBuckets.mockRejectedValueOnce(new Error('Bucket fetch failed'));
        await expect(pushMissingLocalThemesToRemote({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: '2026-07-09T00:00:00.000Z',
            themeCount: 8,
        })).rejects.toThrow('Bucket fetch failed');
    });
});
