import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { usePlayerCapSource } from '../../../../hooks/usePlayerCapSource';
import { PlayerState } from '../../../../types';
import type { LyricData, SongResult, StageSource } from '../../../../types';
import {
    setAudioSrc,
    setCachedCoverUrl,
    setDuration,
    setIsFmMode,
    setPlayQueue,
    setPlayerState,
    usePlaybackStore,
} from '../../../../stores/usePlaybackStore';
import { useStageSettingsStore } from '../../../../stores/useStageSettingsStore';
import { makeSongCurrent } from '../currentSong';
import { supplyLyricsAfterEmptyLoad } from '../createLyricsSetter';

// src/components/app/playback/stage/usePlayerCapStageMirror.ts
// Passively mirrors usePlayerCapSource track, lyrics, and play state into the main playback pane when PlayerCap stage is active.

type SetState<T> = Dispatch<SetStateAction<T>>;

export type UsePlayerCapStageMirrorParams = {
    stageSource: StageSource | null;
    shouldAutoPlayRef: RefObject<boolean>;
    pendingResumeTimeRef: RefObject<number | null>;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
};

export function usePlayerCapStageMirror({
    stageSource,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    setLyrics,
    setIsLyricsLoading,
}: UsePlayerCapStageMirrorParams) {
    const playerCapHost = useStageSettingsStore(state => state.playerCapHost);
    const playerCapPlayer = useStageSettingsStore(state => state.playerCapPlayer);
    const playerCapTimeBasis = useStageSettingsStore(state => state.playerCapTimeBasis);
    const playerCapSticky = useStageSettingsStore(state => state.playerCapSticky);
    const activePlaybackContext = usePlaybackStore(state => state.activePlaybackContext);

    // === PlayerCap stage source (third source): reuses usePlayerCapSource, passively mirrored to the main playback pane; the OBS SSE source inherits it automatically, source-agnostic ===
    const isPlayerCapStageActive = activePlaybackContext === 'stage' && stageSource === 'playercap';
    const { state: playerCapState, players: playerCapPlayers, getCurrentTimeSec: getPlayerCapTimeSec } = usePlayerCapSource({
        enabled: stageSource === 'playercap',
        host: playerCapHost,
        player: playerCapPlayer,
        timeBasis: playerCapTimeBasis,
        sticky: playerCapSticky,
    });
    const getPlayerCapDisplayTime = useCallback((nowMs = Date.now()) => getPlayerCapTimeSec(nowMs), [getPlayerCapTimeSec]);
    const playerCapConnectionStatus = playerCapState.connectionStatus;
    const playerCapSongIdRef = useRef(-1);
    const playerCapSongKeyRef = useRef('');

    // PlayerCap → main playback pane (passive mirror). Lyrics are already LyricData (no parsing); cover/duration/track update with each event, audio is left empty so <audio> does not hijack the clock.
    useEffect(() => {
        if (stageSource !== 'playercap' || activePlaybackContext !== 'stage') {
            return;
        }
        const track = playerCapState.track;
        const nextLyrics = playerCapState.lyrics;
        // Mid source-switch (the active player has changed, new content hasn't arrived yet for that brief window): keep the previous song's content to avoid flashing the empty-state overlay in the main view
        // (Folia's empty state depends on currentSong=null). Only genuine idle (activePlayer is empty) actually clears. Consistent with the OBS output's look and feel.
        if (!track && !nextLyrics && playerCapState.activePlayer) {
            return;
        }
        const durationSec = playerCapState.clock.durationSec;
        const key = `${track?.title ?? ''}|${track?.name ?? ''}|${track?.artist ?? ''}`;
        if (key !== playerCapSongKeyRef.current) {
            playerCapSongKeyRef.current = key;
            playerCapSongIdRef.current -= 1; // one stable negative id per new song, triggers the main app's song-change side effects (theme/offset/etc.)
        }
        const durationMs = Math.max(0, Math.floor(durationSec * 1000));
        const song: SongResult | null = (track || nextLyrics) ? ({
            id: playerCapSongIdRef.current,
            name: track?.name || track?.title || 'PlayerCap',
            artists: [{ id: 0, name: track?.artist || '' }],
            album: { id: 0, name: '', coverUrl: track?.coverUrl || undefined },
            durationMs,
            sourceType: 'cloud',
            isStage: true,
            sourceRef: { kind: 'stage', mediaId: key },
        } as SongResult) : null;

        shouldAutoPlayRef.current = false;
        pendingResumeTimeRef.current = null;
        makeSongCurrent(song);
        setCachedCoverUrl(track?.coverUrl ?? null);
        setAudioSrc(null);
        setPlayQueue([]);
        setIsFmMode(false);
        setIsLyricsLoading(false);
        setLyrics(nextLyrics);
        setDuration(durationSec);
        // Nothing was awaited since the song became current; a track PlayerCap sent without lyrics
        // may get some from a mod.
        if (song) supplyLyricsAfterEmptyLoad();
    }, [
        stageSource,
        activePlaybackContext,
        playerCapState.track,
        playerCapState.lyrics,
        playerCapState.activePlayer,
        playerCapState.clock.durationSec,
        pendingResumeTimeRef,
        setIsLyricsLoading,
        setLyrics,
        shouldAutoPlayRef,
    ]);

    useEffect(() => {
        if (!isPlayerCapStageActive) {
            return;
        }
        const nextPlayerState = playerCapState.playerState === 'playing' ? PlayerState.PLAYING : PlayerState.PAUSED;
        setPlayerState(current => current === nextPlayerState ? current : nextPlayerState);
    }, [isPlayerCapStageActive, playerCapState.playerState]);

    return {
        isPlayerCapStageActive,
        getPlayerCapDisplayTime,
        playerCapConnectionStatus,
        playerCapPlayers,
    };
}
