// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '@/types';
import type {
    AndroidLocalDirectoryPickResult,
    AndroidLocalScanRequest,
    AndroidLocalScanResult,
} from '@/utils/androidRuntime';
import {
    clearAndroidPlugin,
    createDeferred,
    createHooks,
    installAndroidPlugin,
    makeSong,
    resetMockDbState,
    TREE_URI_A,
    TREE_URI_B,
} from './androidLocalMusicTestHarness';

// Unit tests for Android SAF root registry, access probing, reauthorization, release, and unused root cleanup.

const dbState = vi.hoisted(() => ({
    songs: new Map<string, LocalSong>(),
    snapshots: new Map<string, LocalLibrarySnapshot>(),
    cache: new Map<string, unknown>(),
    getFromCacheError: null as Error | null,
}));

const dbMocks = vi.hoisted(() => ({
    getLocalSong: vi.fn((id: string) => Promise.resolve(dbState.songs.get(id))),
    getLocalSongs: vi.fn(() => Promise.resolve(Array.from(dbState.songs.values()))),
    getLocalSongsByIds: vi.fn((ids: readonly string[]) => {
        const result: LocalSong[] = [];
        for (const id of new Set(ids)) {
            const song = dbState.songs.get(id);
            if (song) result.push(song);
        }
        return Promise.resolve(result);
    }),
    saveLocalSong: vi.fn((song: LocalSong) => {
        dbState.songs.set(song.id, song);
        return Promise.resolve();
    }),
    saveLocalSongs: vi.fn((songs: LocalSong[]) => {
        for (const song of songs) {
            dbState.songs.set(song.id, song);
        }
        return Promise.resolve();
    }),
    deleteLocalSongs: vi.fn((ids: string[]) => {
        for (const id of ids) {
            dbState.songs.delete(id);
        }
        return Promise.resolve();
    }),
    getLocalLibrarySnapshot: vi.fn((root: string) => Promise.resolve(dbState.snapshots.get(root) ?? null)),
    saveLocalLibrarySnapshot: vi.fn((snapshot: LocalLibrarySnapshot) => {
        dbState.snapshots.set(snapshot.rootFolderName, snapshot);
        return Promise.resolve();
    }),
    deleteLocalLibrarySnapshot: vi.fn((root: string) => {
        dbState.snapshots.delete(root);
        return Promise.resolve();
    }),
    deleteLocalLibrarySnapshots: vi.fn((roots: string[]) => {
        for (const root of roots) {
            dbState.snapshots.delete(root);
        }
        return Promise.resolve();
    }),
    getFromCache: vi.fn(<T,>(key: string): Promise<T | null> => {
        if (dbState.getFromCacheError) {
            return Promise.reject(dbState.getFromCacheError);
        }
        return Promise.resolve((dbState.cache.get(key) as T | undefined) ?? null);
    }),
    saveToCache: vi.fn((key: string, data: unknown) => {
        dbState.cache.set(key, data);
        return Promise.resolve();
    }),
}));

vi.mock('@/services/db', () => dbMocks);

vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({
    removeDeletedLocalSongsFromFoliaPlaylists: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/stores/useStatusMessageStore', () => ({
    setStatusMessage: vi.fn(),
}));

vi.mock('@/services/localCoverAssetService', () => ({
    prepareLocalCoverBlob: vi.fn((blob: Blob) => Promise.resolve({ assetId: `asset_${String(blob.size)}`, blob })),
    deleteUnreferencedLocalCoverAssets: vi.fn(() => Promise.resolve()),
}));

import {
    cleanupAndroidLocalRootIfUnused,
    getAndroidLocalRoots,
    importAndroidLocalFolder,
    probeAndroidLocalRootAccess,
    reauthorizeAndroidLocalRoot,
    releaseAndroidLocalRoot,
    resolveAndroidRootTreeUri,
} from '@/services/androidLocalMusicBridge';

describe('androidLocalMusic rootRegistry & rootLifecycle', () => {
    beforeEach(() => {
        resetMockDbState(dbState);
        vi.clearAllMocks();
        clearAndroidPlugin();
    });

    afterEach(() => {
        clearAndroidPlugin();
        vi.restoreAllMocks();
    });

    describe('getAndroidLocalRoots & resolveAndroidRootTreeUri', () => {
        it('returns shallow copy of cached roots and falls back cleanly on null or cache errors', async () => {
            expect(await getAndroidLocalRoots()).toEqual({});

            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 100 },
            });
            const roots = await getAndroidLocalRoots();
            expect(roots.Music?.treeUri).toBe(TREE_URI_A);
            roots.Music = { treeUri: 'mutated', displayName: 'Mutated', addedAt: 200 };
            expect((await getAndroidLocalRoots()).Music?.treeUri).toBe(TREE_URI_A);

            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            dbState.getFromCacheError = new Error('indexeddb unavailable');
            expect(await getAndroidLocalRoots()).toEqual({});
            expect(warnSpy).toHaveBeenCalledOnce();
        });

        it('resolves treeUri in priority order: cache -> snapshot -> existingSongs -> null', async () => {
            const song = makeSong({
                filePath: 'Music/Album/01.flac',
                folderName: 'Music/Album',
                androidTreeUri: 'content://from-song',
            });
            const snapshot: LocalLibrarySnapshot = {
                rootFolderName: 'Music',
                androidTreeUri: 'content://from-snapshot',
                scannedAt: 1,
                ignoredFolderPaths: [],
                tree: { name: 'Music', relativePath: 'Music', hash: 'h', files: [], children: [] },
            };

            expect(await resolveAndroidRootTreeUri('Music', [song], null)).toBe('content://from-song');
            expect(await resolveAndroidRootTreeUri('Music', [song], snapshot)).toBe('content://from-snapshot');

            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
            });
            expect(await resolveAndroidRootTreeUri('Music', [song], snapshot)).toBe(TREE_URI_A);
            expect(await resolveAndroidRootTreeUri('Missing', [], null)).toBeNull();
        });
    });

    describe('probeAndroidLocalRootAccess', () => {
        it('classifies roots into ok, dead (non-Android / revoked / error), and missing', async () => {
            dbState.cache.set('android_local_roots', {
                RootOk: { treeUri: TREE_URI_A, displayName: 'RootOk', addedAt: 1 },
                RootDead: { treeUri: TREE_URI_B, displayName: 'RootDead', addedAt: 2 },
            });
            const songs = [
                makeSong({ id: '1', filePath: 'RootOk/a.mp3', folderName: 'RootOk' }),
                makeSong({ id: '2', filePath: 'RootOk/b.mp3', folderName: 'RootOk' }),
                makeSong({ id: '3', filePath: 'RootDead/c.mp3', folderName: 'RootDead' }),
                makeSong({ id: '4', filePath: 'RootErr/d.mp3', folderName: 'RootErr', androidTreeUri: 'content://err' }),
                makeSong({ id: '5', filePath: 'RootMissing/e.mp3', folderName: 'RootMissing' }),
            ];

            const nonAndroidProbe = await probeAndroidLocalRootAccess(songs);
            expect(nonAndroidProbe).toEqual([
                { rootFolderName: 'RootOk', songCount: 2, access: 'dead' },
                { rootFolderName: 'RootDead', songCount: 1, access: 'dead' },
                { rootFolderName: 'RootErr', songCount: 1, access: 'dead' },
                { rootFolderName: 'RootMissing', songCount: 1, access: 'missing' },
            ]);

            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            installAndroidPlugin({
                checkLocalDirectoryPermission: vi.fn(({ treeUri }: { treeUri: string }) => {
                    if (treeUri === TREE_URI_A) {
                        return Promise.resolve({ granted: true, readable: true, displayName: 'RootOk' });
                    }
                    if (treeUri === TREE_URI_B) {
                        return Promise.resolve({ granted: true, readable: false, displayName: 'RootDead' });
                    }
                    return Promise.reject(new Error('probe error'));
                }),
            });

            const androidProbe = await probeAndroidLocalRootAccess(songs);
            expect(androidProbe).toEqual([
                { rootFolderName: 'RootOk', songCount: 2, access: 'ok' },
                { rootFolderName: 'RootDead', songCount: 1, access: 'dead' },
                { rootFolderName: 'RootErr', songCount: 1, access: 'dead' },
                { rootFolderName: 'RootMissing', songCount: 1, access: 'missing' },
            ]);
        });
    });

    describe('reauthorizeAndroidLocalRoot, releaseAndroidLocalRoot & cleanupAndroidLocalRootIfUnused', () => {
        it('returns failed outside Android, handles cancelled/unpersisted/mismatch, and releases unreferenced URIs on restore', async () => {
            const { hooks } = createHooks();
            expect(await reauthorizeAndroidLocalRoot('Music', hooks)).toBe('failed');

            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
            });
            dbState.songs.set('s1', makeSong({ id: 's1', filePath: 'Music/01.flac', folderName: 'Music' }));
            dbState.songs.set('s2', makeSong({ id: 's2', filePath: 'Music/02.flac', folderName: 'Music' }));

            const releaseMock = vi.fn(() => Promise.resolve({ released: true }));
            const pickMock = vi.fn<() => Promise<AndroidLocalDirectoryPickResult>>()
                .mockResolvedValueOnce({ status: 'cancelled' })
                .mockResolvedValueOnce({ status: 'selected', treeUri: TREE_URI_B, persisted: false })
                .mockResolvedValueOnce({ status: 'selected', treeUri: 'content://wrong-tree', displayName: 'Wrong', persisted: true })
                .mockResolvedValueOnce({ status: 'selected', treeUri: TREE_URI_B, displayName: 'Music', persisted: true });

            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>()
                .mockResolvedValueOnce({
                    treeUri: 'content://wrong-tree',
                    rootFolderName: 'Music',
                    relevantFileCount: 1,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [{
                        documentUri: 'content://wrong-tree/document/other',
                        fileName: 'other.mp3',
                        folderName: 'Music',
                        relativePath: 'Music/other.mp3',
                        size: 100,
                        lastModified: 1,
                        mimeType: 'audio/mpeg',
                        reused: false,
                        durationMs: 1000,
                        bitrate: 128000,
                        hasEmbeddedCover: false,
                    }],
                    lyrics: [],
                    covers: [],
                })
                .mockResolvedValueOnce({
                    treeUri: TREE_URI_B,
                    rootFolderName: 'Music',
                    relevantFileCount: 2,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [
                        {
                            documentUri: `${TREE_URI_B}/document/01`,
                            fileName: '01.flac',
                            folderName: 'Music',
                            relativePath: 'Music/01.flac',
                            size: 1024,
                            lastModified: 1700000000000,
                            mimeType: 'audio/flac',
                            reused: false,
                            durationMs: 180000,
                            bitrate: 850000,
                            hasEmbeddedCover: false,
                        },
                        {
                            documentUri: `${TREE_URI_B}/document/02`,
                            fileName: '02.flac',
                            folderName: 'Music',
                            relativePath: 'Music/02.flac',
                            size: 1024,
                            lastModified: 1700000000000,
                            mimeType: 'audio/flac',
                            reused: false,
                            durationMs: 180000,
                            bitrate: 850000,
                            hasEmbeddedCover: false,
                        },
                    ],
                    lyrics: [],
                    covers: [],
                });

            installAndroidPlugin({
                pickLocalDirectory: pickMock,
                scanLocalDirectory: scanMock,
                releaseLocalDirectory: releaseMock,
            });

            expect(await reauthorizeAndroidLocalRoot('Music', hooks)).toBe('cancelled');
            expect(await reauthorizeAndroidLocalRoot('Music', hooks)).toBe('failed');
            expect(await reauthorizeAndroidLocalRoot('Music', hooks)).toBe('mismatch');
            expect(releaseMock).toHaveBeenCalledWith({ treeUri: 'content://wrong-tree' });

            expect(await reauthorizeAndroidLocalRoot('Music', hooks)).toBe('restored');
            expect(releaseMock).toHaveBeenCalledWith({ treeUri: TREE_URI_A });
        });

        it('protects shared treeUri grants on release and respects ignoredFolderPaths/remaining songs during cleanup', async () => {
            const releaseMock = vi.fn(() => Promise.resolve({ released: true }));
            installAndroidPlugin({ releaseLocalDirectory: releaseMock });

            dbState.cache.set('android_local_roots', {
                RootA: { treeUri: TREE_URI_A, displayName: 'RootA', addedAt: 1 },
                RootB: { treeUri: TREE_URI_A, displayName: 'RootB', addedAt: 2 },
            });

            await releaseAndroidLocalRoot('RootA');
            expect(releaseMock).not.toHaveBeenCalled();

            await releaseAndroidLocalRoot('RootB');
            expect(releaseMock).toHaveBeenCalledWith({ treeUri: TREE_URI_A });

            await releaseAndroidLocalRoot('DoesNotExist');
            expect(releaseMock).toHaveBeenCalledTimes(1);

            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_B, displayName: 'Music', addedAt: 3 },
            });
            dbState.snapshots.set('Music', {
                rootFolderName: 'Music',
                androidTreeUri: TREE_URI_B,
                scannedAt: 1,
                ignoredFolderPaths: ['Music/Podcasts'],
                tree: { name: 'Music', relativePath: 'Music', hash: 'h', files: [], children: [] },
            });
            await cleanupAndroidLocalRootIfUnused('Music');
            expect(dbMocks.deleteLocalLibrarySnapshot).not.toHaveBeenCalled();

            dbState.snapshots.set('Music', {
                rootFolderName: 'Music',
                androidTreeUri: TREE_URI_B,
                scannedAt: 1,
                ignoredFolderPaths: [],
                tree: { name: 'Music', relativePath: 'Music', hash: 'h', files: [], children: [] },
            });
            dbState.songs.set('keep', makeSong({ id: 'keep', filePath: 'Music/a.mp3', folderName: 'Music' }));
            await cleanupAndroidLocalRootIfUnused('Music');
            expect(dbMocks.deleteLocalLibrarySnapshot).not.toHaveBeenCalled();

            dbState.songs.clear();
            releaseMock.mockRejectedValueOnce(new Error('release error'));
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            await cleanupAndroidLocalRootIfUnused('Music');
            expect(dbMocks.deleteLocalLibrarySnapshot).toHaveBeenCalledWith('Music');
            expect((await getAndroidLocalRoots()).Music).toBeUndefined();
        });

        it('releases newly picked treeUri when reauthorizeAndroidLocalRoot scan throws empty or native error, unless shared', async () => {
            const { hooks } = createHooks();
            const SHARED_TREE_URI = 'content://com.android.externalstorage.documents/tree/primary%3AShared';
            const EMPTY_TREE_URI = 'content://com.android.externalstorage.documents/tree/primary%3AEmpty';
            const ERROR_TREE_URI = 'content://com.android.externalstorage.documents/tree/primary%3ABroken';

            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
                OtherRoot: { treeUri: SHARED_TREE_URI, displayName: 'OtherRoot', addedAt: 2 },
            });
            dbState.songs.set('s1', makeSong({ id: 's1', filePath: 'Music/01.flac', folderName: 'Music' }));

            const releaseMock = vi.fn(() => Promise.resolve({ released: true }));
            const pickMock = vi.fn<() => Promise<AndroidLocalDirectoryPickResult>>()
                .mockResolvedValueOnce({ status: 'selected', treeUri: EMPTY_TREE_URI, displayName: 'Empty', persisted: true })
                .mockResolvedValueOnce({ status: 'selected', treeUri: ERROR_TREE_URI, displayName: 'Broken', persisted: true })
                .mockResolvedValueOnce({ status: 'selected', treeUri: SHARED_TREE_URI, displayName: 'Shared', persisted: true });

            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>()
                .mockResolvedValueOnce({
                    treeUri: EMPTY_TREE_URI,
                    rootFolderName: 'Music',
                    relevantFileCount: 0,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [],
                    lyrics: [],
                    covers: [],
                })
                .mockRejectedValueOnce(new Error('native scan failed'))
                .mockRejectedValueOnce(new Error('shared scan failed'));

            installAndroidPlugin({
                pickLocalDirectory: pickMock,
                scanLocalDirectory: scanMock,
                releaseLocalDirectory: releaseMock,
            });

            await expect(reauthorizeAndroidLocalRoot('Music', hooks)).rejects.toThrow('UNAVAILABLE:Music:empty');
            expect(releaseMock).toHaveBeenCalledWith({ treeUri: EMPTY_TREE_URI });

            await expect(reauthorizeAndroidLocalRoot('Music', hooks)).rejects.toThrow('native scan failed');
            expect(releaseMock).toHaveBeenCalledWith({ treeUri: ERROR_TREE_URI });

            await expect(reauthorizeAndroidLocalRoot('Music', hooks)).rejects.toThrow('shared scan failed');
            expect(releaseMock).not.toHaveBeenCalledWith({ treeUri: SHARED_TREE_URI });
            expect(releaseMock).toHaveBeenCalledTimes(2);
        });

        it('serializes concurrent android_local_roots updates across releaseAndroidLocalRoot and scan persistence', async () => {
            const { hooks } = createHooks();
            dbState.cache.set('android_local_roots', {
                RootA: { treeUri: TREE_URI_A, displayName: 'RootA', addedAt: 1 },
                RootKeep: { treeUri: 'content://keep', displayName: 'RootKeep', addedAt: 2 },
            });

            const firstSaveGate = createDeferred<void>();
            let saveCount = 0;
            dbMocks.saveToCache.mockImplementation(async (key: string, data: unknown) => {
                saveCount += 1;
                if (saveCount === 1) {
                    await firstSaveGate.promise;
                }
                dbState.cache.set(key, data);
            });

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(() => Promise.resolve({
                    status: 'selected' as const,
                    treeUri: TREE_URI_B,
                    displayName: 'RootB',
                    persisted: true,
                })),
                releaseLocalDirectory: vi.fn(() => Promise.resolve({ released: true })),
                scanLocalDirectory: vi.fn(() => Promise.resolve({
                    treeUri: TREE_URI_B,
                    rootFolderName: 'RootB',
                    relevantFileCount: 1,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [
                        {
                            documentUri: `${TREE_URI_B}/doc/01.mp3`,
                            fileName: '01.mp3',
                            folderName: 'RootB',
                            relativePath: 'RootB/01.mp3',
                            size: 512,
                            lastModified: 1,
                            mimeType: 'audio/mpeg',
                            reused: false,
                            durationMs: 1000,
                            bitrate: 128000,
                            hasEmbeddedCover: false,
                        },
                    ],
                    lyrics: [],
                    covers: [],
                })),
            });

            const releasePromise = releaseAndroidLocalRoot('RootA');
            const importPromise = importAndroidLocalFolder(undefined, hooks);

            await vi.waitFor(() => {
                expect(saveCount).toBe(1);
            });
            firstSaveGate.resolve();

            await Promise.all([releasePromise, importPromise]);

            const finalRoots = await getAndroidLocalRoots();
            expect(finalRoots.RootA).toBeUndefined();
            expect(finalRoots.RootKeep?.treeUri).toBe('content://keep');
            expect(finalRoots.RootB?.treeUri).toBe(TREE_URI_B);
        });
    });
});
