import React, { useEffect } from 'react';
import { useElectronDisplaySleepBlocker } from '../../../hooks/useElectronDisplaySleepBlocker';
import { useMacWallpaperHitRegions } from '../../../hooks/useMacWallpaperHitRegions';
import { useElectronWindowChrome } from '../../../hooks/useElectronWindowChrome';
import { useElectronWindowPlaybackHandoff } from '../playback/restore/useElectronWindowPlaybackHandoff';
import { useHifiPlaybackBridge } from '../../hifi/useHifiPlaybackBridge';
import { useHifiMpris } from '../../hifi/useHifiMpris';
import { useHifiMediaSessionKeepAlive } from '../../hifi/useHifiMediaSessionKeepAlive';
import { useHifiWebRouteNotice } from '../../hifi/useHifiWebRouteNotice';
import { useElectronVideoExportController } from '../../../hooks/useElectronVideoExportController';
import { useStagePlayerSearchBridge } from '../stage/useStagePlayerSearchBridge';
import { useElectronPlaybackBridge } from '../playback/bridges/useElectronPlaybackBridge';
import { useRemoteQueueCommands } from '../playback/bridges/useRemoteQueueCommands';
import { useObsBrowserSourcePublisher } from '../../../hooks/useObsBrowserSourcePublisher';
import { useLyricApiPublisher } from '../../../hooks/useLyricApiPublisher';
import LegacyModelsPrompt from '../../modal/LegacyModelsPrompt';
import { getElectronMethod } from '../../../platform/runtime';
import {
    createEmptyLyricApiStatus,
    createEmptyObsBrowserSourceStatus,
    type DesktopElectronHostProps,
} from './desktopHostGate';

// src/components/app/desktop/DesktopElectronHost.tsx
// 集中承载仅在桌面端 Electron / OBS / HiFi 宿主下才需要的桥接 Hook 与副作用，供 App.tsx 按运行环境条件懒加载。

const DesktopElectronHost: React.FC<DesktopElectronHostProps> = ({
    isElectronWindow,
    isDaylight,
    automixEnabled,
    transitionMode,
    preventDisplaySleepDuringPlayback,
    isPlaying,
    wallpaperMode,
    audioRef,
    getDisplayAudioElement,
    mainPlaybackSnapshotRef,
    stageStatus,
    stageSource,
    stageLyricsClockRef,
    nowPlayingTrack,
    nowPlayingLyricPayload,
    nowPlayingPaused,
    nowPlayingProgressMs,
    nowPlayingProgressQuality,
    getNowPlayingDisplayTime,
    restoreStagePlaybackHandoff,
    setLyrics,
    setIsLyricsLoading,
    blobUrlRef,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    lastAudioRecoverySourceRef,
    currentOnlineAudioUrlFetchedAtRef,
    applyTransparentPlayerBackground,
    restoreCachedThemeForSong,
    persistLastPlaybackCache,
    navigateToPlayer,
    pausePlayback,
    resumePlayback,
    handleNextTrack,
    playSong,
    isLyricsLoading,
    effectiveLoopMode,
    isFmMode,
    mediaSessionOptions,
    playerChromeVisibilityMode,
    onRemotePlayerChromeVisibilityModeCycle,
    onRemotePlayerChromeVisibilityModeSet,
    isNowPlayingControlDisabledRef,
    isNowPlayingStageActive,
    mediaSessionPlayRef,
    mediaSessionPauseRef,
    mediaSessionPrevRef,
    mediaSessionNextRef,
    getSyntheticStageLyricsTime,
    syncStageLyricsClock,
    taskbarHasTrackRef,
    taskbarPlayerStateRef,
    effectiveLyricTimelineOffsetMs,
    onExternalPlayRequest,
    onRemoteCycleLoopMode,
    onRemoteTransitionSeek,
    isTrackTransitionAudible,
    isLiked,
    onLike,
    remoteQueueActions,
    playQueue,
    displayCoverUrl,
    visualizerTheme,
    visualizerSubtitleTheme,
    shouldHidePlayerTranslationSubtitle,
    visualizerGeometrySeed,
    lyrics,
    audioSrc,
    onWindowPlaybackHandoffRestoreStatusChange,
    toggleTransparentModeWithHandoffRef,
    publishStagePlayerPlaybackUpdateRef,
    onObsBridgeStateChange,
    refreshObsBrowserSourceStatusRef,
    onLyricApiStatusChange,
    setLyricApiEnabledRef,
}) => {
    useEffect(() => {
        getElectronMethod('setAutomixEnabled')?.(automixEnabled && transitionMode === 'automix');
    }, [automixEnabled, transitionMode]);

    useMacWallpaperHitRegions(wallpaperMode);
    useElectronDisplaySleepBlocker(preventDisplaySleepDuringPlayback, isPlaying);
    useElectronWindowChrome();

    const {
        restoreStatus: windowPlaybackHandoffRestoreStatus,
        toggleTransparentModeWithHandoff,
    } = useElectronWindowPlaybackHandoff({
        isElectronWindow,
        navigateToPlayer,
        audioRef,
        mainPlaybackSnapshotRef,
        stageStatus,
        stageSource,
        stageLyricsClockRef,
        nowPlayingTrack,
        nowPlayingLyricPayload,
        nowPlayingPaused,
        nowPlayingProgressMs,
        nowPlayingProgressQuality,
        getNowPlayingDisplayTime,
        restoreStagePlaybackHandoff,
        setLyrics,
        setIsLyricsLoading,
        blobUrlRef,
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        lastAudioRecoverySourceRef,
        currentOnlineAudioUrlFetchedAtRef,
        applyTransparentPlayerBackground,
        restoreCachedThemeForSong,
        persistLastPlaybackCache,
    });

    useHifiPlaybackBridge({
        handleNextTrack,
        playSong,
        shouldAutoPlayRef,
        isLyricsLoading,
        effectiveLoopMode,
        isFmMode,
    });
    useHifiMpris(mediaSessionOptions);
    useHifiMediaSessionKeepAlive();
    useHifiWebRouteNotice();

    const {
        exportState,
        handleExportCommand,
    } = useElectronVideoExportController({
        isElectronWindow,
        audioRef,
        navigateToPlayer,
        pausePlayback,
        resumePlayback,
    });

    useStagePlayerSearchBridge();

    const {
        publishStagePlayerPlaybackUpdate,
    } = useElectronPlaybackBridge({
        isElectronWindow,
        playerChromeVisibilityMode,
        onRemotePlayerChromeVisibilityModeCycle,
        onRemotePlayerChromeVisibilityModeSet,
        isStagePlayerSnapshotEnabled: stageStatus?.enabled === true,
        isNowPlayingControlDisabledRef,
        audioRef,
        getDisplayAudioElement,
        effectiveLoopMode,
        isNowPlayingStageActive,
        externalTrackTitle: nowPlayingTrack?.title ?? nowPlayingLyricPayload?.title ?? null,
        externalTrackArtist: nowPlayingTrack?.artist ?? nowPlayingLyricPayload?.artist ?? null,
        mediaSessionPlayRef,
        mediaSessionPauseRef,
        mediaSessionPrevRef,
        mediaSessionNextRef,
        getSyntheticStageLyricsTime,
        syncStageLyricsClock,
        taskbarHasTrackRef,
        taskbarPlayerStateRef,
        exportState,
        lyricTimelineOffsetMs: effectiveLyricTimelineOffsetMs,
        onRemoteExportCommand: handleExportCommand,
        onExternalPlayRequest,
        onRemoteCycleLoopMode,
        onRemoteTransitionSeek,
        publishTrackTransition: automixEnabled,
        isTrackTransitionAudible,
        isLiked,
        onLike,
    });

    useRemoteQueueCommands(remoteQueueActions, playQueue, isNowPlayingControlDisabledRef);

    const {
        obsBrowserSourceStatus,
        isObsBrowserSourceRendering,
        refreshObsBrowserSourceStatus,
    } = useObsBrowserSourcePublisher({
        isElectronWindow,
        audioRef,
        getDisplayAudioElement,
        stageSource,
        coverUrl: displayCoverUrl,
        offsetMs: effectiveLyricTimelineOffsetMs,
        theme: visualizerTheme,
        subtitleTheme: visualizerSubtitleTheme,
        hideTranslationSubtitle: shouldHidePlayerTranslationSubtitle,
        seed: visualizerGeometrySeed,
    });

    const {
        lyricApiStatus,
        setLyricApiEnabled,
    } = useLyricApiPublisher({
        isElectronWindow,
        lyrics,
        offset: effectiveLyricTimelineOffsetMs,
        audioSrc,
    });

    useEffect(() => {
        onWindowPlaybackHandoffRestoreStatusChange(windowPlaybackHandoffRestoreStatus);
    }, [onWindowPlaybackHandoffRestoreStatusChange, windowPlaybackHandoffRestoreStatus]);

    useEffect(() => {
        toggleTransparentModeWithHandoffRef.current = toggleTransparentModeWithHandoff;
        return () => {
            toggleTransparentModeWithHandoffRef.current = (enabled: boolean) => {
                applyTransparentPlayerBackground(enabled);
                return Promise.resolve();
            };
        };
    }, [applyTransparentPlayerBackground, toggleTransparentModeWithHandoff, toggleTransparentModeWithHandoffRef]);

    useEffect(() => {
        publishStagePlayerPlaybackUpdateRef.current = async () => {
            await publishStagePlayerPlaybackUpdate();
        };
        return () => {
            publishStagePlayerPlaybackUpdateRef.current = () => Promise.resolve();
        };
    }, [publishStagePlayerPlaybackUpdate, publishStagePlayerPlaybackUpdateRef]);

    useEffect(() => {
        onObsBridgeStateChange({
            status: obsBrowserSourceStatus,
            isRendering: isObsBrowserSourceRendering,
        });
    }, [isObsBrowserSourceRendering, obsBrowserSourceStatus, onObsBridgeStateChange]);

    useEffect(() => {
        refreshObsBrowserSourceStatusRef.current = refreshObsBrowserSourceStatus;
        return () => {
            refreshObsBrowserSourceStatusRef.current = () => Promise.resolve(createEmptyObsBrowserSourceStatus());
        };
    }, [refreshObsBrowserSourceStatus, refreshObsBrowserSourceStatusRef]);

    useEffect(() => {
        onLyricApiStatusChange(lyricApiStatus);
    }, [lyricApiStatus, onLyricApiStatusChange]);

    useEffect(() => {
        setLyricApiEnabledRef.current = setLyricApiEnabled;
        return () => {
            setLyricApiEnabledRef.current = () => Promise.resolve(createEmptyLyricApiStatus());
        };
    }, [setLyricApiEnabled, setLyricApiEnabledRef]);

    return <LegacyModelsPrompt isDaylight={isDaylight} />;
};

export default DesktopElectronHost;
