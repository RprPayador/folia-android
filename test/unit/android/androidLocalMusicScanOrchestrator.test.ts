// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '@/types';
import {
    ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
    type AndroidLocalDirectoryPickResult,
    type AndroidLocalScanProgressEvent,
    type AndroidLocalScanRequest,
    type AndroidLocalScanResult,
} from '@/utils/androidRuntime';
import {
    clearAndroidPlugin,
    createDeferred,
    createHooks,
    DOC_URI_1,
    DOC_URI_2,
    installAndroidPlugin,
    makeResponse,
    makeSong,
    resetMockDbState,
    TREE_URI_A,
    TREE_URI_B,
} from './androidLocalMusicTestHarness';

// Unit tests for Android SAF folder import, scan orchestration, track reconciliation, concurrency guards, and DB merge.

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

const removeDeletedFromPlaylists = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({
    removeDeletedLocalSongsFromFoliaPlaylists: removeDeletedFromPlaylists,
}));

const statusMessages = vi.hoisted(() => [] as Array<{ type: string; text: string }>);
vi.mock('@/stores/useStatusMessageStore', () => ({
    setStatusMessage: vi.fn((msg: { type: string; text: string }) => {
        statusMessages.push(msg);
    }),
}));

const prepareLocalCoverBlobMock = vi.hoisted(() => vi.fn(
    (blob: Blob): Promise<{ assetId: string; blob: Blob } | null> => Promise.resolve({
        assetId: `asset_${String(blob.size)}`,
        blob,
    }),
));
const deleteUnreferencedLocalCoverAssetsMock = vi.hoisted(() => vi.fn<(assetIds: Iterable<string>) => Promise<void>>(
    () => Promise.resolve(),
));
vi.mock('@/services/localCoverAssetService', () => ({
    prepareLocalCoverBlob: prepareLocalCoverBlobMock,
    deleteUnreferencedLocalCoverAssets: deleteUnreferencedLocalCoverAssetsMock,
}));

import {
    importAndroidLocalFolder,
    reauthorizeAndroidLocalRoot,
} from '@/services/androidLocalMusicBridge';

describe('androidLocalMusic scanOrchestrator & trackReconciliation', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        resetMockDbState(dbState);
        statusMessages.length = 0;
        vi.clearAllMocks();
        clearAndroidPlugin();
        globalThis.fetch = originalFetch;
    });

    afterEach(() => {
        clearAndroidPlugin();
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    describe('importAndroidLocalFolder', () => {
        it('degrades cleanly with explicit errors outside Android or when plugin methods are missing', async () => {
            const { hooks } = createHooks();

            await expect(importAndroidLocalFolder(undefined, hooks))
                .rejects.toThrow('Android SAF local library bridge is unavailable');

            installAndroidPlugin({ pickLocalDirectory: vi.fn() });
            await expect(importAndroidLocalFolder(undefined, hooks))
                .rejects.toThrow('Android SAF local library bridge is unavailable');
        });

        it('handles pick cancellation, failed pick, non-persisted grant, and empty new folder', async () => {
            const { hooks, notifyUpdated } = createHooks();

            const pickMock = vi.fn<() => Promise<AndroidLocalDirectoryPickResult>>()
                .mockResolvedValueOnce({ status: 'cancelled' })
                .mockResolvedValueOnce({ status: 'failed', message: 'User denied SAF access' })
                .mockResolvedValueOnce({ status: 'selected', treeUri: TREE_URI_A, displayName: 'Music', persisted: false })
                .mockResolvedValueOnce({ status: 'selected', treeUri: TREE_URI_A, displayName: 'EmptyDir', persisted: true });

            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>()
                .mockResolvedValue({
                    treeUri: TREE_URI_A,
                    rootFolderName: 'EmptyDir',
                    relevantFileCount: 0,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [],
                    lyrics: [],
                    covers: [],
                });

            installAndroidPlugin({ pickLocalDirectory: pickMock, scanLocalDirectory: scanMock });

            expect(await importAndroidLocalFolder(undefined, hooks)).toEqual([]);
            await expect(importAndroidLocalFolder(undefined, hooks)).rejects.toThrow('User denied SAF access');
            await expect(importAndroidLocalFolder(undefined, hooks))
                .rejects.toThrow('Android folder permission could not be persisted');

            expect(await importAndroidLocalFolder(undefined, hooks)).toEqual([]);
            expect(statusMessages).toHaveLength(1);
            expect(statusMessages[0]?.type).toBe('info');
            expect(notifyUpdated).not.toHaveBeenCalled();
        });

        it('deduplicates colliding root names and reuses existing root name when same treeUri is picked', async () => {
            const { hooks } = createHooks();
            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 10 },
            });
            dbState.songs.set('existing', makeSong({
                id: 'existing',
                filePath: 'Music (2)/01.flac',
                folderName: 'Music (2)',
            }));

            const pickMock = vi.fn<() => Promise<AndroidLocalDirectoryPickResult>>()
                .mockResolvedValueOnce({ status: 'selected', treeUri: TREE_URI_B, displayName: 'Music', persisted: true })
                .mockResolvedValueOnce({ status: 'selected', treeUri: TREE_URI_A, displayName: 'Renamed', persisted: true });

            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>()
                .mockImplementation(req => Promise.resolve({
                    treeUri: req.treeUri,
                    rootFolderName: req.rootFolderName ?? 'Music',
                    relevantFileCount: 1,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [{
                        documentUri: `${req.treeUri}/document/a`,
                        fileName: '01.flac',
                        folderName: req.rootFolderName ?? 'Music',
                        relativePath: `${req.rootFolderName ?? 'Music'}/01.flac`,
                        size: 500,
                        lastModified: 1000,
                        mimeType: 'audio/flac',
                        reused: false,
                        durationMs: 120000,
                        bitrate: 320000,
                        hasEmbeddedCover: false,
                    }],
                    lyrics: [],
                    covers: [],
                }));

            installAndroidPlugin({ pickLocalDirectory: pickMock, scanLocalDirectory: scanMock });

            await importAndroidLocalFolder(undefined, hooks);
            expect(scanMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
                treeUri: TREE_URI_B,
                rootFolderName: 'Music (3)',
            }));

            await importAndroidLocalFolder(undefined, hooks);
            expect(scanMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
                treeUri: TREE_URI_A,
                rootFolderName: 'Music',
            }));
        });

        it('maps tracks, decodes BOM sidecar lyrics, prioritizes folder covers, and forwards scan progress', async () => {
            const { hooks, progressEvents, notifyUpdated } = createHooks();
            const lrcDocUri = `${TREE_URI_A}/document/01.lrc`;
            const transDocUri = `${TREE_URI_A}/document/01.t.lrc`;
            const pngCoverUri = `${TREE_URI_A}/document/cover.png`;
            const jpgCoverUri = `${TREE_URI_A}/document/cover.jpg`;

            const utf16LeLyric = new Uint8Array([
                0xFF, 0xFE,
                0x5B, 0x00, 0x30, 0x00, 0x30, 0x00, 0x3A, 0x00, 0x30, 0x00, 0x31, 0x00, 0x5D, 0x00, 0x48, 0x00, 0x69, 0x00,
            ]);
            const utf8BomTrans = new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode('[00:01]你好')]);

            const fetchMock = vi.fn((url: string | URL | Request) => {
                const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
                if (rawUrl.includes(encodeURIComponent(lrcDocUri))) {
                    return Promise.resolve(makeResponse(utf16LeLyric));
                }
                if (rawUrl.includes(encodeURIComponent(transDocUri))) {
                    return Promise.resolve(makeResponse(utf8BomTrans));
                }
                if (rawUrl.includes(encodeURIComponent(pngCoverUri))) {
                    return Promise.resolve(makeResponse(new Uint8Array([1, 2, 3, 4])));
                }
                return Promise.resolve(makeResponse('', false, 404));
            });
            globalThis.fetch = fetchMock as unknown as typeof fetch;

            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>()
                .mockImplementation(() => {
                    window.dispatchEvent(new CustomEvent<AndroidLocalScanProgressEvent>(
                        ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
                        { detail: { active: true, folderName: 'Music', completedSongs: 1, totalSongs: 2 } },
                    ));
                    return Promise.resolve({
                        treeUri: TREE_URI_A,
                        rootFolderName: 'Music',
                        relevantFileCount: 5,
                        ignoreRuleCount: 0,
                        unreadablePaths: [],
                        audioTracks: [
                            {
                                documentUri: DOC_URI_1,
                                fileName: '01.flac',
                                folderName: 'Music/Album',
                                relativePath: 'Music/Album/01.flac',
                                size: 2048,
                                lastModified: 100,
                                mimeType: 'audio/flac',
                                reused: false,
                                durationMs: 210000,
                                bitrate: 900000,
                                title: 'Tag Title',
                                albumArtist: 'Album Artist Only',
                                album: 'Album One',
                                trackNumber: 1,
                                discNumber: 1,
                                hasEmbeddedCover: true,
                            },
                            {
                                documentUri: DOC_URI_2,
                                fileName: 'Artist B - Fallback Title.mp3',
                                folderName: 'Music/Album',
                                relativePath: 'Music/Album/Artist B - Fallback Title.mp3',
                                size: 1024,
                                lastModified: 200,
                                mimeType: '',
                                reused: false,
                                durationMs: 0,
                                bitrate: 0,
                                hasEmbeddedCover: false,
                            },
                        ],
                        lyrics: [
                            { name: '01.lrc', relativePath: 'Music/Album/01.lrc', kind: 'lyric', size: 20, lastModified: 100, documentUri: lrcDocUri },
                            { name: '01.t.lrc', relativePath: 'Music/Album/01.t.lrc', kind: 'translationLyric', size: 15, lastModified: 100, documentUri: transDocUri },
                        ],
                        covers: [
                            { name: 'cover.jpg', relativePath: 'Music/Album/cover.jpg', folderName: 'Music/Album', size: 10, lastModified: 100, documentUri: jpgCoverUri, mimeType: 'image/jpeg' },
                            { name: 'cover.png', relativePath: 'Music/Album/cover.png', folderName: 'Music/Album', size: 12, lastModified: 100, documentUri: pngCoverUri, mimeType: 'image/png' },
                        ],
                    });
                });

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(() => Promise.resolve({
                    status: 'selected' as const,
                    treeUri: TREE_URI_A,
                    displayName: 'Music',
                    persisted: true,
                })),
                scanLocalDirectory: scanMock,
            });

            const songs = await importAndroidLocalFolder(undefined, hooks);
            expect(songs).toHaveLength(2);
            expect(notifyUpdated).toHaveBeenCalledOnce();

            expect(progressEvents[0]?.active).toBe(true);
            expect(progressEvents[1]).toEqual({ active: true, folderName: 'Music', completedSongs: 1, totalSongs: 2 });
            expect(progressEvents.at(-1)?.active).toBe(false);

            expect(songs[0]).toMatchObject({
                title: 'Tag Title',
                mimeType: 'audio/flac',
                localCoverSource: 'folder',
                localCoverAssetId: 'asset_4',
                hasLocalLyrics: true,
                localLyricsContent: '[00:01]Hi',
                localLyricsOrigin: 'sidecar',
                hasLocalTranslationLyrics: true,
                localTranslationLyricsContent: '[00:01]你好',
                localTranslationLyricsOrigin: 'sidecar',
            });
            expect(songs[0]?.importedMetadata.artistNames).toEqual(['Album Artist Only']);

            expect(songs[1]).toMatchObject({
                title: 'Fallback Title',
                mimeType: 'audio/*',
                localCoverSource: 'folder',
                localCoverAssetId: 'asset_4',
            });
            expect(songs[1]?.importedMetadata.artistNames).toEqual(['Artist B']);

            const coverFetchCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('kind=cover'));
            expect(coverFetchCalls).toHaveLength(1);
        });

        it('handles rescan access-lost, empty-error vs ignore-rules, unreadable branch grafting, upload lyrics retention, and batching', async () => {
            const { hooks, progressEvents } = createHooks();

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                scanLocalDirectory: vi.fn(),
            });
            await expect(importAndroidLocalFolder('Music', hooks)).rejects.toThrow('ACCESS_LOST:Music');

            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 10 },
            });
            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: true, readable: false, displayName: 'Music' })),
                scanLocalDirectory: vi.fn(),
            });
            await expect(importAndroidLocalFolder('Music', hooks)).rejects.toThrow('ACCESS_LOST:Music');

            const keptSong = makeSong({
                id: 's_reused',
                filePath: 'Music/Album/01.flac',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                localLyricsOrigin: 'upload',
                localLyricsContent: '[00:00]Uploaded',
                localLyricsFormat: 'ttml',
                localTranslationLyricsOrigin: 'upload',
                localTranslationLyricsContent: '[00:00]Uploaded Trans',
                localCoverSource: 'embedded',
                localCoverAssetId: 'emb_asset_1',
            });
            const unreadableSong = makeSong({
                id: 's_unreadable',
                filePath: 'Music/Broken/02.flac',
                folderName: 'Music/Broken',
                androidTreeUri: TREE_URI_A,
            });
            const deletedSong = makeSong({
                id: 's_deleted',
                filePath: 'Music/Album/removed.mp3',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
            });
            dbState.songs.set(keptSong.id, keptSong);
            dbState.songs.set(unreadableSong.id, unreadableSong);
            dbState.songs.set(deletedSong.id, deletedSong);

            dbState.snapshots.set('Music', {
                rootFolderName: 'Music',
                androidTreeUri: TREE_URI_A,
                scannedAt: 10,
                ignoredFolderPaths: [],
                tree: {
                    name: 'Music',
                    relativePath: 'Music',
                    hash: 'old',
                    files: [],
                    children: [
                        {
                            name: 'Broken',
                            relativePath: 'Music/Broken',
                            hash: 'broken_hash',
                            files: [{
                                name: '02.flac',
                                relativePath: 'Music/Broken/02.flac',
                                kind: 'audio',
                                size: 1024,
                                lastModified: 1700000000000,
                                signature: 'Music/Broken/02.flac::1024::1700000000000',
                            }],
                            children: [],
                        },
                    ],
                },
            });

            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>()
                .mockResolvedValueOnce({
                    treeUri: TREE_URI_A,
                    rootFolderName: 'Music',
                    relevantFileCount: 0,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [],
                    lyrics: [],
                    covers: [],
                })
                .mockRejectedValueOnce(new Error('native scan boom'))
                .mockResolvedValueOnce({
                    treeUri: TREE_URI_A,
                    rootFolderName: 'Music',
                    relevantFileCount: 1,
                    ignoreRuleCount: 0,
                    unreadablePaths: ['Music/Broken'],
                    audioTracks: [
                        {
                            documentUri: DOC_URI_1,
                            fileName: '01.flac',
                            folderName: 'Music/Album',
                            relativePath: 'Music/Album/01.flac',
                            size: 1024,
                            lastModified: 1700000000000,
                            mimeType: 'audio/flac',
                            reused: true,
                            durationMs: 0,
                            bitrate: 0,
                            hasEmbeddedCover: true,
                        },
                    ],
                    lyrics: [],
                    covers: [],
                });

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: true, readable: true, displayName: 'Music' })),
                scanLocalDirectory: scanMock,
            });

            await expect(importAndroidLocalFolder('Music', hooks)).rejects.toThrow('UNAVAILABLE:Music:empty');

            progressEvents.length = 0;
            await expect(importAndroidLocalFolder('Music', hooks)).rejects.toThrow('native scan boom');
            expect(progressEvents.at(-1)?.active).toBe(false);

            removeDeletedFromPlaylists.mockRejectedValueOnce(new Error('playlist store busy'));
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            const rescanned = await importAndroidLocalFolder('Music', hooks);
            expect(rescanned.map(s => s.id).sort()).toEqual(['s_reused', 's_unreadable']);
            expect(dbMocks.deleteLocalSongs).toHaveBeenCalledWith(['s_deleted']);

            const updatedKept = rescanned.find(s => s.id === 's_reused');
            expect(updatedKept).toMatchObject({
                localLyricsOrigin: 'upload',
                localLyricsContent: '[00:00]Uploaded',
                localTranslationLyricsOrigin: 'upload',
                localTranslationLyricsContent: '[00:00]Uploaded Trans',
                localCoverSource: 'embedded',
                localCoverAssetId: 'emb_asset_1',
            });
        });

        it('batches saveLocalSongs calls in chunks of 200 tracks', async () => {
            const { hooks } = createHooks();
            const tracks = Array.from({ length: 205 }, (_, idx) => ({
                documentUri: `${TREE_URI_A}/document/${String(idx)}`,
                fileName: `track_${String(idx)}.mp3`,
                folderName: 'Music',
                relativePath: `Music/track_${String(idx)}.mp3`,
                size: 100 + idx,
                lastModified: 1000,
                mimeType: 'audio/mpeg',
                reused: false,
                durationMs: 10000,
                bitrate: 128000,
                hasEmbeddedCover: false,
            }));

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(() => Promise.resolve({
                    status: 'selected' as const,
                    treeUri: TREE_URI_A,
                    displayName: 'Music',
                    persisted: true,
                })),
                scanLocalDirectory: vi.fn(() => Promise.resolve({
                    treeUri: TREE_URI_A,
                    rootFolderName: 'Music',
                    relevantFileCount: 205,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: tracks,
                    lyrics: [],
                    covers: [],
                })),
            });

            const imported = await importAndroidLocalFolder(undefined, hooks);
            expect(imported).toHaveLength(205);
            expect(dbMocks.saveLocalSongs).toHaveBeenCalledTimes(2);
            expect(dbMocks.saveLocalSongs.mock.calls[0]?.[0]).toHaveLength(200);
            expect(dbMocks.saveLocalSongs.mock.calls[1]?.[0]).toHaveLength(5);
        });

        it('invalidates stale embedded cover cache on non-reused rescan without folder cover while preserving reused tracks', async () => {
            const { hooks } = createHooks();
            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
            });
            dbState.songs.set('changed_with_cover', makeSong({
                id: 'changed_with_cover',
                fileName: '01.flac',
                filePath: 'Music/Album/01.flac',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: true,
                localCoverAssetId: 'old_embedded_cover_1',
                localCoverSource: 'embedded',
            }));
            dbState.songs.set('changed_no_cover', makeSong({
                id: 'changed_no_cover',
                fileName: '02.mp3',
                filePath: 'Music/Album/02.mp3',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_2,
                androidHasEmbeddedCover: true,
                localCoverAssetId: 'old_embedded_cover_2',
                localCoverSource: 'embedded',
            }));
            dbState.songs.set('unchanged_reused', makeSong({
                id: 'unchanged_reused',
                fileName: '03.flac',
                filePath: 'Music/Album/03.flac',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: `${TREE_URI_A}/document/03`,
                androidHasEmbeddedCover: true,
                localCoverAssetId: 'kept_embedded_cover_3',
                localCoverSource: 'embedded',
            }));

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: true, readable: true, displayName: 'Music' })),
                scanLocalDirectory: vi.fn(() => Promise.resolve({
                    treeUri: TREE_URI_A,
                    rootFolderName: 'Music',
                    relevantFileCount: 3,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    audioTracks: [
                        {
                            documentUri: DOC_URI_1,
                            fileName: '01.flac',
                            folderName: 'Music/Album',
                            relativePath: 'Music/Album/01.flac',
                            size: 2048,
                            lastModified: 1700000009000,
                            mimeType: 'audio/flac',
                            reused: false,
                            durationMs: 180000,
                            bitrate: 850000,
                            hasEmbeddedCover: true,
                        },
                        {
                            documentUri: DOC_URI_2,
                            fileName: '02.mp3',
                            folderName: 'Music/Album',
                            relativePath: 'Music/Album/02.mp3',
                            size: 2048,
                            lastModified: 1700000009000,
                            mimeType: 'audio/mpeg',
                            reused: false,
                            durationMs: 180000,
                            bitrate: 320000,
                            hasEmbeddedCover: false,
                        },
                        {
                            documentUri: `${TREE_URI_A}/document/03`,
                            fileName: '03.flac',
                            folderName: 'Music/Album',
                            relativePath: 'Music/Album/03.flac',
                            size: 1024,
                            lastModified: 1700000000000,
                            mimeType: 'audio/flac',
                            reused: true,
                            durationMs: 180000,
                            bitrate: 850000,
                            hasEmbeddedCover: true,
                        },
                    ],
                    lyrics: [],
                    covers: [],
                })),
            });

            const songs = await importAndroidLocalFolder('Music', hooks);
            const changedWithCover = songs.find(song => song.id === 'changed_with_cover');
            const changedNoCover = songs.find(song => song.id === 'changed_no_cover');
            const unchangedReused = songs.find(song => song.id === 'unchanged_reused');

            expect(changedWithCover?.localCoverAssetId).toBeUndefined();
            expect(changedWithCover?.localCoverSource).toBeUndefined();
            expect(changedWithCover?.androidHasEmbeddedCover).toBe(true);

            expect(changedNoCover?.localCoverAssetId).toBeUndefined();
            expect(changedNoCover?.localCoverSource).toBeUndefined();
            expect(changedNoCover?.androidHasEmbeddedCover).toBe(false);

            expect(unchangedReused?.localCoverAssetId).toBe('kept_embedded_cover_3');
            expect(unchangedReused?.localCoverSource).toBe('embedded');

            expect(deleteUnreferencedLocalCoverAssetsMock).toHaveBeenCalledTimes(1);
            expect(Array.from(deleteUnreferencedLocalCoverAssetsMock.mock.calls[0][0])).toEqual([
                'old_embedded_cover_1',
                'old_embedded_cover_2',
            ]);
            expect(dbMocks.saveLocalSongs.mock.invocationCallOrder[0]).toBeLessThan(
                deleteUnreferencedLocalCoverAssetsMock.mock.invocationCallOrder[0],
            );
        });
    });

    describe('concurrency guards & DB reconciliation', () => {
        it('deduplicates concurrent scans of the same root so no duplicate songs are created', async () => {
            const { hooks, progressEvents } = createHooks();
            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
            });

            const scanDeferred = createDeferred<AndroidLocalScanResult>();
            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>(
                () => scanDeferred.promise,
            );
            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: true, readable: true, displayName: 'Music' })),
                scanLocalDirectory: scanMock,
            });

            const firstScan = importAndroidLocalFolder('Music', hooks);
            const secondScan = importAndroidLocalFolder('Music', hooks);

            await vi.waitFor(() => {
                expect(scanMock).toHaveBeenCalledTimes(1);
            });

            scanDeferred.resolve({
                treeUri: TREE_URI_A,
                rootFolderName: 'Music',
                relevantFileCount: 1,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                audioTracks: [
                    {
                        documentUri: DOC_URI_1,
                        fileName: '01.flac',
                        folderName: 'Music/Album',
                        relativePath: 'Music/Album/01.flac',
                        size: 2048,
                        lastModified: 100,
                        mimeType: 'audio/flac',
                        reused: false,
                        durationMs: 210000,
                        bitrate: 900000,
                        title: 'Single Flight Track',
                        hasEmbeddedCover: false,
                    },
                ],
                lyrics: [],
                covers: [],
            });

            const [songsA, songsB] = await Promise.all([firstScan, secondScan]);
            expect(scanMock).toHaveBeenCalledTimes(1);
            expect(songsA).toHaveLength(1);
            expect(songsB).toHaveLength(1);
            expect(songsA[0]?.id).toBe(songsB[0]?.id);
            expect(dbState.songs.size).toBe(1);
            expect(progressEvents.filter(event => !event.active)).toHaveLength(1);
        });

        it('filters scan progress events by rootFolderName and only emits active:false when all active scans end', async () => {
            const hooksMusic = createHooks();
            const hooksAlbums = createHooks();
            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
                Albums: { treeUri: TREE_URI_B, displayName: 'Albums', addedAt: 2 },
            });

            const musicDeferred = createDeferred<AndroidLocalScanResult>();
            const albumsDeferred = createDeferred<AndroidLocalScanResult>();
            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>((req) => (
                req.rootFolderName === 'Music' ? musicDeferred.promise : albumsDeferred.promise
            ));

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(({ treeUri }: { treeUri: string }) => Promise.resolve({
                    granted: true,
                    readable: true,
                    displayName: treeUri === TREE_URI_A ? 'Music' : 'Albums',
                })),
                scanLocalDirectory: scanMock,
            });

            const musicPromise = importAndroidLocalFolder('Music', hooksMusic.hooks);
            const albumsPromise = importAndroidLocalFolder('Albums', hooksAlbums.hooks);

            await vi.waitFor(() => {
                expect(scanMock).toHaveBeenCalledTimes(2);
            });

            window.dispatchEvent(new CustomEvent<AndroidLocalScanProgressEvent>(
                ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
                { detail: { active: true, folderName: 'Music', completedSongs: 1, totalSongs: 2 } },
            ));
            window.dispatchEvent(new CustomEvent<AndroidLocalScanProgressEvent>(
                ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
                { detail: { active: true, folderName: 'Albums', completedSongs: 3, totalSongs: 5 } },
            ));

            expect(hooksMusic.progressEvents).toContainEqual({
                active: true,
                folderName: 'Music',
                completedSongs: 1,
                totalSongs: 2,
            });
            expect(hooksMusic.progressEvents.some(event => event.folderName === 'Albums')).toBe(false);
            expect(hooksAlbums.progressEvents).toContainEqual({
                active: true,
                folderName: 'Albums',
                completedSongs: 3,
                totalSongs: 5,
            });
            expect(hooksAlbums.progressEvents.some(event => event.folderName === 'Music')).toBe(false);

            musicDeferred.resolve({
                treeUri: TREE_URI_A,
                rootFolderName: 'Music',
                relevantFileCount: 1,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                audioTracks: [
                    {
                        documentUri: DOC_URI_1,
                        fileName: '01.flac',
                        folderName: 'Music',
                        relativePath: 'Music/01.flac',
                        size: 1024,
                        lastModified: 1,
                        mimeType: 'audio/flac',
                        reused: false,
                        durationMs: 1000,
                        bitrate: 128000,
                        hasEmbeddedCover: false,
                    },
                ],
                lyrics: [],
                covers: [],
            });
            await musicPromise;
            expect(hooksMusic.progressEvents.some(event => !event.active)).toBe(false);
            expect(hooksAlbums.progressEvents.some(event => !event.active)).toBe(false);

            albumsDeferred.resolve({
                treeUri: TREE_URI_B,
                rootFolderName: 'Albums',
                relevantFileCount: 1,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                audioTracks: [
                    {
                        documentUri: `${TREE_URI_B}/doc/01.mp3`,
                        fileName: '01.mp3',
                        folderName: 'Albums',
                        relativePath: 'Albums/01.mp3',
                        size: 1024,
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
            });
            await albumsPromise;
            expect(hooksAlbums.progressEvents.at(-1)).toEqual({
                active: false,
                folderName: 'Albums',
                completedSongs: 0,
                totalSongs: 0,
            });
        });

        it('skips saveLocalSongs for unchanged reused tracks and merges concurrent edits onto latest DB records', async () => {
            const { hooks } = createHooks();
            const lrc1Uri = `${TREE_URI_A}/document/01.lrc`;
            const lrc2Uri = `${TREE_URI_A}/document/02.lrc`;
            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
            });

            const unchangedSong = makeSong({
                id: 'unchanged_reused',
                fileName: '01.flac',
                filePath: 'Music/Album/01.flac',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: false,
                fileSize: 1024,
                fileLastModified: 1700000000000,
                fileSignature: 'Music/Album/01.flac::1024::1700000000000',
            });
            const changedSong = makeSong({
                id: 'disk_changed',
                fileName: '02.mp3',
                filePath: 'Music/Album/02.mp3',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_2,
                androidHasEmbeddedCover: false,
                fileSize: 1024,
                fileLastModified: 1700000000000,
                fileSignature: 'Music/Album/02.mp3::1024::1700000000000',
            });
            dbState.songs.set(unchangedSong.id, unchangedSong);
            dbState.songs.set(changedSong.id, changedSong);

            globalThis.fetch = vi.fn((url: string | URL | Request) => {
                const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
                if (rawUrl.includes(encodeURIComponent(lrc1Uri))) {
                    return Promise.resolve(makeResponse('[00:01]Disk Sidecar 1'));
                }
                if (rawUrl.includes(encodeURIComponent(lrc2Uri))) {
                    return Promise.resolve(makeResponse('[00:01]Disk Sidecar 2'));
                }
                return Promise.resolve(makeResponse('', false, 404));
            }) as unknown as typeof fetch;

            const scanDeferred = createDeferred<AndroidLocalScanResult>();
            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>(
                () => scanDeferred.promise,
            );
            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: true, readable: true, displayName: 'Music' })),
                scanLocalDirectory: scanMock,
            });

            const rescanPromise = importAndroidLocalFolder('Music', hooks);
            await vi.waitFor(() => {
                expect(scanMock).toHaveBeenCalledTimes(1);
            });

            const matchedLyricsA = {
                lines: [{ startTime: 1, endTime: 3, words: [], fullText: 'Concurrent Matched A' }],
            };
            const matchedLyricsB = {
                lines: [{ startTime: 2, endTime: 4, words: [], fullText: 'Concurrent Matched B' }],
            };
            const onlineMetadataA = {
                source: 'netease' as const,
                title: 'Online Title A',
                artists: [{ name: 'Online Artist A' }],
                album: { name: 'Online Album A' },
                matchMode: 'manual' as const,
                matchedAt: 1700001000000,
            };
            const onlineMetadataB = {
                source: 'qq' as const,
                title: 'User Selected Title B',
                artists: [{ name: 'Online Artist B' }],
                matchMode: 'manual' as const,
                matchedAt: 1700002000000,
            };
            dbState.songs.set(unchangedSong.id, {
                ...unchangedSong,
                title: 'Online Title A',
                titleOrigin: 'manual-match',
                onlineMetadata: onlineMetadataA,
                matchedLyrics: matchedLyricsA,
                hasManualLyricSelection: true,
                matchedIsPureMusic: false,
                markedPureMusic: true,
                matchedLyricsSongId: 'song_a_999',
                matchedLyricsSource: 'netease',
                noAutoMatch: true,
                lyricsSource: 'online',
                useOnlineCover: true,
                hasLocalLyrics: true,
                localLyricsContent: '[00:01]Uploaded Lyric A',
                localLyricsFormat: 'ttml',
                localLyricsOrigin: 'upload',
                hasLocalTranslationLyrics: true,
                localTranslationLyricsContent: '[00:01]Uploaded Trans A',
                localTranslationLyricsOrigin: 'upload',
            });
            dbState.songs.set(changedSong.id, {
                ...changedSong,
                title: 'User Selected Title B',
                titleOrigin: 'manual-match',
                onlineMetadata: onlineMetadataB,
                matchedLyrics: matchedLyricsB,
                hasManualLyricSelection: true,
                matchedIsPureMusic: false,
                markedPureMusic: true,
                matchedLyricsSongId: 'song_b_888',
                matchedLyricsSource: 'qq',
                noAutoMatch: true,
                lyricsSource: 'local',
                useOnlineCover: true,
                hasLocalLyrics: true,
                localLyricsContent: '[00:02]Uploaded Lyric B',
                localLyricsFormat: 'vtt',
                localLyricsOrigin: 'upload',
            });

            scanDeferred.resolve({
                treeUri: TREE_URI_A,
                rootFolderName: 'Music',
                relevantFileCount: 4,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                audioTracks: [
                    {
                        documentUri: DOC_URI_1,
                        fileName: '01.flac',
                        folderName: 'Music/Album',
                        relativePath: 'Music/Album/01.flac',
                        size: 1024,
                        lastModified: 1700000000000,
                        mimeType: 'audio/flac',
                        reused: true,
                        durationMs: 180000,
                        bitrate: 850000,
                        hasEmbeddedCover: false,
                    },
                    {
                        documentUri: DOC_URI_2,
                        fileName: '02.mp3',
                        folderName: 'Music/Album',
                        relativePath: 'Music/Album/02.mp3',
                        size: 2048,
                        lastModified: 1700009999000,
                        mimeType: 'audio/mpeg',
                        reused: false,
                        durationMs: 220000,
                        bitrate: 320000,
                        title: 'Updated Tag Title B',
                        hasEmbeddedCover: false,
                    },
                ],
                lyrics: [
                    { name: '01.lrc', relativePath: 'Music/Album/01.lrc', kind: 'lyric', size: 20, lastModified: 1700000001000, documentUri: lrc1Uri },
                    { name: '02.lrc', relativePath: 'Music/Album/02.lrc', kind: 'lyric', size: 20, lastModified: 1700000001000, documentUri: lrc2Uri },
                ],
                covers: [],
            });

            const finalSongs = await rescanPromise;

            expect(dbMocks.saveLocalSongs).toHaveBeenCalledTimes(1);
            const persistedBatch = dbMocks.saveLocalSongs.mock.calls[0]?.[0] ?? [];
            expect(persistedBatch.map(song => song.id)).toEqual(['disk_changed']);

            const finalUnchanged = finalSongs.find(song => song.id === 'unchanged_reused');
            expect(finalUnchanged).toMatchObject({
                title: 'Online Title A',
                titleOrigin: 'manual-match',
                onlineMetadata: onlineMetadataA,
                matchedLyrics: matchedLyricsA,
                hasManualLyricSelection: true,
                markedPureMusic: true,
                matchedLyricsSongId: 'song_a_999',
                matchedLyricsSource: 'netease',
                noAutoMatch: true,
                lyricsSource: 'online',
                useOnlineCover: true,
                hasLocalLyrics: true,
                localLyricsContent: '[00:01]Uploaded Lyric A',
                localLyricsFormat: 'ttml',
                localLyricsOrigin: 'upload',
                hasLocalTranslationLyrics: true,
                localTranslationLyricsContent: '[00:01]Uploaded Trans A',
                localTranslationLyricsOrigin: 'upload',
            });
            expect(dbState.songs.get('unchanged_reused')).toEqual(finalUnchanged);

            const finalChanged = finalSongs.find(song => song.id === 'disk_changed');
            expect(finalChanged).toMatchObject({
                fileSize: 2048,
                fileLastModified: 1700009999000,
                fileSignature: 'Music/Album/02.mp3::2048::1700009999000',
                title: 'User Selected Title B',
                titleOrigin: 'manual-match',
                importedMetadata: expect.objectContaining({ title: 'Updated Tag Title B' }),
                onlineMetadata: onlineMetadataB,
                matchedLyrics: matchedLyricsB,
                hasManualLyricSelection: true,
                markedPureMusic: true,
                matchedLyricsSongId: 'song_b_888',
                matchedLyricsSource: 'qq',
                noAutoMatch: true,
                lyricsSource: 'local',
                useOnlineCover: true,
                hasLocalLyrics: true,
                localLyricsContent: '[00:02]Uploaded Lyric B',
                localLyricsFormat: 'vtt',
                localLyricsOrigin: 'upload',
            });
            expect(dbState.songs.get('disk_changed')).toEqual(finalChanged);
        });

        it('persists reused tracks when reauthorization updates URIs or sidecar lyrics/folder cover change, while preserving concurrent edits', async () => {
            const { hooks } = createHooks();
            const newDocUri1 = `${TREE_URI_B}/document/primary%3AMusic%2FAlbum%2F01.flac`;
            const newDocUri2 = `${TREE_URI_B}/document/primary%3AMusic%2FAlbum%2F02.mp3`;
            const newLrcUri = `${TREE_URI_B}/document/02.lrc`;
            const newCoverUri = `${TREE_URI_B}/document/cover.jpg`;

            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
            });
            const song1 = makeSong({
                id: 'reauth_song_1',
                fileName: '01.flac',
                filePath: 'Music/Album/01.flac',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: false,
                fileSize: 1024,
                fileLastModified: 1700000000000,
                fileSignature: 'Music/Album/01.flac::1024::1700000000000',
            });
            const song2 = makeSong({
                id: 'reauth_song_2',
                fileName: '02.mp3',
                filePath: 'Music/Album/02.mp3',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_2,
                androidHasEmbeddedCover: false,
                fileSize: 1024,
                fileLastModified: 1700000000000,
                fileSignature: 'Music/Album/02.mp3::1024::1700000000000',
                hasLocalLyrics: true,
                localLyricsContent: '[00:01]Old Sidecar',
                localLyricsOrigin: 'sidecar',
            });
            dbState.songs.set(song1.id, song1);
            dbState.songs.set(song2.id, song2);

            globalThis.fetch = vi.fn((url: string | URL | Request) => {
                const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
                if (rawUrl.includes(encodeURIComponent(newLrcUri))) {
                    return Promise.resolve(makeResponse('[00:01]Updated Sidecar'));
                }
                if (rawUrl.includes(encodeURIComponent(newCoverUri))) {
                    return Promise.resolve(makeResponse(new Uint8Array([1, 2, 3, 4, 5, 6, 7])));
                }
                return Promise.resolve(makeResponse('', false, 404));
            }) as unknown as typeof fetch;

            const scanDeferred = createDeferred<AndroidLocalScanResult>();
            const scanMock = vi.fn<(req: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>>(
                () => scanDeferred.promise,
            );
            installAndroidPlugin({
                pickLocalDirectory: vi.fn(() => Promise.resolve({
                    status: 'selected' as const,
                    treeUri: TREE_URI_B,
                    displayName: 'Music',
                    persisted: true,
                })),
                releaseLocalDirectory: vi.fn(() => Promise.resolve({ released: true })),
                scanLocalDirectory: scanMock,
            });

            const reauthPromise = reauthorizeAndroidLocalRoot('Music', hooks);
            await vi.waitFor(() => {
                expect(scanMock).toHaveBeenCalledTimes(1);
            });

            const onlineMetadata2 = {
                source: 'netease' as const,
                title: 'Online Song 2',
                artists: [{ name: 'Artist 2' }],
                matchMode: 'manual' as const,
                matchedAt: 1700003000000,
            };
            dbState.songs.set(song1.id, {
                ...song1,
                markedPureMusic: true,
                useOnlineCover: true,
            });
            dbState.songs.set(song2.id, {
                ...song2,
                hasManualLyricSelection: true,
                onlineMetadata: onlineMetadata2,
            });

            scanDeferred.resolve({
                treeUri: TREE_URI_B,
                rootFolderName: 'Music',
                relevantFileCount: 4,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                audioTracks: [
                    {
                        documentUri: newDocUri1,
                        fileName: '01.flac',
                        folderName: 'Music/Album',
                        relativePath: 'Music/Album/01.flac',
                        size: 1024,
                        lastModified: 1700000000000,
                        mimeType: 'audio/flac',
                        reused: true,
                        durationMs: 180000,
                        bitrate: 850000,
                        hasEmbeddedCover: false,
                    },
                    {
                        documentUri: newDocUri2,
                        fileName: '02.mp3',
                        folderName: 'Music/Album',
                        relativePath: 'Music/Album/02.mp3',
                        size: 1024,
                        lastModified: 1700000000000,
                        mimeType: 'audio/mpeg',
                        reused: true,
                        durationMs: 180000,
                        bitrate: 850000,
                        hasEmbeddedCover: false,
                    },
                ],
                lyrics: [
                    { name: '02.lrc', relativePath: 'Music/Album/02.lrc', kind: 'lyric', size: 22, lastModified: 1700005000000, documentUri: newLrcUri },
                ],
                covers: [
                    { name: 'cover.jpg', relativePath: 'Music/Album/cover.jpg', folderName: 'Music/Album', size: 7, lastModified: 1700005000000, documentUri: newCoverUri, mimeType: 'image/jpeg' },
                ],
            });

            expect(await reauthPromise).toBe('restored');
            expect(dbMocks.saveLocalSongs).toHaveBeenCalledTimes(1);
            const persisted = dbMocks.saveLocalSongs.mock.calls[0]?.[0] ?? [];
            expect(persisted.map(song => song.id).sort()).toEqual(['reauth_song_1', 'reauth_song_2']);

            expect(dbState.songs.get('reauth_song_1')).toMatchObject({
                androidTreeUri: TREE_URI_B,
                androidDocumentUri: newDocUri1,
                localCoverSource: 'folder',
                localCoverAssetId: 'asset_7',
                markedPureMusic: true,
                useOnlineCover: true,
            });
            expect(dbState.songs.get('reauth_song_2')).toMatchObject({
                androidTreeUri: TREE_URI_B,
                androidDocumentUri: newDocUri2,
                localCoverSource: 'folder',
                localCoverAssetId: 'asset_7',
                hasLocalLyrics: true,
                localLyricsContent: '[00:01]Updated Sidecar',
                localLyricsOrigin: 'sidecar',
                hasManualLyricSelection: true,
                onlineMetadata: onlineMetadata2,
            });
        });

        it('finalizes single-directory scan via getLocalSongsByIds without reading unrelated directory songs', async () => {
            const { hooks } = createHooks();
            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 1 },
            });
            const targetSong = makeSong({
                id: 'target_1',
                fileName: '01.flac',
                filePath: 'Music/Album/01.flac',
                folderName: 'Music/Album',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
            });
            const unreadableSong = makeSong({
                id: 'target_unreadable',
                fileName: '02.flac',
                filePath: 'Music/Broken/02.flac',
                folderName: 'Music/Broken',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: `${TREE_URI_A}/document/broken`,
            });
            dbState.songs.set(targetSong.id, targetSong);
            dbState.songs.set(unreadableSong.id, unreadableSong);
            for (let i = 0; i < 50; i += 1) {
                const other = makeSong({
                    id: `unrelated_${i}`,
                    fileName: `other_${i}.mp3`,
                    filePath: `OtherRoot/Album/other_${i}.mp3`,
                    folderName: 'OtherRoot/Album',
                    androidTreeUri: TREE_URI_B,
                    androidDocumentUri: `${TREE_URI_B}/document/other_${i}`,
                });
                dbState.songs.set(other.id, other);
            }

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({
                    granted: true,
                    readable: true,
                    displayName: 'Music',
                })),
                scanLocalDirectory: vi.fn(() => {
                    dbState.songs.set(targetSong.id, {
                        ...targetSong,
                        markedPureMusic: true,
                    });
                    dbMocks.getLocalSongs.mockClear();
                    return Promise.resolve({
                        treeUri: TREE_URI_A,
                        rootFolderName: 'Music',
                        relevantFileCount: 1,
                        ignoreRuleCount: 0,
                        unreadablePaths: ['Music/Broken'],
                        audioTracks: [
                            {
                                documentUri: DOC_URI_1,
                                fileName: '01.flac',
                                folderName: 'Music/Album',
                                relativePath: 'Music/Album/01.flac',
                                size: 1024,
                                lastModified: 1700000000000,
                                mimeType: 'audio/flac',
                                reused: true,
                                durationMs: 0,
                                bitrate: 0,
                                hasEmbeddedCover: false,
                            },
                        ],
                        lyrics: [],
                        covers: [],
                    });
                }),
            });

            const result = await importAndroidLocalFolder('Music', hooks);

            expect(dbMocks.getLocalSongs).not.toHaveBeenCalled();
            expect(dbMocks.getLocalSongsByIds).toHaveBeenCalledTimes(1);
            const requestedIds = dbMocks.getLocalSongsByIds.mock.calls[0]?.[0] ?? [];
            expect([...requestedIds].sort()).toEqual(['target_1', 'target_unreadable']);
            expect(result.find(song => song.id === 'target_1')?.markedPureMusic).toBe(true);
            expect(result.find(song => song.id === 'target_unreadable')).toBeDefined();
        });
    });
});
