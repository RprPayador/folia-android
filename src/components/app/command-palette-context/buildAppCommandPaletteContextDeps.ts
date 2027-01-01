import type {
    LocalSong,
    ReplayGainMode,
    SongResult,
    Theme,
} from '../../../types';
import type { OnlineProviderId } from '../../../types/onlineMusic';
import type { AppView } from '../../../stores/useAppViewStore';
import { useLyricSettingsStore } from '../../../stores/useLyricSettingsStore';
import { resolveCommandPaletteSearchSource, useSearchNavigationStore } from '../../../stores/useSearchNavigationStore';
import { useAndroidUiStore } from '../../android/androidUiStore';
import type { CommandPaletteContextDeps } from '../../../hooks/useCommandPaletteContext';
import { resolveNextAndroidManualImmersiveOverride } from '../../../hooks/useAndroidNativeBridge';
import type { useLocalLibraryCatalog } from '../../../hooks/useLocalLibraryCatalog';
import type { LyricSegmentationActions } from '../playback/createLyricSegmentationActions';
import type { LyricFilterSaveDraft } from '../home/createLyricFilterPatternSaver';
import { transitionCapabilities } from '../../../services/automix/stems';
import { getElectronBridge, isAndroidRuntime as detectAndroidRuntime } from '../../../platform/runtime';
import { nextLyricStaffAbsorbMode, nextLyricStaffPolicy } from '../../../utils/lyrics/staffCreditsPolicy';
import { runsOnWindows } from '../../../utils/platform';

// src/components/app/command-palette-context/buildAppCommandPaletteContextDeps.ts
// Pure assembly of App-owned CommandPaletteContextDeps shared by CommandPaletteHost and the
// lightweight external command bridge so neither subscribes to palette-only Zustand stores.

export interface CommandPaletteHostOptions {
    currentView: AppView;
    isSettingsModalOpen: boolean;
    isLyricMatchOpen: boolean;
    hasPendingUnavailableReplacement: boolean;
    isElectronWindow: boolean;
    theme: Theme;
    isDaylight: boolean;
    transparentPlayerBackground: boolean;
    activeProviderId: OnlineProviderId;
    localSongs: LocalSong[];
    localLibraryCatalog: ReturnType<typeof useLocalLibraryCatalog>;
    currentSong: SongResult | null;
    isDisplaySongLiked: boolean;
    isPersonalFmModeSupported: boolean;
    setPersonalFmSelection: CommandPaletteContextDeps['setPersonalFmSelection'];
    canGenerateAITheme: boolean;
    isGeneratingTheme: boolean;
    generateCurrentSongTheme: () => void;
    toggleDaylightMode: () => void;
    themeGenerationSource: CommandPaletteContextDeps['themeGenerationSource'];
    handleThemeGenerationSourceChange: CommandPaletteContextDeps['setThemeGenerationSource'];
    handleSaveLyricFilterPattern: (input: LyricFilterSaveDraft) => Promise<void>;
    toggleTransparentModeWithHandoff: (enabled: boolean) => Promise<void>;
    lyricSegmentationActions: LyricSegmentationActions;
    navigateToHome: () => void;
    navigateToPlayer: () => void;
    navigateToLattice: () => void;
    navigateToSearch: CommandPaletteContextDeps['navigateToSearch'];
    handlePreviewVolume: (volume: number) => void;
    togglePlay: () => void;
    toggleLoop: () => void;
    handleNextTrack: () => Promise<void>;
    handlePrevTrack: () => void;
    playSong: CommandPaletteContextDeps['playSong'];
    shuffleQueue: () => void;
    clearQueue: () => void;
    applyQueueBatchOperation: CommandPaletteContextDeps['applyQueueBatchOperation'];
    removeQueueSong: (index: number) => void;
    moveQueueSongToNext: (index: number) => void;
    moveQueueSongToEnd: (index: number) => void;
    handleChangeReplayGainMode: (mode: ReplayGainMode) => void;
    handleAutoMatchBestLyricForCurrentSong: CommandPaletteContextDeps['runAutoMatchBestLyric'];
    handleToggleCurrentSongPureMusicMark: CommandPaletteContextDeps['toggleCurrentSongPureMusicMark'];
    handleLike: () => Promise<void>;
}

/** 与设置页一致的过渡性能能力查询，避免命令面板开启无分轨模型支持的模式。 */
export const canUseTransitionPerformance = (): boolean => transitionCapabilities().stems;

const toggleBrowserFullscreenForView = async (currentView: AppView): Promise<boolean> => {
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
};

const toggleRemoteControlWindow = async (): Promise<boolean> => {
    const electron = getElectronBridge();
    if (!electron?.toggleRemoteControl) {
        return false;
    }

    return electron.toggleRemoteControl();
};

const toggleMainWindowAlwaysOnTop = async (): Promise<boolean> => {
    const electron = getElectronBridge();
    if (!electron) {
        return false;
    }

    const enabled = await electron.getMainWindowAlwaysOnTop();
    await electron.setMainWindowAlwaysOnTop(!enabled);
    return true;
};

/**
 * Builds App-owned CommandPaletteContextDeps on demand without subscribing to
 * useLyricSettingsStore or useSearchNavigationStore.searchSourceTab.
 */
export const buildAppCommandPaletteContextDeps = (
    options: CommandPaletteHostOptions,
): CommandPaletteContextDeps => {
    const currentSearchSourceTab = resolveCommandPaletteSearchSource(
        options.currentSong,
        useSearchNavigationStore.getState().searchSourceTab,
        options.activeProviderId,
    );

    return {
        currentSearchSourceTab,
        localSongs: options.localSongs,
        localLibraryCatalog: options.localLibraryCatalog,
        navigateToSearch: options.navigateToSearch,

        previewVolume: options.handlePreviewVolume,
        togglePlay: options.togglePlay,
        toggleLoop: options.toggleLoop,
        next: () => { void options.handleNextTrack(); },
        prev: options.handlePrevTrack,
        playSong: options.playSong,
        shuffleQueue: options.shuffleQueue,
        clearQueue: options.clearQueue,
        applyQueueBatchOperation: options.applyQueueBatchOperation,
        removeQueueSong: options.removeQueueSong,
        moveQueueSongToNext: options.moveQueueSongToNext,
        moveQueueSongToEnd: options.moveQueueSongToEnd,
        setReplayGainMode: options.handleChangeReplayGainMode,
        isPersonalFmModeSupported: options.isPersonalFmModeSupported,
        setPersonalFmSelection: options.setPersonalFmSelection,
        runAutoMatchBestLyric: options.handleAutoMatchBestLyricForCurrentSong,
        toggleCurrentSongPureMusicMark: options.handleToggleCurrentSongPureMusicMark,
        toggleSongLike: options.handleLike,
        isSongLiked: options.isDisplaySongLiked,

        navigateToHome: options.navigateToHome,
        navigateToPlayer: options.navigateToPlayer,
        navigateToLattice: options.navigateToLattice,
        toggleBrowserFullscreen: () => toggleBrowserFullscreenForView(options.currentView),
        toggleRemoteControlWindow,
        toggleMainWindowAlwaysOnTop,

        toggleTransparentBackground: () => {
            void options.toggleTransparentModeWithHandoff(!options.transparentPlayerBackground);
        },
        toggleDaylightMode: options.toggleDaylightMode,
        cycleLyricStaffPolicy: () => {
            const lyric = useLyricSettingsStore.getState();
            void options.handleSaveLyricFilterPattern({
                rules: lyric.lyricLineRules,
                staffPolicy: nextLyricStaffPolicy(lyric.lyricStaffPolicy),
                staffMinDwellSeconds: lyric.lyricStaffMinDwellSeconds,
                staffAbsorbMode: lyric.lyricStaffAbsorbMode,
                staffPattern: lyric.lyricStaffPattern,
            });
        },
        cycleLyricStaffAbsorbMode: () => {
            const lyric = useLyricSettingsStore.getState();
            void options.handleSaveLyricFilterPattern({
                rules: lyric.lyricLineRules,
                staffPolicy: lyric.lyricStaffPolicy,
                staffMinDwellSeconds: lyric.lyricStaffMinDwellSeconds,
                staffAbsorbMode: nextLyricStaffAbsorbMode(lyric.lyricStaffAbsorbMode),
                staffPattern: lyric.lyricStaffPattern,
            });
        },
        canGenerateAITheme: options.canGenerateAITheme,
        isGeneratingTheme: options.isGeneratingTheme,
        generateAITheme: options.generateCurrentSongTheme,
        themeGenerationSource: options.themeGenerationSource,
        setThemeGenerationSource: options.handleThemeGenerationSourceChange,
        voiceInputPauseSupported: options.isElectronWindow && runsOnWindows(),
        canUseTransitionPerformance,
    };
};
