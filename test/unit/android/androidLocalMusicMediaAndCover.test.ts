// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalLibrarySnapshot, LocalSong } from '@/types';
import {
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    buildAndroidLocalMediaUrl,
} from '@/utils/androidRuntime';
import {
    clearAndroidPlugin,
    createDeferred,
    createHooks,
    DOC_URI_1,
    installAndroidPlugin,
    makeResponse,
    makeSong,
    resetMockDbState,
    TREE_URI_A,
} from './androidLocalMusicTestHarness';

// Unit tests for Android playback proxy URL resolution, audio Blob fetching, and lazy embedded cover loading.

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

vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({
    removeDeletedLocalSongsFromFoliaPlaylists: vi.fn(() => Promise.resolve()),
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
vi.mock('@/services/localCoverAssetService', () => ({
    prepareLocalCoverBlob: prepareLocalCoverBlobMock,
    deleteUnreferencedLocalCoverAssets: vi.fn(() => Promise.resolve()),
}));

import {
    ensureAndroidLocalSongCoverAsset,
    fetchAndroidLocalSongBlob,
    importAndroidLocalFolder,
    resolveAndroidLocalAudioUrl,
} from '@/services/androidLocalMusicBridge';

describe('androidLocalMusic mediaAndCover', () => {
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

    describe('resolveAndroidLocalAudioUrl & fetchAndroidLocalSongBlob', () => {
        it('returns null when URIs are missing, handles permission revoked/error, and resolves URL without plugin', async () => {
            expect(await resolveAndroidLocalAudioUrl(makeSong())).toBeNull();

            const song = makeSong({ androidTreeUri: TREE_URI_A, androidDocumentUri: DOC_URI_1 });
            expect(await resolveAndroidLocalAudioUrl(song))
                .toBe(buildAndroidLocalMediaUrl(TREE_URI_A, DOC_URI_1, 'audio'));

            installAndroidPlugin({
                checkLocalDirectoryPermission: vi.fn(() => Promise.resolve({ granted: false, readable: false, displayName: 'Music' })),
            });
            expect(await resolveAndroidLocalAudioUrl(song)).toBeNull();
            expect(statusMessages).toHaveLength(1);
            expect(statusMessages[0]?.type).toBe('error');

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

            const afterMiss = await ensureAndroidLocalSongCoverAsset(song);
            expect(afterMiss.localCoverAssetId).toBeUndefined();
            expect(fetchMock).toHaveBeenCalledTimes(1);

            await ensureAndroidLocalSongCoverAsset(song);
            expect(fetchMock).toHaveBeenCalledTimes(1);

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

            const loadedWithCover = await ensureAndroidLocalSongCoverAsset(songWithCover);
            expect(loadedWithCover.localCoverSource).toBe('embedded');
            expect(loadedWithCover.localCoverAssetId).toBe('asset_7');
            expect(loadedWithCover.androidHasEmbeddedCover).toBe(true);
            expect(dbState.songs.get(songWithCover.id)?.androidHasEmbeddedCover).toBe(true);

            const afterMiss = await ensureAndroidLocalSongCoverAsset(songNoCover);
            expect(afterMiss.localCoverAssetId).toBeUndefined();
            expect(afterMiss.androidHasEmbeddedCover).toBe(false);
            expect(dbState.songs.get(songNoCover.id)?.androidHasEmbeddedCover).toBe(false);
            expect(fetchMock).toHaveBeenCalledTimes(2);

            await ensureAndroidLocalSongCoverAsset(songNoCover);
            const persistedNoCover = dbState.songs.get(songNoCover.id);
            expect(persistedNoCover).toBeDefined();
            if (persistedNoCover) {
                await ensureAndroidLocalSongCoverAsset({ ...persistedNoCover, fileLastModified: 999 });
            }
            expect(fetchMock).toHaveBeenCalledTimes(2);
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
    });
});
