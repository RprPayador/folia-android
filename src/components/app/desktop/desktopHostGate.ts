import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { LyricData, PlayerState, SongResult, StageExternalPlayRequest, StageLoopMode, StageSource, StageStatus, Theme } from '../../../types';
import type { LyricApiStatus } from '../../../types/lyricApi';
import type { ObsBrowserSourceStatus } from '../../../types/obsBrowserSource';
import type { PlayerChromeVisibilityMode } from '../../../types/remoteControl';
import type { PlaybackSnapshot, StageLyricsClockState, WindowPlaybackHandoff } from '../../../types/appPlayback';
import type { ThemeCacheSongKey } from '../../../services/themeCache';
import type { UseMediaSessionBridgeOptions } from '../../../hooks/useMediaSessionBridge';
import type { RemoteQueueActions } from '../playback/bridges/useRemoteQueueCommands';
import type { WindowPlaybackHandoffRestoreStatus } from '../playback/restore/useElectronWindowPlaybackHandoff';
import type { NextTrackOptions } from '../../../types/appPlayback';
import type { HifiPlaySong } from '../../hifi/hifiRouteTransport';
import { hasElectronMethod } from '../../../platform/runtime';

// src/components/app/desktop/desktopHostGate.ts
// 桌面端 Electron / OBS 宿主条件加载门控与非桌面运行时安全默认值。

/** 仅在非 Android 且存在 Electron 预加载宿主时挂载桌面 Electron / OBS 宿主桥接。 */
export const shouldMountDesktopElectronHost = (
    isAndroid: boolean,
    isElectronWindow: boolean,
): boolean => !isAndroid && isElectronWindow;

/** 返回未启用状态下的 OBS 浏览器源默认状态。 */
export const createEmptyObsBrowserSourceStatus = (): ObsBrowserSourceStatus => ({
    enabled: false,
    port: 0,
    token: null,
    url: null,
    clientCount: 0,
});

/** 返回未启用状态下的桌面本地歌词 API 默认状态。 */
export const createEmptyLyricApiStatus = (): LyricApiStatus => ({
    enabled: false,
    running: false,
    port: 32109,
    url: null,
    error: null,
});

/**
 * 解析窗口重建交接的初始恢复状态：
 * - 非桌面宿主直接返回 'none'，不阻塞会话恢复；
 * - Electron 宿主若存在 consumeWindowPlaybackHandoff，则保持 'checking' 直至 DesktopElectronHost 完成检测。
 */
export const resolveInitialWindowPlaybackHandoffStatus = (
    shouldMountDesktopHost: boolean,
): WindowPlaybackHandoffRestoreStatus => {
    if (!shouldMountDesktopHost) {
        return 'none';
    }
    if (hasElectronMethod('consumeWindowPlaybackHandoff')) {
        return 'checking';
    }
    return 'none';
};

export interface DesktopObsBridgeState {
    status: ObsBrowserSourceStatus;
    isRendering: boolean;
}

export interface DesktopElectronHostProps {
    isElectronWindow: boolean;
    isDaylight: boolean;
    automixEnabled: boolean;
    transitionMode: 'automix' | 'crossfade';
    preventDisplaySleepDuringPlayback: boolean;
    isPlaying: boolean;
    wallpaperMode: boolean;
    audioRef: RefObject<HTMLAudioElement | null>;
    getDisplayAudioElement: () => HTMLAudioElement | null;
    mainPlaybackSnapshotRef: RefObject<PlaybackSnapshot | null>;
    stageStatus: StageStatus | null;
    stageSource: StageSource | null;
    stageLyricsClockRef: RefObject<StageLyricsClockState>;
    nowPlayingTrack: WindowPlaybackHandoff['nowPlaying']['track'];
    nowPlayingLyricPayload: WindowPlaybackHandoff['nowPlaying']['lyricPayload'];
    nowPlayingPaused: boolean;
    nowPlayingProgressMs: number;
    nowPlayingProgressQuality: 'precise' | 'coarse';
    getNowPlayingDisplayTime: () => number;
    restoreStagePlaybackHandoff: (handoff: WindowPlaybackHandoff) => Promise<void>;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: Dispatch<SetStateAction<boolean>>;
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    pendingResumeTimeRef: RefObject<number | null>;
    lastAudioRecoverySourceRef: RefObject<string | null>;
    currentOnlineAudioUrlFetchedAtRef: RefObject<number | null>;
    applyTransparentPlayerBackground: (enabled: boolean) => void;
    restoreCachedThemeForSong: (songId: ThemeCacheSongKey | SongResult, options?: {
        allowLastUsedFallback?: boolean;
        preserveCurrentOnMiss?: boolean;
    }) => Promise<unknown>;
    persistLastPlaybackCache: (song: SongResult | null, queue: SongResult[]) => Promise<void>;
    navigateToPlayer: () => void;
    pausePlayback: () => void;
    resumePlayback: () => Promise<void>;
    handleNextTrack: (options?: NextTrackOptions) => Promise<void> | void;
    playSong: HifiPlaySong;
    isLyricsLoading: boolean;
    effectiveLoopMode: StageLoopMode;
    isFmMode: boolean;
    mediaSessionOptions: UseMediaSessionBridgeOptions;
    playerChromeVisibilityMode: PlayerChromeVisibilityMode;
    onRemotePlayerChromeVisibilityModeCycle: () => void;
    onRemotePlayerChromeVisibilityModeSet: (mode: PlayerChromeVisibilityMode) => void;
    isNowPlayingControlDisabledRef: RefObject<boolean>;
    isNowPlayingStageActive: boolean;
    mediaSessionPlayRef: RefObject<() => Promise<void>>;
    mediaSessionPauseRef: RefObject<() => void>;
    mediaSessionPrevRef: RefObject<() => void>;
    mediaSessionNextRef: RefObject<() => Promise<void> | void>;
    getSyntheticStageLyricsTime: () => number;
    syncStageLyricsClock: (timeSec: number, endTimeSec: number, nextPlayerState: PlayerState, startTimeSec?: number) => void;
    taskbarHasTrackRef: RefObject<boolean>;
    taskbarPlayerStateRef: RefObject<PlayerState>;
    effectiveLyricTimelineOffsetMs: number;
    onExternalPlayRequest: (request: StageExternalPlayRequest) => Promise<void>;
    onRemoteCycleLoopMode: () => void;
    onRemoteTransitionSeek: (time: number) => boolean;
    isTrackTransitionAudible: () => boolean;
    isLiked: boolean;
    onLike: () => void;
    remoteQueueActions: RemoteQueueActions;
    playQueue: SongResult[];
    displayCoverUrl: string | null;
    visualizerTheme: Theme;
    visualizerSubtitleTheme: Theme;
    shouldHidePlayerTranslationSubtitle: boolean;
    visualizerGeometrySeed: string | number;
    lyrics: LyricData | null;
    audioSrc: string | null;
    onWindowPlaybackHandoffRestoreStatusChange: (status: WindowPlaybackHandoffRestoreStatus) => void;
    toggleTransparentModeWithHandoffRef: RefObject<(enabled: boolean) => Promise<void>>;
    publishStagePlayerPlaybackUpdateRef: RefObject<() => Promise<void>>;
    onObsBridgeStateChange: (nextState: DesktopObsBridgeState) => void;
    refreshObsBrowserSourceStatusRef: RefObject<() => Promise<ObsBrowserSourceStatus>>;
    onLyricApiStatusChange: (nextStatus: LyricApiStatus) => void;
    setLyricApiEnabledRef: RefObject<(enabled: boolean) => Promise<LyricApiStatus>>;
}
