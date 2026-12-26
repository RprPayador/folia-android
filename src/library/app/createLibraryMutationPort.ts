import type { TFunction } from 'i18next';
import type { UnifiedSong } from '../../types';
import type { FoliaPlaylistSummary } from '../../types/foliaPlaylist';
import type { LocalGridViewCollectionDescriptor } from '../core/collection/collection.contract';
import type { LibraryMutationPort, LibraryPlaylistOption } from '../core/shared/ports.contract';
import { deleteFolderSongs, resyncAllFolders, resyncFolder } from '../../services/localMusicService';
import { deleteFoliaPlaylist, removeFoliaPlaylistEntries, renameFoliaPlaylist } from '../../services/foliaPlaylist/foliaPlaylistService';
import { getNavidromeConfig, navidromeApi, NavidromeSubsonicError } from '../../services/navidromeService';
import { isLocalGridViewCollection } from '../../components/app/home/gridViewCollectionAdapters';
import type { HomeSurfaceProps } from '../../components/app/home/homeSurfaceTypes';
import { FAVORITE_ALBUMS_CHANGED_EVENT } from './useLibraryHomeResources';
import { useExploreFeedStore } from '../../stores/useExploreFeedStore';
import { useSearchNavigationStore } from '../../stores/useSearchNavigationStore';
import { localCollectionCoverKey } from '../core/collection/cover/localCollectionCover';
import { localCollectionCovers } from '../core/collection/cover/localCollectionCovers.service';
import { openFoliaExportDialog, openFoliaTransferDialog } from '../../components/folia-playlists/foliaPlaylistDialogStore';

// src/library/app/createLibraryMutationPort.ts
// 把首页 surface 上的来源动作装配成 Library Core 的变更端口：本地曲库与 Navidrome 的读写、
// 宿主挂载的对话框（实体编辑、整理、匹配、集合封面、歌单排序）、账户刷新与应用内通知。实现原样搬自 GridViewOverlayHost 的 sourceActions，
// 行为不变；在线集合的变更不在这里（控制器经由 omni 完成）。

type MutationSurface = Pick<
    HomeSurfaceProps,
    | 'onRefreshLocalSongs'
    | 'onRefreshUser'
    | 'onStatusMessage'
    | 'localPlaylists'
    | 'localSongs'
>;

export type LibraryMutationPortDialogs = {
    reorderPlaylist: (playlist: FoliaPlaylistSummary) => void;
    editEntity: (entityId: string) => void;
    editCover: (collection: LocalGridViewCollectionDescriptor) => void;
    organizeFolder: (collection: LocalGridViewCollectionDescriptor) => void;
    matchSong: (songId: string) => void;
};

export const createLibraryMutationPort = ({
    surface,
    t,
    dialogs,
    navidromePlaylists,
    refreshNavidromePlaylists,
}: {
    surface: MutationSurface;
    t: TFunction;
    dialogs: LibraryMutationPortDialogs;
    navidromePlaylists: LibraryPlaylistOption[];
    refreshNavidromePlaylists: () => Promise<void>;
}): LibraryMutationPort => {
    const requireNavidromeConfig = () => {
        const config = getNavidromeConfig();
        if (!config) {
            throw new NavidromeSubsonicError({
                kind: 'config',
                message: t('navidrome.notConfigured') || 'Navidrome is not configured',
            });
        }
        return config;
    };

    const refreshLocalAndInvalidateSearch = async () => {
        useSearchNavigationStore.getState().invalidateSearchCache('local');
        await surface.onRefreshLocalSongs();
    };

    const refreshNavidromePlaylistsIsolated = async () => {
        try {
            await refreshNavidromePlaylists();
        } catch (error) {
            console.warn('[LibraryMutationPort] Failed to refresh Navidrome playlists after mutation:', error);
        }
    };

    return {
        local: {
            refresh: refreshLocalAndInvalidateSearch,
            editEntity: async (entityId) => dialogs.editEntity(entityId),
            editCover: async (collection) => dialogs.editCover(collection),
            organizeFolder: async (collection) => {
                if (isLocalGridViewCollection(collection) && collection.type === 'folder' && !collection.isVirtual) {
                    dialogs.organizeFolder(collection);
                }
            },
            matchSong: async (songId) => dialogs.matchSong(songId),
            resyncFolder: async (collection) => {
                const importedSongs = await resyncFolder(collection.name);
                if (importedSongs !== null) {
                    await refreshLocalAndInvalidateSearch();
                }
            },
            resyncAllFolders: async () => {
                const importedSongs = await resyncAllFolders();
                if (importedSongs !== null) {
                    await refreshLocalAndInvalidateSearch();
                }
            },
            deleteFolder: async (collection) => {
                await deleteFolderSongs(collection.name);
                useSearchNavigationStore.getState().invalidateSearchCache('local');
                void surface.onRefreshLocalSongs();
            },
            renamePlaylist: async (playlistId, name) => {
                await renameFoliaPlaylist(playlistId, name);
                useSearchNavigationStore.getState().invalidateSearchCache('local');
                void surface.onRefreshLocalSongs();
            },
            deletePlaylist: async (playlistId) => {
                if (!await deleteFoliaPlaylist(playlistId)) {
                    await refreshLocalAndInvalidateSearch();
                    return;
                }
                // 歌单 id 不会再出现：它的自定义封面一并删掉（失败只记一行，歌单已经删了）。
                const coverKey = localCollectionCoverKey({ type: 'playlist', id: playlistId, playlistId });
                if (coverKey) {
                    void localCollectionCovers.clear(coverKey).catch(error => (
                        console.warn('[LocalCollectionCover] Failed to remove the cover of a deleted playlist:', error)
                    ));
                }
                useSearchNavigationStore.getState().invalidateSearchCache('local');
                void surface.onRefreshLocalSongs();
            },
            reorderPlaylist: (playlistId) => {
                const playlist = surface.localPlaylists.find(item => item.id === playlistId);
                if (playlist) dialogs.reorderPlaylist(playlist);
            },
            // 只是打开宿主的导出对话框（选保存格式：JSON 是全的，M3U8 只装得下本地文件），下载与提示都在那里。
            exportPlaylist: (playlistId) => {
                if (surface.localPlaylists.some(item => item.id === playlistId)) openFoliaExportDialog(playlistId);
            },
            removePlaylistSongs: async (playlistId, entryKeys) => {
                await removeFoliaPlaylistEntries(playlistId, entryKeys);
                useSearchNavigationStore.getState().invalidateSearchCache('local');
            },
        },
        // 转存与从原歌单更新：只是打开宿主的对话框（FoliaTransferDialog），读原歌单、问音源、写歌单都在那里。
        folia: {
            saveCollection: collection => openFoliaTransferDialog({ mode: 'save', collection }),
            refreshFromOrigin: playlistId => openFoliaTransferDialog({ mode: 'refresh', playlistId }),
            hasOrigin: playlistId => Boolean(surface.localPlaylists.find(item => item.id === playlistId)?.origin),
        },
        navidrome: {
            availablePlaylists: navidromePlaylists,
            addToPlaylist: async (playlistId, songs) => {
                const config = requireNavidromeConfig();

                await navidromeApi.updatePlaylistOrThrow(config, String(playlistId), {
                    songIdsToAdd: songs
                        .map(song => (song as UnifiedSong).navidromeData?.id)
                        .filter((id): id is string => Boolean(id)),
                });
                useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
                await refreshNavidromePlaylistsIsolated();
            },
            createPlaylist: async (name, songs) => {
                const config = requireNavidromeConfig();

                await navidromeApi.createPlaylistOrThrow(
                    config,
                    name,
                    songs
                        .map(song => (song as UnifiedSong).navidromeData?.id)
                        .filter((id): id is string => Boolean(id))
                );
                useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
                await refreshNavidromePlaylistsIsolated();
            },
            renamePlaylist: async (playlistId, name) => {
                const config = requireNavidromeConfig();

                await navidromeApi.updatePlaylistOrThrow(config, playlistId, { name });
                useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
                await refreshNavidromePlaylistsIsolated();
            },
            deletePlaylist: async (playlistId) => {
                const config = requireNavidromeConfig();

                await navidromeApi.deletePlaylistOrThrow(config, playlistId);
                useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
                await refreshNavidromePlaylistsIsolated();
            },
            removePlaylistSongs: async (playlistId, rawIndexes) => {
                const config = requireNavidromeConfig();

                await navidromeApi.updatePlaylistOrThrow(config, playlistId, {
                    songIndexesToRemove: rawIndexes,
                });
                useSearchNavigationStore.getState().invalidateSearchCache('navidrome');
            },
        },
        onCollectionMutated: surface.onRefreshUser,
        statusMessage: surface.onStatusMessage,
        notifyFavoriteAlbumsChanged: () => {
            window.dispatchEvent(new CustomEvent(FAVORITE_ALBUMS_CHANGED_EVENT));
        },
        // The explore page stops showing a collection taken out of the library.
        onCollectionSaved: (collection, saved) => useExploreFeedStore.getState().noteSaved(collection, saved),
    };
};
