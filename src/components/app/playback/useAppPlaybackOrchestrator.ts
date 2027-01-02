import {
    createElement,
    Fragment,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
    type RefObject,
} from 'react';
import type { TFunction } from 'i18next';
import { useShallow } from 'zustand/react/shallow';
import { PlayerState } from '../../../types';
import type { LocalSong, LyricData, SongResult, StageLoopMode } from '../../../types';
import type { AppView } from '../../../stores/useAppViewStore';
import type { GridViewCollectionDescriptor } from '../home/gridViewCollectionAdapters';
import { useSearchNavigationStore } from '../../../stores/useSearchNavigationStore';
import { usePlayingSongLocatorStore } from '../../../stores/usePlayingSongLocatorStore';
import type { useAppNavigation } from '../../../hooks/useAppNavigation';
import type { useThemeController } from '../../../hooks/useThemeController';
import { createLyricFilterPatternSaver } from '../home/createLyricFilterPatternSaver';
import {
    endLoadingToPlay,
    selectDisplayCoverUrl,
    selectDisplayDuration,
    selectDisplayPlayerState,
    selectDisplaySong,
    selectIsShowingTail,
    usePlaybackStore,
} from '../../../stores/usePlaybackStore';
import { useAudioSettingsStore } from '../../../stores/useAudioSettingsStore';
import { useAutomixSettingsStore } from '../../../stores/useAutomixSettingsStore';
import { useLyricSettingsStore } from '../../../stores/useLyricSettingsStore';
import { useSleepTimerStore } from '../../../stores/useSleepTimerStore';
import { useStageSettingsStore } from '../../../stores/useStageSettingsStore';
import { selectHifiEngineConfig, useHifiSettingsStore } from '../../../stores/useHifiSettingsStore';
import { setStatusMessage as setStatusMsg, useStatusMessage } from '../../../stores/useStatusMessageStore';
import { currentTime } from '../../../stores/motionSignals';
import { readLiveLyricTime } from '../backgroundThrottling/backgroundLyricHoldStore';
import { usePlaybackRuntimeRefs } from './usePlaybackRuntimeRefs';
import { useStagePlaybackController } from './useStagePlaybackController';
import { useLibraryPlaybackController } from './start/useLibraryPlaybackController';
import { useSessionRestoreController } from './restore/useSessionRestoreController';
import { usePlaybackQueueController } from './start/usePlaybackQueueController';
import { usePlaybackUiEffects } from './bridges/usePlaybackUiEffects';
import { useHlsPlaybackDecks } from './bridges/useHlsPlaybackDecks';
import { usePlaybackAudioBridge } from './bridges/usePlaybackAudioBridge';
import { usePlaybackTransportController } from './bridges/usePlaybackTransportController';
import { useExternalPlaybackBridge } from './bridges/useExternalPlaybackBridge';
import { usePlaybackReporter } from './bridges/usePlaybackReporter';
import { usePlaybackVisualizerBridge } from './bridges/usePlaybackVisualizerBridge';
import { usePlaybackInteractionBridge } from './bridges/usePlaybackInteractionBridge';
import { useLyricReadHead } from './bridges/useLyricReadHead';
import { useTransportCommandRefs } from './bridges/useTransportCommandRefs';
import { useExternalAutomixGate } from './externalPlaybackGate';
import { startExternalSong, seekExternalSongIfNotLoaded } from './start/externalSongStart';
import { createLyricsSetter } from './createLyricsSetter';
import { createLyricSegmentationActions } from './createLyricSegmentationActions';
import { handleNavidromeMediaFailure } from './handleNavidromeMediaFailure';
import { handleOnlineMediaFailure } from './handleOnlineMediaFailure';
import { createOnlineRecoveryController } from './restore/createOnlineRecoveryController';
import { createNonOnlineRecoveryController } from './restore/createNonOnlineRecoveryController';
import { notePreviewPlaying } from './source/previewNotice';
import { persistPlaybackCache } from './persistPlaybackCache';
import { applyMainAudioSeek, consumeLoadedMetadataResumeTime } from './seekAndMetadataResume';
import { askForSong, showSong } from './currentSong';
import { createQueueMutations } from '../player-panel/createQueueMutations';
import { resolveNextUpTrack } from '../overlays/now-playing-toast/resolveNextUpTrack';
import { useRecentPlaysRecorder } from '../home/explore/useRecentPlaysRecorder';
import { useHifiAutomixGate } from '../../hifi/useHifiAutomixGate';
import { PLAYBACK_DECK_ATTRIBUTE, useWebEngineYield } from '../../hifi/useWebEngineYield';
import { seekHifiRoute } from '../../hifi/hifiRouteTransport';
import { useAutomixDecks, type AutomixDeckId } from '../../../services/automix/useAutomixDecks';
import { useStemMixer } from '../../../services/stemMixer/useStemMixer';
import { isHifiRoute } from '../../../services/hifi/hifiPlayback';
import { hifiEngine } from '../../../services/hifi/hifiEngine';
import { previewExternalPlaybackVolume, seekExternalPlayback } from '../../../services/onlineMusic/externalPlayback';
import { getLocalSongArrayBuffer } from '../../../services/localMusicService';
import { retainExternalAudioSongsForPlayback } from '../../../services/externalAudioRegistry';
import { registerLocalTrackFileReader } from '../../../services/analysis/trackAudio';
import {
    deckMatchesAudioSrc,
    getEffectiveDeckSource,
    isHlsAudioUrl,
    resolveAndroidProgressiveAudioSrc,
} from '../../../services/hlsAudioPlayback';
import {
    captureTransportIntentMark,
    consumeProgrammaticPause,
    getLastExplicitPauseIntentAt,
    playbackFade,
    wasExplicitlyPausedSince,
    type TransportIntentMark,
} from '../../../services/playbackFade';
import { hasLoopedToStart, isUncacheableLocalAudioSource } from '../../../services/playedTrackCache';
import { getSongAlbumLabel, getSongArtistLabel, getSongCoverUrl } from '../../../services/onlineMusic/songMetadata';
import {
    clearTransientInterruptionResume,
    isExternalTransientInterruptionActive,
    markTransientInterruptionPause,
    noteNonUserAudioPause,
} from '../../../services/androidAudioInterruption';
import { useLocalLibraryCatalog } from '../../../hooks/useLocalLibraryCatalog';
import { useTranscodeFallback } from '../../../hooks/useTranscodeFallback';
import { useNavidromeScrobbleReporter } from '../../../hooks/useNavidromeScrobbleReporter';
import { useMediaSessionBridge } from '../../../hooks/useMediaSessionBridge';
import { usePersonalFmModeController } from '../../../hooks/usePersonalFmModeController';
import { useSleepTimer } from '../../../hooks/useSleepTimer';
import { useAudioOutputDevice } from '../../../hooks/useAudioOutputDevice';
import { clampMediaVolume, toSafeRemoteUrl } from '../../../utils/appPlaybackHelpers';
import { shownLoopMode } from '../../../utils/loopMode';
import { isLocalPlaybackSong, isNavidromePlaybackSong, isStagePlaybackSong } from '../../../utils/appPlaybackGuards';
import { writeLyricOffset } from '../../../utils/lyrics/lyricOffsetMemory';

// src/components/app/playback/useAppPlaybackOrchestrator.ts
// 播放与双 Deck 音频编排 Hook：收敛音频双 Deck 渲染器 renderAudioDeck、Automix 展示元素与时长同步、
// 播放定位器与本地音轨文件读取器注册、HLS 与播放失败回退切歌协调、音量/进度/传输与媒体会话桥接。

const LOCAL_MUSIC_UPDATED_EVENT = 'folia-local-music-updated';
const ONLINE_AUDIO_URL_TTL_MS = 1200 * 1000;
const ONLINE_AUDIO_URL_REFRESH_BUFFER_MS = 60 * 1000;
const LOCAL_TAIL_DECODE_ERROR_TOLERANCE_SEC = 3;

export interface UseAppPlaybackOrchestratorOptions {
    t: TFunction;
    isDev: boolean;
    isElectronWindow: boolean;
    currentView: AppView;
    navigateToHome: () => void;
    navigateToPlayer: () => void;
    navigateToPlaybackView: () => void;
    navigateToSearch: ReturnType<typeof useAppNavigation>['navigateToSearch'];
    navigateToCollection: ReturnType<typeof useAppNavigation>['navigateToCollection'];
    pushCollection: (collection: GridViewCollectionDescriptor) => void;
    navigateBackFromPlayer: () => void;
    getCoverUrl: () => string | null;
    coverUrl: string | null;
    restoreCachedThemeForSong: ReturnType<typeof useThemeController>['restoreCachedThemeForSong'];
    canRestoreSession: boolean;
    cyclePlayerChromeVisibilityMode: () => void;
    publishStagePlayerPlaybackUpdate: () => Promise<void>;
    audioAnalysisActiveRef: RefObject<boolean>;
}

export const useAppPlaybackOrchestrator = ({
    t,
    isDev,
    isElectronWindow,
    currentView,
    navigateToHome,
    navigateToPlayer,
    navigateToPlaybackView,
    navigateToSearch,
    navigateToCollection,
    pushCollection,
    navigateBackFromPlayer,
    getCoverUrl,
    coverUrl,
    restoreCachedThemeForSong,
    canRestoreSession,
    cyclePlayerChromeVisibilityMode,
    publishStagePlayerPlaybackUpdate,
    audioAnalysisActiveRef,
}: UseAppPlaybackOrchestratorOptions) => {
    const {
        currentSong,
        audioSrc,
        setAudioSrc,
        reloadToken,
        lyrics,
        setLyricsState,
        cachedCoverUrl,
        setCachedCoverUrl,
        duration,
        setDuration,
        playerState,
        setPlayerState,
        playQueue,
        activePlaybackContext,
        isFmMode,
        lyricTimelineOffsetMs,
        setLyricTimelineOffsetMs,
        playbackRoute,
    } = usePlaybackStore(useShallow(state => ({
        currentSong: state.currentSong,
        audioSrc: state.audioSrc,
        setAudioSrc: state.setAudioSrc,
        reloadToken: state.reloadToken,
        lyrics: state.lyrics,
        setLyricsState: state.setLyricsState,
        cachedCoverUrl: state.cachedCoverUrl,
        setCachedCoverUrl: state.setCachedCoverUrl,
        duration: state.duration,
        setDuration: state.setDuration,
        playerState: state.playerState,
        setPlayerState: state.setPlayerState,
        playQueue: state.playQueue,
        activePlaybackContext: state.activePlaybackContext,
        isFmMode: state.isFmMode,
        lyricTimelineOffsetMs: state.lyricTimelineOffsetMs,
        setLyricTimelineOffsetMs: state.setLyricTimelineOffsetMs,
        playbackRoute: state.playbackRoute,
    })));
    const statusMsg = useStatusMessage();
    const {
        audioQuality,
        queueAddBehavior,
        loopMode,
        volume,
        isMuted,
    } = useAudioSettingsStore(useShallow(state => ({
        audioQuality: state.audioQuality,
        queueAddBehavior: state.queueAddBehavior,
        loopMode: state.loopMode,
        volume: state.volume,
        isMuted: state.isMuted,
    })));
    const handleToggleLoopMode = useAudioSettingsStore(state => state.handleToggleLoopMode);
    const automixEnabled = useAutomixSettingsStore(state => state.automixEnabled);
    const transitionMode = useAutomixSettingsStore(state => state.transitionMode);
    const crossfadeMaxSec = useAutomixSettingsStore(state => state.crossfadeMaxSec);
    const transitionPerformance = useAutomixSettingsStore(state => state.transitionPerformance);
    const transitionAnimation = useAutomixSettingsStore(state => state.transitionAnimation);
    const stageTrackPillMode = useStageSettingsStore(state => state.stageTrackPillMode);
    const {
        sleepTimerEnabled,
        sleepTimerHours,
        sleepTimerMinutes,
    } = useSleepTimerStore(useShallow(state => ({
        sleepTimerEnabled: state.sleepTimerEnabled,
        sleepTimerHours: state.sleepTimerHours,
        sleepTimerMinutes: state.sleepTimerMinutes,
    })));
    const {
        globalLyricTimelineOffsetMs,
        lyricLineRules,
        lyricStaffPolicy,
        lyricStaffMinDwellSeconds,
        lyricStaffAbsorbMode,
        lyricStaffPattern,
    } = useLyricSettingsStore(useShallow(state => ({
        globalLyricTimelineOffsetMs: state.globalLyricTimelineOffsetMs,
        lyricLineRules: state.lyricLineRules,
        lyricStaffPolicy: state.lyricStaffPolicy,
        lyricStaffMinDwellSeconds: state.lyricStaffMinDwellSeconds,
        lyricStaffAbsorbMode: state.lyricStaffAbsorbMode,
        lyricStaffPattern: state.lyricStaffPattern,
    })));
    const handleSetLyricLineRules = useLyricSettingsStore(state => state.handleSetLyricLineRules);
    const handleSetLyricStaffPolicy = useLyricSettingsStore(state => state.handleSetLyricStaffPolicy);
    const handleSetLyricStaffMinDwellSeconds = useLyricSettingsStore(state => state.handleSetLyricStaffMinDwellSeconds);
    const handleSetLyricStaffAbsorbMode = useLyricSettingsStore(state => state.handleSetLyricStaffAbsorbMode);
    const handleSetLyricStaffPattern = useLyricSettingsStore(state => state.handleSetLyricStaffPattern);
    const {
        submitSearch,
        loadMoreSearchResults,
    } = useSearchNavigationStore(useShallow(state => ({
        submitSearch: state.submitSearch,
        loadMoreSearchResults: state.loadMoreSearchResults,
    })));

    // Memoised because it is a dependency of the planning callback: a fresh object every render
    // would rebuild that callback on every frame of playback.
    const transitionSettings = useMemo(
        () => ({ mode: transitionMode, crossfadeMaxSec, performance: transitionPerformance }),
        [transitionMode, crossfadeMaxSec, transitionPerformance],
    );

    // Refs
    const runtimeRefs = usePlaybackRuntimeRefs();
    const {
        audioRef,
        audioContextRef,
        analyserRef,
        gainNodeRef,
        blobUrlRef,
        animationFrameRef,
        shouldAutoPlay,
        autoPlaySourceRef,
        currentSongRef,
        currentSongFullRef,
        playbackAutoSkipCountRef,
        volumePreviewFrameRef,
        pendingVolumePreviewRef,
        pendingResumeTimeRef,
        onlinePlaybackRecoveryRef,
        lastAudioRecoverySourceRef,
        currentOnlineAudioUrlFetchedAtRef,
    } = runtimeRefs;

    const automixRef = useRef<{
        abortTransition: () => void;
        transitionDisplay: { song: SongResult | null } | null;
        suppressAutoplayRef: { current: boolean };
    } | null>(null);
    const clearSuppressedAutoplay = useCallback(() => {
        if (automixRef.current) {
            automixRef.current.suppressAutoplayRef.current = false;
        }
    }, []);
    const [isLyricsLoading, setIsLyricsLoadingState] = useState(false);
    // Every write of the loading mark is counted, so a play that gives up late can tell whether the
    // mark is still the one it set (onPlayNavidromeSong).
    const lyricsLoadingWritesRef = useRef(0);
    const setIsLyricsLoading = useCallback<typeof setIsLyricsLoadingState>(next => {
        lyricsLoadingWritesRef.current += 1;
        setIsLyricsLoadingState(next);
    }, []);
    const isNowPlayingControlDisabledRef = useRef(false);

    const setLyrics = useMemo(
        () => createLyricsSetter(setLyricsState, lyricLineRules, currentSongFullRef, {
            policy: lyricStaffPolicy,
            minDwellSeconds: lyricStaffMinDwellSeconds,
            absorbMode: lyricStaffAbsorbMode,
            pattern: lyricStaffPattern,
        }),
        [
            currentSongFullRef,
            lyricLineRules,
            lyricStaffAbsorbMode,
            lyricStaffMinDwellSeconds,
            lyricStaffPattern,
            lyricStaffPolicy,
            setLyricsState,
        ],
    );
    // 保存过滤设置后要用新设置重新铺一遍当前歌词，而此时闭包里的 setLyrics 还是旧的。
    const setLyricsRef = useRef(setLyrics);
    setLyricsRef.current = setLyrics;
    const setLyricsStable = useCallback((nextLyrics: LyricData | null) => setLyricsRef.current(nextLyrics), []);

    const handleLyricTimelineOffsetChange = useCallback((offsetMs: number) => {
        setLyricTimelineOffsetMs(offsetMs);
        writeLyricOffset(currentSongFullRef.current?.id, offsetMs);
    }, [currentSongFullRef, setLyricTimelineOffsetMs]);

    // What every lyric consumer (visualizers, OBS source, Stage/Remote mirrors, lyric API) actually
    // uses: the per-song manual correction plus the device-wide audio latency compensation.
    const effectiveLyricTimelineOffsetMs = lyricTimelineOffsetMs + globalLyricTimelineOffsetMs;
    // Personal FM shows loop-all as off (nothing to go round to); single loop works there as anywhere.
    const effectiveLoopMode: StageLoopMode = shownLoopMode(loopMode, isFmMode);

    const getTargetPlaybackVolume = useCallback(() => (isMuted ? 0 : volume), [isMuted, volume]);
    const persistLastPlaybackCache = useCallback(async (song: SongResult | null, queue: SongResult[]): Promise<void> => {
        await persistPlaybackCache(song, queue);
    }, []);

    const syncOutputGain = useCallback((targetVolume: number, smoothing = 0.015) => {
        const clampedVolume = clampMediaVolume(targetVolume);

        if (gainNodeRef.current && audioContextRef.current) {
            // Volume only. ReplayGain lives on each deck now, because during a blend the two
            // tracks need their own compensation and this node is shared by both.
            if (smoothing <= 0) {
                gainNodeRef.current.gain.setValueAtTime(
                    clampedVolume,
                    audioContextRef.current.currentTime,
                );
            } else {
                gainNodeRef.current.gain.setTargetAtTime(
                    clampedVolume,
                    audioContextRef.current.currentTime,
                    smoothing,
                );
            }

            if (audioRef.current) {
                audioRef.current.volume = 1;
                audioRef.current.muted = false;
            }
            return;
        }

        if (audioRef.current) {
            audioRef.current.volume = clampedVolume;
            audioRef.current.muted = isMuted;
        }
    }, [audioContextRef, audioRef, gainNodeRef, isMuted]);

    const { handleAudioOutputDeviceChange } = useAudioOutputDevice({
        audioRef,
        audioContextRef,
        gainNodeRef,
    });

    const handlePreviewVolume = useCallback((val: number) => {
        pendingVolumePreviewRef.current = val;

        if (volumePreviewFrameRef.current !== null) {
            return;
        }

        volumePreviewFrameRef.current = requestAnimationFrame(() => {
            volumePreviewFrameRef.current = null;
            const nextVolume = pendingVolumePreviewRef.current;
            if (nextVolume !== null) {
                syncOutputGain(nextVolume, 0.015);
                // On HiFi with software volume the drag is heard from mpv; the engine skips a config it already has.
                const hifiSettings = useHifiSettingsStore.getState();
                if (isHifiRoute() && hifiSettings.softwareVolume) {
                    void hifiEngine.configure(selectHifiEngineConfig(hifiSettings, nextVolume, isMuted));
                }
                previewExternalPlaybackVolume(nextVolume);
            }
        });
    }, [isMuted, pendingVolumePreviewRef, syncOutputGain, volumePreviewFrameRef]);

    const {
        shouldRefreshCurrentOnlineAudioSource,
        recoverOnlinePlaybackSource,
    } = useMemo(() => createOnlineRecoveryController({
        audioQuality,
        currentSong,
        audioSrc,
        audioRef,
        blobUrlRef,
        shouldAutoPlayRef: shouldAutoPlay,
        pendingResumeTimeRef,
        onlinePlaybackRecoveryRef,
        lastAudioRecoverySourceRef,
        currentOnlineAudioUrlFetchedAtRef,
        persistLastPlaybackCache,
        onlineAudioUrlTtlMs: ONLINE_AUDIO_URL_TTL_MS,
        onlineAudioUrlRefreshBufferMs: ONLINE_AUDIO_URL_REFRESH_BUFFER_MS,
    }), [
        audioQuality,
        audioRef,
        audioSrc,
        blobUrlRef,
        currentOnlineAudioUrlFetchedAtRef,
        currentSong,
        lastAudioRecoverySourceRef,
        onlinePlaybackRecoveryRef,
        pendingResumeTimeRef,
        persistLastPlaybackCache,
        shouldAutoPlay,
    ]);

    const { recoverNonOnlinePlaybackSource } = useMemo(() => createNonOnlineRecoveryController({
        audioRef,
        blobUrlRef,
        shouldAutoPlayRef: shouldAutoPlay,
        pendingResumeTimeRef,
        currentOnlineAudioUrlFetchedAtRef,
    }), [audioRef, blobUrlRef, currentOnlineAudioUrlFetchedAtRef, pendingResumeTimeRef, shouldAutoPlay]);

    useEffect(() => {
        retainExternalAudioSongsForPlayback(currentSong, playQueue);
    }, [currentSong, playQueue]);

    const stageController = useStagePlaybackController({
        isDev,
        isElectronWindow,
        audioRef,
        blobUrlRef,
        shouldAutoPlayRef: shouldAutoPlay,
        pendingResumeTimeRef,
        lastAudioRecoverySourceRef,
        currentOnlineAudioUrlFetchedAtRef,
        setLyrics,
        setIsLyricsLoading,
        navigateToPlayer,
    });
    const {
        stageActiveEntryKind,
        stageLyricsSession,
        isNowPlayingStageActive,
        isPlayerCapStageActive,
        getPlayerCapDisplayTime,
        mainPlaybackSnapshotRef,
        stageLyricsClockRef,
        syncStageLyricsClock,
        getSyntheticStageLyricsTime,
        syncNowPlayingClock,
        getNowPlayingDisplayTime,
        clearPersistedStagePlaybackCache,
        interruptStagePlaybackForMainTransition,
    } = stageController;

    // "Locate the playing song" moves between screens with the app's own navigation.
    useEffect(() => {
        usePlayingSongLocatorStore.getState().setNavigator({ navigateToHome, navigateToCollection, pushCollection });
        return () => usePlayingSongLocatorStore.getState().setNavigator(null);
    }, [navigateToCollection, navigateToHome, pushCollection]);

    const libraryPlayback = useLibraryPlaybackController({
        setLyrics,
        setIsLyricsLoading,
        lyricsLoadingWritesRef,
        navigateToPlaybackView,
        persistLastPlaybackCache,
        restoreCachedThemeForSong,
        interruptStagePlaybackForMainTransition,
        blobUrlRef,
        shouldAutoPlayRef: shouldAutoPlay,
        autoPlaySourceRef,
        clearSuppressedAutoplay,
        pendingResumeTimeRef,
        lastAudioRecoverySourceRef,
    });
    const {
        localSongs,
        localPlaylists,
        loadLocalSongs,
        loadFoliaPlaylists,
        loadCurrentSongLyricPreview,
        handleLocalQueueAdd,
        onPlayLocalSong,
        onPlayNavidromeSong,
    } = libraryPlayback;

    useSessionRestoreController({
        blobUrlRef,
        currentOnlineAudioUrlFetchedAtRef,
        setLyrics,
        restoreCachedThemeForSong,
        persistLastPlaybackCache,
        clearPersistedStagePlaybackCache,
        loadLocalSongs,
        loadFoliaPlaylists,
        canRestoreSession,
        shouldAutoPlayRef: shouldAutoPlay,
    });

    const localLibraryCatalog = useLocalLibraryCatalog(localSongs);

    const queueMutations = useMemo(() => createQueueMutations({
        currentSong,
        playQueue,
        persistLastPlaybackCache,
        t,
        queueAddBehavior,
        audioQuality,
    }), [currentSong, playQueue, persistLastPlaybackCache, t, queueAddBehavior, audioQuality]);
    const { addNavidromeSongsToQueue } = queueMutations;

    const getDisplaySong = useCallback(() => automixRef.current?.transitionDisplay?.song ?? null, []);
    const endHeldTransition = useCallback(() => automixRef.current?.abortTransition(), []);
    const handleAddLocalSongToQueue = useCallback((song: LocalSong) => {
        void handleLocalQueueAdd(song);
    }, [handleLocalQueueAdd]);

    const queueController = usePlaybackQueueController({
        isNowPlayingStageActive,
        shouldNavigateToPlayerOnTrackChange: currentView !== 'lattice',
        localSongs,
        localPlaylists,
        localLibraryCatalog,
        setLyrics,
        setIsLyricsLoading,
        navigateToPlaybackView,
        navigateToSearch,
        persistLastPlaybackCache,
        restoreCachedThemeForSong,
        interruptStagePlaybackForMainTransition,
        onPlayLocalSong,
        onPlayNavidromeSong,
        onAddLocalSongToQueue: handleAddLocalSongToQueue,
        onAddNavidromeSongsToQueue: addNavidromeSongsToQueue,
        searchDeps: {
            submitSearch,
            loadMoreSearchResults,
        },
        audioRef,
        blobUrlRef,
        shouldAutoPlayRef: shouldAutoPlay,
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
        clearPendingUnavailableSkip,
        playSong,
        handleNextTrack,
        handlePrevTrack,
        skipAfterPlaybackFailure,
    } = queueController;

    usePlaybackUiEffects({
        statusMsg,
        loadLocalSongs,
        loadFoliaPlaylists,
        localMusicUpdatedEvent: LOCAL_MUSIC_UPDATED_EVENT,
        blobUrlRef,
        volumePreviewFrameRef,
        onClearPendingUnavailableSkip: clearPendingUnavailableSkip,
    });

    const cachePlayedOutRef = useRef<(song: SongResult, src: string | null) => void>(() => undefined);
    const loopPositionRef = useRef<{ src: string; time: number } | null>(null);
    const lastPlayingIntentMarkRef = useRef<TransportIntentMark | null>(null);

    // Reads a local track's bytes off its own file handle, so automix can separate a next-up local
    // song whose head has no prefetch URL and never enters the online media cache.
    const getLocalStemBytes = useCallback(async (song: SongResult): Promise<ArrayBuffer | null> => {
        if (!isLocalPlaybackSong(song)) return null;
        const local = localSongs.find(candidate => candidate.id === song.localRef.songId);
        return getLocalSongArrayBuffer((local ?? song) as unknown as LocalSong);
    }, [localSongs]);

    useEffect(() => {
        registerLocalTrackFileReader(getLocalStemBytes);
        return () => registerLocalTrackFileReader(null);
    }, [getLocalStemBytes]);

    const hifiBlocksAutomix = useHifiAutomixGate();
    const externalBlocksAutomix = useExternalAutomixGate();
    const automix = useAutomixDecks({
        audioRef,
        audioContextRef,
        currentSongKeyRef: currentSongRef,
        coverUrl,
        loopMode: effectiveLoopMode,
        isEnabled: automixEnabled && !isNowPlayingStageActive && !hifiBlocksAutomix && !externalBlocksAutomix,
        transition: transitionSettings,
        onAdvanceTrack: () => {
            void handleNextTrack({
                allowStopOnMissing: true,
                shouldNavigateToPlayer: false,
                fromSong: currentSong ?? undefined,
                isAutomixAdvance: true,
            });
        },
        onDeckPlayedOut: (song, src) => cachePlayedOutRef.current(song, src),
        getLocalStemBytes,
    });

    automixRef.current = automix;

    useStemMixer({
        audioRef,
        audioContextRef,
        getActiveChain: automix.getActiveChain,
        hifiBlocked: hifiBlocksAutomix,
        externalBlocked: externalBlocksAutomix,
    });
    useWebEngineYield({ audioRef, audioContextRef, automix });

    const displaySong = usePlaybackStore(selectDisplaySong);
    const displayCoverUrl = usePlaybackStore(selectDisplayCoverUrl);
    const displayDuration = usePlaybackStore(selectDisplayDuration);
    const isShowingTail = usePlaybackStore(selectIsShowingTail);
    const displayPlayerState = usePlaybackStore(selectDisplayPlayerState);

    const getDisplayElement = automix.getDisplayElement;
    useEffect(() => {
        const element = isShowingTail ? getDisplayElement() : audioRef.current;
        if (element) currentTime.set(element.currentTime);
    }, [audioRef, getDisplayElement, isShowingTail]);

    const incomingLyricTimelineOffsetMs = useLyricReadHead(globalLyricTimelineOffsetMs);

    const nextUpTrack = useMemo(() => resolveNextUpTrack({
        playQueue,
        song: currentSong,
        loopMode: effectiveLoopMode,
        isFmMode,
        isStageActive: isNowPlayingStageActive,
        fallbackToQueueHead: true,
    }), [playQueue, currentSong, effectiveLoopMode, isFmMode, isNowPlayingStageActive]);

    const blendNextUpTrack = useMemo(() => (isShowingTail ? resolveNextUpTrack({
        playQueue,
        song: displaySong,
        loopMode: effectiveLoopMode,
        isFmMode,
        isStageActive: isNowPlayingStageActive,
    }) : null), [isShowingTail, displaySong, playQueue, effectiveLoopMode, isFmMode, isNowPlayingStageActive]);

    const stageNextUpTrack = isShowingTail ? blendNextUpTrack : nextUpTrack;
    const stageNextUp = useMemo(() => {
        if (stageTrackPillMode === 'never' || !stageNextUpTrack) return null;
        return {
            title: stageNextUpTrack.name || '',
            artist: getSongArtistLabel(stageNextUpTrack) || null,
            coverUrl: toSafeRemoteUrl(getSongCoverUrl(stageNextUpTrack)) ?? null,
            album: getSongAlbumLabel(stageNextUpTrack) || null,
        };
    }, [stageTrackPillMode, stageNextUpTrack]);
    const stageIsNextUp = stageNextUp !== null && isShowingTail;

    useEffect(() => {
        const element = audioRef.current;
        if (!audioSrc || !element) return;
        const matchesCurrent = element.currentSrc === audioSrc
            || deckMatchesAudioSrc(element, audioSrc);
        if (!matchesCurrent) return;
        if (Number.isFinite(element.duration) && element.duration > 0) {
            setDuration(element.duration);
        }
    }, [audioSrc, audioRef, setDuration]);

    const deckASrc = isHifiRoute() ? undefined : automix.deckSrc('A');
    const deckBSrc = isHifiRoute() ? undefined : automix.deckSrc('B');
    const { hlsReadyRevision } = useHlsPlaybackDecks({
        deckAElement: automix.getDeckElement('A'),
        deckBElement: automix.getDeckElement('B'),
        deckASrc,
        deckBSrc,
        activeDeck: automix.activeDeck,
        reloadToken,
        onActiveDeckFatalError: (element, failedSrc, hlsError) => {
            if (isHifiRoute()) return;
            if (!automix.isActiveDeck(element)) {
                automix.handleTailEnded();
                return;
            }
            endLoadingToPlay();
            if (currentSong && failedSrc && isNavidromePlaybackSong(currentSong)) {
                void handleNavidromeMediaFailure({
                    audioElement: element,
                    song: currentSong,
                    hlsError,
                    recoverNonOnlinePlaybackSource,
                    skipAfterPlaybackFailure,
                    lastAudioRecoverySourceRef,
                    autoplay: (!element.paused && !element.ended) || playerState === PlayerState.PLAYING || shouldAutoPlay.current,
                });
                return;
            }
            if (
                currentSong
                && failedSrc
                && !isLocalPlaybackSong(currentSong)
                && !isNavidromePlaybackSong(currentSong)
                && !isStagePlaybackSong(currentSong)
            ) {
                void handleOnlineMediaFailure({
                    audioElement: element,
                    failedSrc,
                    song: currentSong,
                    hlsError,
                    recoverOnlinePlaybackSource,
                    skipAfterPlaybackFailure,
                    autoplay: (!element.paused && !element.ended) || playerState === PlayerState.PLAYING || shouldAutoPlay.current,
                });
                return;
            }
            skipAfterPlaybackFailure();
        },
    });

    const { setupAudioAnalyzer, cacheSongAssets, cacheSongAssetsFor, adoptActiveDeckSource } = usePlaybackAudioBridge({
        audioRef,
        localSongs,
        shouldAutoPlayRef: shouldAutoPlay,
        autoPlaySourceRef,
        audioContextRef,
        analyserRef,
        gainNodeRef,
        connectDecks: automix.connectDecks,
        getActiveChain: automix.getActiveChain,
        suppressAutoplayRef: automix.suppressAutoplayRef,
        isAutoplayHeld: automix.autoplayHeld,
        syncOutputGain,
        getTargetPlaybackVolume,
        getCoverUrl,
        isTransitionAudible: automix.isTransitionAudible,
        hlsReadyRevision,
    });

    const handleTranscodeFallback = useTranscodeFallback({
        audioSrc,
        localSongs,
        currentTime,
        pendingResumeTimeRef,
        shouldAutoPlayRef: shouldAutoPlay,
        getRecoveryTarget: automix.getRecoveryTarget,
        replaceRecoverySource: automix.replaceRecoverySource,
        clearFailedWarmSource: automix.clearFailedWarmSource,
        abortTransition: automix.abortTransition,
        handleTailEnded: automix.handleTailEnded,
        skipAfterPlaybackFailure,
    });

    cachePlayedOutRef.current = (song, src) => {
        if (isStagePlaybackSong(song) || isUncacheableLocalAudioSource(song, src)) return;
        void cacheSongAssetsFor(song, src);
    };

    const seekDuringTransitionRef = useRef<(time: number) => boolean>(() => false);
    const pauseDuringTransitionRef = useRef<() => boolean>(() => false);
    const seekMainAudioRef = useRef<(time: number) => void>(() => undefined);
    const seekDuringTransition = useCallback((time: number) => seekDuringTransitionRef.current(time), []);
    const handlePauseDuringTransition = useCallback(() => pauseDuringTransitionRef.current(), []);

    const { resumePlayback, pausePlayback } = usePlaybackTransportController({
        stageActiveEntryKind,
        isNowPlayingStageActive,
        audioRef,
        audioContextRef,
        shouldAutoPlayRef: shouldAutoPlay,
        stageLyricsClockRef,
        setupAudioAnalyzer,
        syncOutputGain,
        getTargetPlaybackVolume,
        shouldRefreshCurrentOnlineAudioSource,
        recoverOnlinePlaybackSource,
        recoverNonOnlinePlaybackSource,
        getSyntheticStageLyricsTime,
        syncStageLyricsClock,
        pauseDuringTransition: handlePauseDuringTransition,
        isTransitionAudible: automix.isTransitionAudible,
        startExternalSong: () => startExternalSong(playSong),
    });

    useExternalPlaybackBridge({ handleNextTrack });
    useNavidromeScrobbleReporter({
        audioRef,
        currentSong,
        activeDeck: automix.activeDeck,
    });
    usePlaybackReporter({
        audioRef,
        currentSong,
        activeDeck: automix.activeDeck,
    });
    useRecentPlaysRecorder({
        audioRef,
        currentSong,
        activeDeck: automix.activeDeck,
    });

    const transportCommandRefs = useTransportCommandRefs({
        resumePlayback,
        pausePlayback,
        handlePrevTrack,
        handleNextTrack,
    });
    const {
        mediaSessionPlayRef,
        mediaSessionPauseRef,
        mediaSessionPrevRef,
        mediaSessionNextRef,
    } = transportCommandRefs;

    const mediaSessionOptions = {
        audioRef,
        getDisplayAudioElement: automix.getDisplayElement,
        audioSrc: automix.tailSrc ?? audioSrc,
        currentSong: displaySong,
        cachedCoverUrl: displayCoverUrl ?? cachedCoverUrl,
        playerState: displayPlayerState,
        isNowPlayingStageActive,
        unknownArtistLabel: t('player.unknownArtist'),
        mediaSessionPlayRef,
        mediaSessionPauseRef,
        mediaSessionPrevRef,
        mediaSessionNextRef,
        isNowPlayingControlDisabledRef,
    };
    useMediaSessionBridge(mediaSessionOptions);

    const cycleLoopModeFromRemote = useCallback(() => handleToggleLoopMode(isFmMode), [handleToggleLoopMode, isFmMode]);
    const isAudioAnalysisActive = useCallback(() => audioAnalysisActiveRef.current, [audioAnalysisActiveRef]);

    usePlaybackVisualizerBridge({
        audioRef,
        analyserRef,
        isTransitionAudible: automix.isTransitionAudible,
        isAudioAnalysisActive,
        getDisplayElement: automix.getDisplayElement,
        animationFrameRef,
        effectiveLoopMode,
        isNowPlayingStageActive,
        isPlayerCapStageActive,
        stageActiveEntryKind,
        stageLyricsSession,
        stageLyricsClockRef,
        getSyntheticStageLyricsTime,
        syncStageLyricsClock,
        getNowPlayingDisplayTime,
        getPlayerCapDisplayTime,
        syncNowPlayingClock,
        lyricTimelineOffsetMs: effectiveLyricTimelineOffsetMs,
        incomingLyricTimelineOffsetMs,
    });

    const interactionBridge = usePlaybackInteractionBridge({
        stageActiveEntryKind,
        isNowPlayingStageActive,
        audioRef,
        isTransitionAudible: automix.isTransitionAudible,
        seekDuringTransition,
        stageLyricsClockRef,
        cyclePlayerChromeVisibilityMode,
        handleNextTrack,
        handlePrevTrack,
        navigateBackFromPlayer,
        pausePlayback,
        resumePlayback,
        syncStageLyricsClock,
    });

    const {
        personalFmSelectionLabel,
        isPersonalFmModeSupported,
        setPersonalFmSelection,
    } = usePersonalFmModeController({
        isFmMode,
        currentSong,
        playSong,
        t: (key: string, fallback?: string) => t(key, fallback ?? ''),
    });

    const isNowPlayingControlDisabled = isNowPlayingStageActive;
    useEffect(() => {
        isNowPlayingControlDisabledRef.current = isNowPlayingControlDisabled;
    }, [isNowPlayingControlDisabled]);

    const handleSleepTimerExpireFallback = useCallback(() => {
        pausePlayback();
        setStatusMsg({ type: 'info', text: t('notifications.sleepTimerPlaybackPaused') });
    }, [pausePlayback, t]);

    useSleepTimer({
        enabled: sleepTimerEnabled,
        hours: sleepTimerHours,
        minutes: sleepTimerMinutes,
        onExpireFallback: handleSleepTimerExpireFallback,
        getActiveAudioElement: () => automix.getDisplayElement() ?? audioRef.current,
    });

    const lyricSegmentationActions = useMemo(() => createLyricSegmentationActions({
        getCurrentSong: () => currentSongFullRef.current,
        loadCurrentSongLyricPreview,
        setLyrics: setLyricsStable,
    }), [currentSongFullRef, loadCurrentSongLyricPreview, setLyricsStable]);

    const handleSaveLyricFilterPattern = useMemo(() => createLyricFilterPatternSaver({
        handleSetLyricLineRules,
        handleSetLyricStaffPolicy,
        handleSetLyricStaffMinDwellSeconds,
        handleSetLyricStaffAbsorbMode,
        handleSetLyricStaffPattern,
        loadCurrentSongLyricPreview,
        setLyrics: setLyricsStable,
    }), [
        handleSetLyricLineRules,
        handleSetLyricStaffAbsorbMode,
        handleSetLyricStaffMinDwellSeconds,
        handleSetLyricStaffPattern,
        handleSetLyricStaffPolicy,
        loadCurrentSongLyricPreview,
        setLyricsStable,
    ]);

    const cancelBlendToDisplayedTrack = (resume: boolean): HTMLAudioElement | null => {
        if (!automix.isTransitionAudible()) return null;
        const frozen = automix.transitionDisplay;
        const exitingSong = frozen?.song ?? currentSong;
        if (!exitingSong) return null;
        const tailElement = automix.getDisplayElement();
        if (!tailElement) return null;
        const keepSrc = automix.tailSrc ?? (tailElement.currentSrc || audioSrc);
        if (keepSrc) adoptActiveDeckSource(keepSrc);
        const wasArmed = automix.cancelBlendKeepingTail();
        if (keepSrc) setAudioSrc(keepSrc);
        showSong(exitingSong);
        if (resume) {
            setPlayerState(PlayerState.PLAYING);
        } else if (wasArmed) {
            automix.suppressAutoplayRef.current = true;
        }
        if (frozen) {
            setDuration(frozen.duration);
            setLyrics(frozen.lyrics);
            setCachedCoverUrl(frozen.coverUrl);
        }
        askForSong(exitingSong, { putBack: true });
        console.log(
            `[Automix] blend cancelled by a ${resume ? 'seek' : 'pause'} while ${wasArmed ? 'armed' : 'fading'},`
            + ` staying on "${exitingSong.name}" (${(frozen?.duration ?? 0).toFixed(1)}s long)`,
        );
        return tailElement;
    };

    seekDuringTransitionRef.current = (time: number) => {
        if (seekExternalPlayback(time)) return true;
        if (seekHifiRoute(time)) return true;
        const tailElement = cancelBlendToDisplayedTrack(true);
        if (!tailElement) return false;
        const seekTarget = Math.max(0, time);
        tailElement.currentTime = seekTarget;
        currentTime.set(seekTarget);
        return true;
    };

    pauseDuringTransitionRef.current = () => {
        const tailElement = cancelBlendToDisplayedTrack(false);
        if (!tailElement) return false;
        tailElement.pause();
        return true;
    };

    const latestPlaySongRef = useRef(playSong);
    latestPlaySongRef.current = playSong;
    const seekMainAudio = useCallback((time: number) => {
        const resumedFromFade = playbackFade.cancelPendingPause();
        if (resumedFromFade) {
            setPlayerState(PlayerState.PLAYING);
        }
        if (seekDuringTransitionRef.current(time)) {
            return;
        }
        if (seekExternalSongIfNotLoaded(time, latestPlaySongRef.current)) return;
        if (audioRef.current) {
            applyMainAudioSeek({
                audioElement: audioRef.current,
                time,
                pendingResumeTimeRef,
                setCurrentTime: nextTime => currentTime.set(nextTime),
            });
            void publishStagePlayerPlaybackUpdate();
        }
    }, [audioRef, pendingResumeTimeRef, publishStagePlayerPlaybackUpdate, setPlayerState]);
    seekMainAudioRef.current = seekMainAudio;

    const handleMonetLyricLineSeek = useCallback((lyricTimeSec: number) => {
        if (isNowPlayingControlDisabled) {
            return;
        }

        const playbackTime = Math.max(0, lyricTimeSec + currentTime.get() - readLiveLyricTime());
        if (activePlaybackContext === 'stage' && stageActiveEntryKind === 'lyrics' && !audioSrc) {
            syncStageLyricsClock(playbackTime, duration, playerState, stageLyricsClockRef.current.startTimeSec);
            currentTime.set(playbackTime);
            if (playerState !== PlayerState.PLAYING) {
                setPlayerState(PlayerState.PLAYING);
            }
            void publishStagePlayerPlaybackUpdate();
        } else {
            seekMainAudio(playbackTime);
        }
    }, [
        activePlaybackContext,
        audioSrc,
        duration,
        isNowPlayingControlDisabled,
        playerState,
        publishStagePlayerPlaybackUpdate,
        seekMainAudio,
        setPlayerState,
        stageActiveEntryKind,
        stageLyricsClockRef,
        syncStageLyricsClock,
    ]);

    /** 渲染双 Automix 音频 Deck 元素并绑定播放生命周期、状态同步与失败回退切歌逻辑。 */
    const renderAudioDeck = (deck: AutomixDeckId, register: (element: HTMLAudioElement | null) => void) => {
        const rawDeckSrc = playbackRoute === 'hifi' ? undefined : automix.deckSrc(deck);
        const isHls = Boolean(rawDeckSrc && isHlsAudioUrl(rawDeckSrc));
        const nativeDeckSrc = !rawDeckSrc || isHls
            ? undefined
            : resolveAndroidProgressiveAudioSrc(rawDeckSrc);
        const logicalProxySrc = !isHls && rawDeckSrc && nativeDeckSrc !== rawDeckSrc ? rawDeckSrc : undefined;
        return createElement('audio', {
            key: deck,
            ref: register,
            [PLAYBACK_DECK_ATTRIBUTE]: deck,
            'data-folia-proxy-src': logicalProxySrc,
            src: nativeDeckSrc,
            preload: 'auto',
            crossOrigin: 'anonymous',
            loop: effectiveLoopMode === 'one' && automix.activeDeck === deck,
            onLoadStart: (e) => {
                if (automix.isTransitionAudible() || !audioSrc) return;
                if (automix.isActiveDeck(e.currentTarget) && !deckMatchesAudioSrc(e.currentTarget, audioSrc)) {
                    console.error('[Audio] the active deck is loading something other than the current source', {
                        deck,
                        loading: getEffectiveDeckSource(e.currentTarget)?.slice(-40) ?? null,
                        audioSrc: audioSrc.slice(-40),
                    });
                }
            },
            onPlay: (e) => {
                if (isHifiRoute()) return;
                if (!automix.isActiveDeck(e.currentTarget)) return;
                shouldAutoPlay.current = false;
                autoPlaySourceRef.current = 'auto';
                lastPlayingIntentMarkRef.current = captureTransportIntentMark();
                if (!isShowingTail) currentTime.set(e.currentTarget.currentTime);
                setPlayerState(PlayerState.PLAYING);
            },
            onPlaying: (e) => {
                if (isHifiRoute()) return;
                if (!automix.isActiveDeck(e.currentTarget)) return;
                shouldAutoPlay.current = false;
                autoPlaySourceRef.current = 'auto';
                lastPlayingIntentMarkRef.current = captureTransportIntentMark();
                clearTransientInterruptionResume();
                if (!isShowingTail) currentTime.set(e.currentTarget.currentTime);
                setupAudioAnalyzer();
                playbackAutoSkipCountRef.current = 0;
                lastAudioRecoverySourceRef.current = null;
                setPlayerState(PlayerState.PLAYING);
                notePreviewPlaying(getEffectiveDeckSource(e.currentTarget) || e.currentTarget.currentSrc, t);
                automix.handleActiveDeckPlaying();
            },
            onPause: (e) => {
                if (consumeProgrammaticPause(e.currentTarget)) return;
                if (isHifiRoute()) return;
                if (!automix.isActiveDeck(e.currentTarget)) return;
                if (e.currentTarget.error) return;
                shouldAutoPlay.current = false;
                autoPlaySourceRef.current = 'auto';
                if (!e.currentTarget.ended) {
                    const nowMs = Date.now();
                    const explicitPauseAtMs = getLastExplicitPauseIntentAt();
                    const isExplicitPause = lastPlayingIntentMarkRef.current
                        ? wasExplicitlyPausedSince(lastPlayingIntentMarkRef.current)
                        : (explicitPauseAtMs > 0 && nowMs - explicitPauseAtMs <= 1_500);
                    if (isExplicitPause) {
                        clearTransientInterruptionResume();
                    } else if (isExternalTransientInterruptionActive()) {
                        markTransientInterruptionPause();
                    } else {
                        noteNonUserAudioPause(nowMs);
                    }
                    setPlayerState(PlayerState.PAUSED);
                }
            },
            onTimeUpdate: (e) => {
                if (isHifiRoute()) return;
                const audioElement = e.currentTarget;
                const isActive = automix.isActiveDeck(audioElement);
                if (isShowingTail ? !isActive : isActive) {
                    if (!audioElement.paused && !audioElement.ended) currentTime.set(audioElement.currentTime);
                }
                if (!isActive) return;
                if (audioElement.loop) {
                    const previous = loopPositionRef.current;
                    const src = audioElement.currentSrc;
                    loopPositionRef.current = { src, time: audioElement.currentTime };
                    if (
                        previous?.src === src
                        && hasLoopedToStart(previous.time, audioElement.currentTime, audioElement.duration)
                        && audioSrc
                        && currentSong
                        && !isStagePlaybackSong(currentSong)
                        && !isUncacheableLocalAudioSource(currentSong, audioSrc)
                    ) {
                        void cacheSongAssets();
                    }
                } else if (loopPositionRef.current) {
                    loopPositionRef.current = null;
                }
                if (audioElement.paused) return;
                if (playbackFade.isFadingOut()) return;
                if (!audioElement.ended) setPlayerState(PlayerState.PLAYING);
                automix.checkTransitionPoint(audioElement.currentTime);
            },
            onSeeked: (e) => {
                if (isHifiRoute()) return;
                const isActive = automix.isActiveDeck(e.currentTarget);
                if (isShowingTail ? !isActive : isActive) currentTime.set(e.currentTarget.currentTime);
            },
            onEnded: (e) => {
                if (isHifiRoute()) return;
                if (!automix.isActiveDeck(e.currentTarget)) {
                    automix.handleTailEnded();
                    return;
                }

                if (
                    audioSrc
                    && currentSong
                    && !isStagePlaybackSong(currentSong)
                    && !isUncacheableLocalAudioSource(currentSong, audioSrc)
                ) {
                    void cacheSongAssets();
                }

                if (playbackFade.isFadingOut()) {
                    playbackFade.flush();
                    return;
                }

                if (effectiveLoopMode !== 'one') {
                    void handleNextTrack({ allowStopOnMissing: true, playedToEnd: true, shouldNavigateToPlayer: false });
                }
            },
            onLoadedMetadata: (e) => {
                if (isHifiRoute()) return;
                const audioElement = e.currentTarget;
                if (!automix.isActiveDeck(audioElement)) return;
                setDuration(audioElement.duration);
                if (isShowingTail) return;

                const { consumed } = consumeLoadedMetadataResumeTime({
                    audioElement,
                    pendingResumeTimeRef,
                    setCurrentTime: nextTime => currentTime.set(nextTime),
                });
                if (consumed) {
                    void publishStagePlayerPlaybackUpdate();
                }
            },
            onError: (e) => {
                if (isHifiRoute()) return;
                const audioElement = e.currentTarget;
                const isActiveDeck = automix.isActiveDeck(audioElement);
                const reportedDuration = Number.isFinite(audioElement.duration) && audioElement.duration > 0
                    ? audioElement.duration
                    : duration;
                const decodeErrorCode = typeof MediaError !== 'undefined' ? MediaError.MEDIA_ERR_DECODE : 3;
                const isLocalTailDecodeError = isActiveDeck
                    && audioElement.error?.code === decodeErrorCode
                    && isLocalPlaybackSong(currentSong)
                    && Number.isFinite(reportedDuration)
                    && reportedDuration > 0
                    && audioElement.currentTime > 0
                    && reportedDuration - audioElement.currentTime <= LOCAL_TAIL_DECODE_ERROR_TOLERANCE_SEC;

                if (isLocalTailDecodeError) {
                    currentTime.set(Math.max(audioElement.currentTime, reportedDuration));
                    setPlayerState(PlayerState.IDLE);

                    if (effectiveLoopMode === 'one') {
                        audioElement.currentTime = 0;
                        audioElement.load();
                        void Promise.resolve(audioElement.play()).catch(() => {
                            setPlayerState(PlayerState.PAUSED);
                        });
                        return;
                    }

                    void handleNextTrack({ allowStopOnMissing: true, playedToEnd: true, shouldNavigateToPlayer: false });
                    return;
                }

                if (isActiveDeck) endLoadingToPlay();

                if (handleTranscodeFallback(audioElement)) return;

                if (!isActiveDeck) {
                    automix.handleTailEnded();
                    return;
                }

                if (!audioSrc) {
                    return;
                }

                const failedSrc = getEffectiveDeckSource(audioElement) || audioSrc;
                if (currentSong && failedSrc && isNavidromePlaybackSong(currentSong)) {
                    void handleNavidromeMediaFailure({
                        audioElement,
                        song: currentSong,
                        recoverNonOnlinePlaybackSource,
                        skipAfterPlaybackFailure,
                        lastAudioRecoverySourceRef,
                        autoplay: (!audioElement.paused && !audioElement.ended) || playerState === PlayerState.PLAYING || shouldAutoPlay.current,
                    });
                    return;
                }
                if (
                    currentSong
                    && failedSrc
                    && !isLocalPlaybackSong(currentSong)
                    && !isNavidromePlaybackSong(currentSong)
                    && !isStagePlaybackSong(currentSong)
                ) {
                    void handleOnlineMediaFailure({
                        audioElement,
                        failedSrc,
                        song: currentSong,
                        recoverOnlinePlaybackSource,
                        skipAfterPlaybackFailure,
                        autoplay: (!audioElement.paused && !audioElement.ended) || playerState === PlayerState.PLAYING || shouldAutoPlay.current,
                    });
                    return;
                }

                skipAfterPlaybackFailure();
            },
        });
    };

    const audioElement: ReactNode = createElement(
        Fragment,
        null,
        renderAudioDeck('A', automix.registerDeckA),
        renderAudioDeck('B', automix.registerDeckB),
    );

    return {
        runtimeRefs,
        automixRef,
        automix,
        isLyricsLoading,
        setIsLyricsLoading,
        isNowPlayingControlDisabled,
        isNowPlayingControlDisabledRef,
        setLyrics,
        setLyricsStable,
        handleLyricTimelineOffsetChange,
        effectiveLyricTimelineOffsetMs,
        effectiveLoopMode,
        persistLastPlaybackCache,
        handleAudioOutputDeviceChange,
        handlePreviewVolume,
        stageController,
        libraryPlayback,
        localLibraryCatalog,
        queueMutations,
        queueController,
        displaySong,
        displayCoverUrl,
        displayDuration,
        isShowingTail,
        displayPlayerState,
        nextUpTrack,
        stageNextUp,
        stageIsNextUp,
        resumePlayback,
        pausePlayback,
        transportCommandRefs,
        mediaSessionOptions,
        cycleLoopModeFromRemote,
        interactionBridge,
        personalFmSelectionLabel,
        isPersonalFmModeSupported,
        setPersonalFmSelection,
        lyricSegmentationActions,
        handleSaveLyricFilterPattern,
        seekDuringTransition,
        seekMainAudio,
        seekMainAudioRef,
        handleMonetLyricLineSeek,
        renderAudioDeck,
        audioElement,
        automixEnabled,
        transitionMode,
        transitionAnimation,
        audioQuality,
        lyrics,
        audioSrc,
        currentSong,
        duration,
        playerState,
        playQueue,
        activePlaybackContext,
        isFmMode,
        playbackRoute,
        cachedCoverUrl,
    };
};
