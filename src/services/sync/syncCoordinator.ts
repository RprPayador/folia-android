import { getSyncConfig, isSyncConfigured, setSyncStatus } from './syncConfig';
import { removeStoredKey } from '../../stores/storagePrimitives';
import { getRemoteState, testSyncConnection } from './syncClient';
import type { SyncProviderConfig } from './syncTypes';
import {
    applySyncedVisualSettings,
    buildSyncedSettingsRecord,
    buildSyncedVisualSettings,
    readSyncableSettingsState,
} from './settingsSnapshot';
import {
    fetchRemoteSyncState,
    fetchRemoteSettingsIfNewer,
    listAllRemoteThemeRecords,
    mergeLocalThemesIntoRecords,
    pushMissingLocalThemesToRemote,
    pushRemoteSettings,
    pushSyncLibraryBundleToRemote,
    restoreLocalThemeCache,
    saveSyncLibraryBundleToLocalCache,
    snapshotLocalThemeCache,
} from './syncRepository';
import { parseSyncLibraryExportBundle } from './syncSchema';
import type { SyncLibraryExportBundle, SyncRemoteState } from './syncTypes';
import { SYNC_SCHEMA_VERSION } from './syncTypes';

// src/services/sync/syncCoordinator.ts
// Coordinates startup theme sync and user-triggered manual sync commands.

const LOCAL_SETTINGS_UPDATED_AT_KEY = 'folia_sync_local_settings_updated_at_v1';
let applyingRemoteSettings = false;
let isSyncingInProgress = false;

const isBrowser = () => typeof window !== 'undefined';

const getLocalSettingsUpdatedAt = () => (
    isBrowser() ? window.localStorage.getItem(LOCAL_SETTINGS_UPDATED_AT_KEY) : null
);

const setLocalSettingsUpdatedAt = (updatedAt: string | null) => {
    if (!isBrowser()) {
        return;
    }
    if (updatedAt === null) {
        removeStoredKey(LOCAL_SETTINGS_UPDATED_AT_KEY);
    } else {
        window.localStorage.setItem(LOCAL_SETTINGS_UPDATED_AT_KEY, updatedAt);
    }
};

const pushCurrentSettings = async () => {
    if (!isSyncConfigured()) {
        return false;
    }

    const updatedAt = new Date().toISOString();
    const record = buildSyncedSettingsRecord(readSyncableSettingsState(), updatedAt);
    const pushed = await pushRemoteSettings(record);
    if (pushed) {
        setLocalSettingsUpdatedAt(updatedAt);
    }
    return pushed;
};

export const initializeSyncCoordinator = () => {
    void syncNow({ syncThemes: true, applyRemoteSettings: false, pushSettings: false });

    return () => {};
};

export const testSyncProviderConnection = async (config: SyncProviderConfig) => {
    const response = await testSyncConnection(config);
    if (!response?.ok) {
        return false;
    }

    return Boolean(await getRemoteState(config));
};

export const pullRemoteVisualSettings = async (remoteState?: SyncRemoteState | null) => {
    if (!isSyncConfigured()) {
        return false;
    }

    const remoteSettings = await fetchRemoteSettingsIfNewer(getLocalSettingsUpdatedAt(), remoteState);
    if (!remoteSettings) {
        return false;
    }

    applyingRemoteSettings = true;
    try {
        applySyncedVisualSettings(readSyncableSettingsState(), remoteSettings.data);
        setLocalSettingsUpdatedAt(remoteSettings.updatedAt);
        return true;
    } finally {
        applyingRemoteSettings = false;
    }
};

export type SyncNowResult = {
    uploadedThemeCount: number;
    downloadedThemeCount: number;
    checkedLocalThemeCount: number;
    diffBucketCount: number;
    skippedRemoteThemeScan: boolean;
    appliedRemoteSettings: boolean;
    pushedLocalSettings: boolean;
};

export const syncNow = async (options: { syncThemes?: boolean; applyRemoteSettings?: boolean; pushSettings?: boolean } = {}): Promise<SyncNowResult | null> => {
    if (isSyncingInProgress) {
        return null;
    }

    const config = getSyncConfig();
    if (!isSyncConfigured(config)) {
        return null;
    }

    isSyncingInProgress = true;
    setSyncStatus({ state: 'syncing', lastError: null });
    try {
        const remoteState = await fetchRemoteSyncState();
        let themeSyncResult = {
            uploadedCount: 0,
            downloadedCount: 0,
            checkedLocalThemeCount: 0,
            diffBucketCount: 0,
            skippedRemoteThemeScan: true,
        };
        if (options.syncThemes ?? true) {
            themeSyncResult = await pushMissingLocalThemesToRemote(remoteState);
        }
        
        let appliedRemoteSettings = false;
        let pushedLocalSettings = false;
        if (options.applyRemoteSettings) {
            appliedRemoteSettings = await pullRemoteVisualSettings(remoteState);
        }
        if (options.pushSettings && !appliedRemoteSettings) {
            pushedLocalSettings = await pushCurrentSettings();
        }
        setSyncStatus({ state: 'success', lastSyncAt: new Date().toISOString(), lastError: null });
        const summary = {
            uploadedThemeCount: themeSyncResult.uploadedCount,
            downloadedThemeCount: themeSyncResult.downloadedCount,
            checkedLocalThemeCount: themeSyncResult.checkedLocalThemeCount,
            diffBucketCount: themeSyncResult.diffBucketCount,
            skippedRemoteThemeScan: themeSyncResult.skippedRemoteThemeScan,
            appliedRemoteSettings,
            pushedLocalSettings,
        };
        console.info('[sync] Sync completed', summary);
        if (summary.downloadedThemeCount > 0 && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('folia-themes-synced'));
        }
        return summary;
    } catch (error) {
        console.error('[sync] Sync failed:', error);
        setSyncStatus({ state: 'error', lastError: error instanceof Error ? error.message : String(error) });
        return null;
    } finally {
        isSyncingInProgress = false;
    }
};

export const exportSyncLibraryBundle = async (): Promise<SyncLibraryExportBundle> => {
    setSyncStatus({ state: 'syncing', lastError: null });
    try {
        const settings = buildSyncedSettingsRecord(readSyncableSettingsState(), new Date().toISOString());
        const themes = await mergeLocalThemesIntoRecords(await listAllRemoteThemeRecords());
        const bundle: SyncLibraryExportBundle = {
            kind: 'folia-sync-export',
            schemaVersion: SYNC_SCHEMA_VERSION,
            exportedAt: new Date().toISOString(),
            settings,
            themes,
        };
        setSyncStatus({ state: 'success', lastSyncAt: bundle.exportedAt, lastError: null });
        console.info('[sync] Export completed', {
            themeCount: bundle.themes.length,
        });
        return bundle;
    } catch (error) {
        setSyncStatus({ state: 'error', lastError: error instanceof Error ? error.message : String(error) });
        throw error;
    }
};

export const isSyncLibraryExportBundle = (value: unknown): value is SyncLibraryExportBundle => (
    parseSyncLibraryExportBundle(value) !== null
);

const parseIsoTimestampMs = (value: string | null | undefined): number | null => {
    if (!value) {
        return null;
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const computeMonotonicImportTimestamp = (
    bundle: SyncLibraryExportBundle,
    localSettingsUpdatedAt: string | null,
    remoteState: SyncRemoteState | null | undefined,
): string => {
    let maxMs = Date.now();
    const candidates: Array<string | null | undefined> = [
        localSettingsUpdatedAt,
        remoteState?.settingsUpdatedAt,
        remoteState?.themesUpdatedAt,
        bundle.settings?.updatedAt,
        ...bundle.themes.map(theme => theme.updatedAt),
    ];
    for (const candidate of candidates) {
        const parsed = parseIsoTimestampMs(candidate);
        if (parsed !== null && parsed > maxMs) {
            maxMs = parsed;
        }
    }
    return new Date(maxMs + 1).toISOString();
};

const withRefreshedImportTimestamp = (
    bundle: SyncLibraryExportBundle,
    updatedAt: string,
): SyncLibraryExportBundle => ({
    ...bundle,
    settings: bundle.settings
        ? { ...bundle.settings, updatedAt }
        : null,
    themes: bundle.themes.map(theme => ({
        ...theme,
        updatedAt,
    })),
});

export const importSyncLibraryBundle = async (
    bundle: unknown,
    options: { pushRemote?: boolean } = {},
) => {
    const validatedBundle = parseSyncLibraryExportBundle(bundle);
    if (!validatedBundle) {
        throw new Error('Invalid Folia sync export');
    }
    if (isSyncingInProgress) {
        throw new Error('Sync operation already in progress');
    }

    const shouldPushRemote = (options.pushRemote ?? true) && isSyncConfigured();
    isSyncingInProgress = true;
    setSyncStatus({ state: 'syncing', lastError: null });
    try {
        const remoteState = shouldPushRemote
            ? await fetchRemoteSyncState()
            : null;
        const refreshedUpdatedAt = computeMonotonicImportTimestamp(
            validatedBundle,
            getLocalSettingsUpdatedAt(),
            remoteState,
        );
        const bundleToImport = withRefreshedImportTimestamp(validatedBundle, refreshedUpdatedAt);

        const previousVisualSettings = bundleToImport.settings
            ? buildSyncedVisualSettings(readSyncableSettingsState())
            : null;
        const previousLocalSettingsUpdatedAt = bundleToImport.settings
            ? getLocalSettingsUpdatedAt()
            : null;
        const previousThemeCacheSnapshot = bundleToImport.settings
            ? await snapshotLocalThemeCache()
            : null;

        // Commit locally first so local failures never pollute remote with higher-timestamp data.
        await saveSyncLibraryBundleToLocalCache(bundleToImport);

        if (bundleToImport.settings) {
            applyingRemoteSettings = true;
            try {
                applySyncedVisualSettings(readSyncableSettingsState(), bundleToImport.settings.data);
                setLocalSettingsUpdatedAt(bundleToImport.settings.updatedAt);
            } catch (error) {
                if (previousVisualSettings) {
                    try {
                        applySyncedVisualSettings(readSyncableSettingsState(), previousVisualSettings);
                        setLocalSettingsUpdatedAt(previousLocalSettingsUpdatedAt);
                    } catch (rollbackError) {
                        console.error('[sync] Failed to rollback visual settings after import error:', rollbackError);
                    }
                }
                if (previousThemeCacheSnapshot) {
                    await restoreLocalThemeCache(previousThemeCacheSnapshot).catch((rollbackError: unknown) => {
                        console.error('[sync] Failed to rollback local theme cache after settings import error:', rollbackError);
                    });
                }
                throw error;
            } finally {
                applyingRemoteSettings = false;
            }
        }

        if (isBrowser()) {
            window.dispatchEvent(new CustomEvent('folia-themes-synced'));
        }

        if (shouldPushRemote) {
            await pushSyncLibraryBundleToRemote(bundleToImport);
        }

        setSyncStatus({ state: 'success', lastSyncAt: new Date().toISOString(), lastError: null });
        console.info('[sync] Import completed', {
            pushedRemote: shouldPushRemote,
            themeCount: bundleToImport.themes.length,
            appliedSettings: Boolean(bundleToImport.settings),
        });
        return true;
    } catch (error) {
        setSyncStatus({ state: 'error', lastError: error instanceof Error ? error.message : String(error) });
        throw error;
    } finally {
        isSyncingInProgress = false;
    }
};
