import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { getFromCache, removeFromCache, saveToCache } from '../../../../services/db';
import { isLocalPlaybackSong, isNavidromePlaybackSong, isStagePlaybackSong } from '../../../../utils/appPlaybackGuards';
import { PlayerState } from '../../../../types';
import type { LyricData, SongResult } from '../../../../types';
import type { PlaybackSnapshot } from '../../../../types/appPlayback';
import type { PlaybackRoute } from '../../../../types/hifi';
import {
    setAudioSrc,
    setCachedCoverUrl,
    setCurrentLineIndex,
    setDuration,
    setIsFmMode,
    setPlayQueue,
    setPlayerState,
    usePlaybackStore,
} from '../../../../stores/usePlaybackStore';
import { currentTime } from '../../../../stores/motionSignals';
import { useAudioSettingsStore } from '../../../../stores/useAudioSettingsStore';
import { getHifiPosition, isHifiRoute } from '../../../../services/hifi/hifiPlayback';
import { getExternalPosition, isExternalPlaybackSounding } from '../../../../services/onlineMusic/externalPlayback';
import { makeSongCurrent, startRestore } from '../currentSong';
import { restorePlaybackSourceForSong } from '../restore/restorePlaybackSource';
import { findPlaybackDecks } from '../../../hifi/useWebEngineYield';

// src/components/app/playback/stage/useStageSnapshotBridge.ts
// Bridges main/stage playback snapshots, route-aware restoration, playback surface cleanup, and persisted stage cache sanitization.

type SetState<T> = Dispatch<SetStateAction<T>>;

/**
 * A snapshot of the player plus the engine that was sounding it. Only the stage round trip reads the
 * route; a snapshot without one (from a window that did not write it) counts as 'web'.
 */
export type RoutedPlaybackSnapshot = PlaybackSnapshot & { route?: PlaybackRoute };

export type UseStageSnapshotBridgeParams = {
    audioRef: RefObject<HTMLAudioElement | null>;
    /** Handed to the source restore of a main song that comes back from the stage (see applyPlaybackSnapshot). */
    blobUrlRef: RefObject<string | null>;
    shouldAutoPlayRef: RefObject<boolean>;
    pendingResumeTimeRef: RefObject<number | null>;
    lastAudioRecoverySourceRef: RefObject<string | null>;
    currentOnlineAudioUrlFetchedAtRef: RefObject<number | null>;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
};

export function useStageSnapshotBridge({
    audioRef,
    blobUrlRef,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    lastAudioRecoverySourceRef,
    currentOnlineAudioUrlFetchedAtRef,
    setLyrics,
    setIsLyricsLoading,
}: UseStageSnapshotBridgeParams) {
    const activePlaybackContext = usePlaybackStore(state => state.activePlaybackContext);
    const currentSong = usePlaybackStore(state => state.currentSong);
    const lyrics = usePlaybackStore(state => state.lyrics);
    const cachedCoverUrl = usePlaybackStore(state => state.cachedCoverUrl);
    const audioSrc = usePlaybackStore(state => state.audioSrc);
    const playQueue = usePlaybackStore(state => state.playQueue);
    const isFmMode = usePlaybackStore(state => state.isFmMode);
    const playerState = usePlaybackStore(state => state.playerState);
    const duration = usePlaybackStore(state => state.duration);
    const currentLineIndex = usePlaybackStore(state => state.currentLineIndex);

    const mainPlaybackSnapshotRef = useRef<RoutedPlaybackSnapshot | null>(null);
    const stagePlaybackSnapshotRef = useRef<PlaybackSnapshot | null>(null);
    const lastKnownMainSongRef = useRef<SongResult | null>(null);
    const lastKnownMainQueueRef = useRef<SongResult[]>([]);

    const buildPlaybackSnapshot = useCallback((): RoutedPlaybackSnapshot => {
        // On the HiFi route mpv sounds the song and the deck sits idle: the position is mpv's.
        // The external route is the same, with the provider's player in mpv's place.
        const onHifi = isHifiRoute();
        const onExternal = isExternalPlaybackSounding();
        return {
            currentSong,
            lyrics,
            cachedCoverUrl,
            audioSrc,
            playQueue,
            isFmMode,
            playerState,
            currentTime: onHifi ? getHifiPosition() : onExternal ? getExternalPosition() : audioRef.current?.currentTime ?? currentTime.get(),
            duration,
            currentLineIndex,
            route: onExternal ? 'external' : onHifi ? 'hifi' : 'web',
        };
    }, [audioRef, audioSrc, cachedCoverUrl, currentLineIndex, currentSong, duration, isFmMode, lyrics, playQueue, playerState]);

    const applyPlaybackSnapshot = useCallback((snapshot: RoutedPlaybackSnapshot | null) => {
        const song = snapshot?.currentSong ?? null;
        // A local or Navidrome song mpv was playing has no source a deck could pick up again: entering the
        // stage stopped mpv. Neither has one whose snapshot holds no source at all. Its source is restored
        // instead, which routes it to HiFi again and starts it there at the saved position.
        // An external player has no source this window can reload: the song comes back paused, at its
        // position, and the play path starts it there when the listener asks.
        const external = snapshot?.route === 'external';
        const restoresSource = Boolean(
            snapshot && song
            && (isLocalPlaybackSong(song) || isNavidromePlaybackSong(song))
            && (snapshot.route === 'hifi' || !snapshot.audioSrc),
        );
        pendingResumeTimeRef.current = snapshot ? Math.max(0, snapshot.currentTime) : null;
        shouldAutoPlayRef.current = !external && snapshot?.playerState === PlayerState.PLAYING;
        lastAudioRecoverySourceRef.current = null;
        currentOnlineAudioUrlFetchedAtRef.current = null;
        // An external song has nothing of this snapshot to play from a deck either: the stage's
        // media must be stopped too, not left sounding under a player Folia has not started.
        if (restoresSource || external) {
            // Nothing of this snapshot plays from a deck, and a null audioSrc does not stop one: the
            // deck that sounded the stage's media is paused and emptied here, or it keeps sounding
            // (and its timeupdate and ended drive the main player) until the restore moves the route,
            // or for good when the restore fails.
            findPlaybackDecks(audioRef.current).forEach((deck) => {
                deck.pause();
                deck.removeAttribute('src');
                deck.load();
            });
        }
        makeSongCurrent(song);
        const stillWanted = restoresSource ? startRestore() : null;
        setLyrics(snapshot?.lyrics ?? null);
        setCachedCoverUrl(snapshot?.cachedCoverUrl ?? null);
        setAudioSrc(restoresSource ? null : snapshot?.audioSrc ?? null);
        setPlayQueue(snapshot?.playQueue ?? []);
        setIsFmMode(snapshot?.isFmMode ?? false);
        setIsLyricsLoading(false);
        // Nothing sounds until the restored source lands: the autoplay intent above starts it then.
        setPlayerState((external || restoresSource) && snapshot?.playerState !== PlayerState.IDLE
            ? PlayerState.PAUSED
            : snapshot?.playerState ?? PlayerState.IDLE);
        setCurrentLineIndex(snapshot?.currentLineIndex ?? -1);
        currentTime.set(snapshot?.currentTime ?? 0);
        setDuration(snapshot?.duration ?? 0);
        if (!snapshot || !song || !stillWanted) return;
        // The restore spends pendingResumeTimeRef: mpv starts there, or the deck's loadedmetadata does on the web route.
        restorePlaybackSourceForSong(song, {
            audioQuality: useAudioSettingsStore.getState().audioQuality,
            blobUrlRef,
            currentOnlineAudioUrlFetchedAtRef,
            setLyrics,
            queue: snapshot.playQueue,
            stillWanted,
            pendingResumeTimeRef,
        }).catch((error: unknown) => console.warn('[Stage] Failed to restore the main song\'s source after the stage', error));
    }, [
        audioRef,
        blobUrlRef,
        currentOnlineAudioUrlFetchedAtRef,
        lastAudioRecoverySourceRef,
        pendingResumeTimeRef,
        setIsLyricsLoading,
        setLyrics,
        shouldAutoPlayRef,
    ]);

    const clearPlaybackSurface = useCallback(() => {
        pendingResumeTimeRef.current = null;
        shouldAutoPlayRef.current = false;
        lastAudioRecoverySourceRef.current = null;
        currentOnlineAudioUrlFetchedAtRef.current = null;
        makeSongCurrent(null);
        setLyrics(null);
        setCachedCoverUrl(null);
        setAudioSrc(null);
        setPlayQueue(current => current.length === 0 ? current : []);
        setIsFmMode(false);
        setIsLyricsLoading(false);
        setPlayerState(PlayerState.IDLE);
        setCurrentLineIndex(-1);
        currentTime.set(0);
        setDuration(0);
    }, [
        currentOnlineAudioUrlFetchedAtRef,
        lastAudioRecoverySourceRef,
        pendingResumeTimeRef,
        setIsLyricsLoading,
        setLyrics,
        shouldAutoPlayRef,
    ]);

    const clearMainPlaybackContext = useCallback(() => {
        if (audioRef.current) {
            audioRef.current.pause();
            audioRef.current.currentTime = 0;
        }

        mainPlaybackSnapshotRef.current = null;
        lastKnownMainSongRef.current = null;
        lastKnownMainQueueRef.current = [];
        clearPlaybackSurface();
    }, [audioRef, clearPlaybackSurface]);

    const clearPersistedStagePlaybackCache = useCallback(async () => {
        const cachedLastSong = await getFromCache<SongResult>('last_song');
        const cachedLastQueue = await getFromCache<SongResult[]>('last_queue');
        const tasks: Promise<void>[] = [];

        if (isStagePlaybackSong(cachedLastSong)) {
            tasks.push(removeFromCache('last_song'));
        }

        if (cachedLastQueue?.some(queuedSong => isStagePlaybackSong(queuedSong))) {
            const sanitizedQueue = cachedLastQueue.filter(queuedSong => !isStagePlaybackSong(queuedSong));
            tasks.push(
                sanitizedQueue.length > 0
                    ? saveToCache('last_queue', sanitizedQueue)
                    : removeFromCache('last_queue'),
            );
        }

        if (tasks.length > 0) {
            await Promise.all(tasks);
        }
    }, []);

    useEffect(() => {
        if (activePlaybackContext === 'main') {
            mainPlaybackSnapshotRef.current = buildPlaybackSnapshot();
            lastKnownMainSongRef.current = currentSong;
            lastKnownMainQueueRef.current = playQueue;
        } else {
            stagePlaybackSnapshotRef.current = buildPlaybackSnapshot();
        }
    }, [activePlaybackContext, buildPlaybackSnapshot, currentSong, playQueue]);

    return {
        mainPlaybackSnapshotRef,
        stagePlaybackSnapshotRef,
        buildPlaybackSnapshot,
        applyPlaybackSnapshot,
        clearPlaybackSurface,
        clearMainPlaybackContext,
        clearPersistedStagePlaybackCache,
    };
}
