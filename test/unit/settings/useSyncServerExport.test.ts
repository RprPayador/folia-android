// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileExportResult } from '../../../src/utils/system/fileExport';

// test/unit/settings/useSyncServerExport.test.ts
// Verifies that useSyncServer().exportLibrary() routes ZIP backups through the shared
// exportBlobFile channel and properly handles saved, cancelled, failed, and thrown error states.

const mocks = vi.hoisted(() => {
    const statusListeners = new Set<() => void>();
    let currentStatus: { state: 'idle' | 'syncing' | 'success' | 'error'; lastSyncAt: string | null; lastError: string | null } = {
        state: 'idle',
        lastSyncAt: null,
        lastError: null,
    };

    const resetStatus = () => {
        currentStatus = { state: 'idle', lastSyncAt: null, lastError: null };
        statusListeners.clear();
    };

    const setSyncStatus = vi.fn((patch: Partial<typeof currentStatus>) => {
        currentStatus = { ...currentStatus, ...patch };
        statusListeners.forEach(listener => listener());
    });

    return {
        resetStatus,
        getSyncStatus: vi.fn(() => currentStatus),
        setSyncStatus,
        subscribeSyncStatus: vi.fn((listener: () => void) => {
            statusListeners.add(listener);
            return () => {
                statusListeners.delete(listener);
            };
        }),
        getSyncConfig: vi.fn(() => ({
            provider: 'r2',
            enabled: false,
            workerBaseUrl: '',
            authToken: '',
            syncIntervalMinutes: 15,
            syncOnStartup: false,
        })),
        saveSyncConfig: vi.fn(),
        subscribeSyncConfig: vi.fn(() => () => undefined),
        exportSyncLibraryBundle: vi.fn(),
        createSyncLibraryZipBlob: vi.fn(),
        exportBlobFile: vi.fn<(blob: Blob, fileName: string, mimeType?: string) => Promise<FileExportResult>>(),
    };
});

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

vi.mock('../../../src/services/sync/syncConfig', () => ({
    getSyncConfig: mocks.getSyncConfig,
    getSyncStatus: mocks.getSyncStatus,
    saveSyncConfig: mocks.saveSyncConfig,
    setSyncStatus: mocks.setSyncStatus,
    subscribeSyncConfig: mocks.subscribeSyncConfig,
    subscribeSyncStatus: mocks.subscribeSyncStatus,
}));

vi.mock('../../../src/services/sync/syncCoordinator', () => ({
    exportSyncLibraryBundle: mocks.exportSyncLibraryBundle,
    importSyncLibraryBundle: vi.fn(),
    isSyncLibraryExportBundle: vi.fn(() => true),
    syncNow: vi.fn(),
    testSyncProviderConnection: vi.fn(),
}));

vi.mock('../../../src/services/sync/syncArchive', () => ({
    createSyncLibraryZipBlob: mocks.createSyncLibraryZipBlob,
    readSyncLibraryZipFile: vi.fn(),
}));

vi.mock('../../../src/utils/system/fileExport', () => ({
    exportBlobFile: mocks.exportBlobFile,
}));

import { useSyncServer } from '../../../src/components/modal/settings/pages/integration/useSyncServer';

describe('useSyncServer exportLibrary', () => {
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

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        mocks.resetStatus();
        mocks.setSyncStatus.mockClear();
        mocks.exportSyncLibraryBundle.mockReset();
        mocks.createSyncLibraryZipBlob.mockReset();
        mocks.exportBlobFile.mockReset();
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

    it('exports the sync library ZIP via exportBlobFile and resets action to idle on saved', async () => {
        const fakeBundle = { version: 1, themes: [] };
        const fakeZip = new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: 'application/zip' });
        mocks.exportSyncLibraryBundle.mockResolvedValue(fakeBundle);
        mocks.createSyncLibraryZipBlob.mockReturnValue(fakeZip);
        mocks.exportBlobFile.mockResolvedValue({ status: 'saved', uri: 'content://downloads/sync.zip', bytesWritten: 4 });

        await mountHarness();
        await act(async () => {
            await latestHook!.exportLibrary();
        });

        expect(mocks.exportBlobFile).toHaveBeenCalledTimes(1);
        const [blobArg, fileNameArg, mimeArg] = mocks.exportBlobFile.mock.calls[0]!;
        expect(blobArg).toBe(fakeZip);
        expect(fileNameArg).toMatch(/^folia-sync-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.zip$/);
        expect(mimeArg).toBe('application/zip');
        expect(latestHook!.action).toBe('idle');
        expect(latestHook!.statusTone).toBeUndefined();
        expect(mocks.setSyncStatus).not.toHaveBeenCalled();
    });

    it('returns silently without error status when the user cancels the save picker', async () => {
        const fakeZip = new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: 'application/zip' });
        mocks.exportSyncLibraryBundle.mockResolvedValue({ version: 1 });
        mocks.createSyncLibraryZipBlob.mockReturnValue(fakeZip);
        mocks.exportBlobFile.mockResolvedValue({ status: 'cancelled' });

        await mountHarness();
        await act(async () => {
            await latestHook!.exportLibrary();
        });

        expect(latestHook!.action).toBe('idle');
        expect(latestHook!.statusTone).toBeUndefined();
        expect(mocks.setSyncStatus).not.toHaveBeenCalled();
    });

    it('surfaces native export failures (such as exceeding 24 MiB) via error statusTone and statusText', async () => {
        const fakeZip = new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: 'application/zip' });
        mocks.exportSyncLibraryBundle.mockResolvedValue({ version: 1 });
        mocks.createSyncLibraryZipBlob.mockReturnValue(fakeZip);
        mocks.exportBlobFile.mockResolvedValue({
            status: 'failed',
            reason: 'payload-too-large',
            message: 'Export file exceeds the 24 MiB Android limit',
        });

        await mountHarness();
        await act(async () => {
            await latestHook!.exportLibrary();
        });

        expect(latestHook!.action).toBe('idle');
        expect(latestHook!.statusTone).toBe('error');
        expect(latestHook!.statusText).toBe('Export file exceeds the 24 MiB Android limit');
    });

    it('catches archive bundling exceptions, updates error statusTone, and resets action to idle', async () => {
        mocks.exportSyncLibraryBundle.mockRejectedValue(new Error('IndexedDB read failed'));

        await mountHarness();
        await act(async () => {
            await latestHook!.exportLibrary();
        });

        expect(mocks.exportBlobFile).not.toHaveBeenCalled();
        expect(latestHook!.action).toBe('idle');
        expect(latestHook!.statusTone).toBe('error');
        expect(latestHook!.statusText).toBe('IndexedDB read failed');
    });
});
