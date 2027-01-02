import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { LyricParserFactory } from '../../../../utils/lyrics/LyricParserFactory';
import { NowPlayingProvider } from '../../../../services/nowPlayingProvider';
import { findLatestActiveLineIndex, hasRenderableLyrics } from '../../../../utils/appPlaybackHelpers';
import { getStageLyricsTimelineBounds } from '../../../../utils/appStageHelpers';
import {
    buildNowPlayingContentLoadKey,
    clampNowPlayingTimeSec,
    NOW_PLAYING_PROGRESS_POLL_INTERVAL_MS,
    NOW_PLAYING_PROGRESS_QUERY_URL,
    parseNowPlayingProgressResponseMs,
    resolveNowPlayingAnchorTime,
    shouldApplyNowPlayingProgressCorrection,
} from '../../../../utils/nowPlayingClock';
import { buildNowPlayingLyricSource } from '../../../../utils/lyrics/nowPlayingSource';
import { PlayerState } from '../../../../types';
import type {
    LyricData,
    NowPlayingConnectionStatus,
    NowPlayingLyricPayload,
    NowPlayingTrackSnapshot,
    SongResult,
    StageLyricsSession,
    StageSource,
} from '../../../../types';
import type { NowPlayingClockState, PlaybackSnapshot, WindowPlaybackHandoff } from '../../../../types/appPlayback';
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
import { makeSongCurrent } from '../currentSong';
import { supplyLyricsAfterEmptyLoad } from '../createLyricsSetter';

// src/components/app/playback/stage/useNowPlayingStageSource.ts
// Manages NowPlayingProvider lifecycle, precise progress polling, drift calibration, lyrics loading, and debug state.

type SetState<T> = Dispatch<SetStateAction<T>>;

export type NowPlayingDebugInfo = {
    lastQuerySource: 'idle' | 'progress' | 'pause-boundary' | 'resume-boundary' | 'poll';
    lastQueryStatus: 'idle' | 'pending' | 'applied' | 'skipped' | 'failed';
    lastResponseProgressMs: number | null;
    lastResponseRttMs: number | null;
    lastCandidateTimeSec: number | null;
    lastDisplayTimeSec: number | null;
    lastDriftSec: number | null;
    lastError: string | null;
};

export type UseNowPlayingStageSourceParams = {
    isDev: boolean;
    stageSource: StageSource | null;
    shouldAutoPlayRef: RefObject<boolean>;
    pendingResumeTimeRef: RefObject<number | null>;
    setLyrics: (nextLyrics: LyricData | null) => void;
    setIsLyricsLoading: SetState<boolean>;
};

const INITIAL_NOW_PLAYING_DEBUG_INFO: NowPlayingDebugInfo = {
    lastQuerySource: 'idle',
    lastQueryStatus: 'idle',
    lastResponseProgressMs: null,
    lastResponseRttMs: null,
    lastCandidateTimeSec: null,
    lastDisplayTimeSec: null,
    lastDriftSec: null,
    lastError: null,
};

const buildNowPlayingLyricsSession = (
    track: NowPlayingTrackSnapshot | null,
    payload: NowPlayingLyricPayload,
): StageLyricsSession | null => {
    const lyricSource = buildNowPlayingLyricSource(payload);
    if (!lyricSource) {
        return null;
    }

    return {
        title: track?.title || payload.title || 'Now Playing',
        artist: track?.artist || payload.artist || 'Now Playing',
        album: track?.album || undefined,
        lyricSource,
        updatedAt: Date.now(),
    };
};

export function useNowPlayingStageSource({
    isDev,
    stageSource,
    shouldAutoPlayRef,
    pendingResumeTimeRef,
    setLyrics,
    setIsLyricsLoading,
}: UseNowPlayingStageSourceParams) {
    const activePlaybackContext = usePlaybackStore(state => state.activePlaybackContext);
    const lyrics = usePlaybackStore(state => state.lyrics);
    const currentLineIndex = usePlaybackStore(state => state.currentLineIndex);

    const [nowPlayingConnectionStatus, setNowPlayingConnectionStatus] = useState<NowPlayingConnectionStatus>('disabled');
    const [nowPlayingTrack, setNowPlayingTrack] = useState<NowPlayingTrackSnapshot | null>(null);
    const [nowPlayingLyricPayload, setNowPlayingLyricPayload] = useState<NowPlayingLyricPayload | null>(null);
    const [nowPlayingProgressMs, setNowPlayingProgressMs] = useState(0);
    const [nowPlayingProgressQuality, setNowPlayingProgressQuality] = useState<'precise' | 'coarse'>('coarse');
    const [nowPlayingPaused, setNowPlayingPaused] = useState(true);
    const [nowPlayingDebugInfo, setNowPlayingDebugInfo] = useState<NowPlayingDebugInfo>(INITIAL_NOW_PLAYING_DEBUG_INFO);

    const nowPlayingClockRef = useRef<NowPlayingClockState>({
        baseTimeSec: 0,
        startedAtMs: null,
        durationSec: 0,
    });
    const nowPlayingProviderRef = useRef<NowPlayingProvider | null>(null);
    const nowPlayingContentLoadKeyRef = useRef<string | null>(null);
    const nowPlayingContentLoadRequestIdRef = useRef(0);
    const nowPlayingPreciseQueryRequestIdRef = useRef(0);
    const nowPlayingTrackRef = useRef<NowPlayingTrackSnapshot | null>(null);
    const nowPlayingLyricPayloadRef = useRef<NowPlayingLyricPayload | null>(null);
    const nowPlayingProgressMsRef = useRef(0);
    const nowPlayingProgressQualityRef = useRef<'precise' | 'coarse'>('coarse');
    const nowPlayingPausedRef = useRef(nowPlayingPaused);
    const applyNowPlayingPreciseAnchorRef = useRef<((
        progressMs: number,
        paused: boolean,
        options: { rttMs?: number; onlyIfDrifted?: boolean; source: NowPlayingDebugInfo['lastQuerySource']; }
    ) => boolean) | null>(null);
    const shouldPublishNowPlayingStateRef = useRef(false);
    const lastNowPlayingPauseStateRef = useRef(nowPlayingPaused);
    const currentLineIndexRef = useRef(currentLineIndex);

    // nowPlayingPausedRef is not mirrored from state here: it is the latest pause state from Now Playing,
    // written by the provider callback even while the state is not published (stage not entered yet).
    // Mirroring the stale state on every render overwrote that value, so entering the stage published the
    // default "paused" and the stage stayed paused until Now Playing reported another pause change.
    // Every setNowPlayingPaused call writes the ref first.
    currentLineIndexRef.current = currentLineIndex;

    const isNowPlayingStageActive = activePlaybackContext === 'stage' && stageSource === 'now-playing';
    const shouldPublishNowPlayingState = isDev || isNowPlayingStageActive;
    shouldPublishNowPlayingStateRef.current = shouldPublishNowPlayingState;

    const resetNowPlayingClock = useCallback(() => {
        nowPlayingClockRef.current = {
            baseTimeSec: 0,
            startedAtMs: null,
            durationSec: 0,
        };
    }, []);

    const syncNowPlayingClock = useCallback((progressSec: number, durationSec: number, paused: boolean) => {
        const safeDuration = Math.max(0, durationSec);
        if (isDev) {
            console.log('[NowPlaying][App] syncNowPlayingClock', {
                progressSec,
                durationSec,
                paused,
            });
        }
        nowPlayingClockRef.current = {
            baseTimeSec: Math.min(Math.max(progressSec, 0), safeDuration || progressSec),
            startedAtMs: paused ? null : performance.now(),
            durationSec: safeDuration,
        };
    }, [isDev]);

    const getNowPlayingDisplayTime = useCallback((nowMs = performance.now()) => {
        const clock = nowPlayingClockRef.current;
        if (clock.startedAtMs === null) {
            return Math.min(Math.max(clock.baseTimeSec, 0), clock.durationSec || clock.baseTimeSec);
        }

        const elapsedSeconds = Math.max(0, (nowMs - clock.startedAtMs) / 1000);
        const nextTime = clock.baseTimeSec + elapsedSeconds;
        return Math.min(Math.max(nextTime, 0), clock.durationSec || nextTime);
    }, []);

    const getNowPlayingDurationSec = useCallback(() => {
        return Math.max(0, (nowPlayingTrack?.durationMs ?? nowPlayingLyricPayload?.durationMs ?? 0) / 1000);
    }, [nowPlayingLyricPayload?.durationMs, nowPlayingTrack?.durationMs]);

    const updateNowPlayingDebugInfo = useCallback((
        nextValue:
            | NowPlayingDebugInfo
            | ((current: NowPlayingDebugInfo) => NowPlayingDebugInfo)
    ) => {
        if (!isDev) {
            return;
        }

        setNowPlayingDebugInfo(nextValue);
    }, [isDev]);

    const syncNowPlayingDisplaySurface = useCallback((timeSec: number, nextLyrics: LyricData | null = lyrics) => {
        const durationSec = getNowPlayingDurationSec();
        const safeTime = clampNowPlayingTimeSec(timeSec, durationSec || timeSec);
        currentTime.set(safeTime);

        if (nextLyrics) {
            const foundIndex = findLatestActiveLineIndex(nextLyrics.lines, safeTime);
            if (foundIndex !== currentLineIndexRef.current) {
                currentLineIndexRef.current = foundIndex;
                setCurrentLineIndex(foundIndex);
            }
        } else if (currentLineIndexRef.current !== -1) {
            currentLineIndexRef.current = -1;
            setCurrentLineIndex(-1);
        }
    }, [getNowPlayingDurationSec, lyrics]);

    const applyNowPlayingPreciseAnchor = useCallback((
        progressMs: number,
        paused: boolean,
        options: { rttMs?: number; onlyIfDrifted?: boolean; source: NowPlayingDebugInfo['lastQuerySource']; }
    ) => {
        const durationSec = getNowPlayingDurationSec();
        const candidateTimeSec = resolveNowPlayingAnchorTime({
            progressMs,
            rttMs: options.rttMs ?? 0,
            paused,
            durationSec: durationSec || undefined,
        });
        const displayTimeSec = getNowPlayingDisplayTime();
        const shouldApply = !options.onlyIfDrifted || shouldApplyNowPlayingProgressCorrection(displayTimeSec, candidateTimeSec);
        const driftSec = candidateTimeSec - displayTimeSec;

        updateNowPlayingDebugInfo({
            lastQuerySource: options.source,
            lastQueryStatus: shouldApply ? 'applied' : 'skipped',
            lastResponseProgressMs: progressMs,
            lastResponseRttMs: options.rttMs ?? 0,
            lastCandidateTimeSec: candidateTimeSec,
            lastDisplayTimeSec: displayTimeSec,
            lastDriftSec: driftSec,
            lastError: null,
        });

        if (!shouldApply) {
            return false;
        }

        if (isDev) {
            console.log('[NowPlaying][App] Progress correction APPLIED', {
                source: options.source,
                paused,
                progressMs,
                rttMs: options.rttMs ?? 0,
                driftSec,
            });
        }

        syncNowPlayingClock(candidateTimeSec, Math.max(durationSec, candidateTimeSec), paused);
        if (isNowPlayingStageActive) {
            syncNowPlayingDisplaySurface(candidateTimeSec);
        }
        return true;
    }, [
        getNowPlayingDisplayTime,
        getNowPlayingDurationSec,
        isDev,
        isNowPlayingStageActive,
        syncNowPlayingClock,
        syncNowPlayingDisplaySurface,
        updateNowPlayingDebugInfo,
    ]);
    applyNowPlayingPreciseAnchorRef.current = applyNowPlayingPreciseAnchor;

    const queryNowPlayingPreciseProgress = useCallback(async (
        paused: boolean,
        options: { onlyIfDrifted?: boolean; source: NowPlayingDebugInfo['lastQuerySource']; }
    ) => {
        const requestId = nowPlayingPreciseQueryRequestIdRef.current + 1;
        nowPlayingPreciseQueryRequestIdRef.current = requestId;
        const requestStartedAt = performance.now();
        updateNowPlayingDebugInfo(current => ({
            ...current,
            lastQuerySource: options.source,
            lastQueryStatus: 'pending',
            lastError: null,
        }));

        try {
            const response = await fetch(NOW_PLAYING_PROGRESS_QUERY_URL, { cache: 'no-store' });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const payload = await response.json() as { progress?: unknown };
            const responseAt = performance.now();
            const progressMs = parseNowPlayingProgressResponseMs(payload.progress);
            if (progressMs === null) {
                throw new Error('Missing progress value');
            }

            if (nowPlayingPreciseQueryRequestIdRef.current !== requestId) {
                return false;
            }

            return applyNowPlayingPreciseAnchor(progressMs, paused, {
                rttMs: responseAt - requestStartedAt,
                onlyIfDrifted: options.onlyIfDrifted,
                source: options.source,
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            updateNowPlayingDebugInfo(current => ({
                ...current,
                lastQuerySource: options.source,
                lastQueryStatus: 'failed',
                lastError: message,
            }));
            console.warn('[NowPlaying] Failed to query precise progress', {
                source: options.source,
                paused,
                error: message,
            });
            return false;
        }
    }, [applyNowPlayingPreciseAnchor, updateNowPlayingDebugInfo]);

    const loadNowPlayingIntoPlayback = useCallback(async (
        track: NowPlayingTrackSnapshot | null,
        lyricPayload: NowPlayingLyricPayload | null,
        requestId: number,
    ) => {
        const durationSec = Math.max(0, (track?.durationMs ?? lyricPayload?.durationMs ?? 0) / 1000);
        if (isDev) {
            console.log('[NowPlaying][App] loadNowPlayingIntoPlayback', {
                durationSec,
                requestId,
                nowPlayingTrack: track,
                nowPlayingLyricPayload: lyricPayload,
            });
        }

        const nextLyricsSession = lyricPayload
            ? buildNowPlayingLyricsSession(track, lyricPayload)
            : null;

        let parsedLyrics: LyricData | null = null;
        if (nextLyricsSession) {
            try {
                parsedLyrics = await LyricParserFactory.parse(nextLyricsSession.lyricSource as never);
            } catch (error) {
                console.warn('[NowPlaying] Failed to parse now playing lyrics', error);
            }
        }

        if (nowPlayingContentLoadRequestIdRef.current !== requestId) {
            return;
        }

        const renderableLyrics = hasRenderableLyrics(parsedLyrics) ? parsedLyrics : null;
        const fallbackTitle = track?.title || lyricPayload?.title || 'Now Playing';
        const fallbackArtist = track?.artist || lyricPayload?.artist || 'Now Playing';
        const fallbackAlbum = track?.album || '';
        const fallbackCoverUrl = track?.coverUrl || null;
        const resolvedDurationSec = durationSec || (renderableLyrics ? getStageLyricsTimelineBounds(renderableLyrics).endTimeSec : 0);
        const fallbackSong: SongResult | null = (track || lyricPayload) ? ({
            id: -Math.max(1, Math.floor(Date.now())),
            name: fallbackTitle,
            artists: [{ id: 0, name: fallbackArtist }],
            album: { id: 0, name: fallbackAlbum || 'Now Playing', coverUrl: fallbackCoverUrl || undefined },
            durationMs: Math.max(0, Math.floor(resolvedDurationSec * 1000)),
            sourceType: 'cloud',
            isStage: true,
            sourceRef: { kind: 'stage', mediaId: track?.id || `${fallbackTitle}|${fallbackArtist}` },
        } as SongResult) : null;

        shouldAutoPlayRef.current = false;
        pendingResumeTimeRef.current = null;
        makeSongCurrent(fallbackSong);
        setCachedCoverUrl(fallbackCoverUrl);
        setAudioSrc(null);
        setPlayQueue([]);
        setIsFmMode(false);
        setIsLyricsLoading(false);
        setLyrics(renderableLyrics);
        setDuration(resolvedDurationSec);

        const displayTimeSec = clampNowPlayingTimeSec(getNowPlayingDisplayTime(), resolvedDurationSec);
        if (isNowPlayingStageActive) {
            syncNowPlayingDisplaySurface(displayTimeSec, renderableLyrics);
        } else {
            const nextLineIndex = renderableLyrics ? findLatestActiveLineIndex(renderableLyrics.lines, displayTimeSec) : -1;
            if (nextLineIndex !== currentLineIndexRef.current) {
                currentLineIndexRef.current = nextLineIndex;
                setCurrentLineIndex(nextLineIndex);
            }
        }
        // This request is still the newest (checked after the parse); a track it left without lyrics
        // may get some from a mod.
        if (fallbackSong) supplyLyricsAfterEmptyLoad();
    }, [
        getNowPlayingDisplayTime,
        isDev,
        isNowPlayingStageActive,
        pendingResumeTimeRef,
        setIsLyricsLoading,
        setLyrics,
        shouldAutoPlayRef,
        syncNowPlayingDisplaySurface,
    ]);

    const restoreNowPlayingHandoff = useCallback(async (
        nextNowPlaying: WindowPlaybackHandoff['nowPlaying'],
        stageSnapshot: PlaybackSnapshot | null,
        onEmptyFallback: (snapshot: PlaybackSnapshot) => void,
    ): Promise<void> => {
        nowPlayingTrackRef.current = nextNowPlaying.track;
        nowPlayingLyricPayloadRef.current = nextNowPlaying.lyricPayload;
        nowPlayingPausedRef.current = nextNowPlaying.paused;
        nowPlayingProgressMsRef.current = Math.max(0, nextNowPlaying.progressMs);
        nowPlayingProgressQualityRef.current = nextNowPlaying.progressQuality;
        setNowPlayingTrack(nextNowPlaying.track);
        setNowPlayingLyricPayload(nextNowPlaying.lyricPayload);
        setNowPlayingPaused(nextNowPlaying.paused);
        setNowPlayingProgressMs(Math.max(0, nextNowPlaying.progressMs));
        setNowPlayingProgressQuality(nextNowPlaying.progressQuality);

        const durationSec = Math.max(
            0,
            (nextNowPlaying.track?.durationMs ?? nextNowPlaying.lyricPayload?.durationMs ?? 0) / 1000,
        );
        const fallbackDisplayTime = Math.max(0, nextNowPlaying.progressMs / 1000);
        const displayTimeSec = clampNowPlayingTimeSec(
            Number.isFinite(nextNowPlaying.displayTimeSec)
                ? nextNowPlaying.displayTimeSec
                : fallbackDisplayTime,
            durationSec || fallbackDisplayTime,
        );
        syncNowPlayingClock(displayTimeSec, Math.max(durationSec, displayTimeSec), nextNowPlaying.paused);
        currentTime.set(displayTimeSec);
        setDuration(Math.max(durationSec, stageSnapshot?.duration ?? 0, displayTimeSec));
        setPlayerState(nextNowPlaying.paused ? PlayerState.PAUSED : PlayerState.PLAYING);

        if (nextNowPlaying.track || nextNowPlaying.lyricPayload) {
            nowPlayingContentLoadKeyRef.current = null;
            const requestId = nowPlayingContentLoadRequestIdRef.current + 1;
            nowPlayingContentLoadRequestIdRef.current = requestId;
            await loadNowPlayingIntoPlayback(nextNowPlaying.track, nextNowPlaying.lyricPayload, requestId);
            syncNowPlayingDisplaySurface(displayTimeSec);
        } else if (stageSnapshot) {
            onEmptyFallback(stageSnapshot);
        }
    }, [loadNowPlayingIntoPlayback, syncNowPlayingClock, syncNowPlayingDisplaySurface]);

    const activateNowPlayingStage = useCallback((): boolean => {
        if (shouldPublishNowPlayingState) {
            setNowPlayingTrack(nowPlayingTrackRef.current);
            setNowPlayingLyricPayload(nowPlayingLyricPayloadRef.current);
            setNowPlayingPaused(nowPlayingPausedRef.current);
        }
        const hasContent = Boolean(nowPlayingTrackRef.current || nowPlayingLyricPayloadRef.current);
        if (hasContent) {
            const requestId = nowPlayingContentLoadRequestIdRef.current + 1;
            nowPlayingContentLoadRequestIdRef.current = requestId;
            void loadNowPlayingIntoPlayback(nowPlayingTrackRef.current, nowPlayingLyricPayloadRef.current, requestId);
        }
        return hasContent;
    }, [loadNowPlayingIntoPlayback, shouldPublishNowPlayingState]);

    useEffect(() => {
        if (stageSource !== 'now-playing') {
            nowPlayingProviderRef.current?.stop();
            nowPlayingProviderRef.current = null;
            nowPlayingContentLoadKeyRef.current = null;
            nowPlayingContentLoadRequestIdRef.current = 0;
            nowPlayingPreciseQueryRequestIdRef.current = 0;
            nowPlayingTrackRef.current = null;
            nowPlayingLyricPayloadRef.current = null;
            nowPlayingPausedRef.current = true;
            setNowPlayingConnectionStatus('disabled');
            setNowPlayingTrack(null);
            setNowPlayingLyricPayload(null);
            setNowPlayingProgressMs(0);
            setNowPlayingProgressQuality('coarse');
            setNowPlayingPaused(true);
            updateNowPlayingDebugInfo(INITIAL_NOW_PLAYING_DEBUG_INFO);
            resetNowPlayingClock();
            return;
        }

        const provider = new NowPlayingProvider({
            debug: isDev,
            onConnectionStatusChange: setNowPlayingConnectionStatus,
            onTrack: (track) => {
                nowPlayingTrackRef.current = track;
                if (shouldPublishNowPlayingStateRef.current) {
                    setNowPlayingTrack(track);
                }
            },
            onLyric: (lyric) => {
                nowPlayingLyricPayloadRef.current = lyric;
                if (shouldPublishNowPlayingStateRef.current) {
                    setNowPlayingLyricPayload(lyric);
                }
            },
            onPauseState: (isPaused) => {
                nowPlayingPausedRef.current = isPaused;
                if (shouldPublishNowPlayingStateRef.current) {
                    setNowPlayingPaused(isPaused);
                }
            },
            onProgress: ({ progressMs, quality }) => {
                nowPlayingProgressMsRef.current = progressMs;
                nowPlayingProgressQualityRef.current = quality;

                if (quality === 'precise') {
                    void applyNowPlayingPreciseAnchorRef.current?.(progressMs, nowPlayingPausedRef.current, {
                        onlyIfDrifted: true,
                        source: 'progress',
                    });
                }

                if (isDev) {
                    setNowPlayingProgressMs(progressMs);
                    setNowPlayingProgressQuality(quality);
                }
            },
        });

        nowPlayingProviderRef.current = provider;
        provider.start();

        return () => {
            provider.stop();
            if (nowPlayingProviderRef.current === provider) {
                nowPlayingProviderRef.current = null;
            }
        };
    }, [isDev, resetNowPlayingClock, stageSource, updateNowPlayingDebugInfo]);

    useEffect(() => {
        if (stageSource !== 'now-playing' || !shouldPublishNowPlayingState) {
            return;
        }

        setNowPlayingTrack(nowPlayingTrackRef.current);
        setNowPlayingLyricPayload(nowPlayingLyricPayloadRef.current);
        setNowPlayingPaused(nowPlayingPausedRef.current);

        if (isDev) {
            setNowPlayingProgressMs(nowPlayingProgressMsRef.current);
            setNowPlayingProgressQuality(nowPlayingProgressQualityRef.current);
        }
    }, [isDev, shouldPublishNowPlayingState, stageSource]);

    useEffect(() => {
        if (stageSource !== 'now-playing' || activePlaybackContext !== 'stage') {
            return;
        }

        const nextContentLoadKey = buildNowPlayingContentLoadKey(nowPlayingTrack, nowPlayingLyricPayload);
        if (!nextContentLoadKey || nowPlayingContentLoadKeyRef.current === nextContentLoadKey) {
            return;
        }

        nowPlayingContentLoadKeyRef.current = nextContentLoadKey;
        const requestId = nowPlayingContentLoadRequestIdRef.current + 1;
        nowPlayingContentLoadRequestIdRef.current = requestId;
        void loadNowPlayingIntoPlayback(nowPlayingTrack, nowPlayingLyricPayload, requestId);
    }, [
        activePlaybackContext,
        loadNowPlayingIntoPlayback,
        nowPlayingLyricPayload,
        nowPlayingTrack,
        stageSource,
    ]);

    useEffect(() => {
        if (stageSource !== 'now-playing') {
            return;
        }

        const durationSec = getNowPlayingDurationSec();
        const displayTime = clampNowPlayingTimeSec(getNowPlayingDisplayTime(), durationSec || getNowPlayingDisplayTime());
        syncNowPlayingClock(displayTime, Math.max(durationSec, displayTime), nowPlayingPaused);

        if (isDev) {
            console.log('[NowPlaying][App] Syncing pause state into currentTime', {
                displayTime,
                nowPlayingPaused,
                durationSec,
            });
        }

        if (isNowPlayingStageActive) {
            syncNowPlayingDisplaySurface(displayTime);
        }
    }, [
        getNowPlayingDisplayTime,
        getNowPlayingDurationSec,
        isDev,
        isNowPlayingStageActive,
        nowPlayingLyricPayload,
        nowPlayingPaused,
        nowPlayingTrack,
        stageSource,
        syncNowPlayingClock,
        syncNowPlayingDisplaySurface,
    ]);

    useEffect(() => {
        if (stageSource !== 'now-playing') {
            lastNowPlayingPauseStateRef.current = nowPlayingPaused;
            return;
        }

        const pauseStateChanged = lastNowPlayingPauseStateRef.current !== nowPlayingPaused;
        lastNowPlayingPauseStateRef.current = nowPlayingPaused;
        if (!pauseStateChanged) {
            return;
        }

        if (!nowPlayingTrack && !nowPlayingLyricPayload && nowPlayingProgressMsRef.current === 0) {
            return;
        }

        void queryNowPlayingPreciseProgress(nowPlayingPaused, {
            source: nowPlayingPaused ? 'pause-boundary' : 'resume-boundary',
        });
    }, [
        nowPlayingLyricPayload,
        nowPlayingPaused,
        nowPlayingTrack,
        queryNowPlayingPreciseProgress,
        stageSource,
    ]);

    useEffect(() => {
        if (!isNowPlayingStageActive || nowPlayingPaused) {
            return;
        }

        const intervalId = window.setInterval(() => {
            void queryNowPlayingPreciseProgress(false, { onlyIfDrifted: true, source: 'poll' });
        }, NOW_PLAYING_PROGRESS_POLL_INTERVAL_MS);

        return () => {
            window.clearInterval(intervalId);
        };
    }, [isNowPlayingStageActive, nowPlayingPaused, queryNowPlayingPreciseProgress]);

    useEffect(() => {
        if (activePlaybackContext === 'stage' && stageSource === 'now-playing') {
            return;
        }

        nowPlayingContentLoadRequestIdRef.current += 1;
        nowPlayingPreciseQueryRequestIdRef.current += 1;
    }, [activePlaybackContext, stageSource]);

    useEffect(() => {
        if (!isNowPlayingStageActive) {
            return;
        }

        const nextPlayerState = nowPlayingPaused ? PlayerState.PAUSED : PlayerState.PLAYING;
        setPlayerState(current => current === nextPlayerState ? current : nextPlayerState);
    }, [isNowPlayingStageActive, nowPlayingPaused]);

    return {
        nowPlayingConnectionStatus,
        nowPlayingTrack,
        nowPlayingLyricPayload,
        nowPlayingProgressMs,
        nowPlayingProgressQuality,
        nowPlayingPaused,
        nowPlayingDebugInfo,
        isNowPlayingStageActive,
        resetNowPlayingClock,
        syncNowPlayingClock,
        getNowPlayingDisplayTime,
        applyNowPlayingPreciseAnchor,
        queryNowPlayingPreciseProgress,
        restoreNowPlayingHandoff,
        activateNowPlayingStage,
    };
}
