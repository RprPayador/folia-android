// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '@/types';
import type { HomeSurfaceProps } from '@/components/app/home/homeSurfaceTypes';

const dbState = vi.hoisted(() => ({
    songs: new Map<string, LocalSong>(),
    snapshots: new Map<string, LocalLibrarySnapshot>(),
    cache: new Map<string, unknown>(),
}));

vi.mock('@/services/db', () => ({
    getLocalSong: vi.fn(async (id: string) => dbState.songs.get(id)),
    getLocalSongs: vi.fn(async () => Array.from(dbState.songs.values())),
    getLocalSongsByIds: vi.fn(async (ids: readonly string[]) => (
        ids.map(id => dbState.songs.get(id)).filter((song): song is LocalSong => song !== undefined)
    )),
    saveLocalSong: vi.fn(async (song: LocalSong) => {
        dbState.songs.set(song.id, song);
    }),
    saveLocalSongs: vi.fn(async (songs: LocalSong[]) => {
        for (const song of songs) dbState.songs.set(song.id, song);
    }),
    deleteLocalSong: vi.fn(async (id: string) => {
        dbState.songs.delete(id);
    }),
    deleteLocalSongs: vi.fn(async (ids: string[]) => {
        for (const id of ids) dbState.songs.delete(id);
    }),
    getDirHandles: vi.fn(async () => ({})),
    saveDirHandles: vi.fn(async () => []),
    deleteDirHandle: vi.fn(async () => true),
    deleteDirHandles: vi.fn(async () => true),
    getLocalLibrarySnapshot: vi.fn(async (root: string) => dbState.snapshots.get(root) ?? null),
    saveLocalLibrarySnapshot: vi.fn(async (snapshot: LocalLibrarySnapshot) => {
        dbState.snapshots.set(snapshot.rootFolderName, snapshot);
    }),
    deleteLocalLibrarySnapshot: vi.fn(async (root: string) => {
        dbState.snapshots.delete(root);
    }),
    deleteLocalLibrarySnapshots: vi.fn(async (roots: Iterable<string>) => {
        for (const root of roots) dbState.snapshots.delete(root);
    }),
    getFromCache: vi.fn(async <T,>(key: string) => (dbState.cache.get(key) as T) ?? null),
    saveToCache: vi.fn(async (key: string, data: unknown) => {
        dbState.cache.set(key, data);
    }),
    removeFromCache: vi.fn(async (key: string) => {
        dbState.cache.delete(key);
    }),
    removeCacheEntries: vi.fn(async (keys: string[]) => {
        for (const key of keys) dbState.cache.delete(key);
    }),
    removeCoverAsset: vi.fn(async () => undefined),
}));

const removeDeletedFromPlaylists = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({
    removeDeletedLocalSongsFromFoliaPlaylists: removeDeletedFromPlaylists,
}));

const statusMessages = vi.hoisted(() => [] as Array<{ type: string; text: string }>);
vi.mock('@/stores/useStatusMessageStore', () => ({
    setStatusMessage: vi.fn((msg: { type: string; text: string }) => {
        statusMessages.push(msg);
    }),
}));

const prepareLocalCoverBlobMock = vi.hoisted(() => vi.fn(async () => ({ assetId: 'cover_asset_1', blob: new Blob(['img']) })));
vi.mock('@/services/localCoverAssetService', () => ({
    prepareLocalCoverBlob: prepareLocalCoverBlobMock,
    stageLocalCoverAsset: vi.fn(),
    deleteUnreferencedLocalCoverAssets: vi.fn(async () => undefined),
}));

import { getLocalLibraryAvailability } from '@/services/localLibraryAvailability';
import {
    deleteSongsByIds,
    getAudioFromLocalSong,
    importFolder,
    probeLocalRootAccess,
    reauthorizeLocalRoot,
    resyncAllFolders,
} from '@/services/localMusicService';
import { createLibraryHomePort } from '@/library/app/createLibraryHomePort';
import { createLibraryHomeActions } from '@/library/core/home/libraryHomeActions.service';
import { useLocalFolderAccessStore } from '@/components/local-folder-access/localFolderAccessCheck';
import {
    ANDROID_LOCAL_MEDIA_PROXY_PATH,
    ANDROID_LOCAL_MEDIA_QUERY_PARAMS,
    buildAndroidLocalMediaUrl,
    hasAndroidLocalLibraryBridge,
} from '@/utils/androidRuntime';

interface MockAndroidPlugin {
    pickLocalDirectory?: ReturnType<typeof vi.fn>;
    listLocalDirectories?: ReturnType<typeof vi.fn>;
    checkLocalDirectoryPermission?: ReturnType<typeof vi.fn>;
    releaseLocalDirectory?: ReturnType<typeof vi.fn>;
    scanLocalDirectory?: ReturnType<typeof vi.fn>;
}

const installAndroidCapacitor = (plugin: MockAndroidPlugin) => {
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
            FoliaAndroid: plugin,
        },
    };
};

const clearAndroidCapacitor = () => {
    delete (window as unknown as { Capacitor?: unknown }).Capacitor;
};

describe('Android SAF local library bridge', () => {
    const originalAlert = window.alert;

    beforeEach(() => {
        dbState.songs.clear();
        dbState.snapshots.clear();
        dbState.cache.clear();
        statusMessages.length = 0;
        vi.clearAllMocks();
        clearAndroidCapacitor();
        window.alert = vi.fn();
    });

    afterEach(() => {
        clearAndroidCapacitor();
        window.alert = originalAlert;
    });

    it('detects Android SAF bridge availability without window.showDirectoryPicker', () => {
        installAndroidCapacitor({
            pickLocalDirectory: vi.fn(),
            scanLocalDirectory: vi.fn(),
        });

        expect(hasAndroidLocalLibraryBridge()).toBe(true);
        expect(getLocalLibraryAvailability()).toEqual({
            supported: true,
            reason: null,
            mode: 'android-saf',
        });
    });

    it('reports android-bridge-unavailable when running on Android without SAF plugin methods', () => {
        installAndroidCapacitor({});

        expect(hasAndroidLocalLibraryBridge()).toBe(false);
        expect(getLocalLibraryAvailability()).toEqual({
            supported: false,
            reason: 'android-bridge-unavailable',
        });
    });

    it('never calls blocking window.alert on Android when import is unavailable or fails', async () => {
        installAndroidCapacitor({});
        const onStatusMessage = vi.fn();
        const port = createLibraryHomePort(() => ({
            localSongs: [],
            onRefreshLocalSongs: vi.fn(),
            onStatusMessage,
            onPlaySong: vi.fn(),
        }) as unknown as HomeSurfaceProps);
        const actions = createLibraryHomeActions(port);

        const unavailableResult = await actions.importFolder();
        expect(unavailableResult).toEqual({ ok: false, reason: 'unsupported' });
        expect(window.alert).not.toHaveBeenCalled();
        expect(onStatusMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));

        installAndroidCapacitor({
            pickLocalDirectory: vi.fn().mockRejectedValue(new Error('picker boom')),
            scanLocalDirectory: vi.fn(),
        });
        onStatusMessage.mockClear();
        const failedResult = await actions.importFolder();
        expect(failedResult).toEqual({ ok: false, reason: 'failed' });
        expect(window.alert).not.toHaveBeenCalled();
        expect(onStatusMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    });

    it('imports SAF folder, persists songs with sidecar lyrics, and serves streaming proxy URLs', async () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
        const docUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FAlbum%2F01.flac';

        const plugin: MockAndroidPlugin = {
            pickLocalDirectory: vi.fn().mockResolvedValue({
                status: 'selected',
                treeUri,
                displayName: 'Music',
                persisted: true,
            }),
            checkLocalDirectoryPermission: vi.fn().mockResolvedValue({
                granted: true,
                readable: true,
                displayName: 'Music',
            }),
            scanLocalDirectory: vi.fn().mockResolvedValue({
                treeUri,
                rootFolderName: 'Music',
                relevantFileCount: 2,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                files: [
                    {
                        name: '01.flac',
                        relativePath: 'Music/Album/01.flac',
                        kind: 'audio',
                        size: 1024000,
                        lastModified: 1700000000000,
                        documentUri: docUri,
                        mimeType: 'audio/flac',
                    },
                    {
                        name: '01.lrc',
                        relativePath: 'Music/Album/01.lrc',
                        kind: 'lyric',
                        size: 120,
                        lastModified: 1700000000000,
                        documentUri: `${docUri}.lrc`,
                        mimeType: 'text/plain',
                    },
                ],
                audioTracks: [
                    {
                        documentUri: docUri,
                        fileName: '01.flac',
                        folderName: 'Music/Album',
                        relativePath: 'Music/Album/01.flac',
                        size: 1024000,
                        lastModified: 1700000000000,
                        mimeType: 'audio/flac',
                        reused: false,
                        durationMs: 215000,
                        bitrate: 920000,
                        title: 'Night Drive',
                        artist: 'Synth Artist',
                        album: 'Midnight',
                        trackNumber: 1,
                        discNumber: 1,
                        hasEmbeddedCover: true,
                    },
                ],
                lyrics: [
                    {
                        name: '01.lrc',
                        relativePath: 'Music/Album/01.lrc',
                        kind: 'lyric',
                        size: 120,
                        lastModified: 1700000000000,
                        content: '[00:01.00]Hello Android SAF',
                    },
                ],
                covers: [],
            }),
        };
        installAndroidCapacitor(plugin);

        const imported = await importFolder();
        expect(imported).toHaveLength(1);
        expect(imported[0]).toMatchObject({
            title: 'Night Drive',
            filePath: 'Music/Album/01.flac',
            folderName: 'Music/Album',
            androidTreeUri: treeUri,
            androidDocumentUri: docUri,
            androidHasEmbeddedCover: true,
            hasLocalLyrics: true,
            localLyricsContent: '[00:01.00]Hello Android SAF',
        });

        const streamUrl = await getAudioFromLocalSong(imported[0]);
        expect(streamUrl).toBe(buildAndroidLocalMediaUrl(treeUri, docUri, 'audio'));
        expect(streamUrl).toContain('/__folia_local_media?');
    });

    it('handles user cancellation and empty folders gracefully without blocking alerts', async () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AEmpty';
        const plugin: MockAndroidPlugin = {
            pickLocalDirectory: vi.fn()
                .mockResolvedValueOnce({ status: 'cancelled' })
                .mockResolvedValueOnce({
                    status: 'selected',
                    treeUri,
                    displayName: 'Empty',
                    persisted: true,
                }),
            scanLocalDirectory: vi.fn().mockResolvedValue({
                treeUri,
                rootFolderName: 'Empty',
                relevantFileCount: 0,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                files: [],
                audioTracks: [],
                lyrics: [],
                covers: [],
            }),
        };
        installAndroidCapacitor(plugin);

        expect(await importFolder()).toEqual([]);
        expect(statusMessages).toHaveLength(0);

        expect(await importFolder()).toEqual([]);
        expect(statusMessages).toHaveLength(1);
        expect(statusMessages[0].type).toBe('info');
        expect(window.alert).not.toHaveBeenCalled();
    });

    it('performs incremental rescan, detects revoked permissions, and restores via reauthorizeLocalRoot', async () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
        const doc1 = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fa.mp3';
        const doc2 = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fb.mp3';

        const checkPerm = vi.fn().mockResolvedValue({ granted: true, readable: true, displayName: 'Music' });
        const scanMock = vi.fn()
            .mockResolvedValueOnce({
                treeUri,
                rootFolderName: 'Music',
                relevantFileCount: 2,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                files: [
                    { name: 'a.mp3', relativePath: 'Music/a.mp3', kind: 'audio', size: 100, lastModified: 10, documentUri: doc1, mimeType: 'audio/mpeg' },
                    { name: 'b.mp3', relativePath: 'Music/b.mp3', kind: 'audio', size: 200, lastModified: 20, documentUri: doc2, mimeType: 'audio/mpeg' },
                ],
                audioTracks: [
                    { documentUri: doc1, fileName: 'a.mp3', folderName: 'Music', relativePath: 'Music/a.mp3', size: 100, lastModified: 10, mimeType: 'audio/mpeg', reused: false, durationMs: 1000, bitrate: 128000, title: 'Track A', hasEmbeddedCover: false },
                    { documentUri: doc2, fileName: 'b.mp3', folderName: 'Music', relativePath: 'Music/b.mp3', size: 200, lastModified: 20, mimeType: 'audio/mpeg', reused: false, durationMs: 2000, bitrate: 128000, title: 'Track B', hasEmbeddedCover: false },
                ],
                lyrics: [],
                covers: [],
            })
            .mockResolvedValueOnce({
                treeUri,
                rootFolderName: 'Music',
                relevantFileCount: 1,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                files: [
                    { name: 'a.mp3', relativePath: 'Music/a.mp3', kind: 'audio', size: 100, lastModified: 10, documentUri: doc1, mimeType: 'audio/mpeg' },
                ],
                audioTracks: [
                    { documentUri: doc1, fileName: 'a.mp3', folderName: 'Music', relativePath: 'Music/a.mp3', size: 100, lastModified: 10, mimeType: 'audio/mpeg', reused: true, durationMs: 0, bitrate: 0, hasEmbeddedCover: false },
                ],
                lyrics: [],
                covers: [],
            })
            .mockResolvedValueOnce({
                treeUri,
                rootFolderName: 'Music',
                relevantFileCount: 1,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                files: [
                    { name: 'a.mp3', relativePath: 'Music/a.mp3', kind: 'audio', size: 100, lastModified: 10, documentUri: doc1, mimeType: 'audio/mpeg' },
                ],
                audioTracks: [
                    { documentUri: doc1, fileName: 'a.mp3', folderName: 'Music', relativePath: 'Music/a.mp3', size: 100, lastModified: 10, mimeType: 'audio/mpeg', reused: true, durationMs: 0, bitrate: 0, hasEmbeddedCover: false },
                ],
                lyrics: [],
                covers: [],
            });

        installAndroidCapacitor({
            pickLocalDirectory: vi.fn().mockResolvedValue({
                status: 'selected',
                treeUri,
                displayName: 'Music',
                persisted: true,
            }),
            checkLocalDirectoryPermission: checkPerm,
            scanLocalDirectory: scanMock,
        });

        const firstImport = await importFolder();
        expect(firstImport).toHaveLength(2);
        const removedSongId = firstImport.find(song => song.fileName === 'b.mp3')!.id;

        const rescanned = await resyncAllFolders();
        expect(rescanned).toHaveLength(1);
        expect(rescanned![0].title).toBe('Track A');
        expect(scanMock).toHaveBeenLastCalledWith(expect.objectContaining({
            knownSignatures: expect.objectContaining({
                'Music/a.mp3': 'Music/a.mp3::100::10',
            }),
        }));
        expect(removeDeletedFromPlaylists).toHaveBeenCalledWith([removedSongId]);

        // Simulate OS permission revocation
        checkPerm.mockResolvedValueOnce({ granted: false, readable: false, displayName: 'Music' });
        const access = await probeLocalRootAccess();
        expect(access).toEqual([{ rootFolderName: 'Music', songCount: 1, access: 'dead' }]);

        checkPerm.mockResolvedValueOnce({ granted: false, readable: false, displayName: 'Music' });
        const revokedUrl = await getAudioFromLocalSong(rescanned![0]);
        expect(revokedUrl).toBeNull();
        expect(statusMessages.some(msg => msg.type === 'error')).toBe(true);

        // Reauthorize restores access in place
        const reauthResult = await reauthorizeLocalRoot('Music');
        expect(reauthResult).toBe('restored');
    });

    it('keeps JS buildAndroidLocalMediaUrl and Kotlin AndroidLocalMediaProxy on the exact same query contract', () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
        const docUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2F01.flac';

        for (const kind of ['audio', 'cover', 'embeddedCover', 'lyric'] as const) {
            const rawUrl = buildAndroidLocalMediaUrl(treeUri, docUri, kind);
            const parsed = new URL(rawUrl, 'https://localhost');
            expect(parsed.pathname).toBe(ANDROID_LOCAL_MEDIA_PROXY_PATH);
            expect(parsed.searchParams.get(ANDROID_LOCAL_MEDIA_QUERY_PARAMS.treeUri)).toBe(treeUri);
            expect(parsed.searchParams.get(ANDROID_LOCAL_MEDIA_QUERY_PARAMS.documentUri)).toBe(docUri);
            expect(parsed.searchParams.get(ANDROID_LOCAL_MEDIA_QUERY_PARAMS.kind)).toBe(kind);
            expect(parsed.searchParams.has('docUri')).toBe(false);
        }

        const repoRoot = path.resolve(__dirname, '../../..');
        const helperSource = readFileSync(
            path.join(repoRoot, 'android/app/src/main/java/top/izuna/foliamajor/android/local/AndroidLocalLibraryHelper.kt'),
            'utf8',
        );
        const proxySource = readFileSync(
            path.join(repoRoot, 'android/app/src/main/java/top/izuna/foliamajor/android/local/AndroidLocalMediaProxy.kt'),
            'utf8',
        );

        expect(helperSource).toContain(`const val LOCAL_MEDIA_PROXY_PATH = "${ANDROID_LOCAL_MEDIA_PROXY_PATH}"`);
        expect(helperSource).toContain(`const val QUERY_PARAM_TREE_URI = "${ANDROID_LOCAL_MEDIA_QUERY_PARAMS.treeUri}"`);
        expect(helperSource).toContain(`const val QUERY_PARAM_DOCUMENT_URI = "${ANDROID_LOCAL_MEDIA_QUERY_PARAMS.documentUri}"`);
        expect(helperSource).toContain(`const val QUERY_PARAM_KIND = "${ANDROID_LOCAL_MEDIA_QUERY_PARAMS.kind}"`);
        expect(proxySource).toContain('AndroidLocalLibraryHelper.QUERY_PARAM_TREE_URI');
        expect(proxySource).toContain('AndroidLocalLibraryHelper.QUERY_PARAM_DOCUMENT_URI');
        expect(proxySource).toContain('AndroidLocalLibraryHelper.QUERY_PARAM_KIND');
        expect(proxySource).not.toContain('"docUri"');
    });

    it('opens the local folder reauthorization prompt when Android refreshFolders hits a revoked SAF grant', async () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
        const docUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fa.mp3';
        const checkPerm = vi.fn().mockResolvedValue({ granted: false, readable: false, displayName: 'Music' });
        useLocalFolderAccessStore.setState({ status: 'none', isOpen: false, rows: [] });

        dbState.songs.set('song_1', {
            id: 'song_1',
            title: 'Track A',
            fileName: 'a.mp3',
            filePath: 'Music/a.mp3',
            folderName: 'Music',
            androidTreeUri: treeUri,
            androidDocumentUri: docUri,
            duration: 1000,
            fileSize: 100,
            mimeType: 'audio/mpeg',
            addedAt: 1,
        } as LocalSong);
        dbState.cache.set('android_local_roots', {
            Music: { treeUri, displayName: 'Music', addedAt: 1 },
        });

        installAndroidCapacitor({
            pickLocalDirectory: vi.fn(),
            checkLocalDirectoryPermission: checkPerm,
            scanLocalDirectory: vi.fn(),
        });

        const port = createLibraryHomePort(() => ({
            localSongs: Array.from(dbState.songs.values()),
            onRefreshLocalSongs: vi.fn(),
            onStatusMessage: vi.fn(),
            onPlaySong: vi.fn(),
        }) as unknown as HomeSurfaceProps);
        const actions = createLibraryHomeActions(port);

        const result = await actions.refreshFolders();
        expect(result).toEqual({ ok: false, reason: 'failed' });

        await vi.waitFor(() => {
            const state = useLocalFolderAccessStore.getState();
            expect(state.isOpen).toBe(true);
            expect(state.status).toBe('owed');
            expect(state.rows).toEqual([{ rootFolderName: 'Music', songCount: 1, result: null }]);
        });
    });

    it('fetches metadata-only sidecar lyrics on demand via proxy and skips cover/lyric fetches on unchanged rescan', async () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
        const trackDoc = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FAlbum%2F01.flac';
        const lyricDoc = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FAlbum%2F01.lrc';
        const transDoc = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FAlbum%2F01.t.lrc';
        const coverDoc = 'content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FAlbum%2Fcover.jpg';

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            const parsed = new URL(url, 'https://localhost');
            const kind = parsed.searchParams.get('kind');
            const docUri = parsed.searchParams.get('documentUri');
            if (kind === 'lyric' && docUri === lyricDoc) {
                const bytes = new TextEncoder().encode('[00:01.00]Proxy Lyric V1');
                return { ok: true, arrayBuffer: async () => bytes.buffer } as unknown as Response;
            }
            if (kind === 'lyric' && docUri === transDoc) {
                const bytes = new TextEncoder().encode('[00:01.00]Proxy Trans V1');
                return { ok: true, arrayBuffer: async () => bytes.buffer } as unknown as Response;
            }
            if (kind === 'cover' && docUri === coverDoc) {
                return { ok: true, blob: async () => new Blob(['jpeg-v1']) } as unknown as Response;
            }
            return { ok: false } as unknown as Response;
        });

        try {
            const baseFiles = [
                { name: '01.flac', relativePath: 'Music/Album/01.flac', kind: 'audio', size: 1000, lastModified: 10, documentUri: trackDoc, mimeType: 'audio/flac' },
                { name: '01.lrc', relativePath: 'Music/Album/01.lrc', kind: 'lyric', size: 50, lastModified: 20, documentUri: lyricDoc, mimeType: 'text/plain' },
                { name: '01.t.lrc', relativePath: 'Music/Album/01.t.lrc', kind: 'translationLyric', size: 40, lastModified: 25, documentUri: transDoc, mimeType: 'text/plain' },
                { name: 'cover.jpg', relativePath: 'Music/Album/cover.jpg', kind: 'cover', size: 500, lastModified: 30, documentUri: coverDoc, mimeType: 'image/jpeg' },
            ];
            const scanMock = vi.fn()
                .mockResolvedValueOnce({
                    treeUri,
                    rootFolderName: 'Music',
                    relevantFileCount: 4,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    files: baseFiles,
                    audioTracks: [
                        { documentUri: trackDoc, fileName: '01.flac', folderName: 'Music/Album', relativePath: 'Music/Album/01.flac', size: 1000, lastModified: 10, mimeType: 'audio/flac', reused: false, durationMs: 200000, bitrate: 900000, title: 'Track 1', hasEmbeddedCover: false },
                    ],
                    lyrics: [
                        { name: '01.lrc', relativePath: 'Music/Album/01.lrc', kind: 'lyric', size: 50, lastModified: 20, documentUri: lyricDoc },
                        { name: '01.t.lrc', relativePath: 'Music/Album/01.t.lrc', kind: 'translationLyric', size: 40, lastModified: 25, documentUri: transDoc },
                    ],
                    covers: [
                        { name: 'cover.jpg', relativePath: 'Music/Album/cover.jpg', folderName: 'Music/Album', size: 500, lastModified: 30, documentUri: coverDoc, mimeType: 'image/jpeg' },
                    ],
                })
                // Second scan: completely unchanged track, lyrics, and cover
                .mockResolvedValueOnce({
                    treeUri,
                    rootFolderName: 'Music',
                    relevantFileCount: 4,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    files: baseFiles,
                    audioTracks: [
                        { documentUri: trackDoc, fileName: '01.flac', folderName: 'Music/Album', relativePath: 'Music/Album/01.flac', size: 1000, lastModified: 10, mimeType: 'audio/flac', reused: true, durationMs: 0, bitrate: 0, hasEmbeddedCover: false },
                    ],
                    lyrics: [
                        { name: '01.lrc', relativePath: 'Music/Album/01.lrc', kind: 'lyric', size: 50, lastModified: 20, documentUri: lyricDoc },
                        { name: '01.t.lrc', relativePath: 'Music/Album/01.t.lrc', kind: 'translationLyric', size: 40, lastModified: 25, documentUri: transDoc },
                    ],
                    covers: [
                        { name: 'cover.jpg', relativePath: 'Music/Album/cover.jpg', folderName: 'Music/Album', size: 500, lastModified: 30, documentUri: coverDoc, mimeType: 'image/jpeg' },
                    ],
                })
                // Third scan: lyric modified + cover deleted
                .mockResolvedValueOnce({
                    treeUri,
                    rootFolderName: 'Music',
                    relevantFileCount: 3,
                    ignoreRuleCount: 0,
                    unreadablePaths: [],
                    files: [
                        baseFiles[0],
                        { ...baseFiles[1], size: 65, lastModified: 99 },
                        baseFiles[2],
                    ],
                    audioTracks: [
                        { documentUri: trackDoc, fileName: '01.flac', folderName: 'Music/Album', relativePath: 'Music/Album/01.flac', size: 1000, lastModified: 10, mimeType: 'audio/flac', reused: true, durationMs: 0, bitrate: 0, hasEmbeddedCover: false },
                    ],
                    lyrics: [
                        { name: '01.lrc', relativePath: 'Music/Album/01.lrc', kind: 'lyric', size: 65, lastModified: 99, documentUri: lyricDoc },
                        { name: '01.t.lrc', relativePath: 'Music/Album/01.t.lrc', kind: 'translationLyric', size: 40, lastModified: 25, documentUri: transDoc },
                    ],
                    covers: [],
                });

            installAndroidCapacitor({
                pickLocalDirectory: vi.fn().mockResolvedValue({
                    status: 'selected',
                    treeUri,
                    displayName: 'Music',
                    persisted: true,
                }),
                checkLocalDirectoryPermission: vi.fn().mockResolvedValue({
                    granted: true,
                    readable: true,
                    displayName: 'Music',
                }),
                scanLocalDirectory: scanMock,
            });

            // First import: fetches lyric, translation, and cover once each
            const imported = await importFolder();
            expect(imported).toHaveLength(1);
            expect(imported[0]).toMatchObject({
                localLyricsContent: '[00:01.00]Proxy Lyric V1',
                localTranslationLyricsContent: '[00:01.00]Proxy Trans V1',
                localCoverAssetId: 'cover_asset_1',
                localCoverSource: 'folder',
            });
            expect(fetchSpy).toHaveBeenCalledTimes(3);
            expect(prepareLocalCoverBlobMock).toHaveBeenCalledTimes(1);

            // Second scan (unchanged): 0 fetches, 0 prepareLocalCoverBlob calls
            fetchSpy.mockClear();
            prepareLocalCoverBlobMock.mockClear();
            const rescanned = await resyncAllFolders();
            expect(rescanned).toHaveLength(1);
            expect(rescanned?.[0]).toMatchObject({
                localLyricsContent: '[00:01.00]Proxy Lyric V1',
                localTranslationLyricsContent: '[00:01.00]Proxy Trans V1',
                localCoverAssetId: 'cover_asset_1',
                localCoverSource: 'folder',
            });
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(prepareLocalCoverBlobMock).not.toHaveBeenCalled();

            // Third scan: lyric updated (re-fetched), translation unchanged (not re-fetched), cover deleted (cleared)
            fetchSpy.mockImplementationOnce(async () => {
                const bytes = new TextEncoder().encode('[00:01.00]Proxy Lyric V2');
                return { ok: true, arrayBuffer: async () => bytes.buffer } as unknown as Response;
            });
            const updated = await resyncAllFolders();
            expect(updated).toHaveLength(1);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(updated?.[0]).toMatchObject({
                localLyricsContent: '[00:01.00]Proxy Lyric V2',
                localTranslationLyricsContent: '[00:01.00]Proxy Trans V1',
                localCoverAssetId: undefined,
                localCoverSource: undefined,
            });
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it('rejects non-persisted SAF picks and reclaims unreferenced URI permissions on mismatch or treeUri switch', async () => {
        const oldTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusicOld';
        const wrongTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3AWrong';
        const sharedTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3AShared';
        const newTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusicNew';
        const docA = 'content://com.android.externalstorage.documents/tree/primary%3AMusicNew/document/primary%3AMusicNew%2Fa.mp3';

        const pickMock = vi.fn();
        const scanMock = vi.fn();
        const releaseMock = vi.fn().mockResolvedValue({ released: true });

        installAndroidCapacitor({
            pickLocalDirectory: pickMock,
            scanLocalDirectory: scanMock,
            releaseLocalDirectory: releaseMock,
            checkLocalDirectoryPermission: vi.fn().mockResolvedValue({ granted: true, readable: true, displayName: 'Music' }),
        });

        // 1. importFolder rejects when persisted === false and never calls scanLocalDirectory
        pickMock.mockResolvedValueOnce({
            status: 'selected',
            treeUri: newTreeUri,
            displayName: 'Music',
            persisted: false,
        });
        await expect(importFolder()).rejects.toThrow(/persist/i);
        expect(scanMock).not.toHaveBeenCalled();

        // Seed existing root "Music" on oldTreeUri with 2 songs and another root "Other" on sharedTreeUri
        dbState.cache.set('android_local_roots', {
            Music: { treeUri: oldTreeUri, displayName: 'Music', addedAt: 1 },
            Other: { treeUri: sharedTreeUri, displayName: 'Other', addedAt: 2 },
        });
        dbState.songs.set('s1', {
            id: 's1',
            title: 'A',
            fileName: 'a.mp3',
            filePath: 'Music/a.mp3',
            folderName: 'Music',
            androidTreeUri: oldTreeUri,
            androidDocumentUri: `${oldTreeUri}/document/a`,
            duration: 1000,
            fileSize: 100,
            mimeType: 'audio/mpeg',
            addedAt: 1,
        } as LocalSong);
        dbState.songs.set('s2', {
            id: 's2',
            title: 'B',
            fileName: 'b.mp3',
            filePath: 'Music/b.mp3',
            folderName: 'Music',
            androidTreeUri: oldTreeUri,
            androidDocumentUri: `${oldTreeUri}/document/b`,
            duration: 1000,
            fileSize: 100,
            mimeType: 'audio/mpeg',
            addedAt: 1,
        } as LocalSong);

        // 2. reauthorizeLocalRoot returns 'failed' when persisted === false
        pickMock.mockResolvedValueOnce({
            status: 'selected',
            treeUri: wrongTreeUri,
            displayName: 'Wrong',
            persisted: false,
        });
        expect(await reauthorizeLocalRoot('Music')).toBe('failed');
        expect(scanMock).not.toHaveBeenCalled();

        // 3. reauthorizeLocalRoot mismatch with unreferenced wrongTreeUri -> releases wrongTreeUri
        pickMock.mockResolvedValueOnce({
            status: 'selected',
            treeUri: wrongTreeUri,
            displayName: 'Wrong',
            persisted: true,
        });
        scanMock.mockResolvedValueOnce({
            treeUri: wrongTreeUri,
            rootFolderName: 'Music',
            relevantFileCount: 1,
            ignoreRuleCount: 0,
            unreadablePaths: [],
            files: [{ name: 'other.mp3', relativePath: 'Music/other.mp3', kind: 'audio', size: 10, lastModified: 1, documentUri: `${wrongTreeUri}/doc`, mimeType: 'audio/mpeg' }],
            audioTracks: [{ documentUri: `${wrongTreeUri}/doc`, fileName: 'other.mp3', folderName: 'Music', relativePath: 'Music/other.mp3', size: 10, lastModified: 1, mimeType: 'audio/mpeg', reused: false, durationMs: 1000, bitrate: 128000, hasEmbeddedCover: false }],
            lyrics: [],
            covers: [],
        });
        expect(await reauthorizeLocalRoot('Music')).toBe('mismatch');
        expect(releaseMock).toHaveBeenCalledTimes(1);
        expect(releaseMock).toHaveBeenCalledWith({ treeUri: wrongTreeUri });

        // 4. reauthorizeLocalRoot mismatch with sharedTreeUri referenced by "Other" -> must NOT release sharedTreeUri
        releaseMock.mockClear();
        pickMock.mockResolvedValueOnce({
            status: 'selected',
            treeUri: sharedTreeUri,
            displayName: 'Other',
            persisted: true,
        });
        scanMock.mockResolvedValueOnce({
            treeUri: sharedTreeUri,
            rootFolderName: 'Music',
            relevantFileCount: 1,
            ignoreRuleCount: 0,
            unreadablePaths: [],
            files: [{ name: 'other.mp3', relativePath: 'Music/other.mp3', kind: 'audio', size: 10, lastModified: 1, documentUri: `${sharedTreeUri}/doc`, mimeType: 'audio/mpeg' }],
            audioTracks: [{ documentUri: `${sharedTreeUri}/doc`, fileName: 'other.mp3', folderName: 'Music', relativePath: 'Music/other.mp3', size: 10, lastModified: 1, mimeType: 'audio/mpeg', reused: false, durationMs: 1000, bitrate: 128000, hasEmbeddedCover: false }],
            lyrics: [],
            covers: [],
        });
        expect(await reauthorizeLocalRoot('Music')).toBe('mismatch');
        expect(releaseMock).not.toHaveBeenCalled();

        // 5. reauthorizeLocalRoot succeeds with newTreeUri -> releases now-unreferenced oldTreeUri
        pickMock.mockResolvedValueOnce({
            status: 'selected',
            treeUri: newTreeUri,
            displayName: 'Music',
            persisted: true,
        });
        scanMock.mockResolvedValueOnce({
            treeUri: newTreeUri,
            rootFolderName: 'Music',
            relevantFileCount: 2,
            ignoreRuleCount: 0,
            unreadablePaths: [],
            files: [
                { name: 'a.mp3', relativePath: 'Music/a.mp3', kind: 'audio', size: 100, lastModified: 1, documentUri: docA, mimeType: 'audio/mpeg' },
                { name: 'b.mp3', relativePath: 'Music/b.mp3', kind: 'audio', size: 100, lastModified: 1, documentUri: `${docA}2`, mimeType: 'audio/mpeg' },
            ],
            audioTracks: [
                { documentUri: docA, fileName: 'a.mp3', folderName: 'Music', relativePath: 'Music/a.mp3', size: 100, lastModified: 1, mimeType: 'audio/mpeg', reused: false, durationMs: 1000, bitrate: 128000, hasEmbeddedCover: false },
                { documentUri: `${docA}2`, fileName: 'b.mp3', folderName: 'Music', relativePath: 'Music/b.mp3', size: 100, lastModified: 1, mimeType: 'audio/mpeg', reused: false, durationMs: 1000, bitrate: 128000, hasEmbeddedCover: false },
            ],
            lyrics: [],
            covers: [],
        });
        expect(await reauthorizeLocalRoot('Music')).toBe('restored');
        expect(releaseMock).toHaveBeenCalledTimes(1);
        expect(releaseMock).toHaveBeenCalledWith({ treeUri: oldTreeUri });
    });

    it('propagates DB read errors instead of misreporting LocalFolderAccessLostError when rescanning an Android SAF root', async () => {
        const checkPermissionMock = vi.fn(async () => ({ granted: true, readable: true }));
        installAndroidCapacitor({
            pickLocalDirectory: vi.fn(),
            checkLocalDirectoryPermission: checkPermissionMock,
            scanLocalDirectory: vi.fn(),
        });

        const dbReadError = new Error('IndexedDB local_music read failed');
        const { getLocalSongs } = await import('@/services/db');
        const { LocalFolderAccessLostError } = await import('@/services/localMusicService');
        vi.mocked(getLocalSongs).mockRejectedValueOnce(dbReadError);

        await expect(importFolder('Music')).rejects.toBe(dbReadError);
        await expect(
            (async () => {
                vi.mocked(getLocalSongs).mockRejectedValueOnce(dbReadError);
                try {
                    await importFolder('Music');
                } catch (error) {
                    return error instanceof LocalFolderAccessLostError;
                }
                return false;
            })(),
        ).resolves.toBe(false);
        expect(checkPermissionMock).not.toHaveBeenCalled();
    });

    it('serializes deleteSongsByIds with concurrent importFolder and reauthorizeLocalRoot without losing android_local_roots', async () => {
        const oldTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3AOldRoot';
        const newTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3ANewRoot';
        const keepTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3AKeepRoot';
        const reauthTreeUri = 'content://com.android.externalstorage.documents/tree/primary%3AKeepRootV2';

        dbState.cache.set('android_local_roots', {
            OldRoot: { treeUri: oldTreeUri, displayName: 'OldRoot', addedAt: 1 },
            KeepRoot: { treeUri: keepTreeUri, displayName: 'KeepRoot', addedAt: 2 },
        });
        dbState.songs.set('old-1', {
            id: 'old-1',
            fileName: 'old.mp3',
            filePath: 'OldRoot/old.mp3',
            folderName: 'OldRoot',
            androidTreeUri: oldTreeUri,
            androidDocumentUri: `${oldTreeUri}/doc/old`,
            title: 'Old Track',
            titleOrigin: 'import',
            importedMetadata: { title: 'Old Track', titleSource: 'embedded', artistNames: [] },
            duration: 120000,
            fileSize: 100,
            fileLastModified: 1,
            fileSignature: 'OldRoot/old.mp3::100::1',
            mimeType: 'audio/mpeg',
            bitrate: 128000,
            addedAt: 1,
            embeddedMetadataVersion: 2,
        });
        dbState.songs.set('keep-1', {
            id: 'keep-1',
            fileName: 'keep.mp3',
            filePath: 'KeepRoot/keep.mp3',
            folderName: 'KeepRoot',
            androidTreeUri: keepTreeUri,
            androidDocumentUri: `${keepTreeUri}/doc/keep`,
            title: 'Keep Track',
            titleOrigin: 'import',
            importedMetadata: { title: 'Keep Track', titleSource: 'embedded', artistNames: [] },
            duration: 120000,
            fileSize: 100,
            fileLastModified: 1,
            fileSignature: 'KeepRoot/keep.mp3::100::1',
            mimeType: 'audio/mpeg',
            bitrate: 128000,
            addedAt: 2,
            embeddedMetadataVersion: 2,
        });

        let resolveImportScan!: (value: unknown) => void;
        const importScanPromise = new Promise(resolve => {
            resolveImportScan = resolve;
        });

        const releaseMock = vi.fn(async () => ({ released: true }));
        const pickMock = vi.fn()
            .mockResolvedValueOnce({
                status: 'selected',
                treeUri: newTreeUri,
                displayName: 'NewRoot',
                persisted: true,
            })
            .mockResolvedValueOnce({
                status: 'selected',
                treeUri: reauthTreeUri,
                displayName: 'KeepRoot',
                persisted: true,
            });
        const scanMock = vi.fn()
            .mockImplementationOnce(() => importScanPromise)
            .mockResolvedValueOnce({
                treeUri: reauthTreeUri,
                rootFolderName: 'KeepRoot',
                relevantFileCount: 1,
                ignoreRuleCount: 0,
                unreadablePaths: [],
                files: [
                    { name: 'keep.mp3', relativePath: 'KeepRoot/keep.mp3', kind: 'audio', size: 100, lastModified: 1, documentUri: `${reauthTreeUri}/doc/keep`, mimeType: 'audio/mpeg' },
                ],
                audioTracks: [
                    {
                        documentUri: `${reauthTreeUri}/doc/keep`,
                        fileName: 'keep.mp3',
                        folderName: 'KeepRoot',
                        relativePath: 'KeepRoot/keep.mp3',
                        size: 100,
                        lastModified: 1,
                        mimeType: 'audio/mpeg',
                        reused: true,
                        durationMs: 120000,
                        bitrate: 128000,
                        hasEmbeddedCover: false,
                    },
                ],
                lyrics: [],
                covers: [],
            });

        installAndroidCapacitor({
            pickLocalDirectory: pickMock,
            releaseLocalDirectory: releaseMock,
            scanLocalDirectory: scanMock,
        });

        // Trigger importFolder, deleteSongsByIds, and reauthorizeLocalRoot concurrently
        const importPromise = importFolder();
        const deletePromise = deleteSongsByIds(['old-1']);
        const reauthPromise = reauthorizeLocalRoot('KeepRoot');

        await vi.waitFor(() => {
            expect(scanMock).toHaveBeenCalledTimes(1);
        });
        // While importFolder is in flight, deleteSongsByIds must wait in runLocalFolderMutation
        expect(dbState.songs.has('old-1')).toBe(true);

        resolveImportScan({
            treeUri: newTreeUri,
            rootFolderName: 'NewRoot',
            relevantFileCount: 1,
            ignoreRuleCount: 0,
            unreadablePaths: [],
            files: [
                { name: 'new.mp3', relativePath: 'NewRoot/new.mp3', kind: 'audio', size: 200, lastModified: 2, documentUri: `${newTreeUri}/doc/new`, mimeType: 'audio/mpeg' },
            ],
            audioTracks: [
                {
                    documentUri: `${newTreeUri}/doc/new`,
                    fileName: 'new.mp3',
                    folderName: 'NewRoot',
                    relativePath: 'NewRoot/new.mp3',
                    size: 200,
                    lastModified: 2,
                    mimeType: 'audio/mpeg',
                    reused: false,
                    durationMs: 180000,
                    bitrate: 320000,
                    title: 'New Track',
                    hasEmbeddedCover: false,
                },
            ],
            lyrics: [],
            covers: [],
        });

        const [, , reauthResult] = await Promise.all([importPromise, deletePromise, reauthPromise]);
        expect(reauthResult).toBe('restored');

        const roots = dbState.cache.get('android_local_roots') as Record<string, { treeUri: string }>;
        expect(roots.OldRoot).toBeUndefined();
        expect(roots.NewRoot?.treeUri).toBe(newTreeUri);
        expect(roots.KeepRoot?.treeUri).toBe(reauthTreeUri);
        expect(releaseMock).toHaveBeenCalledWith({ treeUri: oldTreeUri });
        expect(releaseMock).toHaveBeenCalledWith({ treeUri: keepTreeUri });
    });
});
