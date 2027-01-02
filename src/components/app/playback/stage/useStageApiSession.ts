import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { LyricParserFactory } from '../../../../utils/lyrics/LyricParserFactory';
import { findLatestActiveLineIndex, hasRenderableLyrics } from '../../../../utils/appPlaybackHelpers';
import {
    buildStageEntryKey,
    getStageLyricsSessionTimeline,
    latestStageLyricsClock,
    stageLyricsClockTimeSec,
    withLatestStageLyricsClock,
} from '../../../../utils/appStageHelpers';
import { getPlaybackSongKey } from '../../../../utils/appPlaybackGuards';
import { getElectronBridgeWithMethods, getElectronMethod } from '../../../../platform/runtime';
import { PlayerState } from '../../../../types';
import type {
    LyricData,
    SongResult,
    StageLyricsClockUpdate,
    StageLyricsSession,
    StageMediaSession,
    StageSource,
    StageStatus,
} from '../../../../types';
import type { PlaybackSnapshot, StageLyricsClockState } from '../../../../types/appPlayback';
import { setStatusMessage as setStatusMsg } from '../../../../stores/useStatusMessageStore';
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
import { askForSong, askedSongKeyRef, makeSongCurrent, showSong } from '../currentSong';
import { supplyLyricsAfterEmptyLoad } from '../createLyricsSetter';

// src/components/app/playback/stage/useStageApiSession.ts
// Manages Electron Stage API status/clock IPC listeners, media/lyrics session loading, and synthetic lyrics clock state.

type SetState<T> = Dispatch<SetStateAction<T>>;

export type StageLoadPlaybackOptions = {
    autoplay?: boolean;
    resumeTime?: number;
    playerState?: PlayerState;
};

export type UseStageApiSessionParams = {
    isElectronWindow: boolean;
    fallbackStageSource: StageSource | null;
    shouldAutoPlayRef: RefObject<boolean>;
    pendingResumeTimeRef: RefObject<number | null>;
    stagePlaybackSnapshotRef: RefObject<PlaybackSnapshot | null>;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
    clearPlaybackSurface: () => void;
};

const EMPTY_STAGE_ENTRY_KEY = '__empty-stage-entry__';

const buildStagePlaybackSong = (session: StageMediaSession): SongResult => ({
    id: -Math.max(1, Math.floor(session.updatedAt || Date.now())),
    name: session.title || 'Stage Session',
    artists: [{ id: 0, name: session.artist || 'Stage' }],
    album: { id: 0, name: session.album || 'Stage', coverUrl: session.coverArtUrl || session.coverUrl || undefined },
    durationMs: Math.max(0, Math.floor(session.durationMs || 0)),
    sourceType: 'cloud',
    isStage: true,
    sourceRef: { kind: 'stage', mediaId: session.id },
    stageData: session,
} as SongResult);

const buildStageLyricsPlaybackSong = (session: StageLyricsSession, lyricData: LyricData | null, durationSec: number): SongResult => ({
    id: -Math.max(1, Math.floor(session.updatedAt || Date.now())),
    name: session.title || lyricData?.title || 'Stage Lyrics',
    artists: [{ id: 0, name: session.artist || lyricData?.artist || 'Stage' }],
    album: { id: 0, name: session.album || 'Stage', coverUrl: session.coverUrl || undefined },
    durationMs: Math.max(0, Math.floor(durationSec * 1000)),
    sourceType: 'cloud',
    isStage: true,
    sourceRef: { kind: 'stage', mediaId: String(session.updatedAt) },
    stageData: session,
} as SongResult);

export function useStageApiSession({
    isElectronWindow,
    fallbackStageSource,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    stagePlaybackSnapshotRef,
    setLyrics,
    setIsLyricsLoading,
    clearPlaybackSurface,
}: UseStageApiSessionParams) {
    const { t } = useTranslation();
    const activePlaybackContext = usePlaybackStore(state => state.activePlaybackContext);

    const [stageStatus, setStageStatus] = useState<StageStatus | null>(null);

    const lastLoadedStageEntryKeyRef = useRef<string | null>(null);
    // The newest POST /stage/lyrics/clock, and which lyrics session was loaded last (its updatedAt).
    const stageLyricsClockUpdateRef = useRef<StageLyricsClockUpdate | null>(null);
    const loadedStageLyricsSessionRef = useRef<number | null>(null);
    const stageLyricsLoadIdRef = useRef(0);
    // The loaded lyrics session runs on an external clock with no length: its end of 0 means unbounded.
    const stageLyricsOpenEndedRef = useRef(false);
    const stageLyricsClockRef = useRef<StageLyricsClockState>({
        startTimeSec: 0,
        endTimeSec: 0,
        baseTimeSec: 0,
        startedAtMs: null,
    });

    const stageActiveEntryKind = stageStatus?.activeEntryKind ?? null;
    const stageLyricsSession = stageStatus?.lyricsSession ?? null;
    const stageMediaSession = stageStatus?.mediaSession ?? null;
    const stageSource: StageSource | null = isElectronWindow
        ? (stageStatus?.modeEnabled ? (stageStatus.source ?? 'stage-api') : null)
        : fallbackStageSource;

    const resetStageLyricsClock = useCallback(() => {
        stageLyricsOpenEndedRef.current = false;
        stageLyricsClockRef.current = {
            startTimeSec: 0,
            endTimeSec: 0,
            baseTimeSec: 0,
            startedAtMs: null,
        };
    }, []);

    const syncStageLyricsClock = useCallback((timeSec: number, endTimeSec: number, nextPlayerState: PlayerState, startTimeSec = 0) => {
        const safeStartTime = Math.max(0, startTimeSec);
        // An end of 0 on an external player's clock with no length given is none: it runs on unbounded.
        const safeEndTime = endTimeSec > 0
            ? Math.max(safeStartTime, endTimeSec)
            : stageLyricsOpenEndedRef.current ? Number.POSITIVE_INFINITY : safeStartTime;
        const safeTime = Math.min(Math.max(timeSec, safeStartTime), safeEndTime);

        stageLyricsClockRef.current = {
            startTimeSec: safeStartTime,
            endTimeSec: safeEndTime,
            baseTimeSec: safeTime,
            startedAtMs: nextPlayerState === PlayerState.PLAYING ? performance.now() : null,
        };
    }, []);

    const getSyntheticStageLyricsTime = useCallback((nowMs = performance.now()) => {
        const clock = stageLyricsClockRef.current;
        if (clock.startedAtMs === null) {
            return Math.min(Math.max(clock.baseTimeSec, clock.startTimeSec), clock.endTimeSec);
        }

        const elapsedSeconds = Math.max(0, (nowMs - clock.startedAtMs) / 1000);
        return Math.min(Math.max(clock.baseTimeSec + elapsedSeconds, clock.startTimeSec), clock.endTimeSec);
    }, []);

    const loadStageSessionIntoPlayback = useCallback(async (session: StageMediaSession | null, options: StageLoadPlaybackOptions = {}) => {
        // A lyrics push still being parsed is overtaken by this one.
        const loadId = stageLyricsLoadIdRef.current + 1;
        stageLyricsLoadIdRef.current = loadId;
        if (!session) {
            resetStageLyricsClock();
            clearPlaybackSurface();
            return;
        }

        resetStageLyricsClock();
        const stageSong = buildStagePlaybackSong(session);
        askForSong(stageSong);
        setIsLyricsLoading(false);
        let parsedLyrics: LyricData | null = null;
        if (session.lyricsText?.trim()) {
            try {
                parsedLyrics = await LyricParserFactory.parse({
                    type: 'local',
                    lrcContent: session.lyricsText,
                    formatHint: session.lyricsFormat || undefined,
                });
            } catch (error) {
                console.warn('[Stage] Failed to parse stage lyrics', error);
            }
        }
        if (stageLyricsLoadIdRef.current !== loadId || askedSongKeyRef.current !== getPlaybackSongKey(stageSong)) {
            return;
        }
        showSong(stageSong);
        setLyrics(parsedLyrics);
        setCachedCoverUrl(session.coverArtUrl || session.coverUrl || null);
        setAudioSrc(session.audioSrc);
        setPlayQueue([]);
        setIsFmMode(false);
        pendingResumeTimeRef.current = typeof options.resumeTime === 'number'
            ? Math.max(0, options.resumeTime)
            : null;
        shouldAutoPlayRef.current = options.playerState === PlayerState.PLAYING || (options.autoplay ?? true);
        setPlayerState(options.playerState ?? PlayerState.IDLE);
        setCurrentLineIndex(-1);
        currentTime.set(typeof options.resumeTime === 'number' ? Math.max(0, options.resumeTime) : 0);
        setDuration(Math.max(0, (session.durationMs || 0) / 1000));
        // The session's lyrics are loaded; a song still asked for that has none may get some from a mod.
        if (askedSongKeyRef.current === getPlaybackSongKey(stageSong)) supplyLyricsAfterEmptyLoad();
    }, [
        clearPlaybackSurface,
        pendingResumeTimeRef,
        resetStageLyricsClock,
        setIsLyricsLoading,
        setLyrics,
        shouldAutoPlayRef,
    ]);

    const loadStageLyricsIntoPlayback = useCallback(async (
        pushedSession: StageLyricsSession | null,
        options: StageLoadPlaybackOptions = {},
    ) => {
        let session = pushedSession;
        if (!session) {
            stageLyricsLoadIdRef.current += 1;
            loadedStageLyricsSessionRef.current = null;
            resetStageLyricsClock();
            clearPlaybackSurface();
            return;
        }

        // A later push overtakes this one while its lyrics are parsed.
        const loadId = stageLyricsLoadIdRef.current + 1;
        stageLyricsLoadIdRef.current = loadId;

        let parsedLyrics: LyricData | null = null;
        if (session.lyricSource) {
            try {
                parsedLyrics = await LyricParserFactory.parse(session.lyricSource as never);
            } catch (error) {
                console.warn('[Stage] Failed to parse stage lyrics session', error);
            }
        }
        if (stageLyricsLoadIdRef.current !== loadId) return;
        // A clock (and a length) sent since the push, also while the lyrics were parsed.
        session = withLatestStageLyricsClock(session, stageLyricsClockUpdateRef.current);

        const renderableLyrics = hasRenderableLyrics(parsedLyrics) ? parsedLyrics : null;
        // A session that says which track it is (an external player's: a clock, a length or a cover,
        // or no lyrics sent at all) is shown without lyrics; lyrics alone that cannot be read are an error.
        const showsTrack = Boolean(session.clock || session.durationMs || session.coverUrl || !session.lyricSource);
        if (!renderableLyrics && !showsTrack) {
            resetStageLyricsClock();
            clearPlaybackSurface();
            setStatusMsg({ type: 'error', text: t('status.playbackError') });
            return;
        }

        const { startTimeSec, endTimeSec, durationSec } = getStageLyricsSessionTimeline(session, renderableLyrics);
        // An external player's clock says where and whether it plays.
        const clock = session.clock ?? null;
        const nextPlayerState = clock
            ? (clock.paused ? PlayerState.PAUSED : PlayerState.PLAYING)
            : options.playerState ?? ((options.autoplay ?? true) ? PlayerState.PLAYING : PlayerState.PAUSED);
        const unclampedTime = clock ? stageLyricsClockTimeSec(clock) : options.resumeTime ?? startTimeSec;
        const initialTime = endTimeSec > 0 ? Math.min(unclampedTime, endTimeSec) : unclampedTime;
        const nextLineIndex = renderableLyrics ? findLatestActiveLineIndex(renderableLyrics.lines, initialTime) : -1;
        const stageSong = buildStageLyricsPlaybackSong(session, renderableLyrics, durationSec);

        clearPlaybackSurface();
        shouldAutoPlayRef.current = false;
        pendingResumeTimeRef.current = null;
        makeSongCurrent(stageSong);
        loadedStageLyricsSessionRef.current = session.updatedAt;
        setCachedCoverUrl(session.coverUrl || null);
        setAudioSrc(null);
        setPlayQueue([]);
        setIsFmMode(false);
        setIsLyricsLoading(false);
        setLyrics(renderableLyrics);
        currentTime.set(initialTime);
        setCurrentLineIndex(nextLineIndex);
        setDuration(durationSec);
        setPlayerState(nextPlayerState);
        stageLyricsOpenEndedRef.current = Boolean(clock) && endTimeSec <= 0;
        syncStageLyricsClock(initialTime, endTimeSec, nextPlayerState, startTimeSec);
        // Lines that only say "instrumental" are set as none. Nothing was awaited since the song
        // became current, so it still is; a mod may supply lyrics for it.
        supplyLyricsAfterEmptyLoad();
    }, [
        clearPlaybackSurface,
        pendingResumeTimeRef,
        resetStageLyricsClock,
        setIsLyricsLoading,
        setLyrics,
        shouldAutoPlayRef,
        syncStageLyricsClock,
        t,
    ]);

    useEffect(() => {
        const electron = getElectronBridgeWithMethods('getStageStatus');
        if (!electron) {
            return;
        }

        let disposed = false;

        const syncStageStatus = (nextStatus: StageStatus) => {
            if (!disposed) {
                setStageStatus(nextStatus);
            }
        };

        electron.getStageStatus().then(syncStageStatus).catch((error: unknown) => {
            console.warn('[Stage] Failed to load stage status', error);
        });

        const unsubscribeUpdated = electron.onStageSessionUpdated(syncStageStatus);
        const unsubscribeCleared = electron.onStageSessionCleared(syncStageStatus);

        return () => {
            disposed = true;
            unsubscribeUpdated();
            unsubscribeCleared();
        };
    }, []);

    // POST /stage/lyrics/clock: an external player played, paused, sought or drifted. Only the clock
    // of the lyrics session on screen moves; the session is not loaded again. Kept for a session not
    // loaded yet too: it starts from the newest clock (latestStageLyricsClock).
    useEffect(() => {
        const onStageLyricsClockUpdated = getElectronMethod('onStageLyricsClockUpdated');
        if (!onStageLyricsClockUpdated) {
            return;
        }

        return onStageLyricsClockUpdated((update) => {
            stageLyricsClockUpdateRef.current = update;
            // The session held here takes the clock and length too: a reload (back on the Stage, a
            // rebuilt window's handoff) starts from them, not from the clock of the push.
            setStageStatus(previous => (
                previous?.lyricsSession && previous.lyricsSession.updatedAt === update.sessionUpdatedAt
                    ? { ...previous, lyricsSession: withLatestStageLyricsClock(previous.lyricsSession, update) }
                    : previous
            ));
            if (activePlaybackContext !== 'stage' || stageActiveEntryKind !== 'lyrics') return;
            if (loadedStageLyricsSessionRef.current !== update.sessionUpdatedAt) return;

            const durationSec = update.durationMs && update.durationMs > 0 ? update.durationMs / 1000 : 0;
            if (durationSec) stageLyricsOpenEndedRef.current = false;
            const endTimeSec = durationSec || stageLyricsClockRef.current.endTimeSec;
            const nextPlayerState = update.clock.paused ? PlayerState.PAUSED : PlayerState.PLAYING;
            const reportedTime = stageLyricsClockTimeSec(update.clock);
            const nextTime = Number.isFinite(endTimeSec) && endTimeSec > 0 ? Math.min(reportedTime, endTimeSec) : reportedTime;
            syncStageLyricsClock(nextTime, endTimeSec, nextPlayerState, 0);
            currentTime.set(nextTime);
            setPlayerState(nextPlayerState);
            if (durationSec) setDuration(durationSec);
        });
    }, [activePlaybackContext, stageActiveEntryKind, syncStageLyricsClock]);

    useEffect(() => {
        if (stageSource === 'now-playing') {
            lastLoadedStageEntryKeyRef.current = null;
            stagePlaybackSnapshotRef.current = null;
            return;
        }

        const nextStageEntryKey = buildStageEntryKey(stageActiveEntryKind, stageLyricsSession, stageMediaSession);
        if (!nextStageEntryKey) {
            if (lastLoadedStageEntryKeyRef.current === EMPTY_STAGE_ENTRY_KEY) {
                return;
            }
            lastLoadedStageEntryKeyRef.current = EMPTY_STAGE_ENTRY_KEY;
            if (activePlaybackContext === 'stage') {
                void loadStageSessionIntoPlayback(null);
            } else {
                stagePlaybackSnapshotRef.current = null;
            }
            return;
        }

        if (activePlaybackContext === 'stage') {
            if (lastLoadedStageEntryKeyRef.current === nextStageEntryKey) {
                return;
            }
            lastLoadedStageEntryKeyRef.current = nextStageEntryKey;
            if (stageActiveEntryKind === 'lyrics') {
                void loadStageLyricsIntoPlayback(stageLyricsSession, { autoplay: true });
            } else {
                void loadStageSessionIntoPlayback(stageMediaSession, { autoplay: true });
            }
            return;
        }

        lastLoadedStageEntryKeyRef.current = nextStageEntryKey;
        stagePlaybackSnapshotRef.current = null;
    }, [
        activePlaybackContext,
        loadStageLyricsIntoPlayback,
        loadStageSessionIntoPlayback,
        stageActiveEntryKind,
        stageLyricsSession,
        stageMediaSession,
        stagePlaybackSnapshotRef,
        stageSource,
    ]);

    const activateStageApiEntry = useCallback(async (
        applyPlaybackSnapshot: (snapshot: PlaybackSnapshot | null) => void,
    ): Promise<string | null> => {
        const savedStageSnapshot = stagePlaybackSnapshotRef.current;
        const savedStageEntryKey = lastLoadedStageEntryKeyRef.current;
        const nextStageEntryKey = buildStageEntryKey(stageActiveEntryKind, stageLyricsSession, stageMediaSession);

        // An external player's session ran on while away: it is loaded again from its newest clock, not resumed from the snapshot.
        const followsExternalClock = stageActiveEntryKind === 'lyrics' && Boolean(stageLyricsSession && latestStageLyricsClock(stageLyricsSession, stageLyricsClockUpdateRef.current));
        if (savedStageSnapshot && savedStageEntryKey && savedStageEntryKey === nextStageEntryKey && !followsExternalClock) {
            applyPlaybackSnapshot(savedStageSnapshot);
            if (stageActiveEntryKind === 'lyrics') {
                syncStageLyricsClock(
                    savedStageSnapshot.currentTime,
                    savedStageSnapshot.duration,
                    savedStageSnapshot.playerState,
                    stageLyricsClockRef.current.startTimeSec,
                );
            }
        } else if (stageActiveEntryKind === 'lyrics') {
            void loadStageLyricsIntoPlayback(stageLyricsSession, { autoplay: true });
        } else if (stageActiveEntryKind === 'media') {
            await loadStageSessionIntoPlayback(stageMediaSession, { autoplay: Boolean(stageMediaSession) });
        } else {
            await loadStageSessionIntoPlayback(null);
        }

        return nextStageEntryKey;
    }, [
        loadStageLyricsIntoPlayback,
        loadStageSessionIntoPlayback,
        stageActiveEntryKind,
        stageLyricsSession,
        stageMediaSession,
        stagePlaybackSnapshotRef,
        syncStageLyricsClock,
    ]);

    const cancelPendingStageLoad = useCallback(() => {
        // A lyrics push still being parsed is not applied once the Stage is left.
        stageLyricsLoadIdRef.current += 1;
    }, []);

    const clearStageEntryKey = useCallback(() => {
        lastLoadedStageEntryKeyRef.current = null;
    }, []);

    return {
        stageStatus,
        setStageStatus,
        stageSource,
        stageActiveEntryKind,
        stageLyricsSession,
        stageMediaSession,
        stageLyricsClockRef,
        syncStageLyricsClock,
        getSyntheticStageLyricsTime,
        loadStageSessionIntoPlayback,
        loadStageLyricsIntoPlayback,
        activateStageApiEntry,
        cancelPendingStageLoad,
        clearStageEntryKey,
    };
}
