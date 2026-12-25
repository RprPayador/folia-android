// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '@/types';
import type { HomeSurfaceProps } from '@/components/app/home/homeSurfaceTypes';

const dbState = vi.hoisted(() => ({
    songs: new Map<string, LocalSong>(),
    snapshots: new Map<string, LocalLibrarySnapshot>(),
    cache: new Map<string, unknown>(),
}));

vi.mock('@/services/db', () => ({
    getLocalSongs: vi.fn(async () => Array.from(dbState.songs.values())),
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
    getLocalLibrarySnapshot: vi.fn(async (root: string) => dbState.snapshots.get(root) ?? null),
    saveLocalLibrarySnapshot: vi.fn(async (snapshot: LocalLibrarySnapshot) => {
        dbState.snapshots.set(snapshot.rootFolderName, snapshot);
    }),
    deleteLocalLibrarySnapshot: vi.fn(async (root: string) => {
        dbState.snapshots.delete(root);
    }),
    getFromCache: vi.fn(async <T,>(key: string) => (dbState.cache.get(key) as T) ?? null),
    saveToCache: vi.fn(async (key: string, data: unknown) => {
        dbState.cache.set(key, data);
    }),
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

vi.mock('@/services/localCoverAssetService', () => ({
    prepareLocalCoverBlob: vi.fn(async () => ({ assetId: 'cover_asset_1', blob: new Blob(['img']) })),
    stageLocalCoverAsset: vi.fn(),
}));

import { getLocalLibraryAvailability } from '@/services/localLibraryAvailability';
import {
    getAudioFromLocalSong,
    importFolder,
    probeLocalRootAccess,
    reauthorizeLocalRoot,
    resyncAllFolders,
} from '@/services/localMusicService';
import { createLibraryHomePort } from '@/library/app/createLibraryHomePort';
import { createLibraryHomeActions } from '@/library/core/home/libraryHomeActions.service';
import { buildAndroidLocalMediaUrl, hasAndroidLocalLibraryBridge } from '@/utils/androidRuntime';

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
});
