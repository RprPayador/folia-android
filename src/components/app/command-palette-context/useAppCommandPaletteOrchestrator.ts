import { useCallback, useMemo, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type {
    LocalSong,
    LyricData,
    ReplayGainMode,
    SongResult,
    Theme,
} from '../../../types';
import type { AudioQualityPreference, OnlineProviderId } from '../../../types/onlineMusic';
import type { AppView } from '../../../stores/useAppViewStore';
import { selectLyricSettingsSnapshot, useLyricSettingsStore } from '../../../stores/useLyricSettingsStore';
import { resolveCommandPaletteSearchSource, useSearchNavigationStore } from '../../../stores/useSearchNavigationStore';
import { useAndroidUiStore } from '../../android/androidUiStore';
import { useCommandPalette } from '../../command-palette/useCommandPalette';
import { useCommandPaletteContext, type CommandPaletteContextDeps } from '../../../hooks/useCommandPaletteContext';
import { resolveNextAndroidManualImmersiveOverride } from '../../../hooks/useAndroidNativeBridge';
import type { useLocalLibraryCatalog } from '../../../hooks/useLocalLibraryCatalog';
import type { useThemeController } from '../../../hooks/useThemeController';
import { useAppWallToolsHost } from '../wall-tools/useAppWallToolsHost';
import type { LyricSegmentationActions } from '../playback/createLyricSegmentationActions';
import type { LyricFilterSaveDraft } from '../home/createLyricFilterPatternSaver';
import { fmModeCommandIdNow } from './personalFmPicker';
import { transitionCapabilities } from '../../../services/automix/stems';
import { refreshPrefetchAfterQueueEdit } from '../../../services/prefetchService';
import { getElectronBridge, isAndroidRuntime as detectAndroidRuntime } from '../../../platform/runtime';
import { nextLyricStaffAbsorbMode, nextLyricStaffPolicy } from '../../../utils/lyrics/staffCreditsPolicy';
import { resolveSongLiked } from '../../../utils/resolveSongLiked';
import { runsOnWindows } from '../../../utils/platform';
import type { FoliumAppActions } from '../../../mods/runtime/hostActions';

// src/components/app/command-palette-context/useAppCommandPaletteOrchestrator.ts
// 命令面板跨子域编排 Hook：统一收口命令面板上下文、播放与窗口控制动作、
// canUseTransitionPerformance 能力查询、墙工具宿主与 Folium 主窗口宿主动作。

export interface UseAppCommandPaletteOrchestratorOptions {
    currentView: AppView;
    isSettingsModalOpen: boolean;
    isLyricMatchOpen: boolean;
    hasPendingUnavailableReplacement: boolean;
    isElectronWindow: boolean;
    mountFoliumMainWindowHost: boolean;
    theme: Theme;
    isDaylight: boolean;
    transparentPlayerBackground: boolean;
    activeProviderId: OnlineProviderId;
    audioQuality: AudioQualityPreference;
    localSongs: LocalSong[];
    localLibraryCatalog: ReturnType<typeof useLocalLibraryCatalog>;
    currentSong: SongResult | null;
    displaySong: SongResult | null;
    lyrics: LyricData | null;
    playQueue: SongResult[];
    isLyricsLoading: boolean;
    isNowPlayingControlDisabled: boolean;
    isFoliaSongLiked: (song: SongResult | null) => boolean;
    starredNavidromeSongIds: Set<string>;
    isPersonalFmModeSupported: boolean;
    setPersonalFmSelection: CommandPaletteContextDeps['setPersonalFmSelection'];
    isGeneratingTheme: boolean;
    themeGenerationSource: CommandPaletteContextDeps['themeGenerationSource'];
    handleToggleDaylight: (nextDaylight: boolean) => void;
    generateAITheme: ReturnType<typeof useThemeController>['generateAITheme'];
    handleThemeGenerationSourceChange: CommandPaletteContextDeps['setThemeGenerationSource'];
    handleSaveLyricFilterPattern: (input: LyricFilterSaveDraft) => Promise<void>;
    toggleTransparentModeWithHandoff: (enabled: boolean) => Promise<void>;
    lyricSegmentationActions: LyricSegmentationActions;
    navigateToHome: () => void;
    navigateToPlayer: () => void;
    navigateToLattice: () => void;
    navigateToSearch: CommandPaletteContextDeps['navigateToSearch'];
    navigateBackFromPlayer: () => void;
    navigateBackFromLattice: () => void;
    backCollection: () => void;
    closeSearchView: () => void;
    handlePreviewVolume: (volume: number) => void;
    resumePlayback: () => Promise<void>;
    pausePlayback: () => void;
    togglePlay: () => void;
    toggleLoop: () => void;
    seekMainAudio: (time: number) => void;
    handleMonetLyricLineSeek: (lyricTimeSec: number) => void;
    handleNextTrack: () => Promise<void>;
    handlePrevTrack: () => void;
    playSong: (song: SongResult, queue?: SongResult[], isFm?: boolean) => Promise<void>;
    addOnlineSongToQueue: (song: SongResult) => void;
    shuffleQueue: () => void;
    clearQueue: () => void;
    applyQueueBatchOperation: CommandPaletteContextDeps['applyQueueBatchOperation'];
    removeQueueSong: (index: number) => void;
    moveQueueSongToNext: (index: number) => void;
    moveQueueSongToEnd: (index: number) => void;
    moveQueueSong: (fromIndex: number, toIndex: number) => void;
    saveCurrentQueueAsPlaylist: (name: string) => Promise<void>;
    persistLastPlaybackCache: FoliumAppActions['persistQueue'];
    handleChangeReplayGainMode: (mode: ReplayGainMode) => void;
    handleAutoMatchBestLyricForCurrentSong: CommandPaletteContextDeps['runAutoMatchBestLyric'];
    handleToggleCurrentSongPureMusicMark: CommandPaletteContextDeps['toggleCurrentSongPureMusicMark'];
    handleLike: () => Promise<void>;
}

export const useAppCommandPaletteOrchestrator = ({
    currentView,
    isSettingsModalOpen,
    isLyricMatchOpen,
    hasPendingUnavailableReplacement,
    isElectronWindow,
    mountFoliumMainWindowHost,
    theme,
    isDaylight,
    transparentPlayerBackground,
    activeProviderId,
    audioQuality,
    localSongs,
    localLibraryCatalog,
    currentSong,
    displaySong,
    lyrics,
    playQueue,
    isLyricsLoading,
    isNowPlayingControlDisabled,
    isFoliaSongLiked,
    starredNavidromeSongIds,
    isPersonalFmModeSupported,
    setPersonalFmSelection,
    isGeneratingTheme,
    themeGenerationSource,
    handleToggleDaylight,
    generateAITheme,
    handleThemeGenerationSourceChange,
    handleSaveLyricFilterPattern,
    toggleTransparentModeWithHandoff,
    lyricSegmentationActions,
    navigateToHome,
    navigateToPlayer,
    navigateToLattice,
    navigateToSearch,
    navigateBackFromPlayer,
    navigateBackFromLattice,
    backCollection,
    closeSearchView,
    handlePreviewVolume,
    resumePlayback,
    pausePlayback,
    togglePlay,
    toggleLoop,
    seekMainAudio,
    handleMonetLyricLineSeek,
    handleNextTrack,
    handlePrevTrack,
    playSong,
    addOnlineSongToQueue,
    shuffleQueue,
    clearQueue,
    applyQueueBatchOperation,
    removeQueueSong,
    moveQueueSongToNext,
    moveQueueSongToEnd,
    moveQueueSong,
    saveCurrentQueueAsPlaylist,
    persistLastPlaybackCache,
    handleChangeReplayGainMode,
    handleAutoMatchBestLyricForCurrentSong,
    handleToggleCurrentSongPureMusicMark,
    handleLike,
}: UseAppCommandPaletteOrchestratorOptions) => {
    const { isSearchOpen, searchSourceTab } = useSearchNavigationStore(useShallow(state => ({
        isSearchOpen: state.isSearchOpen,
        searchSourceTab: state.searchSourceTab,
    })));
    const {
        lyricLineRules,
        lyricStaffPolicy,
        lyricStaffMinDwellSeconds,
        lyricStaffAbsorbMode,
        lyricStaffPattern,
    } = useLyricSettingsStore(useShallow(selectLyricSettingsSnapshot));

    /** 与设置页一致的过渡性能能力查询，避免命令面板开启无分轨模型支持的模式。 */
    const canUseTransitionPerformance = useCallback(() => transitionCapabilities().stems, []);

    const canGenerateAITheme = Boolean((lyrics?.lines.length ?? 0) > 0 || currentSong?.isPureMusic);
    const generateCurrentSongTheme = useCallback(() => {
        void generateAITheme(lyrics, currentSong);
    }, [currentSong, generateAITheme, lyrics]);
    const toggleDaylightMode = useCallback(() => {
        handleToggleDaylight(!isDaylight);
    }, [handleToggleDaylight, isDaylight]);

    const currentSearchSourceTabInPalette = useMemo(() => resolveCommandPaletteSearchSource(
        currentSong,
        searchSourceTab,
        activeProviderId,
    ), [activeProviderId, currentSong, searchSourceTab]);

    const toggleBrowserFullscreen = useCallback(async () => {
        const electron = getElectronBridge();
        if (electron?.toggleFullscreenWindow) {
            return electron.toggleFullscreenWindow();
        }

        if (detectAndroidRuntime()) {
            const uiState = useAndroidUiStore.getState();
            uiState.setManualImmersiveOverride(resolveNextAndroidManualImmersiveOverride({
                currentView,
                useClassicGrid: uiState.useClassicGrid,
                manualImmersiveOverride: uiState.manualImmersiveOverride,
            }));
            return true;
        }

        if (typeof document === 'undefined') {
            return false;
        }

        try {
            if (document.fullscreenElement) {
                await document.exitFullscreen();
                return true;
            }

            await document.documentElement.requestFullscreen();
            return true;
        } catch (error) {
            console.warn('[CommandPalette] Failed to toggle browser fullscreen:', error);
            return false;
        }
    }, [currentView]);

    const toggleRemoteControlWindow = useCallback(async () => {
        const electron = getElectronBridge();
        if (!electron?.toggleRemoteControl) {
            return false;
        }

        return electron.toggleRemoteControl();
    }, []);

    const toggleMainWindowAlwaysOnTop = useCallback(async () => {
        const electron = getElectronBridge();
        if (!electron) {
            return false;
        }

        const enabled = await electron.getMainWindowAlwaysOnTop();
        await electron.setMainWindowAlwaysOnTop(!enabled);
        return true;
    }, []);

    const isDisplaySongLiked = resolveSongLiked(displaySong, { isFoliaSongLiked, starredNavidromeSongIds });

    const commandPaletteContext = useCommandPaletteContext({
        currentSearchSourceTab: currentSearchSourceTabInPalette,
        localSongs,
        localLibraryCatalog,
        navigateToSearch,

        previewVolume: handlePreviewVolume,
        togglePlay,
        toggleLoop,
        next: () => { void handleNextTrack(); },
        prev: handlePrevTrack,
        playSong,
        shuffleQueue,
        clearQueue,
        applyQueueBatchOperation,
        removeQueueSong,
        moveQueueSongToNext,
        moveQueueSongToEnd,
        setReplayGainMode: handleChangeReplayGainMode,
        isPersonalFmModeSupported,
        setPersonalFmSelection,
        runAutoMatchBestLyric: handleAutoMatchBestLyricForCurrentSong,
        toggleCurrentSongPureMusicMark: handleToggleCurrentSongPureMusicMark,
        toggleSongLike: handleLike,
        isSongLiked: isDisplaySongLiked,

        navigateToHome,
        navigateToPlayer,
        navigateToLattice,
        toggleBrowserFullscreen,
        toggleRemoteControlWindow,
        toggleMainWindowAlwaysOnTop,

        toggleTransparentBackground: () => { void toggleTransparentModeWithHandoff(!transparentPlayerBackground); },
        toggleDaylightMode,
        cycleLyricStaffPolicy: () => {
            void handleSaveLyricFilterPattern({
                rules: lyricLineRules,
                staffPolicy: nextLyricStaffPolicy(lyricStaffPolicy),
                staffMinDwellSeconds: lyricStaffMinDwellSeconds,
                staffAbsorbMode: lyricStaffAbsorbMode,
                staffPattern: lyricStaffPattern,
            });
        },
        cycleLyricStaffAbsorbMode: () => {
            void handleSaveLyricFilterPattern({
                rules: lyricLineRules,
                staffPolicy: lyricStaffPolicy,
                staffMinDwellSeconds: lyricStaffMinDwellSeconds,
                staffAbsorbMode: nextLyricStaffAbsorbMode(lyricStaffAbsorbMode),
                staffPattern: lyricStaffPattern,
            });
        },
        canGenerateAITheme,
        isGeneratingTheme,
        generateAITheme: generateCurrentSongTheme,
        themeGenerationSource,
        setThemeGenerationSource: handleThemeGenerationSourceChange,
        voiceInputPauseSupported: isElectronWindow && runsOnWindows(),
        canUseTransitionPerformance,
    }, lyricSegmentationActions);

    const commandPalette = useCommandPalette({
        isBlocked: isSettingsModalOpen
            || (currentView === 'home' && isSearchOpen)
            || isLyricMatchOpen
            || hasPendingUnavailableReplacement,
        context: commandPaletteContext,
    });

    const openCommandByIdRef = useRef(commandPalette.openCommandById);
    openCommandByIdRef.current = commandPalette.openCommandById;
    const handleOpenFmModePicker = useMemo(() => (
        isPersonalFmModeSupported ? () => openCommandByIdRef.current(fmModeCommandIdNow()) : undefined
    ), [isPersonalFmModeSupported]);

    const wallToolsHost = useAppWallToolsHost({
        invokeCommandById: commandPalette.invokeCommandById,
        canInvokeCommandById: commandPalette.canInvokeCommandById,
        isGeneratingTheme,
        previewVolume: handlePreviewVolume,
        navigateToPlayer,
        playQueue,
        playSong,
        moveQueueSongToNext,
        moveQueueSongToEnd,
        removeQueueSong,
        moveQueueSong,
        clearQueue,
        saveCurrentQueueAsPlaylist,
    });

    const foliumHostActions: FoliumAppActions | null = mountFoliumMainWindowHost ? {
        play: () => { void resumePlayback(); },
        pause: pausePlayback,
        toggle: () => togglePlay(),
        seek: seekMainAudio,
        seekToLyricTime: handleMonetLyricLineSeek,
        next: () => { void handleNextTrack(); },
        previous: handlePrevTrack,
        playSong: (song) => playSong(song),
        playQueueSong: (song, queue, isFm) => playSong(song, queue, isFm),
        enqueue: addOnlineSongToQueue,
        navigateToPlayer,
        navigateToHome,
        navigateBackFromPlayer,
        navigateBackFromLattice,
        backCollection,
        closeSearchView,
        shuffleQueue,
        toggleLike: handleLike,
        openVolume: () => commandPalette.invokeCommandById('playback-volume'),
        isLiked: commandPaletteContext.playback.isSongLiked,
        controlsDisabled: isNowPlayingControlDisabled,
        isLyricsLoading,
        persistQueue: persistLastPlaybackCache,
        refreshQueuePrefetch: (song, previous, next) => refreshPrefetchAfterQueueEdit(song, previous, next, audioQuality),
    } : null;

    const commandPaletteProps = {
        activeIndex: commandPalette.activeIndex,
        activePreview: commandPalette.activePreview,
        activeCommand: commandPalette.activeCommand,
        availableCommands: commandPalette.availableCommands,
        context: commandPaletteContext,
        isDaylight,
        isComposing: commandPalette.isComposing,
        isExecuting: commandPalette.isExecuting,
        isOpen: commandPalette.isOpen,
        matches: commandPalette.matches,
        pinnedCommands: commandPalette.pinnedCommands,
        query: commandPalette.query,
        theme,
        onActiveCommandChange: commandPalette.setActiveCommand,
        onActiveIndexChange: commandPalette.setActiveIndex,
        onClose: commandPalette.close,
        onCompositionEnd: (value: string) => {
            commandPalette.setIsComposing(false);
            commandPalette.commitQuery(value);
        },
        onCompositionStart: () => commandPalette.setIsComposing(true),
        onExecuteActive: commandPalette.executeActive,
        onExecuteMatch: commandPalette.executeMatch,
        onExecutePinnedCommand: commandPalette.executePinnedCommand,
        onQueryChange: commandPalette.setQuery,
        onQueryCommit: commandPalette.commitQuery,
    };

    return {
        canUseTransitionPerformance,
        canGenerateAITheme,
        generateCurrentSongTheme,
        toggleDaylightMode,
        commandPaletteContext,
        commandPalette,
        commandPaletteProps,
        handleOpenFmModePicker,
        wallToolsHost,
        foliumHostActions,
        isDisplaySongLiked,
    };
};
