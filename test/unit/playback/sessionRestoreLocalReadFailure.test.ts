// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, SongResult } from '../../../src/types';

// test/unit/playback/sessionRestoreLocalReadFailure.test.ts
// 验证冷启动恢复混合队列遇到本地曲库读取失败时冻结持久化覆写并保留本地快照，恢复后可正常重建。

const dbMocks = vi.hoisted(() => ({
    getFromCacheResult: vi.fn(),
    getLocalSongs: vi.fn(),
}));
const catalogMock = vi.hoisted(() => vi.fn(async () => ({
    entities: [],
    assignments: [],
})));
const restoreSourceMock = vi.hoisted(() => vi.fn<
    (song?: SongResult, options?: { stillWanted?: () => boolean }) => Promise<'restored' | 'stale' | 'failed'>
>(async () => 'restored'));

vi.mock('../../../src/services/db', () => ({
    getFromCacheResult: dbMocks.getFromCacheResult,
    getLocalSongs: dbMocks.getLocalSongs,
}));
vi.mock('../../../src/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: catalogMock,
}));
vi.mock('../../../src/components/app/playback/restore/restorePlaybackSource', () => ({
    restorePlaybackSourceForSong: restoreSourceMock,
}));
vi.mock('../../../src/services/prefetchService', () => ({
    prefetchNearbySongs: vi.fn(async () => {}),
}));
vi.mock('../../../src/services/onlineMusic/sourceReadiness', () => ({
    builtinSourcesSettled: vi.fn(async () => {}),
}));
vi.mock('../../../src/services/onlineMusic/songAvailability', () => ({
    isSongSourceMissing: vi.fn(() => false),
}));
vi.mock('../../../src/components/app/playback/playableSong', () => ({
    isRestoredSongPlayable: vi.fn(() => true),
}));
vi.mock('../../../src/services/hifi/hifiPlayback', () => ({
    releaseUnclaimedHifiTrack: vi.fn(),
}));

import { useSessionRestoreController } from '../../../src/components/app/playback/restore/useSessionRestoreController';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { makeSongCurrent } from '../../../src/components/app/playback/currentSong';

const onlineSong: SongResult = {
    id: 'online-1',
    name: 'Online Track',
    artists: [{ id: 1, name: 'Artist A' }],
    album: { id: 1, name: 'Album A' },
    durationMs: 210000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'online-1' },
};

const cachedLocalSnapshot: SongResult = {
    id: 'local-1',
    name: 'Cached Local Track',
    artists: [{ id: 0, name: 'Local Artist' }],
    album: { id: 0, name: 'Local Album' },
    durationMs: 180000,
    isLocal: true,
    localRef: { songId: 'local-1' },
    sourceRef: { kind: 'local', mediaId: 'local-1' },
} as SongResult;

const persistedLocalRecord: LocalSong = {
    id: 'local-1',
    fileName: 'local-1.mp3',
    filePath: 'Music/local-1.mp3',
    title: 'Rebuilt Local Track',
    duration: 180000,
    fileSize: 2048,
    mimeType: 'audio/mpeg',
    addedAt: 1,
    titleOrigin: 'import',
    importedMetadata: {
        title: 'Rebuilt Local Track',
        titleSource: 'embedded',
        artistNames: ['Local Artist'],
        albumName: 'Local Album',
    },
};

const flushAll = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await new Promise(resolve => setTimeout(resolve, 20));
    });
};

describe('useSessionRestoreController local library read failure protection', () => {
    let container: HTMLDivElement;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        makeSongCurrent(null);
        usePlaybackStore.setState({
            currentSong: null,
            playQueue: [],
            sessionStateHydrated: false,
            sessionRestoreSettled: false,
            sessionCacheOverwriteFrozen: false,
        });
        dbMocks.getFromCacheResult.mockReset();
        dbMocks.getLocalSongs.mockReset();
        restoreSourceMock.mockClear();
        catalogMock.mockClear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        container.remove();
    });

    const mountRestore = (persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>) => {
        const Harness: React.FC = () => {
            useSessionRestoreController({
                blobUrlRef: { current: null },
                currentOnlineAudioUrlFetchedAtRef: { current: null },
                setLyrics: vi.fn(),
                restoreCachedThemeForSong: vi.fn(async () => 'none' as const),
                persistLastPlaybackCache,
                clearPersistedStagePlaybackCache: vi.fn(async () => {}),
                loadLocalSongs: vi.fn(async () => {}),
                loadFoliaPlaylists: vi.fn(async () => {}),
                shouldAutoPlayRef: { current: false },
            });
            return null;
        };
        const root = createRoot(container);
        act(() => {
            root.render(React.createElement(Harness));
        });
        return () => {
            act(() => {
                root.unmount();
            });
        };
    };

    it('freezes queue overwrite and preserves cached local snapshots when getLocalSongs fails, then rebuilds on retry after DB recovers', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const dbFailure = new Error('IndexedDB unavailable on cold start');
        const persistLastPlaybackCache = vi.fn(async () => {});

        dbMocks.getFromCacheResult.mockImplementation(async (key: string) => {
            if (key === 'last_song') return { ok: true, value: onlineSong };
            if (key === 'last_queue') return { ok: true, value: [onlineSong, cachedLocalSnapshot] };
            return { ok: true, value: null };
        });
        dbMocks.getLocalSongs.mockRejectedValueOnce(dbFailure);

        const unmountFirst = mountRestore(persistLastPlaybackCache);
        await flushAll();

        expect(errorSpy).toHaveBeenCalledWith(
            '[Session] Failed to read local library during session restore; freezing queue overwrite and keeping cached local snapshots',
            dbFailure,
        );
        expect(persistLastPlaybackCache).not.toHaveBeenCalled();
        expect(usePlaybackStore.getState().playQueue.map(song => song.id)).toEqual(['online-1', 'local-1']);
        // Also ensure restorePlaybackSourceForSong received no persistLastPlaybackCache while local read failed.
        expect(restoreSourceMock).toHaveBeenCalledWith(
            onlineSong,
            expect.objectContaining({ persistLastPlaybackCache: undefined }),
        );
        unmountFirst();
        errorSpy.mockRestore();

        // Simulate DB recovery on retry / next restore
        makeSongCurrent(null);
        usePlaybackStore.setState({ currentSong: null, playQueue: [] });
        dbMocks.getLocalSongs.mockResolvedValueOnce([persistedLocalRecord]);

        const unmountSecond = mountRestore(persistLastPlaybackCache);
        await flushAll();

        expect(persistLastPlaybackCache).toHaveBeenCalledTimes(1);
        const restoredQueue = usePlaybackStore.getState().playQueue;
        expect(restoredQueue).toHaveLength(2);
        expect(restoredQueue[1]?.name).toBe('Rebuilt Local Track');
        unmountSecond();
    });

    it('keeps existing pruning behavior when local library read succeeds with a genuinely empty array', async () => {
        const persistLastPlaybackCache = vi.fn(async () => {});

        dbMocks.getFromCacheResult.mockImplementation(async (key: string) => {
            if (key === 'last_song') return { ok: true, value: onlineSong };
            if (key === 'last_queue') return { ok: true, value: [onlineSong, cachedLocalSnapshot] };
            return { ok: true, value: null };
        });
        dbMocks.getLocalSongs.mockResolvedValueOnce([]);

        const unmount = mountRestore(persistLastPlaybackCache);
        await flushAll();

        expect(persistLastPlaybackCache).toHaveBeenCalledWith(onlineSong, [onlineSong]);
        expect(usePlaybackStore.getState().playQueue.map(song => song.id)).toEqual(['online-1']);
        expect(usePlaybackStore.getState().sessionStateHydrated).toBe(true);
        expect(usePlaybackStore.getState().sessionRestoreSettled).toBe(true);
        unmount();
    });

    it('marks sessionStateHydrated immediately while online source restore is still pending and respects preemption', async () => {
        let resolveRestore!: (outcome: 'restored' | 'stale' | 'failed') => void;
        let capturedStillWanted: (() => boolean) | undefined;
        restoreSourceMock.mockImplementationOnce((...args) => {
            capturedStillWanted = args[1]?.stillWanted;
            return new Promise<'restored' | 'stale' | 'failed'>(resolve => {
                resolveRestore = resolve;
            });
        });

        dbMocks.getFromCacheResult.mockImplementation(async (key: string) => {
            if (key === 'last_song') return { ok: true, value: onlineSong };
            if (key === 'last_queue') return { ok: true, value: [onlineSong, cachedLocalSnapshot] };
            return { ok: true, value: null };
        });
        dbMocks.getLocalSongs.mockResolvedValueOnce([persistedLocalRecord]);

        const unmount = mountRestore(vi.fn(async () => {}));
        await flushAll();

        // Local state is already hydrated while restorePlaybackSourceForSong is still hanging.
        expect(usePlaybackStore.getState().sessionStateHydrated).toBe(true);
        expect(usePlaybackStore.getState().sessionRestoreSettled).toBe(false);
        expect(usePlaybackStore.getState().currentSong?.id).toBe('online-1');
        expect(usePlaybackStore.getState().playQueue).toHaveLength(2);
        expect(capturedStillWanted?.()).toBe(true);

        // Cold-start playFromMediaId preempts the hanging online restore with a local track.
        const rebuiltLocal = usePlaybackStore.getState().playQueue[1];
        expect(rebuiltLocal?.name).toBe('Rebuilt Local Track');
        makeSongCurrent(rebuiltLocal ?? null);
        expect(capturedStillWanted?.()).toBe(false);

        // Late completion of the stale online restore does not overwrite currentSong or playQueue.
        await act(async () => {
            resolveRestore('stale');
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(usePlaybackStore.getState().currentSong?.name).toBe('Rebuilt Local Track');
        expect(usePlaybackStore.getState().sessionRestoreSettled).toBe(true);
        unmount();
    });

    it('still marks sessionStateHydrated when last_song is empty or online restore throws', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        // Case 1: empty last_song early return
        dbMocks.getFromCacheResult.mockResolvedValue({ ok: true, value: null });
        const unmountEmpty = mountRestore(vi.fn(async () => {}));
        await flushAll();
        expect(usePlaybackStore.getState().sessionStateHydrated).toBe(true);
        expect(usePlaybackStore.getState().sessionRestoreSettled).toBe(true);
        expect(usePlaybackStore.getState().sessionCacheOverwriteFrozen).toBe(false);
        unmountEmpty();

        // Case 2: restorePlaybackSourceForSong throws
        makeSongCurrent(null);
        usePlaybackStore.setState({
            currentSong: null,
            playQueue: [],
            sessionStateHydrated: false,
            sessionRestoreSettled: false,
            sessionCacheOverwriteFrozen: false,
        });
        dbMocks.getFromCacheResult.mockImplementation(async (key: string) => {
            if (key === 'last_song') return { ok: true, value: onlineSong };
            if (key === 'last_queue') return { ok: true, value: [onlineSong] };
            return { ok: true, value: null };
        });
        restoreSourceMock.mockRejectedValueOnce(new Error('network offline'));

        const unmountError = mountRestore(vi.fn(async () => {}));
        await flushAll();
        expect(usePlaybackStore.getState().sessionStateHydrated).toBe(true);
        expect(usePlaybackStore.getState().sessionRestoreSettled).toBe(true);
        unmountError();
        warnSpy.mockRestore();
    });

    it('freezes playback cache overwrite and avoids marking hydrated when last_song or last_queue read fails', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const closedError = new Error('DatabaseClosedError');
        const persistLastPlaybackCache = vi.fn(async () => {});

        // Case 1: last_song read fails
        dbMocks.getFromCacheResult.mockImplementation(async (key: string) => {
            if (key === 'last_song') return { ok: false, error: closedError };
            return { ok: true, value: [onlineSong] };
        });
        const unmountSongFail = mountRestore(persistLastPlaybackCache);
        await flushAll();

        expect(errorSpy).toHaveBeenCalledWith(
            '[Session] Failed to read persisted session cache during restore; freezing playback cache overwrite',
            [{ key: 'last_song', error: closedError }],
        );
        expect(persistLastPlaybackCache).not.toHaveBeenCalled();
        expect(usePlaybackStore.getState().sessionCacheOverwriteFrozen).toBe(true);
        expect(usePlaybackStore.getState().sessionStateHydrated).toBe(false);
        expect(usePlaybackStore.getState().sessionRestoreSettled).toBe(true);
        expect(usePlaybackStore.getState().currentSong).toBeNull();
        expect(usePlaybackStore.getState().playQueue).toEqual([]);
        unmountSongFail();

        // Case 2: last_song succeeds, last_queue read fails
        usePlaybackStore.setState({
            currentSong: null,
            playQueue: [],
            sessionStateHydrated: false,
            sessionRestoreSettled: false,
            sessionCacheOverwriteFrozen: false,
        });
        errorSpy.mockClear();
        dbMocks.getFromCacheResult.mockImplementation(async (key: string) => {
            if (key === 'last_song') return { ok: true, value: onlineSong };
            return { ok: false, error: closedError };
        });
        const unmountQueueFail = mountRestore(persistLastPlaybackCache);
        await flushAll();

        expect(errorSpy).toHaveBeenCalledWith(
            '[Session] Failed to read persisted session cache during restore; freezing playback cache overwrite',
            [{ key: 'last_queue', error: closedError }],
        );
        expect(persistLastPlaybackCache).not.toHaveBeenCalled();
        expect(usePlaybackStore.getState().sessionCacheOverwriteFrozen).toBe(true);
        expect(usePlaybackStore.getState().sessionStateHydrated).toBe(false);
        expect(usePlaybackStore.getState().sessionRestoreSettled).toBe(true);
        unmountQueueFail();
        errorSpy.mockRestore();
    });
});
