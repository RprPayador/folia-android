// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/playback/useLibraryFavoritesAndPlaylists.test.ts
// Lightweight unit tests for useLibraryFavoritesAndPlaylists covering multi-source playlist writes and heart toggles.

const mocks = vi.hoisted(() => ({
    removeFromCache: vi.fn<(key: string) => Promise<void>>(),
    createFoliaPlaylistFromPickedSongs: vi.fn<(name: string, songs: unknown[]) => Promise<void>>(),
    toggleFoliaSongFavorite: vi.fn<(song: unknown) => Promise<boolean>>(),
    toggleLocalSongFavorite: vi.fn<(song: unknown) => Promise<boolean>>(),
    getNavidromeConfig: vi.fn(),
    updatePlaylistOrThrow: vi.fn(),
    createPlaylistOrThrow: vi.fn(),
    canAddSongToPlaylist: vi.fn(),
    getProviderLabel: vi.fn(),
    addSongsToPlaylist: vi.fn(),
    createPlaylistWithSongs: vi.fn(),
    canLikeSong: vi.fn(),
    pressSongLike: vi.fn(),
    invalidateSearchCache: vi.fn(),
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => {} },
    useTranslation: () => ({
        t: (key: string, params?: Record<string, string>) => {
            if (!params) return key;
            return Object.entries(params).reduce(
                (acc, [paramKey, value]) => acc.replace(`{{${paramKey}}}`, value),
                key,
            );
        },
    }),
}));

vi.mock('@/services/db', () => ({
    removeFromCache: mocks.removeFromCache,
}));

vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({
    createFoliaPlaylistFromPickedSongs: mocks.createFoliaPlaylistFromPickedSongs,
    toggleFoliaSongFavorite: mocks.toggleFoliaSongFavorite,
    toggleLocalSongFavorite: mocks.toggleLocalSongFavorite,
    subscribeFoliaPlaylists: () => () => {},
}));

vi.mock('@/services/navidromeService', () => ({
    getNavidromeConfig: mocks.getNavidromeConfig,
    isNavidromeEnabled: () => true,
    isNavidromeSubsonicError: () => false,
    toNavidromeErrorInfo: () => ({}),
    navidromeApi: {
        updatePlaylistOrThrow: mocks.updatePlaylistOrThrow,
        createPlaylistOrThrow: mocks.createPlaylistOrThrow,
        starOrThrow: vi.fn(),
        unstarOrThrow: vi.fn(),
    },
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        canAddSongToPlaylist: mocks.canAddSongToPlaylist,
        getProviderLabel: mocks.getProviderLabel,
        addSongsToPlaylist: mocks.addSongsToPlaylist,
        createPlaylistWithSongs: mocks.createPlaylistWithSongs,
        canLikeSong: mocks.canLikeSong,
        pressSongLike: mocks.pressSongLike,
    },
}));

vi.mock('@/stores/useSearchNavigationStore', () => ({
    useSearchNavigationStore: {
        getState: () => ({
            invalidateSearchCache: mocks.invalidateSearchCache,
        }),
    },
}));

import { useLibraryFavoritesAndPlaylists } from '@/components/app/playback/start/useLibraryFavoritesAndPlaylists';
import { useFoliaPlaylistsStore } from '@/stores/useFoliaPlaylistsStore';
import { useOnlineProviderAccountStore } from '@/stores/useOnlineProviderAccountStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import type { LocalSong, SongResult } from '@/types';
import type { ProviderCollection } from '@/types/onlineMusic';

type HookApi = ReturnType<typeof useLibraryFavoritesAndPlaylists>;

const makeOnlineSong = (id: number, providerId: 'netease' | 'qq' = 'netease'): SongResult => ({
    id,
    name: `Online ${id}`,
    artists: [{ id: 1, name: 'Artist' }],
    album: { id: 1, name: 'Album', picUrl: '' },
    sourceRef: { kind: 'online', providerId, mediaId: String(id) },
} as unknown as SongResult);

const makeNavidromeSong = (id: string): SongResult => ({
    id,
    name: `Navi ${id}`,
    isNavidrome: true,
    navidromeData: { id },
    sourceRef: { kind: 'navidrome', mediaId: id },
    artists: [],
    album: { id: 0, name: '', picUrl: '' },
} as unknown as SongResult);

const makeLocalSong = (id: string): LocalSong => ({
    id,
    fileName: `${id}.mp3`,
    filePath: `Music/${id}.mp3`,
    title: `Local ${id}`,
    titleOrigin: 'import',
    importedMetadata: { title: `Local ${id}`, titleSource: 'filename', artistNames: [] },
    duration: 180,
    fileSize: 2048,
    fileLastModified: 1000,
    mimeType: 'audio/mpeg',
    addedAt: 1000,
    folderName: 'Music',
} as LocalSong);

describe('useLibraryFavoritesAndPlaylists', () => {
    let container: HTMLDivElement;
    let root: Root;
    let api!: HookApi;

    const mountHook = (overrides?: Partial<Parameters<typeof useLibraryFavoritesAndPlaylists>[0]>) => {
        const Probe: React.FC = () => {
            api = useLibraryFavoritesAndPlaylists({
                localSongs: [],
                localPlaylists: [],
                resolveLocalSongRecord: () => undefined,
                resolveLatestLocalSongRecord: async () => undefined,
                ...overrides,
            });
            return null;
        };
        act(() => {
            root.render(React.createElement(Probe));
        });
    };

    beforeEach(() => {
        (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.clearAllMocks();
        mocks.removeFromCache.mockResolvedValue(undefined);
        mocks.createFoliaPlaylistFromPickedSongs.mockResolvedValue(undefined);
        mocks.toggleFoliaSongFavorite.mockResolvedValue(true);
        mocks.toggleLocalSongFavorite.mockResolvedValue(true);
        mocks.getNavidromeConfig.mockReturnValue({ url: 'https://navi.example', username: 'u', token: 't', salt: 's' });
        mocks.updatePlaylistOrThrow.mockResolvedValue(undefined);
        mocks.createPlaylistOrThrow.mockResolvedValue(undefined);
        mocks.canAddSongToPlaylist.mockReturnValue(true);
        mocks.getProviderLabel.mockReturnValue('NetEase');
        mocks.addSongsToPlaylist.mockResolvedValue(undefined);
        mocks.createPlaylistWithSongs.mockResolvedValue(undefined);
        mocks.canLikeSong.mockReturnValue(true);
        mocks.pressSongLike.mockReturnValue({ wanted: true, settled: Promise.resolve({ ok: true }) });

        usePlaybackStore.setState({ currentSong: null, playQueue: [] });
        useStatusMessageStore.setState({ message: null });
        useFoliaPlaylistsStore.setState({ playlists: [], favoriteKeys: new Set() });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it('validates playlist name and delegates queue saving to Folia playlist service', async () => {
        const queue = [makeOnlineSong(10)];
        usePlaybackStore.setState({ playQueue: queue });
        mountHook();

        await expect(api.saveCurrentQueueAsPlaylist('   ')).rejects.toThrow('Playlist name is empty');
        await api.saveCurrentQueueAsPlaylist('  Road Trip  ');

        expect(mocks.createFoliaPlaylistFromPickedSongs).toHaveBeenCalledWith('Road Trip', queue);
    });

    it('handles online playlist add refusal and cache invalidation on write', async () => {
        const playlist = { id: 'pl-1', providerId: 'netease', name: 'Mix' } as unknown as ProviderCollection;
        const song = makeOnlineSong(42, 'netease');
        mountHook();

        mocks.canAddSongToPlaylist.mockReturnValueOnce(false);
        await api.addPickedSongsToOnlinePlaylist(playlist, [song]);
        expect(mocks.addSongsToPlaylist).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message?.type).toBe('info');

        await api.addPickedSongsToOnlinePlaylist(playlist, [song]);
        expect(mocks.addSongsToPlaylist).toHaveBeenCalledWith([song], playlist);
        expect(mocks.removeFromCache).toHaveBeenCalledTimes(2);
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'success',
            text: 'status.playlistUpdated',
        });
    });

    it('creates online playlists and writes Navidrome playlists with search cache invalidation', async () => {
        const onlineSong = makeOnlineSong(7);
        const naviSong = makeNavidromeSong('nv-1');
        mountHook();

        await expect(api.createOnlinePlaylistWithSongs(' ', [onlineSong])).rejects.toThrow('Playlist name is empty');
        await api.createOnlinePlaylistWithSongs('  Focus  ', [onlineSong]);
        expect(mocks.createPlaylistWithSongs).toHaveBeenCalledWith([onlineSong], 'Focus');

        await expect(api.addPickedSongsToNavidromePlaylist('p1', [onlineSong])).rejects.toThrow('Picked songs are not all Navidrome songs');
        await api.addPickedSongsToNavidromePlaylist('p1', [naviSong]);
        expect(mocks.updatePlaylistOrThrow).toHaveBeenCalledWith(expect.anything(), 'p1', { songIdsToAdd: ['nv-1'] });
        expect(mocks.invalidateSearchCache).toHaveBeenCalledWith('navidrome');

        await api.createNavidromePlaylistWithSongs('My Navi List', [naviSong]);
        expect(mocks.createPlaylistOrThrow).toHaveBeenCalledWith(expect.anything(), 'My Navi List', ['nv-1']);
    });

    it('toggles local favorites and cloud likes independently', async () => {
        const localRecord = makeLocalSong('loc-1');
        const localPlaybackSong = {
            id: 'loc-1',
            name: 'Local loc-1',
            isLocal: true,
            localRef: { songId: 'loc-1' },
            artists: [],
        } as unknown as SongResult;

        usePlaybackStore.setState({ currentSong: localPlaybackSong });
        mountHook({
            resolveLocalSongRecord: () => undefined,
            resolveLatestLocalSongRecord: async () => localRecord,
        });

        await api.handleToggleLocalFavorite();
        expect(mocks.toggleLocalSongFavorite).toHaveBeenCalledWith(localRecord);
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'success',
            text: 'android.likes.localAdded',
        });

        api.handleToggleCloudLike();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: 'android.likes.cloudRequiresOnline',
        });

        const onlineSong = makeOnlineSong(99, 'netease');
        act(() => {
            usePlaybackStore.setState({ currentSong: onlineSong });
        });
        const prevAccounts = useOnlineProviderAccountStore.getState().accounts;
        useOnlineProviderAccountStore.setState({
            accounts: {
                ...prevAccounts,
                netease: {
                    ...prevAccounts.netease,
                    status: 'authenticated',
                    user: { id: 'u1', nickname: 'User' },
                },
            },
        });

        api.handleToggleCloudLike();
        expect(mocks.pressSongLike).toHaveBeenCalledWith(onlineSong);
        expect(useStatusMessageStore.getState().message?.type).toBe('success');
    });

    it('gracefully prompts sign-in in handleToggleCloudLike when provider account is uninitialized or not authenticated', () => {
        const onlineSong = makeOnlineSong(101, 'netease');
        usePlaybackStore.setState({ currentSong: onlineSong });
        useOnlineProviderAccountStore.setState({ accounts: {} });
        mountHook();

        expect(() => api.handleToggleCloudLike()).not.toThrow();
        expect(mocks.pressSongLike).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: 'android.likes.cloudRequiresSignIn',
        });

        useStatusMessageStore.setState({ message: null });
        useOnlineProviderAccountStore.setState({
            accounts: {
                netease: {
                    status: 'anonymous',
                    user: null,
                    collections: [],
                    likedSongIds: [],
                    wantedLikes: {},
                    hydration: 'ready',
                    freshness: 'fresh',
                },
            },
        });

        expect(() => api.handleToggleCloudLike()).not.toThrow();
        expect(mocks.pressSongLike).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: 'android.likes.cloudRequiresSignIn',
        });

        useStatusMessageStore.setState({ message: null });
        useOnlineProviderAccountStore.setState({
            accounts: {
                netease: {
                    status: 'authenticated',
                    user: null,
                    collections: [],
                    likedSongIds: [],
                    wantedLikes: {},
                    hydration: 'ready',
                    freshness: 'fresh',
                },
            },
        });

        expect(() => api.handleToggleCloudLike()).not.toThrow();
        expect(mocks.pressSongLike).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: 'android.likes.cloudRequiresSignIn',
        });
    });
});
