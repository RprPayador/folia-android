// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong } from '@/types';
import type * as DbModule from '@/services/db';
import type * as HifiPlaybackModule from '@/services/hifi/hifiPlayback';
import type * as LocalSongMatchContextModule from '@/utils/lyrics/localSongMatchContext';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mountHook<T>(useHook: () => T): { result: { current: T }; unmount: () => void } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const result = { current: undefined as unknown as T };
    function Harness() {
        result.current = useHook();
        return null;
    }
    let root: Root | null = null;
    act(() => {
        root = createRoot(container);
        root.render(createElement(Harness));
    });
    return {
        result,
        unmount: () => {
            act(() => {
                root?.unmount();
            });
            container.remove();
        },
    };
}

// test/unit/playback/localPlaybackStartAsyncCover.test.ts
// Regression tests for async cover decoupling on local playback start, prewarm cancellation on
// rapid song switches / unmount, and 503 bulkhead resilience in Android embedded cover probing.

const env = vi.hoisted(() => ({
    songs: new Map<string, LocalSong>(),
    savedSongs: [] as LocalSong[],
    coverAssetImpl: null as ((song: LocalSong) => Promise<LocalSong>) | null,
    coverAssetCalls: [] as string[],
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/services/db', async importOriginal => ({
    ...await importOriginal<typeof DbModule>(),
    getFromCache: async () => null,
    saveToCache: async () => {},
    removeFromCache: async () => {},
    getLocalSong: async (id: string) => env.songs.get(id),
    getLocalSongResult: async (id: string) => ({ ok: true as const, song: env.songs.get(id) }),
    getLocalSongs: async () => Array.from(env.songs.values()),
    getLocalSongsResult: async () => ({ ok: true as const, songs: Array.from(env.songs.values()) }),
    saveLocalSong: async (song: LocalSong) => {
        env.songs.set(song.id, song);
        env.savedSongs.push(song);
    },
    getFromCacheWithMigration: async () => null,
}));

vi.mock('@/services/localMusicService', () => ({
    getAudioFromLocalSong: async (song: LocalSong) => `blob:${song.id}`,
    getFileFromLocalSong: async (song: LocalSong) => ({ name: `${song.id}.flac` }),
    ensureLocalSongCoverAsset: async (song: LocalSong) => {
        env.coverAssetCalls.push(song.id);
        if (env.coverAssetImpl) {
            return await env.coverAssetImpl(song);
        }
        return song;
    },
    matchLyrics: async () => {},
}));

vi.mock('@/utils/lyrics/localSongMatchContext', async importOriginal => ({
    ...await importOriginal<typeof LocalSongMatchContextModule>(),
    shouldRunLocalSongAutomaticMatch: () => false,
}));

vi.mock('@/utils/lyrics/localSongLyrics', () => ({
    resolveLocalSongLyrics: async () => ({ lyrics: null, source: null }),
}));

vi.mock('@/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: async () => ({ entities: [], assignments: [] }),
}));

vi.mock('@/services/localCoverAssetUrl', () => ({
    getLocalCoverAssetUrl: (assetId?: string | null) => (assetId ? `https://localhost/__folia_local_cover/${assetId}` : null),
}));

vi.mock('@/services/localCoverAssetService', () => ({
    deleteUnreferencedLocalCoverAssets: async () => {},
    prepareLocalCoverBlob: async (blob: Blob) => (blob.size > 0 ? { assetId: `prepared-${blob.size}` } : null),
}));

vi.mock('@/services/coverCache', () => ({
    getCachedCoverUrl: async () => null,
    loadCachedOrFetchCover: async (_cacheKey: string, url: string) => `cached:${url}`,
}));

vi.mock('@/services/prefetchService', () => ({
    prefetchNearbySongs: async () => {},
}));

vi.mock('@/services/hifi/hifiPlayback', async importOriginal => ({
    ...await importOriginal<typeof HifiPlaybackModule>(),
    hifiRouteFor: () => 'web',
    beginHifiTrack: async () => {},
    releaseUnclaimedHifiTrack: () => false,
    whenHifiRuntimeKnown: async () => {},
}));

vi.mock('@/services/hostExtensionHooks', () => ({
    hasBeforePlayHook: () => false,
    runBeforePlayHook: async (song: unknown) => song,
    lyricsForNoLyrics: () => null,
    notifyPlaybackFailed: () => undefined,
}));

const { loadLocalSongAudio } = await import('@/components/app/playback/source/songAudioSource');
const { useLocalPlaybackStart } = await import('@/components/app/playback/start/useLocalPlaybackStart');
const { restorePlaybackSourceForSong } = await import('@/components/app/playback/restore/restorePlaybackSource');
const { makeSongCurrent, startRestore } = await import('@/components/app/playback/currentSong');
const { buildUnifiedLocalSong } = await import('@/services/playbackAdapters');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');
const { ensureAndroidLocalSongCoverAsset } = await import('@/services/androidLocalMusicBridge');
const { resetPlaybackStore } = await import('./currentSongWatch');

const makeLocalSong = (id: string, overrides: Partial<LocalSong> = {}): LocalSong => ({
    id,
    title: `Song ${id}`,
    artist: 'Artist',
    album: 'Album',
    fileName: `${id}.flac`,
    filePath: `Music/${id}.flac`,
    folderName: 'Music',
    duration: 180_000,
    fileSize: 4096,
    fileLastModified: 1000,
    mimeType: 'audio/flac',
    addedAt: 1000,
    importedMetadata: {
        title: `Song ${id}`,
        artistNames: ['Artist'],
        albumName: 'Album',
    },
    ...overrides,
} as LocalSong);

const flushMicrotasks = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) {
        await Promise.resolve();
    }
};

describe('local playback start async cover decoupling & prewarm cancellation', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        resetPlaybackStore();
        env.songs.clear();
        env.savedSongs.length = 0;
        env.coverAssetImpl = null;
        env.coverAssetCalls.length = 0;
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('returns blobUrl and triggers setAudioSrc immediately even when ensureLocalSongCoverAsset is delayed 500ms, then updates cover UI asynchronously', async () => {
        const song = makeLocalSong('s1');
        env.songs.set(song.id, song);

        env.coverAssetImpl = (target: LocalSong) => new Promise<LocalSong>((resolve) => {
            window.setTimeout(() => {
                resolve({ ...target, localCoverAssetId: `asset-${target.id}`, localCoverSource: 'embedded' });
            }, 500);
        });

        // 1. loadLocalSongAudio returns immediately without waiting for the 500ms cover delay.
        const loaded = await loadLocalSongAudio(song);
        expect(loaded).toMatchObject({ blobUrl: 'blob:s1', localSong: song });
        expect(env.coverAssetCalls).toEqual([]);

        // 2. onPlayLocalSong sets audioSrc immediately while cover is still pending.
        const setManagedCachedCoverUrl = vi.fn();
        const patchLocalSongsInState = vi.fn();
        const { result, unmount } = mountHook(() => useLocalPlaybackStart({
            setLyrics: vi.fn(),
            setIsLyricsLoading: vi.fn(),
            navigateToPlaybackView: vi.fn(),
            persistLastPlaybackCache: async () => {},
            restoreCachedThemeForSong: async () => {},
            interruptStagePlaybackForMainTransition: () => null,
            blobUrlRef: { current: null },
            shouldAutoPlayRef: { current: false },
            pendingResumeTimeRef: { current: null },
            lastAudioRecoverySourceRef: { current: null },
            patchLocalSongsInState,
            setManagedCachedCoverUrl,
        }));

        await act(async () => {
            await result.current.onPlayLocalSong(song, [song]);
        });

        expect(usePlaybackStore.getState().audioSrc).toBe('blob:s1');
        expect(setManagedCachedCoverUrl).toHaveBeenCalledWith(null);
        expect(env.coverAssetCalls).toEqual(['s1']);

        // 3. After 500ms, cover resolves asynchronously and updates currentSong + cached cover URL.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(500);
            await flushMicrotasks();
        });

        expect(patchLocalSongsInState).toHaveBeenCalledWith([
            expect.objectContaining({ id: 's1', localCoverAssetId: 'asset-s1' }),
        ]);
        expect(usePlaybackStore.getState().currentSong?.album?.coverUrl).toBe('https://localhost/__folia_local_cover/asset-s1');
        expect(setManagedCachedCoverUrl).toHaveBeenLastCalledWith('cached:https://localhost/__folia_local_cover/asset-s1');
        unmount();
    });

    it('cancels previous prewarmNearbyLocalSongs timers on 3 consecutive song switches and on unmount', async () => {
        const queue = Array.from({ length: 8 }, (_, idx) => makeLocalSong(`track-${idx + 1}`));
        queue.forEach(song => env.songs.set(song.id, song));

        const { result, unmount } = mountHook(() => useLocalPlaybackStart({
            setLyrics: vi.fn(),
            setIsLyricsLoading: vi.fn(),
            navigateToPlaybackView: vi.fn(),
            persistLastPlaybackCache: async () => {},
            restoreCachedThemeForSong: async () => {},
            interruptStagePlaybackForMainTransition: () => null,
            blobUrlRef: { current: null },
            shouldAutoPlayRef: { current: false },
            pendingResumeTimeRef: { current: null },
            lastAudioRecoverySourceRef: { current: null },
            patchLocalSongsInState: vi.fn(),
            setManagedCachedCoverUrl: vi.fn(),
        }));

        // Switch 1: track-2 (neighbors: track-1, track-3, track-4)
        await act(async () => {
            await result.current.onPlayLocalSong(queue[1], queue);
            await flushMicrotasks();
            await vi.advanceTimersByTimeAsync(300);
        });

        // Switch 2: track-4 (neighbors: track-3, track-5, track-6) - cancels switch 1 prewarm timer
        await act(async () => {
            await result.current.onPlayLocalSong(queue[3], queue);
            await flushMicrotasks();
            await vi.advanceTimersByTimeAsync(300);
        });

        // Switch 3: track-6 (neighbors: track-5, track-7, track-8) - cancels switch 2 prewarm timer
        await act(async () => {
            await result.current.onPlayLocalSong(queue[5], queue);
            await flushMicrotasks();
        });

        env.coverAssetCalls.length = 0;

        // Advance past 1000ms: only switch 3's neighbors [-1, 1, 2] = track-5, track-7, track-8 should prewarm.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_100);
            await flushMicrotasks();
        });

        expect(env.coverAssetCalls).toEqual(['track-5', 'track-7', 'track-8']);

        // Start another play, then unmount before the 1000ms timer fires -> no prewarm runs.
        await act(async () => {
            await result.current.onPlayLocalSong(queue[1], queue);
            await flushMicrotasks();
        });
        env.coverAssetCalls.length = 0;
        unmount();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2_000);
            await flushMicrotasks();
        });
        expect(env.coverAssetCalls).toEqual([]);
    });

    it('does not persist androidHasEmbeddedCover=false or poison embeddedCoverMissingCache on 503, allowing subsequent retries to succeed', async () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
        const docUri = `${treeUri}/document/primary%3AMusic%2Fbusy.flac`;
        const song = makeLocalSong('busy-503', {
            androidTreeUri: treeUri,
            androidDocumentUri: docUri,
        });
        env.songs.set(song.id, song);

        const fetchSpy = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(
                new Response('', {
                    status: 503,
                    statusText: 'Service Unavailable',
                    headers: { 'Retry-After': '1' },
                }),
            )
            .mockResolvedValueOnce(
                new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
                    status: 200,
                    headers: { 'Content-Type': 'image/png' },
                }),
            );

        const firstResult = await ensureAndroidLocalSongCoverAsset(song);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(firstResult.androidHasEmbeddedCover).toBeUndefined();
        expect(firstResult.localCoverAssetId).toBeUndefined();
        expect(env.savedSongs).toHaveLength(0);

        const retryResult = await ensureAndroidLocalSongCoverAsset(song);
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(retryResult.androidHasEmbeddedCover).toBe(true);
        expect(retryResult.localCoverAssetId).toBe('prepared-4');
        expect(retryResult.localCoverSource).toBe('embedded');
        expect(env.savedSongs).toHaveLength(1);
    });

    it('caches definitively missing (404) embedded covers and skips redundant retries for the same revision', async () => {
        const treeUri = 'content://com.android.externalstorage.documents/tree/primary%3AMusic';
        const docUri = `${treeUri}/document/primary%3AMusic%2Fmissing.flac`;
        const song = makeLocalSong('missing-404', {
            androidTreeUri: treeUri,
            androidDocumentUri: docUri,
        });
        env.songs.set(song.id, song);

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
            new Response('', { status: 404, statusText: 'Not Found' }),
        );

        const firstResult = await ensureAndroidLocalSongCoverAsset(song);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(firstResult.androidHasEmbeddedCover).toBe(false);

        const secondResult = await ensureAndroidLocalSongCoverAsset(song);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(secondResult.androidHasEmbeddedCover).toBe(false);
    });

    it('restores a local song without cached cover immediately and updates artwork asynchronously when extraction completes', async () => {
        const localRecord = makeLocalSong('restore-s1');
        env.songs.set(localRecord.id, localRecord);

        env.coverAssetImpl = (target: LocalSong) => new Promise<LocalSong>((resolve) => {
            window.setTimeout(() => {
                resolve({ ...target, localCoverAssetId: `asset-${target.id}`, localCoverSource: 'embedded' });
            }, 500);
        });

        const rememberedSong = buildUnifiedLocalSong({
            localSong: localRecord,
            matchedSong: null,
            coverUrl: null,
            preferOnlineMetadata: false,
        });
        makeSongCurrent(rememberedSong);
        const stillWanted = startRestore();

        const outcome = await restorePlaybackSourceForSong(rememberedSong, {
            audioQuality: 'high',
            blobUrlRef: { current: null },
            currentOnlineAudioUrlFetchedAtRef: { current: null },
            setLyrics: vi.fn(),
            stillWanted,
        });

        expect(outcome).toBe('restored');
        expect(usePlaybackStore.getState().audioSrc).toBe('blob:restore-s1');
        expect(usePlaybackStore.getState().cachedCoverUrl).toBeNull();
        expect(env.coverAssetCalls).toEqual(['restore-s1']);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(500);
            await flushMicrotasks();
        });

        expect(usePlaybackStore.getState().currentSong?.album?.coverUrl).toBe(
            'https://localhost/__folia_local_cover/asset-restore-s1',
        );
        expect(usePlaybackStore.getState().cachedCoverUrl).toBe(
            'https://localhost/__folia_local_cover/asset-restore-s1',
        );
    });
});
