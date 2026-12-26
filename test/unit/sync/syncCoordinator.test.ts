import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNC_SCHEMA_VERSION, type SyncLibraryExportBundle } from '@/services/sync/syncTypes';

// test/unit/sync/syncCoordinator.test.ts
// Verifies importSyncLibraryBundle transactional ordering, rollback, mutex protection, and theme refresh event dispatch.

const LOCAL_SETTINGS_UPDATED_AT_KEY = 'folia_sync_local_settings_updated_at_v1';

const syncConfigMocks = vi.hoisted(() => ({
    getSyncConfig: vi.fn(() => ({
        provider: 'r2',
        enabled: true,
        workerBaseUrl: 'https://sync.example.com',
        authToken: 'secret-token',
    })),
    isSyncConfigured: vi.fn(() => true),
    setSyncStatus: vi.fn(),
}));

const syncClientMocks = vi.hoisted(() => ({
    getRemoteState: vi.fn(),
    testSyncConnection: vi.fn(),
}));

const settingsMocks = vi.hoisted(() => ({
    readSyncableSettingsState: vi.fn(() => ({ mockState: true })),
    buildSyncedVisualSettings: vi.fn(() => ({ visualizerMode: 'classic' })),
    buildSyncedSettingsRecord: vi.fn(),
    applySyncedVisualSettings: vi.fn(),
}));

const repoMocks = vi.hoisted(() => ({
    fetchRemoteSyncState: vi.fn(),
    fetchRemoteSettingsIfNewer: vi.fn(),
    listAllRemoteThemeRecords: vi.fn(),
    mergeLocalThemesIntoRecords: vi.fn(),
    pushMissingLocalThemesToRemote: vi.fn(),
    pushRemoteSettings: vi.fn(),
    pushSyncLibraryBundleToRemote: vi.fn(),
    restoreLocalThemeCache: vi.fn(),
    saveSyncLibraryBundleToLocalCache: vi.fn(),
    snapshotLocalThemeCache: vi.fn(),
}));

vi.mock('@/services/sync/syncConfig', () => syncConfigMocks);
vi.mock('@/services/sync/syncClient', () => syncClientMocks);
vi.mock('@/services/sync/settingsSnapshot', () => settingsMocks);
vi.mock('@/services/sync/syncRepository', () => repoMocks);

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

const createBundle = (withSettings = true): SyncLibraryExportBundle => ({
    kind: 'folia-sync-export',
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: '2026-07-08T00:00:00.000Z',
    settings: withSettings ? {
        schemaVersion: SYNC_SCHEMA_VERSION,
        updatedAt: '2026-07-08T00:00:00.000Z',
        data: { visualizerMode: 'monet' },
    } : null,
    themes: [{
        fingerprint: 'netease:id:123',
        theme: {
            light: { name: 'Light', backgroundColor: '#ffffff', primaryColor: '#111111', secondaryColor: '#333333', accentColor: '#555555', fontStyle: 'sans', animationIntensity: 'normal' },
            dark: { name: 'Dark', backgroundColor: '#111111', primaryColor: '#ffffff', secondaryColor: '#dddddd', accentColor: '#aaaaaa', fontStyle: 'sans', animationIntensity: 'normal' },
        },
        updatedAt: '2026-07-08T00:00:00.000Z',
        source: 'manual',
    }],
});

describe('syncCoordinator importSyncLibraryBundle', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;
    let dispatchEvent: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        dispatchEvent = vi.fn();
        vi.stubGlobal('window', { localStorage, dispatchEvent });
        vi.stubGlobal('localStorage', localStorage);

        repoMocks.pushSyncLibraryBundleToRemote.mockResolvedValue(true);
        repoMocks.saveSyncLibraryBundleToLocalCache.mockResolvedValue(undefined);
        repoMocks.snapshotLocalThemeCache.mockResolvedValue({
            entries: [],
            registryRecords: [],
            watermark: null,
        });
        repoMocks.restoreLocalThemeCache.mockResolvedValue(undefined);
    });

    it('pushes remote first, writes local cache & settings, and dispatches folia-themes-synced', async () => {
        const callOrder: string[] = [];
        repoMocks.pushSyncLibraryBundleToRemote.mockImplementation(async () => {
            callOrder.push('pushRemote');
            return true;
        });
        repoMocks.saveSyncLibraryBundleToLocalCache.mockImplementation(async () => {
            callOrder.push('saveLocal');
        });
        settingsMocks.applySyncedVisualSettings.mockImplementation(() => {
            callOrder.push('applySettings');
        });
        dispatchEvent.mockImplementation((event: Event) => {
            callOrder.push(`event:${event.type}`);
        });

        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: true })).resolves.toBe(true);

        expect(callOrder).toEqual(['pushRemote', 'saveLocal', 'applySettings', 'event:folia-themes-synced']);
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe('2026-07-08T00:00:00.000Z');
        expect(syncConfigMocks.setSyncStatus).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'success', lastError: null }));
    });

    it('leaves local cache, visual settings, and timestamp untouched when remote push fails', async () => {
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, '2026-07-01T00:00:00.000Z');
        repoMocks.pushSyncLibraryBundleToRemote.mockRejectedValue(new Error('401 Unauthorized'));

        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: true })).rejects.toThrow('401 Unauthorized');

        expect(repoMocks.saveSyncLibraryBundleToLocalCache).not.toHaveBeenCalled();
        expect(settingsMocks.applySyncedVisualSettings).not.toHaveBeenCalled();
        expect(dispatchEvent).not.toHaveBeenCalled();
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe('2026-07-01T00:00:00.000Z');
        expect(syncConfigMocks.setSyncStatus).toHaveBeenLastCalledWith({
            state: 'error',
            lastError: '401 Unauthorized',
        });
    });

    it('performs local-only import without remote calls and still dispatches folia-themes-synced when pushRemote is false', async () => {
        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: false })).resolves.toBe(true);

        expect(repoMocks.pushSyncLibraryBundleToRemote).not.toHaveBeenCalled();
        expect(repoMocks.saveSyncLibraryBundleToLocalCache).toHaveBeenCalledTimes(1);
        expect(settingsMocks.applySyncedVisualSettings).toHaveBeenCalledTimes(1);
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        expect((dispatchEvent.mock.calls[0]?.[0] as Event).type).toBe('folia-themes-synced');
    });

    it('rolls back visual settings, timestamp, and theme cache if applying settings throws', async () => {
        const previousSnapshot = {
            entries: [],
            registryRecords: [{ fingerprint: 'netease:id:1', cacheKey: 'dual_theme_1', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const }],
            watermark: null,
        };
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, '2026-07-01T00:00:00.000Z');
        repoMocks.snapshotLocalThemeCache.mockResolvedValue(previousSnapshot);
        settingsMocks.buildSyncedVisualSettings.mockReturnValue({ visualizerMode: 'classic' });
        settingsMocks.applySyncedVisualSettings
            .mockImplementationOnce(() => {
                throw new Error('Settings store write failed');
            })
            .mockImplementationOnce(() => undefined);

        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: false })).rejects.toThrow('Settings store write failed');

        expect(settingsMocks.applySyncedVisualSettings).toHaveBeenNthCalledWith(2, { mockState: true }, { visualizerMode: 'classic' });
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe('2026-07-01T00:00:00.000Z');
        expect(repoMocks.restoreLocalThemeCache).toHaveBeenCalledWith(previousSnapshot);
        expect(dispatchEvent).not.toHaveBeenCalled();
    });

    it('shares the sync mutex with syncNow to prevent concurrent sync and import', async () => {
        let resolveRemoteState: (value: unknown) => void = () => undefined;
        repoMocks.fetchRemoteSyncState.mockImplementation(() => new Promise((resolve) => {
            resolveRemoteState = resolve;
        }));
        repoMocks.pushMissingLocalThemesToRemote.mockResolvedValue({
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: 0,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        });

        const { importSyncLibraryBundle, syncNow } = await import('@/services/sync/syncCoordinator');
        const syncPromise = syncNow({ syncThemes: true });

        await expect(importSyncLibraryBundle(createBundle(false), { pushRemote: false })).rejects.toThrow('Sync operation already in progress');

        resolveRemoteState({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: null,
            themeCount: 0,
        });
        await syncPromise;

        await expect(importSyncLibraryBundle(createBundle(false), { pushRemote: false })).resolves.toBe(true);
    });
});
