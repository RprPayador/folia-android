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

    it('commits local cache & settings first, dispatches folia-themes-synced, and then pushes remote with refreshed monotonic timestamp', async () => {
        const callOrder: string[] = [];
        repoMocks.fetchRemoteSyncState.mockImplementation(async () => {
            callOrder.push('fetchRemoteState');
            return {
                schemaVersion: SYNC_SCHEMA_VERSION,
                settingsUpdatedAt: '2026-07-09T00:00:00.000Z',
                themesUpdatedAt: '2026-07-09T00:00:00.000Z',
                themeCount: 1,
            };
        });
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

        const inputBundle = createBundle(true);
        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(inputBundle, { pushRemote: true })).resolves.toBe(true);

        expect(callOrder).toEqual(['fetchRemoteState', 'saveLocal', 'applySettings', 'event:folia-themes-synced', 'pushRemote']);
        const pushedBundle = repoMocks.pushSyncLibraryBundleToRemote.mock.calls[0]?.[0] as SyncLibraryExportBundle;
        const savedBundle = repoMocks.saveSyncLibraryBundleToLocalCache.mock.calls[0]?.[0] as SyncLibraryExportBundle;
        expect(pushedBundle.settings?.updatedAt).toBeDefined();
        const refreshedAt = pushedBundle.settings?.updatedAt ?? '';
        expect(Date.parse(refreshedAt)).toBeGreaterThan(Date.parse('2026-07-09T00:00:00.000Z'));
        expect(pushedBundle.themes[0]?.updatedAt).toBe(refreshedAt);
        expect(savedBundle).toEqual(pushedBundle);
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(refreshedAt);
        // Caller's original backup object must remain untouched.
        expect(inputBundle.settings?.updatedAt).toBe('2026-07-08T00:00:00.000Z');
        expect(inputBundle.themes[0]?.updatedAt).toBe('2026-07-08T00:00:00.000Z');
        expect(syncConfigMocks.setSyncStatus).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'success', lastError: null }));
    });

    it('beats remote LWW even with clock skew and prevents subsequent syncNow from overwriting local settings', async () => {
        const futureRemoteSettingsAt = new Date(Date.now() + 60_000).toISOString();
        const futureRemoteThemesAt = new Date(Date.now() + 120_000).toISOString();
        const expectedMinMs = Date.parse(futureRemoteThemesAt) + 1;

        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, '2026-07-01T00:00:00.000Z');
        repoMocks.fetchRemoteSyncState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: futureRemoteSettingsAt,
            themesUpdatedAt: futureRemoteThemesAt,
            themeCount: 2,
        });

        const { importSyncLibraryBundle, syncNow } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: true })).resolves.toBe(true);

        const pushedBundle = repoMocks.pushSyncLibraryBundleToRemote.mock.calls[0]?.[0] as SyncLibraryExportBundle;
        const refreshedAt = pushedBundle.settings?.updatedAt ?? '';
        expect(Date.parse(refreshedAt)).toBeGreaterThanOrEqual(expectedMinMs);
        expect(pushedBundle.themes[0]?.updatedAt).toBe(refreshedAt);
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(refreshedAt);

        // Subsequent sync sees remote state now at refreshedAt; fetchRemoteSettingsIfNewer returns null.
        repoMocks.fetchRemoteSyncState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: refreshedAt,
            themesUpdatedAt: refreshedAt,
            themeCount: 1,
        });
        repoMocks.pushMissingLocalThemesToRemote.mockResolvedValueOnce({
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: 1,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        });
        repoMocks.fetchRemoteSettingsIfNewer.mockImplementationOnce(async (localAt: string | null, state: { settingsUpdatedAt: string | null } | null) => (
            state?.settingsUpdatedAt && localAt && Date.parse(state.settingsUpdatedAt) > Date.parse(localAt)
                ? { schemaVersion: SYNC_SCHEMA_VERSION, updatedAt: state.settingsUpdatedAt, data: { visualizerMode: 'classic' } }
                : null
        ));
        settingsMocks.applySyncedVisualSettings.mockClear();

        const syncResult = await syncNow({ applyRemoteSettings: true, syncThemes: true });
        expect(syncResult?.appliedRemoteSettings).toBe(false);
        expect(settingsMocks.applySyncedVisualSettings).not.toHaveBeenCalled();
    });

    it('preserves committed local state and records error status when remote push fails mid-flight so subsequent syncNow converges without overwriting local', async () => {
        const previousLocalAt = '2026-07-01T00:00:00.000Z';
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, previousLocalAt);
        repoMocks.fetchRemoteSyncState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: '2026-07-02T00:00:00.000Z',
            themesUpdatedAt: '2026-07-02T00:00:00.000Z',
            themeCount: 1,
        });
        repoMocks.pushSyncLibraryBundleToRemote.mockRejectedValueOnce(new Error('Network timeout on batch 2'));

        const { importSyncLibraryBundle, syncNow } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: true })).rejects.toThrow('Network timeout on batch 2');

        expect(repoMocks.saveSyncLibraryBundleToLocalCache).toHaveBeenCalledTimes(1);
        expect(settingsMocks.applySyncedVisualSettings).toHaveBeenCalledTimes(1);
        expect(repoMocks.restoreLocalThemeCache).not.toHaveBeenCalled();
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        expect((dispatchEvent.mock.calls[0]?.[0] as Event).type).toBe('folia-themes-synced');

        const committedBundle = repoMocks.saveSyncLibraryBundleToLocalCache.mock.calls[0]?.[0] as SyncLibraryExportBundle;
        const refreshedAt = committedBundle.settings?.updatedAt ?? '';
        expect(Date.parse(refreshedAt)).toBeGreaterThan(Date.parse('2026-07-02T00:00:00.000Z'));
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(refreshedAt);
        expect(syncConfigMocks.setSyncStatus).toHaveBeenLastCalledWith({
            state: 'error',
            lastError: 'Network timeout on batch 2',
        });

        // Subsequent sync sees partial remote data at <= refreshedAt, does not overwrite local, and uploads remaining themes.
        repoMocks.fetchRemoteSyncState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: refreshedAt,
            themesUpdatedAt: refreshedAt,
            themeCount: 1,
        });
        repoMocks.pushMissingLocalThemesToRemote.mockResolvedValueOnce({
            uploadedCount: 1,
            downloadedCount: 0,
            checkedLocalThemeCount: 1,
            diffBucketCount: 1,
            skippedRemoteThemeScan: false,
        });
        repoMocks.fetchRemoteSettingsIfNewer.mockImplementationOnce(async (localAt: string | null, state: { settingsUpdatedAt: string | null } | null) => (
            state?.settingsUpdatedAt && localAt && Date.parse(state.settingsUpdatedAt) > Date.parse(localAt)
                ? { schemaVersion: SYNC_SCHEMA_VERSION, updatedAt: state.settingsUpdatedAt, data: { visualizerMode: 'classic' } }
                : null
        ));
        settingsMocks.applySyncedVisualSettings.mockClear();

        const syncResult = await syncNow({ applyRemoteSettings: true, syncThemes: true });
        expect(syncResult).toMatchObject({
            uploadedThemeCount: 1,
            downloadedThemeCount: 0,
            appliedRemoteSettings: false,
        });
        expect(settingsMocks.applySyncedVisualSettings).not.toHaveBeenCalled();
    });

    it('leaves local state untouched when fetching remote state fails before push', async () => {
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, '2026-07-01T00:00:00.000Z');
        repoMocks.fetchRemoteSyncState.mockRejectedValueOnce(new Error('Network unavailable'));

        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: true })).rejects.toThrow('Network unavailable');

        expect(repoMocks.pushSyncLibraryBundleToRemote).not.toHaveBeenCalled();
        expect(repoMocks.saveSyncLibraryBundleToLocalCache).not.toHaveBeenCalled();
        expect(settingsMocks.applySyncedVisualSettings).not.toHaveBeenCalled();
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe('2026-07-01T00:00:00.000Z');
    });

    it('performs local-only import without remote calls, refreshes local timestamps, and still dispatches folia-themes-synced when pushRemote is false', async () => {
        const previousLocalAt = '2026-07-09T12:00:00.000Z';
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, previousLocalAt);
        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: false })).resolves.toBe(true);

        expect(repoMocks.fetchRemoteSyncState).not.toHaveBeenCalled();
        expect(repoMocks.pushSyncLibraryBundleToRemote).not.toHaveBeenCalled();
        expect(repoMocks.saveSyncLibraryBundleToLocalCache).toHaveBeenCalledTimes(1);
        const savedBundle = repoMocks.saveSyncLibraryBundleToLocalCache.mock.calls[0]?.[0] as SyncLibraryExportBundle;
        const refreshedAt = savedBundle.settings?.updatedAt ?? '';
        expect(Date.parse(refreshedAt)).toBeGreaterThan(Date.parse(previousLocalAt));
        expect(savedBundle.themes[0]?.updatedAt).toBe(refreshedAt);
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(refreshedAt);
        expect(settingsMocks.applySyncedVisualSettings).toHaveBeenCalledTimes(1);
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        expect((dispatchEvent.mock.calls[0]?.[0] as Event).type).toBe('folia-themes-synced');
    });

    it('does not push to remote when saving local theme cache fails', async () => {
        const previousLocalAt = '2026-07-01T00:00:00.000Z';
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, previousLocalAt);
        repoMocks.fetchRemoteSyncState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: '2026-07-02T00:00:00.000Z',
            themesUpdatedAt: '2026-07-02T00:00:00.000Z',
            themeCount: 1,
        });
        repoMocks.saveSyncLibraryBundleToLocalCache.mockRejectedValueOnce(new Error('IndexedDB write failed'));

        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: true })).rejects.toThrow('IndexedDB write failed');

        expect(repoMocks.pushSyncLibraryBundleToRemote).not.toHaveBeenCalled();
        expect(settingsMocks.applySyncedVisualSettings).not.toHaveBeenCalled();
        expect(dispatchEvent).not.toHaveBeenCalled();
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(previousLocalAt);
        expect(syncConfigMocks.setSyncStatus).toHaveBeenLastCalledWith({
            state: 'error',
            lastError: 'IndexedDB write failed',
        });
    });

    it('rolls back visual settings, timestamp, and theme cache without pushing remote if applying settings throws', async () => {
        const previousSnapshot = {
            entries: [],
            registryRecords: [{ fingerprint: 'netease:id:1', cacheKey: 'dual_theme_1', updatedAt: '2026-07-01T00:00:00.000Z', source: 'manual' as const }],
            watermark: null,
        };
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, '2026-07-01T00:00:00.000Z');
        repoMocks.fetchRemoteSyncState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: '2026-07-02T00:00:00.000Z',
            themesUpdatedAt: '2026-07-02T00:00:00.000Z',
            themeCount: 1,
        });
        repoMocks.snapshotLocalThemeCache.mockResolvedValue(previousSnapshot);
        settingsMocks.buildSyncedVisualSettings.mockReturnValue({ visualizerMode: 'classic' });
        settingsMocks.applySyncedVisualSettings
            .mockImplementationOnce(() => {
                throw new Error('Settings store write failed');
            })
            .mockImplementationOnce(() => undefined);

        const { importSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(importSyncLibraryBundle(createBundle(true), { pushRemote: true })).rejects.toThrow('Settings store write failed');

        expect(repoMocks.pushSyncLibraryBundleToRemote).not.toHaveBeenCalled();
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

describe('syncCoordinator syncNow settings timestamp and push ordering', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;
    let dispatchEvent: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        dispatchEvent = vi.fn();
        vi.stubGlobal('window', { localStorage, dispatchEvent });
        vi.stubGlobal('localStorage', localStorage);

        syncConfigMocks.isSyncConfigured.mockReturnValue(true);
        repoMocks.fetchRemoteSyncState.mockResolvedValue({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: null,
            themeCount: 0,
        });
        repoMocks.fetchRemoteSettingsIfNewer.mockResolvedValue(null);
        settingsMocks.buildSyncedSettingsRecord.mockImplementation((_state: unknown, updatedAt: string) => ({
            schemaVersion: SYNC_SCHEMA_VERSION,
            updatedAt,
            data: { visualizerMode: 'classic' },
        }));
    });

    it('keeps local settings updatedAt untouched when remote push throws or returns false', async () => {
        const previousUpdatedAt = '2026-07-01T00:00:00.000Z';
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, previousUpdatedAt);

        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        repoMocks.pushRemoteSettings.mockRejectedValueOnce(new Error('Network timeout'));

        const { syncNow } = await import('@/services/sync/syncCoordinator');
        await expect(syncNow({ syncThemes: false, applyRemoteSettings: false, pushSettings: true })).resolves.toBeNull();
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(previousUpdatedAt);

        repoMocks.pushRemoteSettings.mockResolvedValueOnce(false);
        const falsePushResult = await syncNow({ syncThemes: false, applyRemoteSettings: false, pushSettings: true });
        expect(falsePushResult?.pushedLocalSettings).toBe(false);
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(previousUpdatedAt);
        errorSpy.mockRestore();
    });

    it('commits local settings updatedAt only after remote push succeeds', async () => {
        const previousUpdatedAt = '2026-07-01T00:00:00.000Z';
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, previousUpdatedAt);

        let updatedAtDuringPush: string | null = null;
        repoMocks.pushRemoteSettings.mockImplementationOnce(async () => {
            updatedAtDuringPush = localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY);
            return true;
        });

        const { syncNow } = await import('@/services/sync/syncCoordinator');
        const result = await syncNow({ syncThemes: false, applyRemoteSettings: false, pushSettings: true });

        expect(result?.pushedLocalSettings).toBe(true);
        expect(updatedAtDuringPush).toBe(previousUpdatedAt);
        const committedUpdatedAt = localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY);
        expect(committedUpdatedAt).not.toBeNull();
        expect(committedUpdatedAt).not.toBe(previousUpdatedAt);
    });

    it('pulls newer remote settings after an earlier failed push and skips pushing them back', async () => {
        const previousUpdatedAt = '2026-07-01T00:00:00.000Z';
        const remoteUpdatedAt = '2026-07-08T12:00:00.000Z';
        localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, previousUpdatedAt);

        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        repoMocks.pushRemoteSettings.mockRejectedValueOnce(new Error('401 Unauthorized'));

        const { syncNow } = await import('@/services/sync/syncCoordinator');
        await expect(syncNow({ syncThemes: false, applyRemoteSettings: true, pushSettings: true })).resolves.toBeNull();
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(previousUpdatedAt);
        errorSpy.mockRestore();

        // Next sync sees remote has newer settings, applies them, and does not push back over remote.
        const remoteRecord = {
            schemaVersion: SYNC_SCHEMA_VERSION,
            updatedAt: remoteUpdatedAt,
            data: { visualizerMode: 'monet' },
        };
        repoMocks.fetchRemoteSyncState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: remoteUpdatedAt,
            themesUpdatedAt: null,
            themeCount: 0,
        });
        repoMocks.fetchRemoteSettingsIfNewer.mockImplementationOnce(async (localUpdatedAt: string | null) => (
            localUpdatedAt === previousUpdatedAt ? remoteRecord : null
        ));
        repoMocks.pushRemoteSettings.mockClear();

        const recovered = await syncNow({ syncThemes: false, applyRemoteSettings: true, pushSettings: true });
        expect(recovered).toMatchObject({
            appliedRemoteSettings: true,
            pushedLocalSettings: false,
        });
        expect(settingsMocks.applySyncedVisualSettings).toHaveBeenCalledWith({ mockState: true }, remoteRecord.data);
        expect(localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY)).toBe(remoteUpdatedAt);
        expect(repoMocks.pushRemoteSettings).not.toHaveBeenCalled();
    });

    it('dispatches folia-themes-synced only when downloadedThemeCount > 0', async () => {
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        repoMocks.pushMissingLocalThemesToRemote.mockResolvedValueOnce({
            uploadedCount: 1,
            downloadedCount: 2,
            checkedLocalThemeCount: 3,
            diffBucketCount: 1,
            skippedRemoteThemeScan: false,
        });

        const { syncNow } = await import('@/services/sync/syncCoordinator');
        const withDownloads = await syncNow({ syncThemes: true });

        expect(withDownloads?.downloadedThemeCount).toBe(2);
        expect(dispatchEvent).toHaveBeenCalledTimes(1);
        expect((dispatchEvent.mock.calls[0]?.[0] as Event).type).toBe('folia-themes-synced');

        dispatchEvent.mockClear();
        repoMocks.pushMissingLocalThemesToRemote.mockResolvedValueOnce({
            uploadedCount: 1,
            downloadedCount: 0,
            checkedLocalThemeCount: 3,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        });

        const withoutDownloads = await syncNow({ syncThemes: true });
        expect(withoutDownloads?.downloadedThemeCount).toBe(0);
        expect(dispatchEvent).not.toHaveBeenCalled();
        infoSpy.mockRestore();
    });

    it('returns null without updating status when sync is not configured', async () => {
        syncConfigMocks.isSyncConfigured.mockReturnValue(false);

        const { syncNow } = await import('@/services/sync/syncCoordinator');
        await expect(syncNow({ syncThemes: true })).resolves.toBeNull();

        expect(syncConfigMocks.setSyncStatus).not.toHaveBeenCalled();
        expect(repoMocks.fetchRemoteSyncState).not.toHaveBeenCalled();
        expect(dispatchEvent).not.toHaveBeenCalled();
    });

    it('records error status and releases the sync mutex when syncNow throws', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        repoMocks.fetchRemoteSyncState
            .mockRejectedValueOnce(new Error('Sync server unreachable'))
            .mockResolvedValueOnce({
                schemaVersion: SYNC_SCHEMA_VERSION,
                settingsUpdatedAt: null,
                themesUpdatedAt: null,
                themeCount: 0,
            });
        repoMocks.pushMissingLocalThemesToRemote.mockResolvedValueOnce({
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: 0,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        });

        const { syncNow } = await import('@/services/sync/syncCoordinator');
        await expect(syncNow({ syncThemes: true })).resolves.toBeNull();
        expect(syncConfigMocks.setSyncStatus).toHaveBeenLastCalledWith({
            state: 'error',
            lastError: 'Sync server unreachable',
        });

        const retryResult = await syncNow({ syncThemes: true });
        expect(retryResult).not.toBeNull();
        expect(syncConfigMocks.setSyncStatus).toHaveBeenLastCalledWith(expect.objectContaining({
            state: 'success',
            lastError: null,
        }));
        errorSpy.mockRestore();
        infoSpy.mockRestore();
    });
});

describe('syncCoordinator testSyncProviderConnection and exportSyncLibraryBundle', () => {
    let localStorage: ReturnType<typeof createLocalStorageMock>;
    let dispatchEvent: ReturnType<typeof vi.fn>;

    const providerConfig = {
        provider: 'sync-server' as const,
        enabled: true,
        workerBaseUrl: 'https://sync.example.com',
        authToken: 'secret-token',
    };

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage = createLocalStorageMock();
        dispatchEvent = vi.fn();
        vi.stubGlobal('window', { localStorage, dispatchEvent });
        vi.stubGlobal('localStorage', localStorage);
    });

    it('returns true in testSyncProviderConnection when health is ok and remote state exists', async () => {
        syncClientMocks.testSyncConnection.mockResolvedValueOnce({ ok: true, schemaVersion: SYNC_SCHEMA_VERSION });
        syncClientMocks.getRemoteState.mockResolvedValueOnce({
            schemaVersion: SYNC_SCHEMA_VERSION,
            settingsUpdatedAt: null,
            themesUpdatedAt: null,
            themeCount: 0,
        });

        const { testSyncProviderConnection } = await import('@/services/sync/syncCoordinator');
        await expect(testSyncProviderConnection(providerConfig)).resolves.toBe(true);
        expect(syncClientMocks.getRemoteState).toHaveBeenCalledWith(providerConfig);
    });

    it('returns false in testSyncProviderConnection when health is not ok or null, or when remote state is null', async () => {
        const { testSyncProviderConnection } = await import('@/services/sync/syncCoordinator');

        syncClientMocks.testSyncConnection.mockResolvedValueOnce({ ok: false });
        await expect(testSyncProviderConnection(providerConfig)).resolves.toBe(false);
        expect(syncClientMocks.getRemoteState).not.toHaveBeenCalled();

        syncClientMocks.testSyncConnection.mockResolvedValueOnce(null);
        await expect(testSyncProviderConnection(providerConfig)).resolves.toBe(false);
        expect(syncClientMocks.getRemoteState).not.toHaveBeenCalled();

        syncClientMocks.testSyncConnection.mockResolvedValueOnce({ ok: true });
        syncClientMocks.getRemoteState.mockResolvedValueOnce(null);
        await expect(testSyncProviderConnection(providerConfig)).resolves.toBe(false);
        expect(syncClientMocks.getRemoteState).toHaveBeenCalledTimes(1);
    });

    it('exports merged library bundle and transitions sync status from syncing to success', async () => {
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        const sampleBundle = createBundle(true);
        const remoteThemes = sampleBundle.themes;
        settingsMocks.buildSyncedSettingsRecord.mockImplementation((_state: unknown, updatedAt: string) => ({
            schemaVersion: SYNC_SCHEMA_VERSION,
            updatedAt,
            data: { visualizerMode: 'monet' },
        }));
        repoMocks.listAllRemoteThemeRecords.mockResolvedValueOnce(remoteThemes);
        repoMocks.mergeLocalThemesIntoRecords.mockResolvedValueOnce(remoteThemes);

        const { exportSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        const exported = await exportSyncLibraryBundle();

        expect(exported.kind).toBe('folia-sync-export');
        expect(exported.schemaVersion).toBe(SYNC_SCHEMA_VERSION);
        expect(exported.settings?.data).toEqual({ visualizerMode: 'monet' });
        expect(exported.themes).toEqual(remoteThemes);
        expect(repoMocks.mergeLocalThemesIntoRecords).toHaveBeenCalledWith(remoteThemes);
        expect(syncConfigMocks.setSyncStatus).toHaveBeenNthCalledWith(1, {
            state: 'syncing',
            lastError: null,
        });
        expect(syncConfigMocks.setSyncStatus).toHaveBeenNthCalledWith(2, {
            state: 'success',
            lastSyncAt: exported.exportedAt,
            lastError: null,
        });
        infoSpy.mockRestore();
    });

    it('writes error status and rethrows when exportSyncLibraryBundle fails', async () => {
        settingsMocks.buildSyncedSettingsRecord.mockImplementation((_state: unknown, updatedAt: string) => ({
            schemaVersion: SYNC_SCHEMA_VERSION,
            updatedAt,
            data: { visualizerMode: 'classic' },
        }));
        repoMocks.listAllRemoteThemeRecords.mockRejectedValueOnce(new Error('Export read failed'));

        const { exportSyncLibraryBundle } = await import('@/services/sync/syncCoordinator');
        await expect(exportSyncLibraryBundle()).rejects.toThrow('Export read failed');

        expect(syncConfigMocks.setSyncStatus).toHaveBeenNthCalledWith(1, {
            state: 'syncing',
            lastError: null,
        });
        expect(syncConfigMocks.setSyncStatus).toHaveBeenNthCalledWith(2, {
            state: 'error',
            lastError: 'Export read failed',
        });
    });
});
