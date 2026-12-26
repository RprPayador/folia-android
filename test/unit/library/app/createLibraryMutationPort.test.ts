import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { createLibraryMutationPort } from '@/library/app/createLibraryMutationPort';
import { getNavidromeConfig, navidromeApi, NavidromeSubsonicError } from '@/services/navidromeService';
import { deleteFolderSongs, resyncAllFolders, resyncFolder } from '@/services/localMusicService';
import { deleteFoliaPlaylist, removeFoliaPlaylistEntries, renameFoliaPlaylist } from '@/services/foliaPlaylist/foliaPlaylistService';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import type { NavidromeConfig } from '@/types/navidrome';

vi.mock('@/services/navidromeService', async (importOriginal) => {
    const actual = await importOriginal<{ navidromeApi: typeof navidromeApi }>();
    return {
        ...actual,
        getNavidromeConfig: vi.fn(),
        navidromeApi: {
            ...actual.navidromeApi,
            createPlaylistOrThrow: vi.fn(),
            updatePlaylistOrThrow: vi.fn(),
            deletePlaylistOrThrow: vi.fn(),
        },
    };
});

vi.mock('@/services/localMusicService', () => ({
    deleteFolderSongs: vi.fn(async () => {}),
    resyncFolder: vi.fn(async () => []),
    resyncAllFolders: vi.fn(async () => []),
}));

vi.mock('@/services/foliaPlaylist/foliaPlaylistService', () => ({
    deleteFoliaPlaylist: vi.fn(async () => true),
    renameFoliaPlaylist: vi.fn(async () => {}),
    removeFoliaPlaylistEntries: vi.fn(async () => {}),
}));

vi.mock('@/library/core/collection/cover/localCollectionCovers.service', () => ({
    localCollectionCovers: {
        clear: vi.fn(async () => {}),
    },
}));

const config: NavidromeConfig = {
    serverUrl: 'https://navidrome.test',
    username: 'tester',
    passwordHash: 'secret',
};

const t = ((key: string) => key) as unknown as TFunction;

const createPort = (refreshNavidromePlaylists = vi.fn(async () => {})) => {
    const onRefreshLocalSongs = vi.fn(async () => {});
    const port = createLibraryMutationPort({
        surface: {
            onRefreshLocalSongs,
            onRefreshUser: vi.fn(),
            onStatusMessage: vi.fn(),
            localPlaylists: [],
            localSongs: [],
        },
        t,
        dialogs: {
            reorderPlaylist: vi.fn(),
            editEntity: vi.fn(),
            editCover: vi.fn(),
            organizeFolder: vi.fn(),
            matchSong: vi.fn(),
        },
        navidromePlaylists: [],
        refreshNavidromePlaylists,
    });
    return { port, onRefreshLocalSongs, refreshNavidromePlaylists };
};

describe('createLibraryMutationPort', () => {
    const getConfigMock = vi.mocked(getNavidromeConfig);
    const createPlaylistMock = vi.mocked(navidromeApi.createPlaylistOrThrow);
    const updatePlaylistMock = vi.mocked(navidromeApi.updatePlaylistOrThrow);
    const deletePlaylistMock = vi.mocked(navidromeApi.deletePlaylistOrThrow);

    beforeEach(() => {
        vi.clearAllMocks();
        getConfigMock.mockReturnValue(config);
        createPlaylistMock.mockResolvedValue({ id: 'pl-1', name: 'New', songCount: 1, duration: 10 });
        updatePlaylistMock.mockResolvedValue(undefined);
        deletePlaylistMock.mockResolvedValue(undefined);
        useSearchNavigationStore.setState({
            searchCache: {},
            searchCacheEpochs: { global: 0, bySource: {} },
        });
    });

    it('rejects all 5 Navidrome playlist write operations with config error when Navidrome is not configured', async () => {
        getConfigMock.mockReturnValue(null);
        const { port, refreshNavidromePlaylists } = createPort();

        const song = { id: 's1', navidromeData: { id: 'ns1' } } as any;
        await expect(port.navidrome?.addToPlaylist?.('pl-1', [song])).rejects.toMatchObject({ kind: 'config' });
        await expect(port.navidrome?.createPlaylist?.('List', [song])).rejects.toMatchObject({ kind: 'config' });
        await expect(port.navidrome?.renamePlaylist?.('pl-1', 'Renamed')).rejects.toMatchObject({ kind: 'config' });
        await expect(port.navidrome?.deletePlaylist?.('pl-1')).rejects.toMatchObject({ kind: 'config' });
        await expect(port.navidrome?.removePlaylistSongs?.('pl-1', [0])).rejects.toMatchObject({ kind: 'config' });

        expect(createPlaylistMock).not.toHaveBeenCalled();
        expect(updatePlaylistMock).not.toHaveBeenCalled();
        expect(deletePlaylistMock).not.toHaveBeenCalled();
        expect(refreshNavidromePlaylists).not.toHaveBeenCalled();
    });

    it('propagates remote Navidrome write errors without refreshing playlists or invalidating search cache', async () => {
        const remoteError = new NavidromeSubsonicError({ kind: 'http', httpStatus: 500, message: 'HTTP 500' });
        updatePlaylistMock.mockRejectedValueOnce(remoteError);
        createPlaylistMock.mockRejectedValueOnce(remoteError);
        deletePlaylistMock.mockRejectedValueOnce(remoteError);
        const { port, refreshNavidromePlaylists } = createPort();

        await expect(port.navidrome?.renamePlaylist?.('pl-1', 'New')).rejects.toBe(remoteError);
        await expect(port.navidrome?.createPlaylist?.('New', [])).rejects.toBe(remoteError);
        await expect(port.navidrome?.deletePlaylist?.('pl-1')).rejects.toBe(remoteError);

        expect(refreshNavidromePlaylists).not.toHaveBeenCalled();
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.navidrome).toBeUndefined();
    });

    it('isolates post-write refreshNavidromePlaylists failures and invalidates navidrome search cache on success', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const refreshNavidromePlaylists = vi.fn(async () => {
            throw new Error('refresh failed');
        });
        const { port } = createPort(refreshNavidromePlaylists);

        await expect(port.navidrome?.renamePlaylist?.('pl-1', 'Updated')).resolves.toBeUndefined();
        expect(refreshNavidromePlaylists).toHaveBeenCalledTimes(1);
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.navidrome).toBe(1);
        expect(warn).toHaveBeenCalledTimes(1);

        await expect(port.navidrome?.removePlaylistSongs?.('pl-1', [1])).resolves.toBeUndefined();
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.navidrome).toBe(2);
        warn.mockRestore();
    });

    it('invalidates local search cache when local library or playlist mutations succeed', async () => {
        const { port, onRefreshLocalSongs } = createPort();

        await port.local?.refresh?.();
        expect(onRefreshLocalSongs).toHaveBeenCalledTimes(1);
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.local).toBe(1);

        await port.local?.renamePlaylist?.('pl-1', 'Renamed');
        expect(renameFoliaPlaylist).toHaveBeenCalledWith('pl-1', 'Renamed');
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.local).toBe(2);

        await port.local?.removePlaylistSongs?.('pl-1', ['local:1']);
        expect(removeFoliaPlaylistEntries).toHaveBeenCalledWith('pl-1', ['local:1']);
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.local).toBe(3);

        await port.local?.deletePlaylist?.('pl-1');
        expect(deleteFoliaPlaylist).toHaveBeenCalledWith('pl-1');
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.local).toBe(4);

        await port.local?.deleteFolder?.({ source: 'local', id: 'f1', name: 'Folder', type: 'folder', songIds: [] });
        expect(deleteFolderSongs).toHaveBeenCalledWith('Folder');
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.local).toBe(5);

        await port.local?.resyncFolder?.({ source: 'local', id: 'f1', name: 'Folder', type: 'folder', songIds: [] });
        expect(resyncFolder).toHaveBeenCalledWith('Folder');
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.local).toBe(6);

        await port.local?.resyncAllFolders?.();
        expect(resyncAllFolders).toHaveBeenCalledTimes(1);
        expect(useSearchNavigationStore.getState().searchCacheEpochs.bySource.local).toBe(7);
    });
});
