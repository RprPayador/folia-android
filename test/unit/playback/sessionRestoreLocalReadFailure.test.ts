// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, SongResult } from '../../../src/types';

// test/unit/playback/sessionRestoreLocalReadFailure.test.ts
// 验证冷启动恢复混合队列遇到本地曲库读取失败时冻结持久化覆写并保留本地快照，恢复后可正常重建。

const dbMocks = vi.hoisted(() => ({
    getFromCache: vi.fn(),
    getLocalSongs: vi.fn(),
}));
const catalogMock = vi.hoisted(() => vi.fn(async () => ({
    entities: [],
    assignments: [],
})));
const restoreSourceMock = vi.hoisted(() => vi.fn(async () => 'restored' as const));

vi.mock('../../../src/services/db', () => ({
    getFromCache: dbMocks.getFromCache,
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
        });
        dbMocks.getFromCache.mockReset();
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

        dbMocks.getFromCache.mockImplementation(async (key: string) => {
            if (key === 'last_song') return onlineSong;
            if (key === 'last_queue') return [onlineSong, cachedLocalSnapshot];
            return null;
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

        dbMocks.getFromCache.mockImplementation(async (key: string) => {
            if (key === 'last_song') return onlineSong;
            if (key === 'last_queue') return [onlineSong, cachedLocalSnapshot];
            return null;
        });
        dbMocks.getLocalSongs.mockResolvedValueOnce([]);

        const unmount = mountRestore(persistLastPlaybackCache);
        await flushAll();

        expect(persistLastPlaybackCache).toHaveBeenCalledWith(onlineSong, [onlineSong]);
        expect(usePlaybackStore.getState().playQueue.map(song => song.id)).toEqual(['online-1']);
        unmount();
    });
});
