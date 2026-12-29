import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDatabase } from '../../../src/services/appDatabase';
import { assignImportedSongs } from '../../../src/services/localLibraryCatalogService';
import {
    cancelLocalCoverAssetMigration,
    deleteUnreferencedLocalCoverAssets,
    migrateLegacyLocalCoverAssetsInBackground,
    prepareLocalCoverBlob,
    resetLocalCoverAssetRuntime,
    stageLocalCoverAsset,
} from '../../../src/services/localCoverAssetService';
import type { LocalSong } from '../../../src/types';
import { hashLocalCoverBlobAsync } from '../../../src/utils/localMetadataWorkerClient';
import type * as LocalCoverBinaryStoreModule from '../../../src/services/localCoverBinaryStore';
import {
    hasLocalCoverBinary,
    isLocalCoverAndroidRuntimeSupported,
    readLegacyOpfsLocalCoverBinary,
    removeLegacyOpfsLocalCoverBinary,
    removeLocalCoverBinaries,
    removeLocalCoverBinary,
    writeLocalCoverBinary,
} from '../../../src/services/localCoverBinaryStore';

// test/unit/services/localCoverAssetService.test.ts
// Verifies one-time hashing, external deduplication, lightweight descriptors, and retry-safe migration.

vi.mock('../../../src/utils/localMetadataWorkerClient', () => ({
    hashLocalCoverBlobAsync: vi.fn(),
}));

vi.mock('../../../src/services/localCoverBinaryStore', async importOriginal => {
    const actual = await importOriginal<typeof import('../../../src/services/localCoverBinaryStore')>();
    return {
        ...actual,
        hasLocalCoverBinary: vi.fn(),
        isLocalCoverAndroidRuntimeSupported: vi.fn(),
        readLegacyOpfsLocalCoverBinary: vi.fn(),
        removeLegacyOpfsLocalCoverBinary: vi.fn(),
        removeLocalCoverBinaries: vi.fn(),
        removeLocalCoverBinary: vi.fn(),
        writeLocalCoverBinary: vi.fn(),
    };
});

const buildSong = (id: string, localCoverAssetId?: string): LocalSong => ({
    id,
    fileName: `${id}.flac`,
    filePath: `Music/${id}.flac`,
    title: id,
    titleOrigin: 'import',
    importedMetadata: {
        title: id,
        titleSource: 'filename',
        artistNames: ['Artist'],
        albumName: 'Album',
    },
    duration: 1,
    fileSize: 1,
    mimeType: 'audio/flac',
    addedAt: 1,
    localCoverAssetId,
});

describe('localCoverAssetService', () => {
    beforeEach(async () => {
        resetLocalCoverAssetRuntime();
        await appDatabase.delete();
        await appDatabase.open();
        vi.mocked(hashLocalCoverBlobAsync).mockReset();
        vi.mocked(hasLocalCoverBinary).mockReset().mockResolvedValue(false);
        vi.mocked(isLocalCoverAndroidRuntimeSupported).mockReset().mockReturnValue(false);
        vi.mocked(readLegacyOpfsLocalCoverBinary).mockReset().mockResolvedValue(null);
        vi.mocked(removeLegacyOpfsLocalCoverBinary).mockReset().mockResolvedValue(undefined);
        vi.mocked(removeLocalCoverBinaries).mockReset().mockResolvedValue(undefined);
        vi.mocked(removeLocalCoverBinary).mockReset().mockResolvedValue(undefined);
        vi.mocked(writeLocalCoverBinary).mockReset().mockImplementation(async (_assetId, blob) => ({
            backend: 'opfs',
            mimeType: (blob as Blob).type,
            size: (blob as Blob).size,
        }));
        vi.stubGlobal('window', {
            dispatchEvent: vi.fn(),
            setTimeout: globalThis.setTimeout,
        });
        vi.stubGlobal('CustomEvent', class {
            constructor(public type: string, public init?: CustomEventInit) {}
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        await appDatabase.delete();
    });

    it('hashes a shared cover once and stores one external payload for two song references', async () => {
        const assetId = `sha256:${'1'.repeat(64)}`;
        const cover = new Blob(['same-cover'], { type: 'image/png' });
        vi.mocked(hashLocalCoverBlobAsync).mockResolvedValue({ cover, coverAssetId: assetId });

        const prepared = await prepareLocalCoverBlob(cover);
        await assignImportedSongs([
            buildSong('one', prepared?.assetId),
            buildSong('two', prepared?.assetId),
        ]);

        expect(hashLocalCoverBlobAsync).toHaveBeenCalledOnce();
        expect(writeLocalCoverBinary).toHaveBeenCalledOnce();
        expect(await appDatabase.local_cover_assets.count()).toBe(1);
        expect(await appDatabase.local_music.toArray()).toEqual(expect.arrayContaining([
            expect.objectContaining({ localCoverAssetId: assetId }),
            expect.objectContaining({ localCoverAssetId: assetId }),
        ]));
        expect(await appDatabase.local_cover_assets.get(assetId)).not.toHaveProperty('blob');
    });

    it('infers the MIME type for a folder cover File whose browser type is empty', async () => {
        const assetId = `sha256:${'4'.repeat(64)}`;
        const folderFile = new File(['folder-cover'], 'cover.jpg');
        vi.mocked(hashLocalCoverBlobAsync).mockImplementation(async cover => ({ cover, coverAssetId: assetId }));

        const result = await prepareLocalCoverBlob(folderFile);

        expect(result).toMatchObject({ assetId });
        expect(result?.blob.type).toBe('image/jpeg');
    });

    it('releases a staged Blob after confirming that its binary already exists', async () => {
        const assetId = `sha256:${'2'.repeat(64)}`;
        const cover = new Blob(['existing-cover'], { type: 'image/png' });
        vi.mocked(hashLocalCoverBlobAsync).mockResolvedValue({ cover, coverAssetId: assetId });
        vi.mocked(hasLocalCoverBinary).mockResolvedValue(true);
        await appDatabase.local_cover_assets.put({
            id: assetId,
            backend: 'opfs',
            mimeType: cover.type,
            size: cover.size,
            createdAt: 1,
        });
        await prepareLocalCoverBlob(cover);

        await assignImportedSongs([buildSong('existing-cover-song', assetId)]);
        await appDatabase.local_cover_assets.delete(assetId);
        vi.mocked(hasLocalCoverBinary).mockResolvedValue(false);
        await assignImportedSongs([buildSong('existing-cover-song', assetId)]);

        expect(writeLocalCoverBinary).not.toHaveBeenCalled();
        expect(await appDatabase.local_music.get('existing-cover-song')).toMatchObject({
            localCoverNeedsAssetMigration: true,
        });
    });

    it('limits concurrent binary writes', async () => {
        let hashIndex = 0;
        let activeWrites = 0;
        let maximumActiveWrites = 0;
        vi.mocked(hashLocalCoverBlobAsync).mockImplementation(async cover => ({
            cover,
            coverAssetId: `sha256:${(hashIndex++).toString(16).padStart(64, '0')}`,
        }));
        vi.mocked(writeLocalCoverBinary).mockImplementation(async (_assetId, blob) => {
            activeWrites += 1;
            maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
            await new Promise(resolve => setTimeout(resolve, 5));
            activeWrites -= 1;
            return { backend: 'opfs', mimeType: (blob as Blob).type, size: (blob as Blob).size };
        });
        const prepared = await Promise.all(Array.from({ length: 8 }, (_, index) => (
            prepareLocalCoverBlob(new Blob([`cover-${index}`], { type: 'image/png' }))
        )));

        await assignImportedSongs(prepared.map((coverResult, index) => (
            buildSong(`bounded-write-${index}`, coverResult?.assetId)
        )));

        expect(maximumActiveWrites).toBeGreaterThan(1);
        expect(maximumActiveWrites).toBeLessThanOrEqual(3);
    });

    it('cleans an unreferenced external asset if the owning song transaction fails', async () => {
        const assetId = `sha256:${'5'.repeat(64)}`;
        const cover = new Blob(['transaction-cover'], { type: 'image/png' });
        vi.mocked(hashLocalCoverBlobAsync).mockResolvedValue({ cover, coverAssetId: assetId });
        await prepareLocalCoverBlob(cover);
        vi.spyOn(appDatabase.local_music, 'bulkPut').mockRejectedValueOnce(new Error('forced song failure'));

        await expect(assignImportedSongs([buildSong('rollback-cover', assetId)])).rejects.toThrow('forced song failure');

        expect(await appDatabase.local_cover_assets.get(assetId)).toBeUndefined();
        expect(await appDatabase.local_music.get('rollback-cover')).toBeUndefined();
    });

    it('keeps a legacy IndexedDB Blob untouched when external migration fails', async () => {
        const assetId = `sha256:${'8'.repeat(64)}`;
        const cover = new Blob(['legacy-cover'], { type: 'image/png' });
        await appDatabase.local_cover_assets.put({
            id: assetId,
            blob: cover,
            mimeType: cover.type,
            size: cover.size,
            createdAt: 1,
        });
        vi.mocked(writeLocalCoverBinary).mockRejectedValueOnce(new Error('quota exceeded'));

        await migrateLegacyLocalCoverAssetsInBackground();

        expect((await appDatabase.local_cover_assets.get(assetId))?.blob).toBeInstanceOf(Blob);
    });

    it('replaces a migrated IndexedDB Blob with a lightweight descriptor', async () => {
        const assetId = `sha256:${'9'.repeat(64)}`;
        const cover = new Blob(['legacy-cover'], { type: 'image/webp' });
        await appDatabase.local_cover_assets.put({
            id: assetId,
            blob: cover,
            mimeType: cover.type,
            size: cover.size,
            createdAt: 1,
        });

        await migrateLegacyLocalCoverAssetsInBackground();

        expect(await appDatabase.local_cover_assets.get(assetId)).toMatchObject({
            id: assetId,
            backend: 'opfs',
            mimeType: 'image/webp',
        });
        expect(await appDatabase.local_cover_assets.get(assetId)).not.toHaveProperty('blob');
    });

    it('continues migration after a complete batch of legacy assets fails', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const records = Array.from({ length: 21 }, (_, index) => {
            const id = `sha256:${index.toString(16).padStart(64, '0')}`;
            const blob = new Blob([`legacy-cover-${index}`], { type: 'image/png' });
            return { id, blob, mimeType: blob.type, size: blob.size, createdAt: index + 1 };
        });
        const failedIds = new Set(records.slice(0, 20).map(record => record.id));
        await appDatabase.local_cover_assets.bulkPut(records);
        vi.mocked(writeLocalCoverBinary).mockImplementation(async (assetId, blob) => {
            if (failedIds.has(assetId)) throw new Error('permanent legacy failure');
            return { backend: 'opfs', mimeType: (blob as Blob).type, size: (blob as Blob).size };
        });

        await migrateLegacyLocalCoverAssetsInBackground();

        expect(writeLocalCoverBinary).toHaveBeenCalledTimes(21);
        expect(await appDatabase.local_cover_assets.get(records[20].id)).toMatchObject({
            id: records[20].id,
            backend: 'opfs',
        });
        expect(await appDatabase.local_cover_assets.get(records[20].id)).not.toHaveProperty('blob');
    });

    it('cancels an in-flight migration and removes the external orphan before clearing data', async () => {
        const assetId = `sha256:${'c'.repeat(64)}`;
        const cover = new Blob(['cancelled-cover'], { type: 'image/png' });
        let finishWrite!: (value: { backend: 'opfs'; mimeType: string; size: number }) => void;
        const writeStarted = new Promise<void>(resolve => {
            vi.mocked(writeLocalCoverBinary).mockImplementationOnce(async () => {
                resolve();
                return await new Promise(writeResolve => { finishWrite = writeResolve; });
            });
        });
        await appDatabase.local_cover_assets.put({
            id: assetId,
            blob: cover,
            mimeType: cover.type,
            size: cover.size,
            createdAt: 1,
        });

        const migration = migrateLegacyLocalCoverAssetsInBackground();
        await writeStarted;
        const cancellation = cancelLocalCoverAssetMigration();
        finishWrite({ backend: 'opfs', mimeType: cover.type, size: cover.size });
        await Promise.all([migration, cancellation]);

        expect(removeLocalCoverBinary).toHaveBeenCalledWith(assetId);
        expect((await appDatabase.local_cover_assets.get(assetId))?.blob).toBeInstanceOf(Blob);
    });

    it('batch-checks references and bulk-deletes only unreferenced covers without serial per-asset queries', async () => {
        const sharedIds = Array.from({ length: 10 }, (_, index) => (
            `sha256:a${(index + 1).toString(16).padStart(63, '0')}`
        ));
        const unreferencedIds = Array.from({ length: 120 }, (_, index) => (
            `sha256:b${(index + 1).toString(16).padStart(63, '0')}`
        ));

        await appDatabase.local_cover_assets.bulkPut([...sharedIds, ...unreferencedIds].map((id, index) => ({
            id,
            backend: 'opfs' as const,
            mimeType: 'image/png',
            size: 128,
            createdAt: index + 1,
        })));
        await appDatabase.local_music.bulkPut(sharedIds.map((assetId, index) => (
            buildSong(`shared-song-${index}`, assetId)
        )));
        const stagedBlob = new Blob(['staged-unreferenced'], { type: 'image/png' });
        stageLocalCoverAsset(unreferencedIds[0], stagedBlob);

        const whereSpy = vi.spyOn(appDatabase.local_music, 'where');
        const deleteSpy = vi.spyOn(appDatabase.local_cover_assets, 'delete');
        const bulkDeleteSpy = vi.spyOn(appDatabase.local_cover_assets, 'bulkDelete');

        await deleteUnreferencedLocalCoverAssets([
            ...sharedIds,
            ...unreferencedIds,
            unreferencedIds[0],
            'invalid-asset-id',
        ]);

        expect(whereSpy).toHaveBeenCalledTimes(1);
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(bulkDeleteSpy).toHaveBeenCalledTimes(1);
        expect(bulkDeleteSpy).toHaveBeenCalledWith(unreferencedIds);
        expect(removeLocalCoverBinaries).toHaveBeenCalledTimes(1);
        expect(removeLocalCoverBinaries).toHaveBeenCalledWith(unreferencedIds);
        expect(removeLocalCoverBinary).not.toHaveBeenCalled();
        expect(await appDatabase.local_cover_assets.count()).toBe(sharedIds.length);
        for (const sharedId of sharedIds) {
            expect(await appDatabase.local_cover_assets.get(sharedId)).toBeDefined();
        }
        // Verifies staged payload for the deleted cover was evicted from pendingPayloads.
        await assignImportedSongs([buildSong('reimported-after-cleanup', unreferencedIds[0])]);
        expect(writeLocalCoverBinary).not.toHaveBeenCalled();
    });

    it('returns early when candidate asset IDs are empty or invalid', async () => {
        const whereSpy = vi.spyOn(appDatabase.local_music, 'where');
        const bulkDeleteSpy = vi.spyOn(appDatabase.local_cover_assets, 'bulkDelete');

        await deleteUnreferencedLocalCoverAssets(['', 'not-a-sha256', 'sha256:short']);

        expect(whereSpy).not.toHaveBeenCalled();
        expect(bulkDeleteSpy).not.toHaveBeenCalled();
        expect(removeLocalCoverBinaries).not.toHaveBeenCalled();
    });

    it('still bulk-deletes metadata and logs a warning if batch binary removal rejects', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const unreferencedIds = Array.from({ length: 5 }, (_, index) => (
            `sha256:e${(index + 1).toString(16).padStart(63, '0')}`
        ));
        await appDatabase.local_cover_assets.bulkPut(unreferencedIds.map((id, index) => ({
            id,
            backend: 'opfs' as const,
            mimeType: 'image/png',
            size: 64,
            createdAt: index + 1,
        })));
        vi.mocked(removeLocalCoverBinaries).mockRejectedValueOnce(new Error('storage offline'));

        await deleteUnreferencedLocalCoverAssets(unreferencedIds);

        expect(warnSpy).toHaveBeenCalledWith(
            '[LocalCoverAsset] Failed to remove unreferenced local covers from binary storage',
            expect.any(Error),
        );
        expect(await appDatabase.local_cover_assets.count()).toBe(0);
    });

    it('chunks large 500-cover cleanup into bounded batch queries and a single bulkDelete', async () => {
        const unreferencedIds = Array.from({ length: 500 }, (_, index) => (
            `sha256:d${(index + 1).toString(16).padStart(63, '0')}`
        ));
        await appDatabase.local_cover_assets.bulkPut(unreferencedIds.map((id, index) => ({
            id,
            backend: 'opfs' as const,
            mimeType: 'image/png',
            size: 64,
            createdAt: index + 1,
        })));
        const whereSpy = vi.spyOn(appDatabase.local_music, 'where');
        const deleteSpy = vi.spyOn(appDatabase.local_cover_assets, 'delete');
        const bulkDeleteSpy = vi.spyOn(appDatabase.local_cover_assets, 'bulkDelete');

        await deleteUnreferencedLocalCoverAssets(unreferencedIds);

        expect(whereSpy).toHaveBeenCalledTimes(3);
        expect(deleteSpy).not.toHaveBeenCalled();
        expect(bulkDeleteSpy).toHaveBeenCalledTimes(1);
        expect(removeLocalCoverBinaries).toHaveBeenCalledTimes(1);
        expect(await appDatabase.local_cover_assets.count()).toBe(0);
    });

    it('migrates legacy backend=opfs covers into Android native storage and cleans up OPFS copies', async () => {
        const assetId = `sha256:${'d'.repeat(64)}`;
        const opfsCover = new Blob(['opfs-cover-bytes'], { type: 'image/jpeg' });
        await appDatabase.local_cover_assets.put({
            id: assetId,
            backend: 'opfs',
            mimeType: 'image/jpeg',
            size: opfsCover.size,
            createdAt: 100,
            migratedAt: 100,
        });
        vi.mocked(isLocalCoverAndroidRuntimeSupported).mockReturnValue(true);
        vi.mocked(hasLocalCoverBinary).mockResolvedValue(false);
        vi.mocked(readLegacyOpfsLocalCoverBinary).mockResolvedValue(opfsCover);
        vi.mocked(writeLocalCoverBinary).mockResolvedValue({
            backend: 'android',
            mimeType: 'image/jpeg',
            size: opfsCover.size,
        });

        await migrateLegacyLocalCoverAssetsInBackground();

        expect(readLegacyOpfsLocalCoverBinary).toHaveBeenCalledWith(assetId);
        expect(writeLocalCoverBinary).toHaveBeenCalledWith(assetId, opfsCover);
        expect(removeLegacyOpfsLocalCoverBinary).toHaveBeenCalledWith(assetId);
        expect(await appDatabase.local_cover_assets.get(assetId)).toMatchObject({
            id: assetId,
            backend: 'android',
            mimeType: 'image/jpeg',
            size: opfsCover.size,
        });
    });

    it('drops stale backend=opfs descriptors on Android when the OPFS copy is missing so playback can re-extract', async () => {
        const assetId = `sha256:${'e'.repeat(64)}`;
        await appDatabase.local_cover_assets.put({
            id: assetId,
            backend: 'opfs',
            mimeType: 'image/png',
            size: 128,
            createdAt: 100,
            migratedAt: 100,
        });
        vi.mocked(isLocalCoverAndroidRuntimeSupported).mockReturnValue(true);
        vi.mocked(hasLocalCoverBinary).mockResolvedValue(false);
        vi.mocked(readLegacyOpfsLocalCoverBinary).mockResolvedValue(null);

        await migrateLegacyLocalCoverAssetsInBackground();

        expect(writeLocalCoverBinary).not.toHaveBeenCalled();
        expect(await appDatabase.local_cover_assets.get(assetId)).toBeUndefined();
    });
});

describe('localCoverBinaryStore.removeLocalCoverBinaries', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('reuses a single OPFS directory handle with bounded concurrency and isolates per-asset failures', async () => {
        const { removeLocalCoverBinaries: realRemoveLocalCoverBinaries } = await vi.importActual<
            typeof LocalCoverBinaryStoreModule
        >('../../../src/services/localCoverBinaryStore');

        const assetIds = Array.from({ length: 18 }, (_, index) => (
            `sha256:${(index + 1).toString(16).padStart(64, '0')}`
        ));
        const failingDigest = assetIds[3].slice('sha256:'.length);
        const missingDigest = assetIds[5].slice('sha256:'.length);
        const removedEntries = new Set<string>();
        const activeAssets = new Set<string>();
        let maxConcurrentAssets = 0;
        let getDirectoryCalls = 0;

        const coverDirectory = {
            removeEntry: vi.fn(async (name: string) => {
                const digest = name.slice(0, 64);
                activeAssets.add(digest);
                maxConcurrentAssets = Math.max(maxConcurrentAssets, activeAssets.size);
                await new Promise(resolve => setTimeout(resolve, 4));
                activeAssets.delete(digest);
                if (digest === failingDigest && name.endsWith('.bin')) {
                    throw new Error('disk io error');
                }
                if (digest === missingDigest && name.endsWith('.512.webp')) {
                    const notFound = new Error('missing thumbnail');
                    notFound.name = 'NotFoundError';
                    throw notFound;
                }
                removedEntries.add(name);
            }),
        };
        const cacheRoot = {
            getDirectoryHandle: vi.fn(async () => coverDirectory),
        };
        const rootDirectory = {
            getDirectoryHandle: vi.fn(async () => cacheRoot),
        };
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        vi.stubGlobal('window', {
            location: { protocol: 'https:', hostname: 'localhost' },
            isSecureContext: true,
        });
        vi.stubGlobal('navigator', {
            storage: {
                getDirectory: vi.fn(async () => {
                    getDirectoryCalls += 1;
                    return rootDirectory;
                }),
            },
        });

        await realRemoveLocalCoverBinaries([...assetIds, assetIds[0], 'invalid-id']);

        expect(getDirectoryCalls).toBe(1);
        expect(rootDirectory.getDirectoryHandle).toHaveBeenCalledTimes(1);
        expect(cacheRoot.getDirectoryHandle).toHaveBeenCalledTimes(1);
        expect(maxConcurrentAssets).toBeGreaterThan(1);
        expect(maxConcurrentAssets).toBeLessThanOrEqual(6);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(
            `[LocalCoverBinaryStore] Failed to remove ${assetIds[3]} from OPFS`,
            expect.any(Error),
        );
        // All non-failing assets had all 4 entries removed (except the NotFoundError thumbnail on asset 5).
        expect(removedEntries.size).toBe(assetIds.length * 4 - 2);
    });

    it('uses chunked Electron batch IPC when removeLocalCoverAssets is exposed', async () => {
        const { removeLocalCoverBinaries: realRemoveLocalCoverBinaries } = await vi.importActual<
            typeof LocalCoverBinaryStoreModule
        >('../../../src/services/localCoverBinaryStore');

        const removeLocalCoverAsset = vi.fn().mockResolvedValue(true);
        const removeLocalCoverAssets = vi.fn().mockImplementation(async (ids: string[]) => ids.length);
        vi.stubGlobal('window', {
            electron: {
                hasLocalCoverAsset: vi.fn(),
                saveLocalCoverAsset: vi.fn(),
                removeLocalCoverAsset,
                removeLocalCoverAssets,
            },
        });

        const assetIds = Array.from({ length: 250 }, (_, index) => (
            `sha256:1${(index + 1).toString(16).padStart(63, '0')}`
        ));
        await realRemoveLocalCoverBinaries([...assetIds, assetIds[0], 'bad-id']);

        expect(removeLocalCoverAsset).not.toHaveBeenCalled();
        expect(removeLocalCoverAssets).toHaveBeenCalledTimes(2);
        expect(removeLocalCoverAssets).toHaveBeenNthCalledWith(1, assetIds.slice(0, 200));
        expect(removeLocalCoverAssets).toHaveBeenNthCalledWith(2, assetIds.slice(200));
    });

    it('falls back to bounded-concurrency single Electron IPC and isolates errors when batch IPC is absent', async () => {
        const { removeLocalCoverBinaries: realRemoveLocalCoverBinaries } = await vi.importActual<
            typeof LocalCoverBinaryStoreModule
        >('../../../src/services/localCoverBinaryStore');

        const assetIds = Array.from({ length: 14 }, (_, index) => (
            `sha256:2${(index + 1).toString(16).padStart(63, '0')}`
        ));
        const failingId = assetIds[4];
        let activeCalls = 0;
        let maxActiveCalls = 0;
        const completedIds: string[] = [];
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const removeLocalCoverAsset = vi.fn(async (assetId: string) => {
            activeCalls += 1;
            maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
            await new Promise(resolve => setTimeout(resolve, 4));
            activeCalls -= 1;
            if (assetId === failingId) throw new Error('ipc channel failed');
            completedIds.push(assetId);
            return true;
        });

        vi.stubGlobal('window', {
            electron: {
                hasLocalCoverAsset: vi.fn(),
                saveLocalCoverAsset: vi.fn(),
                removeLocalCoverAsset,
            },
        });

        await realRemoveLocalCoverBinaries(assetIds);

        expect(removeLocalCoverAsset).toHaveBeenCalledTimes(assetIds.length);
        expect(maxActiveCalls).toBeGreaterThan(1);
        expect(maxActiveCalls).toBeLessThanOrEqual(6);
        expect(completedIds).toHaveLength(assetIds.length - 1);
        expect(warnSpy).toHaveBeenCalledWith(
            `[LocalCoverBinaryStore] Failed to remove ${failingId} via Electron IPC`,
            expect.any(Error),
        );
    });
});
