import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DualTheme } from '@/types';
import { SYNC_SCHEMA_VERSION, type SyncLibraryExportBundle } from '@/services/sync/syncTypes';

// test/unit/sync/syncRepository.test.ts
// Verifies full replacement semantics and rollback behavior for saveSyncLibraryBundleToLocalCache.

const WATERMARK_KEY = 'folia_sync_theme_watermark_v1';

const dbMocks = vi.hoisted(() => ({
    getCacheEntriesByPrefix: vi.fn(),
    getFromCache: vi.fn(),
    removeCacheEntriesByPrefix: vi.fn(),
    saveToCache: vi.fn(),
}));

const registryMocks = vi.hoisted(() => ({
    createLegacyNeteaseThemeSyncRecord: vi.fn(),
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
        dbMocks.removeCacheEntriesByPrefix.mockResolvedValue(undefined);
        dbMocks.saveToCache.mockResolvedValue(undefined);
        registryMocks.getThemeSyncRegistryRecords.mockResolvedValue([]);
        registryMocks.replaceThemeSyncRecords.mockResolvedValue(undefined);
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
        expect(dbMocks.saveToCache).toHaveBeenCalledTimes(1);
        expect(dbMocks.saveToCache).toHaveBeenCalledWith('dual_theme_123', expect.any(Object));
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

        expect(dbMocks.saveToCache).toHaveBeenLastCalledWith('dual_theme_77', oldTheme);
        expect(registryMocks.replaceThemeSyncRecords).toHaveBeenLastCalledWith(oldRegistry);
        expect(JSON.parse(localStorage.getItem(WATERMARK_KEY) ?? 'null')).toEqual(oldWatermark);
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
});
