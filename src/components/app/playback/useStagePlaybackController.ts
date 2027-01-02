import { useCallback, useEffect } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { PlayerState } from '../../../types';
import type { LyricData, StageSource } from '../../../types';
import type { WindowPlaybackHandoff } from '../../../types/appPlayback';
import { setStatusMessage as setStatusMsg } from '../../../stores/useStatusMessageStore';
import { setActivePlaybackContext, usePlaybackStore } from '../../../stores/usePlaybackStore';
import { useStageSettingsStore } from '../../../stores/useStageSettingsStore';
import { useStableActionSurface } from '../../../hooks/useStableCallbacks';
import { dropPlaysInFlight } from './currentSong';
import { useStageSnapshotBridge } from './stage/useStageSnapshotBridge';
import { useStageApiSession } from './stage/useStageApiSession';
import { useNowPlayingStageSource } from './stage/useNowPlayingStageSource';
import { usePlayerCapStageMirror } from './stage/usePlayerCapStageMirror';

// src/components/app/playback/useStagePlaybackController.ts

type SetState<T> = Dispatch<SetStateAction<T>>;

type UseStagePlaybackControllerParams = {
    isDev: boolean;
    isElectronWindow: boolean;
    audioRef: RefObject<HTMLAudioElement | null>;
    /** Handed to the source restore of a main song that comes back from the stage (see applyPlaybackSnapshot). */
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    pendingResumeTimeRef: RefObject<number | null>;
    lastAudioRecoverySourceRef: RefObject<string | null>;
    currentOnlineAudioUrlFetchedAtRef: RefObject<number | null>;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
    navigateToPlayer: () => void;
};

// Keeps Stage / Now Playing state isolated from the main player snapshot.
export function useStagePlaybackController({
    isDev,
    isElectronWindow,
    audioRef,
    blobUrlRef,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    lastAudioRecoverySourceRef,
    currentOnlineAudioUrlFetchedAtRef,
    setLyrics,
    setIsLyricsLoading,
    navigateToPlayer,
}: UseStagePlaybackControllerParams) {
    // Read here rather than passed in: all store fields, a module-level motion signal, or i18n.
    const { t } = useTranslation();
    const enableNowPlayingStage = useStageSettingsStore(state => state.enableNowPlayingStage);
    const enablePlayerCapStage = useStageSettingsStore(state => state.enablePlayerCapStage);
    const activePlaybackContext = usePlaybackStore(state => state.activePlaybackContext);

    const snapshot = useStageSnapshotBridge({
        audioRef,
        blobUrlRef,
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        lastAudioRecoverySourceRef,
        currentOnlineAudioUrlFetchedAtRef,
        setLyrics,
        setIsLyricsLoading,
    });
    const {
        mainPlaybackSnapshotRef,
        stagePlaybackSnapshotRef,
        buildPlaybackSnapshot,
        applyPlaybackSnapshot,
        clearPlaybackSurface,
        clearMainPlaybackContext,
    } = snapshot;

    const fallbackStageSource: StageSource | null = enablePlayerCapStage
        ? 'playercap'
        : (enableNowPlayingStage ? 'now-playing' : null);

    const stageApi = useStageApiSession({
        isElectronWindow,
        fallbackStageSource,
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        stagePlaybackSnapshotRef,
        setLyrics,
        setIsLyricsLoading,
        clearPlaybackSurface,
    });
    const {
        setStageStatus,
        stageSource,
        loadStageSessionIntoPlayback,
        loadStageLyricsIntoPlayback,
        activateStageApiEntry,
        cancelPendingStageLoad,
        clearStageEntryKey,
    } = stageApi;

    const nowPlaying = useNowPlayingStageSource({
        isDev,
        stageSource,
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        setLyrics,
        setIsLyricsLoading,
    });
    const { restoreNowPlayingHandoff, activateNowPlayingStage } = nowPlaying;

    const playerCap = usePlayerCapStageMirror({
        stageSource,
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        setLyrics,
        setIsLyricsLoading,
    });

    const restoreStagePlaybackHandoff = useCallback(async (handoff: WindowPlaybackHandoff) => {
        const nextStageStatus = handoff.stage.status;
        const stageSnapshot = handoff.stage.playback ?? handoff.activePlayback;
        mainPlaybackSnapshotRef.current = handoff.mainPlayback;

        if (nextStageStatus) {
            setStageStatus(nextStageStatus);
        }

        if (handoff.activePlaybackContext !== 'stage') {
            return;
        }

        // A main play started in the new window meanwhile would otherwise land on the stage's surface.
        dropPlaysInFlight();
        setActivePlaybackContext('stage');

        if (handoff.stage.source === 'now-playing') {
            await restoreNowPlayingHandoff(handoff.nowPlaying, stageSnapshot, applyPlaybackSnapshot);
            return;
        }

        const nextEntryKind = nextStageStatus?.activeEntryKind ?? null;
        if (nextEntryKind === 'lyrics') {
            await loadStageLyricsIntoPlayback(nextStageStatus?.lyricsSession ?? null, {
                resumeTime: stageSnapshot?.currentTime,
                playerState: stageSnapshot?.playerState ?? PlayerState.PAUSED,
                autoplay: stageSnapshot?.playerState === PlayerState.PLAYING,
            });
            return;
        }

        if (nextEntryKind === 'media') {
            await loadStageSessionIntoPlayback(nextStageStatus?.mediaSession ?? null, {
                resumeTime: stageSnapshot?.currentTime,
                playerState: stageSnapshot?.playerState ?? PlayerState.IDLE,
                autoplay: stageSnapshot?.playerState === PlayerState.PLAYING,
            });
            return;
        }

        if (stageSnapshot) {
            applyPlaybackSnapshot(stageSnapshot);
        }
    }, [
        applyPlaybackSnapshot,
        loadStageLyricsIntoPlayback,
        loadStageSessionIntoPlayback,
        mainPlaybackSnapshotRef,
        restoreNowPlayingHandoff,
        setStageStatus,
    ]);

    const openStagePlayer = useCallback(async () => {
        if ((stageSource === 'now-playing' || stageSource === 'playercap') && activePlaybackContext === 'stage') {
            navigateToPlayer();
            return;
        }

        if (activePlaybackContext === 'main') {
            mainPlaybackSnapshotRef.current = buildPlaybackSnapshot();
            // A main play still fetching its address would otherwise land on the stage's surface.
            dropPlaysInFlight();
        } else {
            stagePlaybackSnapshotRef.current = buildPlaybackSnapshot();
        }

        if (stageSource === 'playercap') {
            // Passive source: switch to the stage context and navigate; the main playback pane is filled by the reactive mirror effect.
            clearMainPlaybackContext();
            stagePlaybackSnapshotRef.current = null;
            setActivePlaybackContext('stage');
            navigateToPlayer();
            return;
        }

        if (stageSource === 'now-playing') {
            clearMainPlaybackContext();
            stagePlaybackSnapshotRef.current = null;
            setActivePlaybackContext('stage');
            const hasNowPlayingContent = activateNowPlayingStage();
            navigateToPlayer();
            if (!hasNowPlayingContent) {
                setStatusMsg({ type: 'info', text: t('status.waitingNowPlayingInput') });
            }
            return;
        }

        setActivePlaybackContext('stage');
        const nextStageEntryKey = await activateStageApiEntry(applyPlaybackSnapshot);
        navigateToPlayer();
        if (!nextStageEntryKey) {
            setStatusMsg({ type: 'info', text: t('status.stageWaiting') });
        }
    }, [
        activateNowPlayingStage,
        activateStageApiEntry,
        activePlaybackContext,
        applyPlaybackSnapshot,
        buildPlaybackSnapshot,
        clearMainPlaybackContext,
        mainPlaybackSnapshotRef,
        navigateToPlayer,
        stagePlaybackSnapshotRef,
        stageSource,
        t,
    ]);

    const leaveStagePlayback = useCallback(() => {
        if (activePlaybackContext !== 'stage') {
            return;
        }
        cancelPendingStageLoad();

        if (stageSource === 'now-playing' || stageSource === 'playercap') {
            stagePlaybackSnapshotRef.current = null;
            setActivePlaybackContext('main');
            clearMainPlaybackContext();
            return;
        }

        stagePlaybackSnapshotRef.current = buildPlaybackSnapshot();
        setActivePlaybackContext('main');
        applyPlaybackSnapshot(mainPlaybackSnapshotRef.current);
    }, [
        activePlaybackContext,
        applyPlaybackSnapshot,
        buildPlaybackSnapshot,
        cancelPendingStageLoad,
        clearMainPlaybackContext,
        mainPlaybackSnapshotRef,
        stagePlaybackSnapshotRef,
        stageSource,
    ]);

    const interruptStagePlaybackForMainTransition = useCallback(() => {
        if (activePlaybackContext !== 'stage') {
            return null;
        }

        if (stageSource === 'now-playing' || stageSource === 'playercap') {
            stagePlaybackSnapshotRef.current = null;
            setActivePlaybackContext('main');
            clearMainPlaybackContext();
            return null;
        }

        const currentStageSnapshot = buildPlaybackSnapshot();
        const restoredMainSnapshot = mainPlaybackSnapshotRef.current;

        stagePlaybackSnapshotRef.current = currentStageSnapshot;
        setActivePlaybackContext('main');
        applyPlaybackSnapshot(restoredMainSnapshot);

        return restoredMainSnapshot;
    }, [
        activePlaybackContext,
        applyPlaybackSnapshot,
        buildPlaybackSnapshot,
        clearMainPlaybackContext,
        mainPlaybackSnapshotRef,
        stagePlaybackSnapshotRef,
        stageSource,
    ]);

    const clearStagePlaybackSession = useCallback(() => {
        stagePlaybackSnapshotRef.current = null;
        clearStageEntryKey();
    }, [clearStageEntryKey, stagePlaybackSnapshotRef]);

    useEffect(() => {
        if (activePlaybackContext !== 'stage' || stageSource) {
            return;
        }

        stagePlaybackSnapshotRef.current = null;
        setActivePlaybackContext('main');
        clearMainPlaybackContext();
    }, [activePlaybackContext, clearMainPlaybackContext, stagePlaybackSnapshotRef, stageSource]);

    // Wrapped so the callbacks this hook hands back keep one identity for the app's lifetime. They
    // are all invoked from events or effects, and their churn was what kept every build*Model memo
    // in App.tsx from ever holding - see useStableCallbacks.ts.
    return useStableActionSurface({
        stageStatus: stageApi.stageStatus,
        setStageStatus,
        stageSource,
        stageActiveEntryKind: stageApi.stageActiveEntryKind,
        stageLyricsSession: stageApi.stageLyricsSession,
        stageMediaSession: stageApi.stageMediaSession,
        nowPlayingConnectionStatus: nowPlaying.nowPlayingConnectionStatus,
        nowPlayingTrack: nowPlaying.nowPlayingTrack,
        nowPlayingLyricPayload: nowPlaying.nowPlayingLyricPayload,
        nowPlayingProgressMs: nowPlaying.nowPlayingProgressMs,
        nowPlayingProgressQuality: nowPlaying.nowPlayingProgressQuality,
        nowPlayingPaused: nowPlaying.nowPlayingPaused,
        nowPlayingDebugInfo: nowPlaying.nowPlayingDebugInfo,
        isNowPlayingStageActive: nowPlaying.isNowPlayingStageActive,
        isPlayerCapStageActive: playerCap.isPlayerCapStageActive,
        getPlayerCapDisplayTime: playerCap.getPlayerCapDisplayTime,
        playerCapConnectionStatus: playerCap.playerCapConnectionStatus,
        playerCapPlayers: playerCap.playerCapPlayers,
        mainPlaybackSnapshotRef,
        stageLyricsClockRef: stageApi.stageLyricsClockRef,
        resetNowPlayingClock: nowPlaying.resetNowPlayingClock,
        syncStageLyricsClock: stageApi.syncStageLyricsClock,
        getSyntheticStageLyricsTime: stageApi.getSyntheticStageLyricsTime,
        syncNowPlayingClock: nowPlaying.syncNowPlayingClock,
        getNowPlayingDisplayTime: nowPlaying.getNowPlayingDisplayTime,
        loadStageSessionIntoPlayback,
        restoreStagePlaybackHandoff,
        clearPersistedStagePlaybackCache: snapshot.clearPersistedStagePlaybackCache,
        openStagePlayer,
        leaveStagePlayback,
        interruptStagePlaybackForMainTransition,
        clearStagePlaybackSession,
    });
}
