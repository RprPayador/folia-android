import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useStableActionSurface } from '../../../../hooks/useStableCallbacks';
import type { LocalLibraryDisplayCatalog } from '../../../../services/playbackAdapters';
import type { ThemeCacheSongKey } from '../../../../services/themeCache';
import type { SearchReturnView, SearchSource } from '../../../../stores/useSearchNavigationStore';
import type { LocalSong, LyricData, SongResult } from '../../../../types';
import type { PlaybackNavigationOptions, PlaybackSnapshot } from '../../../../types/appPlayback';
import type { FoliaPlaylistSummary } from '../../../../types/foliaPlaylist';
import type { NavidromeSong } from '../../../../types/navidrome';
import type { MediaId } from '../../../../types/onlineMusic';
import type { AutoPlaySource } from '../usePlaybackRuntimeRefs';
import type { PlaybackFailureSkipOptions } from './singleTrackPlaybackHelpers';
import { usePersonalFmLookahead } from './usePersonalFmLookahead';
import { usePlaybackQueueOperations } from './usePlaybackQueueOperations';
import { usePlaybackSearchBridge, type PlaybackSearchDeps } from './usePlaybackSearchBridge';
import { useSingleTrackPlayback } from './useSingleTrackPlayback';
import { useStageQueueBridge } from './useStageQueueBridge';

// src/components/app/playback/start/usePlaybackQueueController.ts

export type { PlaybackFailureSkipOptions };

type SetState<T> = Dispatch<SetStateAction<T>>;

export type UsePlaybackQueueControllerParams = {
    isNowPlayingStageActive: boolean;
    shouldNavigateToPlayerOnTrackChange: boolean;
    localSongs: LocalSong[];
    /** Folia 聚合歌单的摘要：搜索「本地」来源的歌单时从这里筛。 */
    localPlaylists: readonly FoliaPlaylistSummary[];
    /** 曲库目录；ready 为 false 时（还没读好）本地专辑按歌曲原始标签分组。 */
    localLibraryCatalog: LocalLibraryDisplayCatalog & { ready?: boolean };
    userId?: MediaId;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
    navigateToPlaybackView: () => void;
    navigateToSearch: (args: {
        query: string;
        sourceTab: SearchSource;
        replace?: boolean;
        returnView?: SearchReturnView;
    }) => void;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    restoreCachedThemeForSong: (songOrId: ThemeCacheSongKey | SongResult, options?: {
        allowLastUsedFallback?: boolean;
        preserveCurrentOnMiss?: boolean;
    }) => Promise<unknown>;
    interruptStagePlaybackForMainTransition: () => unknown;
    onPlayLocalSong: (localSong: LocalSong, queue?: LocalSong[], options?: PlaybackNavigationOptions) => Promise<void>;
    onPlayNavidromeSong: (
        navidromeSong: NavidromeSong,
        queue?: NavidromeSong[],
        options?: PlaybackNavigationOptions,
    ) => Promise<void>;
    onAddLocalSongToQueue: (localSong: LocalSong) => void;
    onAddNavidromeSongsToQueue: (songs: NavidromeSong[]) => void;
    searchDeps: PlaybackSearchDeps;
    audioRef: RefObject<HTMLAudioElement | null>;
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    autoPlaySourceRef?: RefObject<AutoPlaySource>;
    clearSuppressedAutoplay?: () => void;
    mainPlaybackSnapshotRef: RefObject<PlaybackSnapshot | null>;
    playbackAutoSkipCountRef: RefObject<number>;
    pendingResumeTimeRef: RefObject<number | null>;
    currentOnlineAudioUrlFetchedAtRef: RefObject<number | null>;
    lastAudioRecoverySourceRef: RefObject<string | null>;
    /**
     * The track the LISTENER is on, or null when that is just `currentSong`.
     *
     * Non-null only while an automix blend holds the now-playing picture, where the queue has
     * already advanced to the arriving track seconds before anyone hears it. Queue navigation has
     * to step from what is on screen, or it is off by a song in both directions.
     */
    getDisplaySong?: () => SongResult | null;
    /** Ends a blend that a manual skip has overtaken. Called before navigating away from it. */
    endHeldTransition?: () => void;
};

// Thin composition facade combining single-track playback, queue operations, search bridge, and Stage IPC bridge.
export function usePlaybackQueueController({
    isNowPlayingStageActive,
    shouldNavigateToPlayerOnTrackChange,
    localSongs,
    localPlaylists,
    localLibraryCatalog,
    userId,
    setLyrics,
    setIsLyricsLoading,
    navigateToPlaybackView,
    navigateToSearch,
    persistLastPlaybackCache,
    restoreCachedThemeForSong,
    interruptStagePlaybackForMainTransition,
    onPlayLocalSong,
    onPlayNavidromeSong,
    onAddLocalSongToQueue,
    onAddNavidromeSongsToQueue,
    searchDeps,
    audioRef,
    blobUrlRef,
    shouldAutoPlayRef,
    autoPlaySourceRef,
    clearSuppressedAutoplay,
    mainPlaybackSnapshotRef,
    playbackAutoSkipCountRef,
    pendingResumeTimeRef,
    currentOnlineAudioUrlFetchedAtRef,
    lastAudioRecoverySourceRef,
    getDisplaySong,
    endHeldTransition,
}: UsePlaybackQueueControllerParams) {
    // 私人 FM 的当前曲目落到队列最后两首就提前续歌，不只在「下一首」时（直接点了后面的一首也续上）。
    usePersonalFmLookahead(isNowPlayingStageActive);

    const {
        pendingUnavailableReplacement,
        setPendingUnavailableReplacement,
        clearPendingUnavailableSkip,
        playSong,
        handleUnavailableReplacementConfirm,
        handleNextTrack,
        handlePrevTrack,
        skipAfterPlaybackFailure,
    } = useSingleTrackPlayback({
        isNowPlayingStageActive,
        shouldNavigateToPlayerOnTrackChange,
        localSongs,
        userId,
        setLyrics,
        setIsLyricsLoading,
        navigateToPlaybackView,
        persistLastPlaybackCache,
        restoreCachedThemeForSong,
        interruptStagePlaybackForMainTransition,
        onPlayLocalSong,
        onPlayNavidromeSong,
        audioRef,
        blobUrlRef,
        shouldAutoPlayRef,
        autoPlaySourceRef,
        clearSuppressedAutoplay,
        mainPlaybackSnapshotRef,
        playbackAutoSkipCountRef,
        pendingResumeTimeRef,
        currentOnlineAudioUrlFetchedAtRef,
        lastAudioRecoverySourceRef,
        getDisplaySong,
        endHeldTransition,
    });

    const {
        appendOnlineSongsToMainQueue,
        addOnlineSongToQueue,
        addOnlineSongsToQueue,
        playOnlineQueueFromStart,
        playOnlineQueueShuffled,
        handleQueueAddAndPlay,
        shuffleQueue,
        clearQueue,
    } = usePlaybackQueueOperations({
        isNowPlayingStageActive,
        userId,
        persistLastPlaybackCache,
        mainPlaybackSnapshotRef,
        playSong,
    });

    const {
        handleSearchOverlaySubmit,
        handleSearchLoadMore,
        handleSearchResultPlay,
        handleSearchResultAddToQueue,
    } = usePlaybackSearchBridge({
        localSongs,
        localPlaylists,
        localLibraryCatalog,
        navigateToSearch,
        onAddLocalSongToQueue,
        onAddNavidromeSongsToQueue,
        addOnlineSongToQueue,
        handleQueueAddAndPlay,
        searchDeps,
    });

    const {
        handleStageExternalPlayRequest,
    } = useStageQueueBridge({
        isNowPlayingStageActive,
        userId,
        audioRef,
        persistLastPlaybackCache,
        appendOnlineSongsToMainQueue,
        playSong,
    });

    // Wrapped so the callbacks this hook hands back keep one identity for the app's lifetime. They
    // are all invoked from events or effects, and their churn was what kept every build*Model memo
    // in App.tsx from ever holding - see useStableCallbacks.ts.
    return useStableActionSurface({
        pendingUnavailableReplacement,
        setPendingUnavailableReplacement,
        clearPendingUnavailableSkip,
        addOnlineSongToQueue,
        addOnlineSongsToQueue,
        playSong,
        playOnlineQueueFromStart,
        playOnlineQueueShuffled,
        handleQueueAddAndPlay,
        handleSearchOverlaySubmit,
        handleSearchLoadMore,
        handleSearchResultPlay,
        handleSearchResultAddToQueue,
        handleUnavailableReplacementConfirm,
        handleNextTrack,
        handlePrevTrack,
        skipAfterPlaybackFailure,
        handleStageExternalPlayRequest,
        shuffleQueue,
        clearQueue,
    });
}
