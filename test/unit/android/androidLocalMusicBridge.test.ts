// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '@/types';
import type {
    AndroidLocalDirectoryPermissionResult,
    AndroidLocalDirectoryPickResult,
    AndroidLocalScanProgressEvent,
    AndroidLocalScanRequest,
    AndroidLocalScanResult,
} from '@/utils/androidRuntime';
import {
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    ANDROID_LOCAL_SCAN_PROGRESS_EVENT,
    buildAndroidLocalMediaUrl,
} from '@/utils/androidRuntime';

// Deterministic unit tests covering all exported functions and edge cases of src/services/androidLocalMusicBridge.ts.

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
const deleteUnreferencedLocalCoverAssetsMock = vi.hoisted(() => vi.fn(
    (_assetIds: Iterable<string>): Promise<void> => Promise.resolve(),
));
vi.mock('@/services/localCoverAssetService', () => ({
    prepareLocalCoverBlob: prepareLocalCoverBlobMock,
    deleteUnreferencedLocalCoverAssets: deleteUnreferencedLocalCoverAssetsMock,
}));

import {
    buildSnapshotTreeFromScanResult,
    cleanupAndroidLocalRootIfUnused,
    ensureAndroidLocalSongCoverAsset,
    fetchAndroidLocalSongBlob,
    getAndroidLocalRoots,
    importAndroidLocalFolder,
    probeAndroidLocalRootAccess,
    reauthorizeAndroidLocalRoot,
    releaseAndroidLocalRoot,
    resolveAndroidLocalAudioUrl,
    resolveAndroidRootTreeUri,
    type AndroidLocalImportHooks,
} from '@/services/androidLocalMusicBridge';

interface MockAndroidSafPlugin {
    pickLocalDirectory?: () => Promise<AndroidLocalDirectoryPickResult>;
    checkLocalDirectoryPermission?: (options: { treeUri: string }) => Promise<AndroidLocalDirectoryPermissionResult>;
    releaseLocalDirectory?: (options: { treeUri: string }) => Promise<{ released: boolean }>;
    scanLocalDirectory?: (options: AndroidLocalScanRequest) => Promise<AndroidLocalScanResult>;
}

const TREE_URI_A = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
const TREE_URI_B = 'content://com.android.externalstorage.documents/tree/primary%3AAlbums';
const DOC_URI_1 = `${TREE_URI_A}/document/primary%3AMusic%2FAlbum%2F01.flac`;
const DOC_URI_2 = `${TREE_URI_A}/document/primary%3AMusic%2FAlbum%2F02.mp3`;

const installAndroidPlugin = (plugin: MockAndroidSafPlugin | null) => {
    (window as Window & { Capacitor?: unknown }).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: plugin ? { FoliaAndroid: plugin } : {},
    };
};

const clearAndroidPlugin = () => {
    delete (window as Window & { Capacitor?: unknown }).Capacitor;
};

const createHooks = () => {
    const progressEvents: AndroidLocalScanProgressEvent[] = [];
    const notifyUpdated = vi.fn();
    const notifyScanProgress = vi.fn((detail: AndroidLocalScanProgressEvent) => {
        progressEvents.push(detail);
    });
    const createUnavailableError = vi.fn(
        (rootFolderName: string, reason: 'unreadable' | 'empty') => new Error(`UNAVAILABLE:${rootFolderName}:${reason}`),
    );
    const createAccessLostError = vi.fn(
        (rootFolderName: string) => new Error(`ACCESS_LOST:${rootFolderName}`),
    );

    const hooks: AndroidLocalImportHooks = {
        embeddedMetadataVersion: 2,
        extractMetadataFromFilename: (fileName: string) => {
            const stem = fileName.replace(/\.[^.]+$/, '');
            const parts = stem.split(' - ');
            if (parts.length >= 2) {
                return { artist: parts[0], title: parts.slice(1).join(' - ') };
            }
            return { title: stem };
        },
        notifyUpdated,
        notifyScanProgress,
        createUnavailableError,
        createAccessLostError,
    };

    return {
        hooks,
        progressEvents,
        notifyUpdated,
        notifyScanProgress,
        createUnavailableError,
        createAccessLostError,
    };
};

const makeSong = (overrides: Partial<LocalSong> = {}): LocalSong => {
    const title = overrides.title ?? 'Existing Track';
    return {
        id: overrides.id ?? 'song_1',
        fileName: overrides.fileName ?? '01.flac',
        filePath: overrides.filePath ?? 'Music/Album/01.flac',
        folderName: overrides.folderName ?? 'Music/Album',
        title,
        titleOrigin: overrides.titleOrigin ?? 'import',
        importedMetadata: overrides.importedMetadata ?? {
            title,
            titleSource: 'embedded',
            artistNames: [],
        },
        duration: overrides.duration ?? 180000,
        fileSize: overrides.fileSize ?? 1024,
        fileLastModified: overrides.fileLastModified ?? 1700000000000,
        fileSignature: overrides.fileSignature ?? 'Music/Album/01.flac::1024::1700000000000',
        mimeType: overrides.mimeType ?? 'audio/flac',
        bitrate: overrides.bitrate ?? 850000,
        addedAt: overrides.addedAt ?? 1600000000000,
        embeddedMetadataVersion: overrides.embeddedMetadataVersion ?? 2,
        ...overrides,
    };
};

const makeResponse = (body: Uint8Array | string, ok = true, status = ok ? 200 : 404): Response => {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    const arrayBuffer = new Uint8Array(bytes).buffer;
    return {
        ok,
        status,
        arrayBuffer: () => Promise.resolve(arrayBuffer),
        blob: () => Promise.resolve(new Blob([arrayBuffer])),
    } as unknown as Response;
};

describe('androidLocalMusicBridge', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        dbState.songs.clear();
        dbState.snapshots.clear();
        dbState.cache.clear();
        dbState.getFromCacheError = null;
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

            // UTF-16LE BOM lyric + UTF-8 BOM translation lyric + cover blob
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

            // Progress lifecycle: active=true -> forwarded progress -> active=false
            expect(progressEvents[0]?.active).toBe(true);
            expect(progressEvents[1]).toEqual({ active: true, folderName: 'Music', completedSongs: 1, totalSongs: 2 });
            expect(progressEvents.at(-1)?.active).toBe(false);

            // First track: albumArtist fallback, cover.png prioritized over cover.jpg, decoded lyrics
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

            // Second track: filename fallback + default mimeType audio/*
            expect(songs[1]).toMatchObject({
                title: 'Fallback Title',
                mimeType: 'audio/*',
                localCoverSource: 'folder',
                localCoverAssetId: 'asset_4',
            });
            expect(songs[1]?.importedMetadata.artistNames).toEqual(['Artist B']);

            // Folder cover fetched only once despite 2 tracks in the same folder
            const coverFetchCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('kind=cover'));
            expect(coverFetchCalls).toHaveLength(1);
        });

        it('handles rescan access-lost, empty-error vs ignore-rules, unreadable branch grafting, upload lyrics retention, and batching', async () => {
            const { hooks, progressEvents } = createHooks();

            // 1. Missing treeUri on rescan triggers createAccessLostError
            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                scanLocalDirectory: vi.fn(),
            });
            await expect(importAndroidLocalFolder('Music', hooks)).rejects.toThrow('ACCESS_LOST:Music');

            // 2. Revoked permission triggers createAccessLostError
            dbState.cache.set('android_local_roots', {
                Music: { treeUri: TREE_URI_A, displayName: 'Music', addedAt: 10 },
            });
            installAndroidPlugin({
                pickLocalDirectory: vi.fn(),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: true, readable: false, displayName: 'Music' })),
                scanLocalDirectory: vi.fn(),
            });
            await expect(importAndroidLocalFolder('Music', hooks)).rejects.toThrow('ACCESS_LOST:Music');

            // 3. Previously populated folder returning 0 files and 0 ignore rules triggers createUnavailableError('empty')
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

            // Scan exception must still reset progress active=false via finally
            progressEvents.length = 0;
            await expect(importAndroidLocalFolder('Music', hooks)).rejects.toThrow('native scan boom');
            expect(progressEvents.at(-1)?.active).toBe(false);

            // Playlist removal error is swallowed gracefully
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
    });

    describe('resolveAndroidLocalAudioUrl & fetchAndroidLocalSongBlob', () => {
        it('returns null when URIs are missing, handles permission revoked/error, and resolves URL without plugin', async () => {
            expect(await resolveAndroidLocalAudioUrl(makeSong())).toBeNull();

            const song = makeSong({ androidTreeUri: TREE_URI_A, androidDocumentUri: DOC_URI_1 });
            // Outside Android (no plugin), skips permission check and builds proxy URL directly
            expect(await resolveAndroidLocalAudioUrl(song))
                .toBe(buildAndroidLocalMediaUrl(TREE_URI_A, DOC_URI_1, 'audio'));

            // Permission revoked sets error status message and returns null
            installAndroidPlugin({
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: false, readable: false, displayName: 'Music' })),
            });
            expect(await resolveAndroidLocalAudioUrl(song)).toBeNull();
            expect(statusMessages).toHaveLength(1);
            expect(statusMessages[0]?.type).toBe('error');

            // Permission check throws -> warns and returns null
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            installAndroidPlugin({
                checkLocalDirectoryPermission: vi.fn(() => Promise.reject(new Error('binder dead'))),
            });
            expect(await resolveAndroidLocalAudioUrl(song)).toBeNull();
            expect(warnSpy).toHaveBeenCalledOnce();
        });

        it('fetches audio blob on 200 OK and returns null on HTTP failure or network exception', async () => {
            const song = makeSong({ androidTreeUri: TREE_URI_A, androidDocumentUri: DOC_URI_1 });
            installAndroidPlugin({
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: true, readable: true, displayName: 'Music' })),
            });

            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse(new Uint8Array([9, 8, 7])))) as unknown as typeof fetch;
            const blob = await fetchAndroidLocalSongBlob(song);
            expect(blob).not.toBeNull();
            expect(blob?.size).toBe(3);

            globalThis.fetch = vi.fn(() => Promise.resolve(makeResponse('', false, 403))) as unknown as typeof fetch;
            expect(await fetchAndroidLocalSongBlob(song)).toBeNull();

            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            globalThis.fetch = vi.fn(() => Promise.reject(new Error('network error'))) as unknown as typeof fetch;
            expect(await fetchAndroidLocalSongBlob(song)).toBeNull();
        });
    });

    describe('ensureAndroidLocalSongCoverAsset', () => {
        it('lazily fetches embedded cover, caches missing revision, and retries when file revision changes', async () => {
            const noCoverSong = makeSong({
                id: 'cover_none',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: false,
            });
            expect(await ensureAndroidLocalSongCoverAsset(noCoverSong)).toBe(noCoverSong);

            const song = makeSong({
                id: 'cover_lazy_1',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: true,
                fileSize: 500,
                fileLastModified: 1000,
            });
            dbState.songs.set(song.id, song);

            const fetchMock = vi.fn()
                .mockResolvedValueOnce(makeResponse('', false, 404))
                .mockResolvedValueOnce(makeResponse(new Uint8Array([1, 2, 3, 4, 5])));
            globalThis.fetch = fetchMock as unknown as typeof fetch;

            // First call gets 404 -> cached as missing for revision 500:1000
            const afterMiss = await ensureAndroidLocalSongCoverAsset(song);
            expect(afterMiss.localCoverAssetId).toBeUndefined();
            expect(fetchMock).toHaveBeenCalledTimes(1);

            // Second call with same revision skips network fetch
            await ensureAndroidLocalSongCoverAsset(song);
            expect(fetchMock).toHaveBeenCalledTimes(1);

            // Updating fileLastModified invalidates missing cache and succeeds
            song.fileLastModified = 2000;
            const updated = await ensureAndroidLocalSongCoverAsset(song);
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(updated.localCoverSource).toBe('embedded');
            expect(updated.localCoverAssetId).toBe('asset_5');
            expect(dbMocks.saveLocalSong).toHaveBeenCalledWith(expect.objectContaining({
                id: 'cover_lazy_1',
                localCoverSource: 'embedded',
                localCoverAssetId: 'asset_5',
            }));
        });

        it('fetches embedded cover for staged external audio without persisting to SAF local library DB', async () => {
            const externalAudioSong = makeSong({
                id: 'android-external-audio:folia-external-audio://staged/0123456789abcdef0123456789abcdef',
                androidTreeUri: ANDROID_EXTERNAL_AUDIO_TREE_URI,
                androidDocumentUri: 'folia-external-audio://staged/0123456789abcdef0123456789abcdef',
                androidHasEmbeddedCover: true,
                fileSize: 1024,
            });

            const fetchMock = vi.fn().mockResolvedValueOnce(makeResponse(new Uint8Array([9, 8, 7, 6, 5, 4])));
            globalThis.fetch = fetchMock as unknown as typeof fetch;

            const updated = await ensureAndroidLocalSongCoverAsset(externalAudioSong);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(updated.localCoverSource).toBe('embedded');
            expect(updated.localCoverAssetId).toBe('asset_6');
            expect(dbMocks.saveLocalSong).not.toHaveBeenCalled();
        });

        it('lazily probes newly scanned tracks with undefined androidHasEmbeddedCover and persists positive/negative outcomes', async () => {
            const { hooks } = createHooks();
            const docUriWithCover = `${TREE_URI_A}/document/lazy_with_cover`;
            const docUriNoCover = `${TREE_URI_A}/document/lazy_no_cover`;

            installAndroidPlugin({
                pickLocalDirectory: vi.fn(() => Promise.resolve({
                    status: 'selected' as const,
                    treeUri: TREE_URI_A,
                    displayName: 'Music',
                    persisted: true,
                })),
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({
                    granted: true,
                    readable: true,
                    displayName: 'Music',
                })),
                scanLocalDirectory: vi.fn(() => Promise.resolve({
                    treeUri: TREE_URI_A,
                    rootFolderName: 'Music',
                    relevantFileCount: 2,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    files: [],
                    audioTracks: [
                        {
                            documentUri: docUriWithCover,
                            fileName: '01.flac',
                            folderName: 'Music',
                            relativePath: 'Music/01.flac',
                            size: 1000,
                            lastModified: 100,
                            mimeType: 'audio/flac',
                            reused: false,
                            durationMs: 180000,
                            bitrate: 900000,
                        },
                        {
                            documentUri: docUriNoCover,
                            fileName: '02.mp3',
                            folderName: 'Music',
                            relativePath: 'Music/02.mp3',
                            size: 2000,
                            lastModified: 200,
                            mimeType: 'audio/mpeg',
                            reused: false,
                            durationMs: 200000,
                            bitrate: 320000,
                        },
                    ],
                    lyrics: [],
                    covers: [],
                })),
            });

            const scannedSongs = await importAndroidLocalFolder(undefined, hooks);
            expect(scannedSongs).toHaveLength(2);
            const [songWithCover, songNoCover] = scannedSongs;
            if (!songWithCover || !songNoCover) {
                throw new Error('Expected two scanned songs');
            }
            expect(songWithCover.androidHasEmbeddedCover).toBeUndefined();
            expect(songNoCover.androidHasEmbeddedCover).toBeUndefined();

            const fetchMock = vi.fn((url: string | URL | Request) => {
                const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
                if (rawUrl.includes(encodeURIComponent(docUriWithCover))) {
                    return Promise.resolve(makeResponse(new Uint8Array([1, 2, 3, 4, 5, 6, 7])));
                }
                return Promise.resolve(makeResponse('', false, 404));
            });
            globalThis.fetch = fetchMock as unknown as typeof fetch;

            // 1. Track with embedded cover is lazily probed on demand and persisted as androidHasEmbeddedCover=true.
            const loadedWithCover = await ensureAndroidLocalSongCoverAsset(songWithCover);
            expect(loadedWithCover.localCoverSource).toBe('embedded');
            expect(loadedWithCover.localCoverAssetId).toBe('asset_7');
            expect(loadedWithCover.androidHasEmbeddedCover).toBe(true);
            expect(dbState.songs.get(songWithCover.id)?.androidHasEmbeddedCover).toBe(true);

            // 2. Track without embedded cover probes once, caches miss, and writes androidHasEmbeddedCover=false to DB.
            const afterMiss = await ensureAndroidLocalSongCoverAsset(songNoCover);
            expect(afterMiss.localCoverAssetId).toBeUndefined();
            expect(afterMiss.androidHasEmbeddedCover).toBe(false);
            expect(dbState.songs.get(songNoCover.id)?.androidHasEmbeddedCover).toBe(false);
            expect(fetchMock).toHaveBeenCalledTimes(2);

            // 3. Repeated calls and fresh DB snapshots with androidHasEmbeddedCover=false do not trigger new fetches.
            await ensureAndroidLocalSongCoverAsset(songNoCover);
            const persistedNoCover = dbState.songs.get(songNoCover.id);
            expect(persistedNoCover).toBeDefined();
            if (persistedNoCover) {
                await ensureAndroidLocalSongCoverAsset({ ...persistedNoCover, fileLastModified: 999 });
            }
            expect(fetchMock).toHaveBeenCalledTimes(2);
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

            // Non-Android environment: roots with treeUri report dead, without treeUri report missing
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
                // Mismatch: 0 matching songs out of 2 existing (>50% removed)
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
                // Restored: both songs present under new treeUri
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

            // Releasing RootA must NOT release OS grant while RootB still references TREE_URI_A
            await releaseAndroidLocalRoot('RootA');
            expect(releaseMock).not.toHaveBeenCalled();

            // Releasing RootB now releases TREE_URI_A
            await releaseAndroidLocalRoot('RootB');
            expect(releaseMock).toHaveBeenCalledWith({ treeUri: TREE_URI_A });

            // Releasing unknown root is a no-op
            await releaseAndroidLocalRoot('DoesNotExist');
            expect(releaseMock).toHaveBeenCalledTimes(1);

            // cleanupAndroidLocalRootIfUnused skips when ignoredFolderPaths exist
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

            // Still skips when songs remain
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

            // Cleans up root and snapshot once unused (and tolerates releaseLocalDirectory error)
            dbState.songs.clear();
            releaseMock.mockRejectedValueOnce(new Error('release error'));
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            await cleanupAndroidLocalRootIfUnused('Music');
            expect(dbMocks.deleteLocalLibrarySnapshot).toHaveBeenCalledWith('Music');
            expect((await getAndroidLocalRoots()).Music).toBeUndefined();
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
                checkLocalDirectoryPermission: vi.fn(async () => ({ granted: true, readable: true, displayName: 'Music' })),
                scanLocalDirectory: vi.fn(async () => ({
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
            // Cleanup must run after saveLocalSongs so DB no longer references invalidated IDs.
            expect(dbMocks.saveLocalSongs.mock.invocationCallOrder[0]).toBeLessThan(
                deleteUnreferencedLocalCoverAssetsMock.mock.invocationCallOrder[0],
            );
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
                // Case 1: empty folder triggers createUnavailableError(root, 'empty')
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
                // Case 2: native scan error
                .mockRejectedValueOnce(new Error('native scan failed'))
                // Case 3: native scan error on a treeUri still referenced by OtherRoot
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
    });

    describe('SAF concurrency race guards', () => {
        const createDeferred = <T,>() => {
            let resolve!: (value: T) => void;
            let reject!: (reason?: unknown) => void;
            const promise = new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            return { promise, resolve, reject };
        };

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

            // First scan finishes while the second is still active -> must not emit active: false yet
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

            // Second scan finishes -> active count drops to 0 and emits active: false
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

        it('serializes concurrent android_local_roots updates across releaseAndroidLocalRoot and scan persistence', async () => {
            const { hooks } = createHooks();
            dbState.cache.set('android_local_roots', {
                RootA: { treeUri: TREE_URI_A, displayName: 'RootA', addedAt: 1 },
                RootKeep: { treeUri: 'content://keep', displayName: 'RootKeep', addedAt: 2 },
            });

            // Delay the first saveToCache call so an unserialized concurrent writer would read stale roots.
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

        it('skips write-back when song is deleted while ensureAndroidLocalSongCoverAsset is in flight', async () => {
            const song = makeSong({
                id: 'cover_deleted_inflight',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: true,
                fileSize: 500,
                fileLastModified: 1000,
            });
            dbState.songs.set(song.id, song);

            const fetchDeferred = createDeferred<Response>();
            globalThis.fetch = vi.fn(() => fetchDeferred.promise) as unknown as typeof fetch;

            const coverPromise = ensureAndroidLocalSongCoverAsset(song);
            // Delete the song from DB while embedded cover fetch is in flight
            dbState.songs.delete(song.id);

            fetchDeferred.resolve(makeResponse(new Uint8Array([1, 2, 3, 4])));
            await coverPromise;

            expect(dbMocks.saveLocalSong).not.toHaveBeenCalled();
            expect(dbState.songs.has(song.id)).toBe(false);
        });

        it('merges only cover fields onto the latest DB record when song metadata updates during cover fetch', async () => {
            const staleSnapshot = makeSong({
                id: 'cover_updated_inflight',
                title: 'Old Title',
                duration: 180000,
                fileSignature: 'Music/Album/01.flac::500::1000',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: true,
                fileSize: 500,
                fileLastModified: 1000,
            });
            dbState.songs.set(staleSnapshot.id, staleSnapshot);

            const fetchDeferred = createDeferred<Response>();
            globalThis.fetch = vi.fn(() => fetchDeferred.promise) as unknown as typeof fetch;

            const coverPromise = ensureAndroidLocalSongCoverAsset(staleSnapshot);

            // Concurrent rescan updates title, duration, and fileSignature in DB
            dbState.songs.set(staleSnapshot.id, {
                ...staleSnapshot,
                title: 'Updated Rescan Title',
                duration: 245000,
                fileSignature: 'Music/Album/01.flac::600::2000',
                fileSize: 600,
                fileLastModified: 2000,
            });

            fetchDeferred.resolve(makeResponse(new Uint8Array([7, 8, 9, 10, 11])));
            const result = await coverPromise;

            expect(dbMocks.saveLocalSong).toHaveBeenCalledTimes(1);
            const persisted = dbState.songs.get(staleSnapshot.id);
            expect(persisted).toMatchObject({
                id: 'cover_updated_inflight',
                title: 'Updated Rescan Title',
                duration: 245000,
                fileSignature: 'Music/Album/01.flac::600::2000',
                localCoverAssetId: 'asset_5',
                localCoverSource: 'embedded',
            });
            expect(result).toMatchObject({
                title: 'Updated Rescan Title',
                duration: 245000,
                fileSignature: 'Music/Album/01.flac::600::2000',
                localCoverAssetId: 'asset_5',
                localCoverSource: 'embedded',
            });
        });

        it('deduplicates rapid concurrent ensureAndroidLocalSongCoverAsset calls for the same song.id', async () => {
            const songA = makeSong({
                id: 'cover_dedup_1',
                androidTreeUri: TREE_URI_A,
                androidDocumentUri: DOC_URI_1,
                androidHasEmbeddedCover: true,
                fileSize: 500,
                fileLastModified: 1000,
            });
            const songB = { ...songA };
            dbState.songs.set(songA.id, songA);

            const fetchDeferred = createDeferred<Response>();
            const fetchMock = vi.fn(() => fetchDeferred.promise);
            globalThis.fetch = fetchMock as unknown as typeof fetch;

            const p1 = ensureAndroidLocalSongCoverAsset(songA);
            const p2 = ensureAndroidLocalSongCoverAsset(songB);

            expect(fetchMock).toHaveBeenCalledTimes(1);

            fetchDeferred.resolve(makeResponse(new Uint8Array([1, 2, 3, 4, 5, 6])));
            const [res1, res2] = await Promise.all([p1, p2]);

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(dbMocks.saveLocalSong).toHaveBeenCalledTimes(1);
            expect(res1.localCoverAssetId).toBe('asset_6');
            expect(res2.localCoverAssetId).toBe('asset_6');
            expect(songB.localCoverAssetId).toBe('asset_6');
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

            // Simulate concurrent user edits in IndexedDB while native scan is in flight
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

            // Unchanged reused song must NOT be passed to saveLocalSongs
            expect(dbMocks.saveLocalSongs).toHaveBeenCalledTimes(1);
            const persistedBatch = dbMocks.saveLocalSongs.mock.calls[0]?.[0] ?? [];
            expect(persistedBatch.map(song => song.id)).toEqual(['disk_changed']);

            // Unchanged reused song keeps all concurrent edits in both DB and returned finalSongs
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

            // Disk-changed song gets new disk fields while preserving all concurrent user edits and uploaded lyrics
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

            // Concurrent edits while reauthorization scan is pending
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

        it('derives snapshot tree and FNV-1a hashes byte-for-byte identically to legacy files array', () => {
            const scanPayload: Pick<AndroidLocalScanResult, 'audioTracks' | 'lyrics' | 'covers'> = {
                audioTracks: [
                    {
                        documentUri: DOC_URI_2,
                        fileName: '02.mp3',
                        folderName: 'Music/AlbumB',
                        relativePath: 'Music/AlbumB/02.mp3',
                        size: 2048,
                        lastModified: 1700000000200,
                        mimeType: 'audio/mpeg',
                        reused: false,
                        durationMs: 180000,
                        bitrate: 320000,
                        hasEmbeddedCover: false,
                    },
                    {
                        documentUri: DOC_URI_1,
                        fileName: '01.flac',
                        folderName: 'Music/AlbumA',
                        relativePath: 'Music/AlbumA/01.flac',
                        size: 4096,
                        lastModified: 1700000000100,
                        mimeType: 'audio/flac',
                        reused: true,
                        durationMs: 0,
                        bitrate: 0,
                        hasEmbeddedCover: true,
                    },
                ],
                lyrics: [
                    {
                        name: '01.t.lrc',
                        relativePath: 'Music/AlbumA/01.t.lrc',
                        kind: 'translationLyric',
                        size: 64,
                        lastModified: 1700000000102,
                        documentUri: `${TREE_URI_A}/document/01.t.lrc`,
                    },
                    {
                        name: '01.lrc',
                        relativePath: 'Music/AlbumA/01.lrc',
                        kind: 'lyric',
                        size: 128,
                        lastModified: 1700000000101,
                        documentUri: `${TREE_URI_A}/document/01.lrc`,
                    },
                ],
                covers: [
                    {
                        name: 'cover.jpg',
                        relativePath: 'Music/AlbumA/cover.jpg',
                        folderName: 'Music/AlbumA',
                        size: 8192,
                        lastModified: 1700000000103,
                        documentUri: `${TREE_URI_A}/document/cover.jpg`,
                        mimeType: 'image/jpeg',
                    },
                ],
            };
            const ignoredFolderPaths = ['Music/IgnoredDir'];

            // Legacy reference builder using a flat `files` list in arbitrary traversal order.
            const legacyHashString = (input: string): string => {
                let hash = 2166136261;
                for (let index = 0; index < input.length; index += 1) {
                    hash ^= input.charCodeAt(index);
                    hash = Math.imul(hash, 16777619);
                }
                return (hash >>> 0).toString(16).padStart(8, '0');
            };
            const legacyFiles = [
                { name: 'cover.jpg', relativePath: 'Music/AlbumA/cover.jpg', kind: 'cover' as const, size: 8192, lastModified: 1700000000103 },
                { name: '01.flac', relativePath: 'Music/AlbumA/01.flac', kind: 'audio' as const, size: 4096, lastModified: 1700000000100 },
                { name: '01.lrc', relativePath: 'Music/AlbumA/01.lrc', kind: 'lyric' as const, size: 128, lastModified: 1700000000101 },
                { name: '01.t.lrc', relativePath: 'Music/AlbumA/01.t.lrc', kind: 'translationLyric' as const, size: 64, lastModified: 1700000000102 },
                { name: '02.mp3', relativePath: 'Music/AlbumB/02.mp3', kind: 'audio' as const, size: 2048, lastModified: 1700000000200 },
            ];
            const nodeMap = new Map<string, LocalLibrarySnapshot['tree']>();
            const legacyRoot: LocalLibrarySnapshot['tree'] = {
                name: 'Music',
                relativePath: 'Music',
                hash: '',
                files: [],
                children: [],
            };
            nodeMap.set('Music', legacyRoot);
            const ensureNode = (folderPath: string) => {
                const hit = nodeMap.get(folderPath);
                if (hit) return hit;
                const segments = folderPath.split('/').filter(Boolean);
                let cur = 'Music';
                let node = legacyRoot;
                for (let i = 1; i < segments.length; i += 1) {
                    cur = `${cur}/${segments[i]}`;
                    let child = nodeMap.get(cur);
                    if (!child) {
                        child = { name: segments[i], relativePath: cur, hash: '', files: [], children: [] };
                        nodeMap.set(cur, child);
                        node.children.push(child);
                    }
                    node = child;
                }
                return node;
            };
            for (const ignored of ignoredFolderPaths) {
                ensureNode(ignored).ignored = true;
            }
            for (const f of legacyFiles) {
                const parent = f.relativePath.slice(0, f.relativePath.lastIndexOf('/'));
                ensureNode(parent).files.push({
                    ...f,
                    signature: `${f.relativePath}::${f.size}::${f.lastModified}`,
                });
            }
            const finalizeLegacy = (node: LocalLibrarySnapshot['tree']): LocalLibrarySnapshot['tree'] => {
                node.files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
                node.children.sort((a, b) => a.name.localeCompare(b.name));
                node.children = node.children.map(finalizeLegacy);
                const normalizedFiles = node.files
                    .map(file => `${file.kind}:${file.relativePath}:${file.size}:${file.lastModified}`)
                    .sort()
                    .join('|');
                const normalizedChildren = node.children
                    .map(child => `${child.relativePath}:${child.hash}`)
                    .sort()
                    .join('|');
                node.hash = node.ignored ? '' : legacyHashString(`${node.relativePath}__${normalizedFiles}__${normalizedChildren}`);
                return node;
            };

            const expectedTree = finalizeLegacy(legacyRoot);
            const actualTree = buildSnapshotTreeFromScanResult('Music', scanPayload, ignoredFolderPaths);

            expect(actualTree).toEqual(expectedTree);
            expect(actualTree.hash).toBe(expectedTree.hash);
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
                    // Simulate concurrent user edit to target song while scan is in progress
                    dbState.songs.set(targetSong.id, {
                        ...targetSong,
                        markedPureMusic: true,
                    });
                    // Clear pre-scan calls so we strictly assert zero full-table reads during finalization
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

            // Finalization must never call getLocalSongs(); it must only read target IDs via getLocalSongsByIds
            expect(dbMocks.getLocalSongs).not.toHaveBeenCalled();
            expect(dbMocks.getLocalSongsByIds).toHaveBeenCalledTimes(1);
            const requestedIds = dbMocks.getLocalSongsByIds.mock.calls[0]?.[0] ?? [];
            expect([...requestedIds].sort()).toEqual(['target_1', 'target_unreadable']);
            expect(result.find(song => song.id === 'target_1')?.markedPureMusic).toBe(true);
            expect(result.find(song => song.id === 'target_unreadable')).toBeDefined();
        });
    });
});
