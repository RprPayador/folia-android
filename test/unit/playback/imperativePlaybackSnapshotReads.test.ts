// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type LyricData, type SongResult } from '@/types';
import type { WindowPlaybackHandoff } from '@/types/appPlayback';

// test/unit/playback/imperativePlaybackSnapshotReads.test.ts
// Verifies render isolation on high-frequency currentLineIndex changes and accurate imperative snapshot capture/restore
// across useStageSnapshotBridge, useNowPlayingStageSource, and useElectronWindowPlaybackHandoff.

vi.mock('@/services/db', () => ({
    getFromCache: vi.fn(async () => null),
    saveToCache: vi.fn(async () => undefined),
    removeFromCache: vi.fn(async () => undefined),
}));

vi.mock('@/services/nowPlayingProvider', () => ({
    NowPlayingProvider: vi.fn(function MockNowPlayingProvider() {
        return { start: vi.fn(), stop: vi.fn() };
    }),
}));

vi.mock('@/utils/lyrics/LyricParserFactory', () => ({
    LyricParserFactory: { parse: vi.fn(async () => null) },
}));

vi.mock('@/components/app/playback/restore/restorePlaybackSource', () => ({
    restorePlaybackSourceForSong: vi.fn(async () => 'restored'),
}));

vi.mock('@/services/onlineMusic/sourceReadiness', () => ({
    builtinSourcesSettled: vi.fn(async () => undefined),
    sourceRegistered: vi.fn(async () => undefined),
}));

vi.mock('@/services/onlineMusic/externalPlayback', () => ({
    adoptExternalPlayback: vi.fn(async () => true),
    getExternalPosition: vi.fn(() => 0),
    getExternalSong: vi.fn(() => null),
    handOverExternalPlayback: vi.fn(),
    handOverExternalPlaybackDuringRestore: vi.fn(),
    isExternalPlaybackSounding: vi.fn(() => false),
    isExternalRoute: vi.fn(() => false),
    pauseExternalPlayback: vi.fn(() => true),
    reclaimExternalPlayback: vi.fn(),
    releaseUnclaimedExternalTrack: vi.fn(),
    restartSurfaceAfterHandoff: vi.fn(async () => true),
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        canPlayExternally: vi.fn(() => false),
        playsOnSurface: vi.fn(() => false),
    },
}));

vi.mock('@/services/hifi/hifiPlayback', () => ({
    getHifiPosition: vi.fn(() => 0),
    installHifiPlayback: vi.fn(),
    isHifiRoute: vi.fn(() => false),
    releaseUnclaimedHifiTrack: vi.fn(() => false),
}));

vi.mock('@/services/hifi/hifiEngine', () => ({
    hifiEngine: { getSnapshot: vi.fn(async () => null) },
}));

const { useStageSnapshotBridge } = await import('@/components/app/playback/stage/useStageSnapshotBridge');
const { useNowPlayingStageSource } = await import('@/components/app/playback/stage/useNowPlayingStageSource');
const { useElectronWindowPlaybackHandoff } = await import('@/components/app/playback/restore/useElectronWindowPlaybackHandoff');
const {
    setActivePlaybackContext,
    setCurrentLineIndex,
    usePlaybackStore,
} = await import('@/stores/usePlaybackStore');
const { currentTime } = await import('@/stores/motionSignals');
const { askForSong, makeSongCurrent } = await import('@/components/app/playback/currentSong');

const sampleLyrics: LyricData = {
    lines: [
        { fullText: 'line 0', startTime: 0, endTime: 5, words: [{ text: 'line 0', startTime: 0, endTime: 5 }] },
        { fullText: 'line 1', startTime: 5, endTime: 10, words: [{ text: 'line 1', startTime: 5, endTime: 10 }] },
        { fullText: 'line 2', startTime: 10, endTime: 15, words: [{ text: 'line 2', startTime: 10, endTime: 15 }] },
        { fullText: 'line 3', startTime: 15, endTime: 20, words: [{ text: 'line 3', startTime: 15, endTime: 20 }] },
    ],
};

const mainSong: SongResult = {
    id: 'main-track-1',
    name: 'Main Track',
    artists: [{ id: 1, name: 'Artist' }],
    album: { id: 1, name: 'Album' },
    durationMs: 200_000,
    sourceRef: { kind: 'online', providerId: 'bodian', mediaId: 'main-track-1' },
};

const stageSong = {
    id: -101,
    name: 'Stage Track',
    artists: [{ id: 0, name: 'Stage' }],
    album: { id: 0, name: 'Stage' },
    durationMs: 120_000,
    isStage: true,
    sourceRef: { kind: 'stage', mediaId: 'stage-track-1' },
} as SongResult;

const resetStore = () => {
    askForSong(null);
    makeSongCurrent(null);
    currentTime.set(0);
    usePlaybackStore.setState({
        activePlaybackContext: 'main',
        currentSong: null,
        lyrics: null,
        cachedCoverUrl: null,
        audioSrc: null,
        playQueue: [],
        isFmMode: false,
        playerState: PlayerState.IDLE,
        playbackRoute: 'web',
        duration: 0,
        currentLineIndex: -1,
    });
};

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

describe('imperative playback snapshot reads and render isolation', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        resetStore();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        delete (window as unknown as { electron?: unknown }).electron;
        resetStore();
        vi.restoreAllMocks();
    });

    describe('useStageSnapshotBridge', () => {
        it('does not re-render or rebuild mainPlaybackSnapshotRef on currentLineIndex changes, and captures/restores the latest line on switch', async () => {
            makeSongCurrent(mainSong);
            usePlaybackStore.setState({
                activePlaybackContext: 'main',
                currentSong: mainSong,
                lyrics: sampleLyrics,
                audioSrc: 'https://example.com/main.mp3',
                playQueue: [mainSong],
                playerState: PlayerState.PLAYING,
                duration: 200,
                currentLineIndex: 0,
            });
            currentTime.set(12.5);

            const audioRef = { current: { currentTime: 12.5 } as unknown as HTMLAudioElement };
            const blobUrlRef = { current: null as string | null };
            const shouldAutoPlayRef = { current: false };
            const pendingResumeTimeRef = { current: null as number | null };
            const lastAudioRecoverySourceRef = { current: null as string | null };
            const currentOnlineAudioUrlFetchedAtRef = { current: null as number | null };
            const setLyrics = vi.fn((nextLyrics: LyricData | null) => {
                usePlaybackStore.setState({ lyrics: nextLyrics });
            });
            const setIsLyricsLoading = vi.fn();

            let renderCount = 0;
            let latestBridge: ReturnType<typeof useStageSnapshotBridge> | null = null;

            const StageSnapshotBridgeHarness: React.FC = () => {
                renderCount += 1;
                latestBridge = useStageSnapshotBridge({
                    audioRef,
                    blobUrlRef,
                    shouldAutoPlayRef,
                    pendingResumeTimeRef,
                    lastAudioRecoverySourceRef,
                    currentOnlineAudioUrlFetchedAtRef,
                    setLyrics,
                    setIsLyricsLoading,
                });
                return null;
            };

            await act(async () => {
                root?.render(React.createElement(StageSnapshotBridgeHarness));
            });

            expect(renderCount).toBe(1);
            expect(latestBridge).not.toBeNull();
            const bridge = latestBridge as unknown as ReturnType<typeof useStageSnapshotBridge>;
            const initialBuildCallback = bridge.buildPlaybackSnapshot;
            const initialMainSnapshot = bridge.mainPlaybackSnapshotRef.current;
            expect(initialMainSnapshot).not.toBeNull();

            await act(async () => {
                setCurrentLineIndex(1);
                setCurrentLineIndex(2);
                setCurrentLineIndex(3);
            });

            expect(renderCount).toBe(1);
            expect(bridge.buildPlaybackSnapshot).toBe(initialBuildCallback);
            expect(bridge.mainPlaybackSnapshotRef.current).toBe(initialMainSnapshot);

            // Switch main -> stage: imperative buildPlaybackSnapshot captures latest line index 3
            const capturedMain = bridge.buildPlaybackSnapshot();
            expect(capturedMain).toMatchObject({
                currentSong: mainSong,
                playQueue: [mainSong],
                currentLineIndex: 3,
                currentTime: 12.5,
                playerState: PlayerState.PLAYING,
            });
            bridge.mainPlaybackSnapshotRef.current = capturedMain;

            await act(async () => {
                setActivePlaybackContext('stage');
                usePlaybackStore.setState({
                    currentSong: stageSong,
                    playQueue: [stageSong],
                    currentLineIndex: 0,
                    playerState: PlayerState.PAUSED,
                });
            });

            // Switch stage -> main and restore captured main snapshot
            await act(async () => {
                setActivePlaybackContext('main');
                bridge.applyPlaybackSnapshot(bridge.mainPlaybackSnapshotRef.current);
            });

            const restoredState = usePlaybackStore.getState();
            expect(restoredState.currentSong).toBe(mainSong);
            expect(restoredState.playQueue).toEqual([mainSong]);
            expect(restoredState.currentLineIndex).toBe(3);
            expect(restoredState.playerState).toBe(PlayerState.PLAYING);
            expect(currentTime.get()).toBeCloseTo(12.5, 2);
        });
    });

    describe('useNowPlayingStageSource', () => {
        it('does not re-render on currentLineIndex changes and deduplicates active Now Playing line updates', async () => {
            usePlaybackStore.setState({
                activePlaybackContext: 'main',
                lyrics: sampleLyrics,
                currentLineIndex: 0,
            });

            const shouldAutoPlayRef = { current: false };
            const pendingResumeTimeRef = { current: null as number | null };
            const setLyrics = vi.fn();
            const setIsLyricsLoading = vi.fn();

            let renderCount = 0;
            let latestSource: ReturnType<typeof useNowPlayingStageSource> | null = null;

            const NowPlayingStageSourceHarness: React.FC<{ stageSource: 'now-playing' | null }> = ({ stageSource }) => {
                renderCount += 1;
                latestSource = useNowPlayingStageSource({
                    isDev: false,
                    stageSource,
                    shouldAutoPlayRef,
                    pendingResumeTimeRef,
                    setLyrics,
                    setIsLyricsLoading,
                });
                return null;
            };

            await act(async () => {
                root?.render(React.createElement(NowPlayingStageSourceHarness, { stageSource: null }));
            });

            expect(renderCount).toBe(1);

            await act(async () => {
                setCurrentLineIndex(1);
                setCurrentLineIndex(2);
                setCurrentLineIndex(3);
            });

            expect(renderCount).toBe(1);

            // Enter Now Playing stage and verify line updates + deduplication
            await act(async () => {
                setActivePlaybackContext('stage');
                usePlaybackStore.setState({ lyrics: sampleLyrics, currentLineIndex: -1 });
                root?.render(React.createElement(NowPlayingStageSourceHarness, { stageSource: 'now-playing' }));
            });

            const source = latestSource as unknown as ReturnType<typeof useNowPlayingStageSource>;
            const observedLineIndexes: number[] = [];
            const unsubscribe = usePlaybackStore.subscribe((state, prevState) => {
                if (state.currentLineIndex !== prevState.currentLineIndex) {
                    observedLineIndexes.push(state.currentLineIndex);
                }
            });

            await act(async () => {
                source.syncNowPlayingClock(0, 120, true);
                source.applyNowPlayingPreciseAnchor(6_000, true, { onlyIfDrifted: false, source: 'poll' });
                // Same lyric line window (5s..10s): should not emit duplicate line update
                source.applyNowPlayingPreciseAnchor(7_500, true, { onlyIfDrifted: false, source: 'poll' });
                // Next lyric line window (10s..15s): should advance to line 2
                source.applyNowPlayingPreciseAnchor(12_000, true, { onlyIfDrifted: false, source: 'poll' });
            });

            unsubscribe();
            expect(usePlaybackStore.getState().currentLineIndex).toBe(2);
            expect(observedLineIndexes).toEqual([1, 2]);
        });
    });

    describe('useElectronWindowPlaybackHandoff', () => {
        it('does not re-render on currentLineIndex changes and captures/restores the latest currentLineIndex on handoff', async () => {
            makeSongCurrent(mainSong);
            usePlaybackStore.setState({
                activePlaybackContext: 'main',
                currentSong: mainSong,
                lyrics: sampleLyrics,
                audioSrc: 'https://example.com/main.mp3',
                playQueue: [mainSong],
                playerState: PlayerState.PLAYING,
                duration: 200,
                currentLineIndex: 0,
            });
            currentTime.set(16.2);

            const audioRef = { current: { currentTime: 16.2 } as unknown as HTMLAudioElement };
            const mainPlaybackSnapshotRef = { current: null };
            const stageLyricsClockRef = {
                current: { startTimeSec: 0, endTimeSec: 0, baseTimeSec: 0, startedAtMs: null },
            };
            const blobUrlRef = { current: null as string | null };
            const shouldAutoPlayRef = { current: false };
            const pendingResumeTimeRef = { current: null as number | null };
            const lastAudioRecoverySourceRef = { current: null as string | null };
            const currentOnlineAudioUrlFetchedAtRef = { current: null as number | null };
            const setLyrics = vi.fn((nextLyrics: LyricData | null) => {
                usePlaybackStore.setState({ lyrics: nextLyrics });
            });
            const setIsLyricsLoading = vi.fn();
            const navigateToPlayer = vi.fn();
            const getNowPlayingDisplayTime = vi.fn(() => 0);
            const restoreStagePlaybackHandoff = vi.fn(async () => undefined);
            const applyTransparentPlayerBackground = vi.fn();
            const restoreCachedThemeForSong = vi.fn(async () => undefined);
            const persistLastPlaybackCache = vi.fn(async () => undefined);

            let renderCount = 0;
            let latestHandoff: ReturnType<typeof useElectronWindowPlaybackHandoff> | null = null;

            const ElectronWindowHandoffHarness: React.FC<{ isElectronWindow: boolean }> = ({ isElectronWindow }) => {
                renderCount += 1;
                latestHandoff = useElectronWindowPlaybackHandoff({
                    isElectronWindow,
                    navigateToPlayer,
                    audioRef,
                    mainPlaybackSnapshotRef,
                    stageStatus: null,
                    stageSource: null,
                    stageLyricsClockRef,
                    nowPlayingTrack: null,
                    nowPlayingLyricPayload: null,
                    nowPlayingPaused: true,
                    nowPlayingProgressMs: 0,
                    nowPlayingProgressQuality: 'coarse',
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
                return null;
            };

            await act(async () => {
                root?.render(React.createElement(ElectronWindowHandoffHarness, { isElectronWindow: false }));
            });

            expect(renderCount).toBe(1);

            await act(async () => {
                setCurrentLineIndex(1);
                setCurrentLineIndex(2);
                setCurrentLineIndex(3);
            });

            expect(renderCount).toBe(1);

            const handoffSurface = latestHandoff as unknown as ReturnType<typeof useElectronWindowPlaybackHandoff>;
            const captured: WindowPlaybackHandoff = handoffSurface.captureWindowPlaybackHandoff();
            expect(captured.activePlayback).toMatchObject({
                currentSong: mainSong,
                currentLineIndex: 3,
                currentTime: 16.2,
                playerState: PlayerState.PLAYING,
            });
            expect(captured.mainPlayback).toMatchObject({
                currentSong: mainSong,
                currentLineIndex: 3,
            });

            // Simulate new Electron window consuming the captured handoff
            await act(async () => {
                root?.unmount();
            });
            resetStore();
            (window as unknown as { electron?: unknown }).electron = {
                consumeWindowPlaybackHandoff: vi.fn(async () => captured),
            };
            root = createRoot(container as HTMLDivElement);

            await act(async () => {
                root?.render(React.createElement(ElectronWindowHandoffHarness, { isElectronWindow: true }));
                await settle();
                await settle();
            });

            const restored = usePlaybackStore.getState();
            expect(restored.currentSong).toEqual(mainSong);
            expect(restored.currentLineIndex).toBe(3);
            expect(restored.playerState).toBe(PlayerState.PLAYING);
            expect(currentTime.get()).toBeCloseTo(16.2, 2);
        });
    });
});
