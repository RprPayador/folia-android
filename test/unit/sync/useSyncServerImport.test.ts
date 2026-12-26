// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNC_PROVIDER, SYNC_SCHEMA_VERSION, type SyncLibraryExportBundle, type SyncProviderConfig } from '@/services/sync/syncTypes';

// test/unit/sync/useSyncServerImport.test.ts
// Verifies that useSyncServer().confirmImport() persists dirty sync draft config before importing
// and computes pushRemote from the persisted configuration.

const mocks = vi.hoisted(() => {
    let storedConfig: SyncProviderConfig = {
        provider: 'sync-server',
        enabled: false,
        workerBaseUrl: '',
        authToken: '',
    };
    const configListeners = new Set<() => void>();
    const statusListeners = new Set<() => void>();
    let currentStatus: { state: 'idle' | 'syncing' | 'success' | 'error'; lastSyncAt: string | null; lastError: string | null } = {
        state: 'idle',
        lastSyncAt: null,
        lastError: null,
    };

    const reset = (initialConfig?: Partial<SyncProviderConfig>) => {
        storedConfig = {
            provider: 'sync-server',
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
            ...initialConfig,
        };
        currentStatus = { state: 'idle', lastSyncAt: null, lastError: null };
        configListeners.clear();
        statusListeners.clear();
    };

    const getSyncConfig = vi.fn(() => ({ ...storedConfig }));
    const defaultSaveSyncConfig = (next: SyncProviderConfig) => {
        storedConfig = {
            provider: 'sync-server',
            enabled: next.enabled,
            workerBaseUrl: next.workerBaseUrl.trim().replace(/\/+$/, ''),
            authToken: next.authToken.trim(),
        };
        configListeners.forEach(listener => listener());
    };
    const saveSyncConfig = vi.fn(defaultSaveSyncConfig);
    const setSyncStatus = vi.fn((patch: Partial<typeof currentStatus>) => {
        currentStatus = { ...currentStatus, ...patch };
        statusListeners.forEach(listener => listener());
    });

    const resetMocks = (initialConfig?: Partial<SyncProviderConfig>) => {
        reset(initialConfig);
        getSyncConfig.mockReset().mockImplementation(() => ({ ...storedConfig }));
        saveSyncConfig.mockReset().mockImplementation(defaultSaveSyncConfig);
    };

    return {
        reset: resetMocks,
        getSyncConfig,
        saveSyncConfig,
        subscribeSyncConfig: vi.fn((listener: () => void) => {
            configListeners.add(listener);
            return () => {
                configListeners.delete(listener);
            };
        }),
        getSyncStatus: vi.fn(() => currentStatus),
        setSyncStatus,
        subscribeSyncStatus: vi.fn((listener: () => void) => {
            statusListeners.add(listener);
            return () => {
                statusListeners.delete(listener);
            };
        }),
        importSyncLibraryBundle: vi.fn(),
        readSyncLibraryZipFile: vi.fn(),
    };
});

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

vi.mock('@/services/sync/syncConfig', () => ({
    getSyncConfig: mocks.getSyncConfig,
    getSyncStatus: mocks.getSyncStatus,
    saveSyncConfig: mocks.saveSyncConfig,
    setSyncStatus: mocks.setSyncStatus,
    subscribeSyncConfig: mocks.subscribeSyncConfig,
    subscribeSyncStatus: mocks.subscribeSyncStatus,
}));

vi.mock('@/services/sync/syncCoordinator', () => ({
    exportSyncLibraryBundle: vi.fn(),
    importSyncLibraryBundle: mocks.importSyncLibraryBundle,
    isSyncLibraryExportBundle: vi.fn(() => true),
    syncNow: vi.fn(),
    testSyncProviderConnection: vi.fn(),
}));

vi.mock('@/services/sync/syncArchive', () => ({
    createSyncLibraryZipBlob: vi.fn(),
    readSyncLibraryZipFile: mocks.readSyncLibraryZipFile,
}));

vi.mock('@/utils/system/fileExport', () => ({
    exportBlobFile: vi.fn(),
}));

import { useSyncServer } from '@/components/modal/settings/pages/integration/useSyncServer';

const sampleBundle: SyncLibraryExportBundle = {
    kind: 'folia-sync-export',
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: '2026-07-08T00:00:00.000Z',
    settings: null,
    themes: [],
};

describe('useSyncServer confirmImport', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latestHook: ReturnType<typeof useSyncServer> | null = null;

    const Harness = () => {
        latestHook = useSyncServer();
        return null;
    };

    const mountHarness = async () => {
        await act(async () => {
            root.render(createElement(Harness));
        });
    };

    const getHook = (): ReturnType<typeof useSyncServer> => {
        if (!latestHook) {
            throw new Error('Hook not mounted');
        }
        return latestHook;
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        mocks.reset();
        mocks.getSyncConfig.mockClear();
        mocks.saveSyncConfig.mockClear();
        mocks.setSyncStatus.mockClear();
        mocks.importSyncLibraryBundle.mockReset();
        mocks.importSyncLibraryBundle.mockResolvedValue(true);
        mocks.readSyncLibraryZipFile.mockReset();
        mocks.readSyncLibraryZipFile.mockResolvedValue(sampleBundle);
        latestHook = null;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('saves a dirty draft before importing and pushes to remote using the newly saved config', async () => {
        const callOrder: string[] = [];
        mocks.saveSyncConfig.mockImplementation((next: SyncProviderConfig) => {
            callOrder.push('saveSyncConfig');
            mocks.getSyncConfig.mockReturnValue({
                provider: SYNC_PROVIDER,
                enabled: next.enabled,
                workerBaseUrl: next.workerBaseUrl.trim().replace(/\/+$/, ''),
                authToken: next.authToken.trim(),
            });
        });
        mocks.importSyncLibraryBundle.mockImplementation(async () => {
            callOrder.push('importSyncLibraryBundle');
            return true;
        });

        await mountHarness();

        await act(async () => {
            getHook().update({
                enabled: true,
                workerBaseUrl: 'https://sync.example.com/',
                authToken: 'token-123',
            });
        });
        expect(getHook().dirty).toBe(true);

        const zipFile = new File([new Uint8Array([1, 2, 3])], 'backup.zip', { type: 'application/zip' });
        await act(async () => {
            await getHook().readImportFile(zipFile);
        });
        expect(getHook().hasPendingImport).toBe(true);

        await act(async () => {
            await getHook().confirmImport();
        });

        expect(callOrder).toEqual(['saveSyncConfig', 'importSyncLibraryBundle']);
        expect(mocks.importSyncLibraryBundle).toHaveBeenCalledWith(sampleBundle, { pushRemote: true });
        expect(getHook().action).toBe('idle');
    });

    it('persists a disabled dirty draft and imports locally without pushing remote', async () => {
        mocks.reset({
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'token-123',
        });

        await mountHarness();

        await act(async () => {
            getHook().update({ enabled: false });
        });
        expect(getHook().dirty).toBe(true);

        const zipFile = new File([new Uint8Array([1, 2, 3])], 'backup.zip', { type: 'application/zip' });
        await act(async () => {
            await getHook().readImportFile(zipFile);
        });

        await act(async () => {
            await getHook().confirmImport();
        });

        expect(mocks.saveSyncConfig).toHaveBeenCalledTimes(1);
        expect(mocks.importSyncLibraryBundle).toHaveBeenCalledWith(sampleBundle, { pushRemote: false });
    });

    it('does not call saveSyncConfig when draft is clean', async () => {
        mocks.reset({
            enabled: true,
            workerBaseUrl: 'https://sync.example.com',
            authToken: 'token-123',
        });

        await mountHarness();
        expect(getHook().dirty).toBe(false);

        const zipFile = new File([new Uint8Array([1, 2, 3])], 'backup.zip', { type: 'application/zip' });
        await act(async () => {
            await getHook().readImportFile(zipFile);
        });
        await act(async () => {
            await getHook().confirmImport();
        });

        expect(mocks.saveSyncConfig).not.toHaveBeenCalled();
        expect(mocks.importSyncLibraryBundle).toHaveBeenCalledWith(sampleBundle, { pushRemote: true });
    });
});
