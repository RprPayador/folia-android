import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useStableActionSurface } from '../../../../hooks/useStableCallbacks';
import type { ThemeCacheSongKey } from '../../../../services/themeCache';
import type { LyricData, SongResult } from '../../../../types';
import type { PlaybackSnapshot } from '../../../../types/appPlayback';
import type { MediaId } from '../../../../types/onlineMusic';
import type { AutoPlaySource } from '../usePlaybackRuntimeRefs';
import { useLibraryFavoritesAndPlaylists } from './useLibraryFavoritesAndPlaylists';
import { useLibraryLyricsController } from './useLibraryLyricsController';
import { useLocalLibraryCatalog } from './useLocalLibraryCatalog';
import { useLocalPlaybackStart } from './useLocalPlaybackStart';
import { useNavidromePlaybackStart } from './useNavidromePlaybackStart';

// src/components/app/playback/start/useLibraryPlaybackController.ts

type SetState<T> = Dispatch<SetStateAction<T>>;

export type UseLibraryPlaybackControllerParams = {
    userId?: MediaId;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
    /** How often the loading mark was written, by anyone. */
    lyricsLoadingWritesRef: RefObject<number>;
    navigateToPlaybackView: () => void;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    restoreCachedThemeForSong: (songOrId: ThemeCacheSongKey | SongResult, options?: {
        allowLastUsedFallback?: boolean;
        preserveCurrentOnMiss?: boolean;
    }) => Promise<unknown>;
    interruptStagePlaybackForMainTransition: () => PlaybackSnapshot | null;
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    autoPlaySourceRef?: RefObject<AutoPlaySource>;
    clearSuppressedAutoplay?: () => void;
    /** @deprecated Unused by library playback; kept optional for legacy test call sites. */
    currentOnlineAudioUrlFetchedAtRef?: RefObject<number | null>;
    pendingResumeTimeRef: RefObject<number | null>;
    lastAudioRecoverySourceRef: RefObject<string | null>;
};

// Thin composition facade combining local catalog, favorites/playlists, local/Navidrome start, and lyrics controllers.
export function useLibraryPlaybackController({
    userId,
    setLyrics,
    setIsLyricsLoading,
    lyricsLoadingWritesRef,
    navigateToPlaybackView,
    persistLastPlaybackCache,
    restoreCachedThemeForSong,
    interruptStagePlaybackForMainTransition,
    blobUrlRef,
    shouldAutoPlayRef,
    autoPlaySourceRef,
    clearSuppressedAutoplay,
    pendingResumeTimeRef,
    lastAudioRecoverySourceRef,
}: UseLibraryPlaybackControllerParams) {
    const {
        localSongs,
        localPlaylists,
        setManagedCachedCoverUrl,
        resolveLocalSongRecord,
        resolveLatestLocalSongRecord,
        loadLocalSongs,
        patchLocalSongsInState,
        loadFoliaPlaylists,
        onRefreshLocalSongs,
    } = useLocalLibraryCatalog({
        setLyrics,
        setIsLyricsLoading,
        shouldAutoPlayRef,
    });

    const {
        isFoliaSongLiked,
        saveCurrentQueueAsPlaylist,
        addPickedSongsToOnlinePlaylist,
        createOnlinePlaylistWithSongs,
        addPickedSongsToNavidromePlaylist,
        createNavidromePlaylistWithSongs,
        handleLike,
        handleToggleLocalFavorite,
        handleToggleCloudLike,
    } = useLibraryFavoritesAndPlaylists({
        localSongs,
        localPlaylists,
        resolveLocalSongRecord,
        resolveLatestLocalSongRecord,
    });

    const {
        handleLocalQueueAdd,
        onPlayLocalSong,
    } = useLocalPlaybackStart({
        userId,
        setLyrics,
        setIsLyricsLoading,
        navigateToPlaybackView,
        persistLastPlaybackCache,
        restoreCachedThemeForSong,
        interruptStagePlaybackForMainTransition,
        blobUrlRef,
        shouldAutoPlayRef,
        autoPlaySourceRef,
        clearSuppressedAutoplay,
        pendingResumeTimeRef,
        lastAudioRecoverySourceRef,
        patchLocalSongsInState,
        setManagedCachedCoverUrl,
    });

    const {
        onPlayNavidromeSong,
    } = useNavidromePlaybackStart({
        userId,
        setLyrics,
        setIsLyricsLoading,
        lyricsLoadingWritesRef,
        navigateToPlaybackView,
        persistLastPlaybackCache,
        restoreCachedThemeForSong,
        interruptStagePlaybackForMainTransition,
        blobUrlRef,
        shouldAutoPlayRef,
        autoPlaySourceRef,
        clearSuppressedAutoplay,
        pendingResumeTimeRef,
        lastAudioRecoverySourceRef,
        setManagedCachedCoverUrl,
    });

    const {
        isLyricMatchOpen,
        openLyricMatch,
        closeLyricMatch,
        loadCurrentSongLyricPreview,
        handleUpdateLocalLyrics,
        handleChangeLyricsSource,
        handleImportOnlineLyrics,
        handleChangeOnlineLyricsSource,
        handleLyricMatchComplete,
        handleLyricMatchPureMusicMarkChanged,
        handleToggleCurrentSongPureMusicMark,
        handleNaviLyricMatchComplete,
        handleOnlineLyricMatchComplete,
        handleClearOnlineLyricsState,
        handleAutoMatchBestLyricForCurrentSong,
    } = useLibraryLyricsController({
        userId,
        localSongs,
        setLyrics,
        persistLastPlaybackCache,
        resolveLocalSongRecord,
        resolveLatestLocalSongRecord,
        loadLocalSongs,
        onRefreshLocalSongs,
        onPlayLocalSong,
        onPlayNavidromeSong,
    });

    // Wrapped so the callbacks this hook hands back keep one identity for the app's lifetime. They
    // are all invoked from events or effects, and their churn was what kept every build*Model memo
    // in App.tsx from ever holding - see useStableCallbacks.ts.
    return useStableActionSurface({
        localSongs,
        localPlaylists,
        isLyricMatchOpen,
        openLyricMatch,
        closeLyricMatch,
        loadLocalSongs,
        loadFoliaPlaylists,
        onRefreshLocalSongs,
        isFoliaSongLiked,
        saveCurrentQueueAsPlaylist,
        addPickedSongsToOnlinePlaylist,
        createOnlinePlaylistWithSongs,
        addPickedSongsToNavidromePlaylist,
        createNavidromePlaylistWithSongs,
        loadCurrentSongLyricPreview,
        handleLocalQueueAdd,
        onPlayLocalSong,
        onPlayNavidromeSong,
        handleUpdateLocalLyrics,
        handleChangeLyricsSource,
        handleImportOnlineLyrics,
        handleChangeOnlineLyricsSource,
        handleLyricMatchComplete,
        handleLyricMatchPureMusicMarkChanged,
        handleToggleCurrentSongPureMusicMark,
        handleNaviLyricMatchComplete,
        handleOnlineLyricMatchComplete,
        handleClearOnlineLyricsState,
        handleAutoMatchBestLyricForCurrentSong,
        handleLike,
        handleToggleLocalFavorite,
        handleToggleCloudLike,
    });
}
