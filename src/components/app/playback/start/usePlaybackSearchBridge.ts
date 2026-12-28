import { useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { isSongUnavailable } from '../../../../services/onlineMusic/songAvailability';
import type { LocalLibraryDisplayCatalog } from '../../../../services/playbackAdapters';
import {
    setLocalSearchCollectionsReader,
    useSearchNavigationStore,
    type SearchExecutorDeps,
    type SearchKind,
    type SearchReturnView,
    type SearchSource,
} from '../../../../stores/useSearchNavigationStore';
import type { LocalSong, SongResult, UnifiedSong } from '../../../../types';
import type { FoliaPlaylistSummary } from '../../../../types/foliaPlaylist';
import type { NavidromeSong } from '../../../../types/navidrome';
import { createLocalSearchCollectionsReader } from '../../search/localSearchCollections';
import { dispatchSearchTrackAction } from '../../search/searchTrackActions';

// Search overlay submission, local collection reader registration, and search result playback actions.

export type PlaybackSearchDeps = {
    submitSearch: (args: {
        query: string;
        sourceTab: SearchSource;
        kind?: SearchKind;
        deps: SearchExecutorDeps;
        returnView?: SearchReturnView;
    }) => Promise<boolean>;
    loadMoreSearchResults: (args: {
        deps: SearchExecutorDeps;
    }) => Promise<void>;
};

export type UsePlaybackSearchBridgeParams = {
    localSongs: LocalSong[];
    localPlaylists: readonly FoliaPlaylistSummary[];
    localLibraryCatalog: LocalLibraryDisplayCatalog & { ready?: boolean };
    navigateToSearch: (args: {
        query: string;
        sourceTab: SearchSource;
        replace?: boolean;
        returnView?: SearchReturnView;
    }) => void;
    onAddLocalSongToQueue: (localSong: LocalSong) => void;
    onAddNavidromeSongsToQueue: (songs: NavidromeSong[]) => void;
    addOnlineSongToQueue: (song: SongResult) => void;
    handleQueueAddAndPlay: (song: SongResult) => void;
    searchDeps: PlaybackSearchDeps;
};

export function usePlaybackSearchBridge({
    localSongs,
    localPlaylists,
    localLibraryCatalog,
    navigateToSearch,
    onAddLocalSongToQueue,
    onAddNavidromeSongsToQueue,
    addOnlineSongToQueue,
    handleQueueAddAndPlay,
    searchDeps,
}: UsePlaybackSearchBridgeParams) {
    const { t } = useTranslation();

    const searchExecutorDeps = useMemo<SearchExecutorDeps>(() => ({
        localSongs,
        localLibraryCatalog,
        t: (key, fallback) => t(key, fallback ?? ''),
    }), [localLibraryCatalog, localSongs, t]);

    // 搜本地专辑、歌单从这里读（所有搜索入口共用）：分组在第一次搜到它们时才算，曲库数据变了才换一份。
    useEffect(() => {
        setLocalSearchCollectionsReader(createLocalSearchCollectionsReader({
            localSongs,
            localPlaylists,
            catalog: localLibraryCatalog,
            t,
        }));
        return () => setLocalSearchCollectionsReader(null);
    }, [localLibraryCatalog, localPlaylists, localSongs, t]);

    const handleSearchOverlaySubmit = useCallback(async (requestedSource?: SearchSource, requestedKind?: SearchKind) => {
        const live = useSearchNavigationStore.getState();
        const trimmedQuery = live.searchQuery.trim() || live.submittedQuery.trim();
        if (!trimmedQuery) {
            return;
        }
        const sourceTab = requestedSource ?? live.searchSourceTab;
        const returnView = live.searchReturnView;

        const didSearch = await searchDeps.submitSearch({
            query: trimmedQuery,
            sourceTab,
            kind: requestedKind,
            deps: searchExecutorDeps,
            returnView,
        });

        if (didSearch) {
            const historyState = window.history.state as { search?: unknown } | null;
            navigateToSearch({
                query: trimmedQuery,
                sourceTab,
                replace: Boolean(historyState?.search),
                returnView,
            });
        }
    }, [
        navigateToSearch,
        searchDeps,
        searchExecutorDeps,
    ]);

    const handleSearchLoadMore = useCallback(async () => {
        await searchDeps.loadMoreSearchResults({ deps: searchExecutorDeps });
    }, [searchDeps, searchExecutorDeps]);

    const handleSearchResultPlay = useCallback((track: UnifiedSong) => {
        if (!isSongUnavailable(track)) {
            handleQueueAddAndPlay(track);
        }
    }, [handleQueueAddAndPlay]);

    const handleSearchResultAddToQueue = useCallback((track: UnifiedSong) => {
        dispatchSearchTrackAction(track, {
            localSongs,
            onLocal: onAddLocalSongToQueue,
            onNavidrome: navidromeSong => onAddNavidromeSongsToQueue([navidromeSong]),
            onOnline: addOnlineSongToQueue,
        });
    }, [
        addOnlineSongToQueue,
        localSongs,
        onAddLocalSongToQueue,
        onAddNavidromeSongsToQueue,
    ]);

    return {
        handleSearchOverlaySubmit,
        handleSearchLoadMore,
        handleSearchResultPlay,
        handleSearchResultAddToQueue,
    };
}
