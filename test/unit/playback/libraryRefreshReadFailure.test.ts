// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalSong, SongResult } from '../../../src/types';

// test/unit/playback/libraryRefreshReadFailure.test.ts
// 验证本地曲库加载与刷新遇到 IndexedDB 读取失败时，保留既有内存曲库、当前本地播放曲目与播放队列。

const dbMocks = vi.hoisted(() => ({
    getLocalSongs: vi.fn(),
    getLocalSong: vi.fn(),
    getFromCacheWithMigration: vi.fn(),
    removeFromCache: vi.fn(),
    saveLocalSong: vi.fn(),
    saveToCache: vi.fn(),
}));
const catalogMock = vi.hoisted(() => vi.fn(async () => ({
    entitiesById: new Map(),
    assignmentsBySongId: new Map(),
})));

vi.mock('../../../src/services/db', () => dbMocks);
vi.mock('../../../src/services/localLibraryEntityRepository', () => ({
    getLocalLibraryCatalogSnapshot: catalogMock,
}));
vi.mock('../../../src/stores/useFoliaPlaylistsStore', () => ({
    useFoliaPlaylistsStore: Object.assign(
        (selector: (state: { playlists: unknown[]; favoriteKeys: Set<string> }) => unknown) => selector({
            playlists: [],
            favoriteKeys: new Set<string>(),
        }),
        {
            getState: () => ({
                refresh: vi.fn(async () => {}),
            }),
        },
    ),
}));

import { useLibraryPlaybackController } from '../../../src/components/app/playback/start/useLibraryPlaybackController';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';

const existingLocalRecord: LocalSong = {
    id: 'local-track-1',
    fileName: 'track-1.mp3',
    filePath: 'Music/track-1.mp3',
    title: 'Track One',
    duration: 200000,
    fileSize: 4096,
    mimeType: 'audio/mpeg',
    addedAt: 1,
    titleOrigin: 'import',
    importedMetadata: {
        title: 'Track One',
        titleSource: 'embedded',
        artistNames: ['Artist One'],
        albumName: 'Album One',
    },
};

const existingLocalQueueItem: SongResult = {
    id: 'local-track-1',
    name: 'Track One',
    artists: [{ id: 0, name: 'Artist One' }],
    album: { id: 0, name: 'Album One' },
    durationMs: 200000,
    isLocal: true,
    localRef: { songId: 'local-track-1' },
    sourceRef: { kind: 'local', mediaId: 'local-track-1' },
} as SongResult;

describe('useLibraryPlaybackController local read failure preservation', () => {
    let container: HTMLDivElement;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        dbMocks.getLocalSongs.mockReset();
        usePlaybackStore.setState({
            currentSong: existingLocalQueueItem,
            playQueue: [existingLocalQueueItem],
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        container.remove();
    });

    it('preserves localSongs, currentSong, and playQueue when loadLocalSongs or onRefreshLocalSongs encounters a DB read error', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const readFailure = new Error('IndexedDB read timeout');

        const controllerRef: {
            current: {
                localSongs: LocalSong[];
                loadLocalSongs: () => Promise<void>;
                onRefreshLocalSongs: () => Promise<void>;
            } | null;
        } = { current: null };

        const Harness: React.FC = () => {
            const controller = useLibraryPlaybackController({
                setLyrics: vi.fn(),
                setIsLyricsLoading: vi.fn(),
                lyricsLoadingWritesRef: { current: 0 },
                navigateToPlaybackView: vi.fn(),
                persistLastPlaybackCache: vi.fn(async () => {}),
                restoreCachedThemeForSong: vi.fn(async () => 'none' as const),
                interruptStagePlaybackForMainTransition: vi.fn(() => null),
                blobUrlRef: { current: null },
                shouldAutoPlayRef: { current: false },
                currentOnlineAudioUrlFetchedAtRef: { current: null },
                pendingResumeTimeRef: { current: null },
                lastAudioRecoverySourceRef: { current: null },
            });
            controllerRef.current = {
                localSongs: controller.localSongs,
                loadLocalSongs: controller.loadLocalSongs,
                onRefreshLocalSongs: controller.onRefreshLocalSongs,
            };
            return null;
        };

        const root = createRoot(container);
        act(() => {
            root.render(React.createElement(Harness));
        });

        // Initial load succeeds
        dbMocks.getLocalSongs.mockResolvedValueOnce([existingLocalRecord]);
        await act(async () => {
            await controllerRef.current?.loadLocalSongs();
        });
        expect(controllerRef.current?.localSongs).toEqual([existingLocalRecord]);

        // Subsequent loadLocalSongs fails -> keeps existing localSongs
        dbMocks.getLocalSongs.mockRejectedValueOnce(readFailure);
        await act(async () => {
            await controllerRef.current?.loadLocalSongs();
        });
        expect(controllerRef.current?.localSongs).toEqual([existingLocalRecord]);

        // Subsequent onRefreshLocalSongs fails -> keeps existing localSongs, currentSong, and playQueue
        dbMocks.getLocalSongs.mockRejectedValueOnce(readFailure);
        await act(async () => {
            await controllerRef.current?.onRefreshLocalSongs();
        });
        expect(controllerRef.current?.localSongs).toEqual([existingLocalRecord]);
        expect(usePlaybackStore.getState().currentSong).toEqual(existingLocalQueueItem);
        expect(usePlaybackStore.getState().playQueue).toEqual([existingLocalQueueItem]);
        expect(errorSpy).toHaveBeenCalledWith(
            '[LocalLibrary] Failed to refresh local songs; keeping current library and queue intact',
            readFailure,
        );

        act(() => {
            root.unmount();
        });
    });
});
