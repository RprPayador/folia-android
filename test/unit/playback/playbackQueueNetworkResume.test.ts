// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type * as ReactI18next from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loadOnlineSongAudioMock = vi.hoisted(() => vi.fn());
const loadOnlineSongLyricsMock = vi.hoisted(() => vi.fn());
const loadNavidromeSongAudioMock = vi.hoisted(() => vi.fn());
const getNavidromeConfigMock = vi.hoisted(() => vi.fn());
const hasCachedSongAudioMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => false));
const getPrefetchedDataMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => unknown>(() => null));

vi.mock('react-i18next', async importOriginal => ({
    ...await importOriginal<typeof ReactI18next>(),
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/components/app/playback/source/songAudioSource', () => ({
    loadOnlineSongAudio: (...args: unknown[]) => loadOnlineSongAudioMock(...args),
    loadNavidromeSongAudio: (...args: unknown[]) => loadNavidromeSongAudioMock(...args),
}));

vi.mock('@/services/navidromeService', () => ({
    getNavidromeConfig: (...args: unknown[]) => getNavidromeConfigMock(...args),
}));

vi.mock('@/services/onlinePlayback', () => ({
    applyOnlineAudioSourceMetadata: (song: unknown) => song,
    loadOnlineSongLyrics: (...args: unknown[]) => loadOnlineSongLyricsMock(...args),
}));

vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getCachedSongCoverUrl: async () => null,
    hasCachedSongAudio: (...args: unknown[]) => hasCachedSongAudioMock(...args),
}));

vi.mock('@/services/prefetchService', () => ({
    getPrefetchedData: (...args: unknown[]) => getPrefetchedDataMock(...args),
    prefetchNearbySongs: vi.fn(async () => undefined),
    invalidateAndRefetch: vi.fn(async () => undefined),
    refreshPrefetchAfterQueueEdit: vi.fn(),
}));

vi.mock('@/utils/onlineLyricsState', () => ({
    loadOnlineLyricsState: async () => null,
}));

import { askForSong, askedSongKeyRef, startOfAskedSong } from '@/components/app/playback/currentSong';
import { handleNavidromeMediaFailure } from '@/components/app/playback/handleNavidromeMediaFailure';
import { handleOnlineMediaFailure } from '@/components/app/playback/handleOnlineMediaFailure';
import { createNonOnlineRecoveryController } from '@/components/app/playback/restore/createNonOnlineRecoveryController';
import { BUFFERED_NETWORK_RESUME_DELAY_MS } from '@/components/app/playback/start/networkResumeBuffer';
import { usePlaybackQueueController } from '@/components/app/playback/start/usePlaybackQueueController';
import {
    isPendingNetworkRecoveryActive,
    recordAndroidNetworkState,
    resetAndroidNetworkStateForTests,
} from '@/services/androidNetworkState';
import { mediaFailureOf, onlineFailureOf } from '@/services/onlineMusic/failure/onlineFailureCase';
import { omni } from '@/services/onlineMusic/omni';
import { noteExplicitPauseIntent } from '@/services/playbackFade';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { PlayerState, type SongResult } from '@/types';

// test/unit/playback/playbackQueueNetworkResume.test.ts
// Verifies linkage between usePlaybackQueueController (via useSingleTrackPlayback) and networkResumeController.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const songA: SongResult = {
    id: 'net-song-a',
    name: 'Network Song A',
    artists: [{ id: 'ar-a', name: 'Artist A' }],
    album: { id: 'al-a', name: 'Album A' },
    durationMs: 210_000,
    sourceRef: { kind: 'online', providerId: 'bodian', mediaId: 'net-song-a' },
};

const songB: SongResult = {
    id: 'net-song-b',
    name: 'Network Song B',
    artists: [{ id: 'ar-b', name: 'Artist B' }],
    album: { id: 'al-b', name: 'Album B' },
    durationMs: 195_000,
    sourceRef: { kind: 'online', providerId: 'bodian', mediaId: 'net-song-b' },
};

const navidromeSongA = {
    id: 'navidrome:nd-1',
    name: 'Navidrome Song A',
    artists: [{ id: 'nd-ar-a', name: 'Navidrome Artist A' }],
    album: { id: 'nd-al-a', name: 'Navidrome Album A' },
    durationMs: 220_000,
    isNavidrome: true as const,
    navidromeData: {
        id: 'nd-1',
        title: 'Navidrome Song A',
        artist: 'Navidrome Artist A',
        album: 'Navidrome Album A',
        duration: 220,
    },
    sourceRef: { kind: 'navidrome' as const, mediaId: 'nd-1' },
} as unknown as SongResult;

const navidromeSongB = {
    id: 'navidrome:nd-2',
    name: 'Navidrome Song B',
    artists: [{ id: 'nd-ar-b', name: 'Navidrome Artist B' }],
    album: { id: 'nd-al-b', name: 'Navidrome Album B' },
    durationMs: 205_000,
    isNavidrome: true as const,
    navidromeData: {
        id: 'nd-2',
        title: 'Navidrome Song B',
        artist: 'Navidrome Artist B',
        album: 'Navidrome Album B',
        duration: 205,
    },
    sourceRef: { kind: 'navidrome' as const, mediaId: 'nd-2' },
} as unknown as SongResult;

const unreachableAudio = () => onlineFailureOf({ operation: 'audio', providerId: 'bodian' }, { detail: { case: 'unreachable' } });
const mediaNetworkError = () => mediaFailureOf({ code: 2 }, 'bodian');

let root: Root | null = null;

const flushMicrotasks = async (turns = 6) => {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
    }
};

const mountQueueController = (options: {
    audioElement?: { currentTime: number; pause: ReturnType<typeof vi.fn> } | null;
} = {}) => {
    const audioElement = options.audioElement ?? { currentTime: 0, pause: vi.fn() };
    const shouldAutoPlayRef = { current: true };
    const pendingResumeTimeRef = { current: null as number | null };
    const playbackAutoSkipCountRef = { current: 0 };
    let controller!: ReturnType<typeof usePlaybackQueueController>;

    function QueueProbe() {
        controller = usePlaybackQueueController({
            isNowPlayingStageActive: false,
            shouldNavigateToPlayerOnTrackChange: false,
            localSongs: [],
            localPlaylists: [],
            localLibraryCatalog: { entities: [], assignments: [] },
            setLyrics: vi.fn(),
            setIsLyricsLoading: vi.fn(),
            navigateToPlaybackView: vi.fn(),
            navigateToSearch: vi.fn(),
            persistLastPlaybackCache: vi.fn(async () => undefined),
            restoreCachedThemeForSong: vi.fn(async () => undefined),
            interruptStagePlaybackForMainTransition: vi.fn(),
            onPlayLocalSong: vi.fn(async () => undefined),
            onPlayNavidromeSong: vi.fn(async () => undefined),
            onAddLocalSongToQueue: vi.fn(),
            onAddNavidromeSongsToQueue: vi.fn(),
            searchDeps: {
                submitSearch: vi.fn(async () => true),
                loadMoreSearchResults: vi.fn(async () => undefined),
            },
            audioRef: { current: audioElement as unknown as HTMLAudioElement | null },
            blobUrlRef: { current: null },
            shouldAutoPlayRef,
            mainPlaybackSnapshotRef: { current: null },
            playbackAutoSkipCountRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: { current: null },
            lastAudioRecoverySourceRef: { current: null },
        });
        return null;
    }

    root = createRoot(document.createElement('div'));
    act(() => root!.render(React.createElement(QueueProbe)));

    return {
        getController: () => controller,
        audioElement,
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        unmount: () => {
            act(() => root?.unmount());
            root = null;
        },
    };
};

describe('usePlaybackQueueController network resume linkage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetAndroidNetworkStateForTests();
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(omni, 'canPlayExternally').mockReturnValue(false);
        vi.spyOn(omni, 'canPlaySong').mockReturnValue(true);

        hasCachedSongAudioMock.mockReset().mockResolvedValue(false);
        getPrefetchedDataMock.mockReset().mockReturnValue(null);

        loadOnlineSongAudioMock.mockImplementation(async (song: SongResult) => ({
            kind: 'ok',
            audioSrc: `https://cdn.example/${String(song.id)}.mp3`,
            fetchedAt: 1_000,
        }));
        getNavidromeConfigMock.mockReturnValue({
            serverUrl: 'https://navidrome.example',
            username: 'demo',
            password: 'secret',
        });
        loadNavidromeSongAudioMock.mockImplementation((_config: unknown, carrier: { navidromeData: { id: string } }) => ({
            streamUrl: `https://navidrome.example/rest/stream?id=${carrier.navidromeData.id}`,
        }));
        loadOnlineSongLyricsMock.mockImplementation(async (
            _song: unknown,
            _prefetched: unknown,
            _userId: unknown,
            callbacks: { onDone?: () => void },
        ) => {
            callbacks.onDone?.();
        });

        useAudioSettingsStore.setState({ loopMode: 'all' });
        usePlaybackStore.setState({
            activePlaybackContext: 'main',
            currentSong: null,
            playQueue: [songA, songB],
            isFmMode: false,
            playerState: PlayerState.IDLE,
            audioSrc: null,
        });
        useStatusMessageStore.setState({ message: null });
    });

    afterEach(() => {
        if (root) {
            act(() => root?.unmount());
            root = null;
        }
        resetAndroidNetworkStateForTests();
        vi.restoreAllMocks();
    });

    it('registers pending resume on offline startup failure, auto-resumes on network recovery, and clears status toast', async () => {
        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });
        loadOnlineSongAudioMock
            .mockResolvedValueOnce({ kind: 'unavailable', failure: unreachableAudio() })
            .mockResolvedValueOnce({ kind: 'ok', audioSrc: 'https://cdn.example/net-song-a.mp3', fetchedAt: 2_000 });

        const { getController, audioElement, shouldAutoPlayRef } = mountQueueController();

        await act(async () => {
            await getController().playSong(songA, [songA, songB], false, { shouldNavigateToPlayer: false });
            await flushMicrotasks();
        });

        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(1);
        expect(audioElement.pause).toHaveBeenCalledTimes(1);
        expect(shouldAutoPlayRef.current).toBe(false);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            actionLabel: 'ui.retry',
        });

        // Network recovery triggers auto-resume and clears the failure toast via onBeforeResume.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 1,
                reason: 'available',
            });
            await flushMicrotasks();
        });

        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(2);
        expect(usePlaybackStore.getState().audioSrc).toBe('https://cdn.example/net-song-a.mp3');
        expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('clears pending resume when clicking the startup failure retry button so later network recovery does not double-trigger', async () => {
        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });
        loadOnlineSongAudioMock
            .mockResolvedValueOnce({ kind: 'unavailable', failure: unreachableAudio() })
            .mockResolvedValueOnce({ kind: 'ok', audioSrc: 'https://cdn.example/net-song-a-retry.mp3', fetchedAt: 2_000 });

        const { getController } = mountQueueController();

        await act(async () => {
            await getController().playSong(songA, [songA, songB], false, { shouldNavigateToPlayer: false });
            await flushMicrotasks();
        });

        const retryAction = useStatusMessageStore.getState().message?.onAction;
        expect(retryAction).toBeTypeOf('function');

        await act(async () => {
            retryAction?.();
            await flushMicrotasks();
        });

        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(2);
        expect(useStatusMessageStore.getState().message).toBeNull();

        // Subsequent network recovery must NOT re-trigger the already cleared pending resume.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'cellular',
                networkHandle: '202',
                generation: 1,
                reason: 'available',
            });
            await flushMicrotasks();
        });

        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(2);
    });

    it('clears pending resume when switching to another song via playSong', async () => {
        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });
        loadOnlineSongAudioMock
            .mockResolvedValueOnce({ kind: 'unavailable', failure: unreachableAudio() })
            .mockResolvedValueOnce({ kind: 'ok', audioSrc: 'https://cdn.example/net-song-b.mp3', fetchedAt: 2_000 });

        const { getController } = mountQueueController();

        await act(async () => {
            await getController().playSong(songA, [songA, songB], false, { shouldNavigateToPlayer: false });
            await flushMicrotasks();
        });
        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(1);

        // User starts playing song B -> playSong calls networkResumeController.clear().
        await act(async () => {
            await getController().playSong(songB, [songA, songB], false, { shouldNavigateToPlayer: false });
            await flushMicrotasks();
        });
        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(2);
        expect(usePlaybackStore.getState().currentSong?.id).toBe('net-song-b');

        // Network recovery must NOT resume old song A.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 1,
                reason: 'available',
            });
            await flushMicrotasks();
        });

        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(2);
        expect(usePlaybackStore.getState().currentSong?.id).toBe('net-song-b');
    });

    it('registers pending resume on mid-playback failure, preserves resume time, and auto-resumes on network recovery', async () => {
        askForSong(songA);
        const failedSongKey = askedSongKeyRef.current ?? undefined;
        const failedStart = startOfAskedSong();
        usePlaybackStore.setState({
            currentSong: songA,
            playQueue: [songA, songB],
            playerState: PlayerState.PLAYING,
        });

        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });

        const retry = vi.fn();
        const { getController, audioElement, pendingResumeTimeRef } = mountQueueController({
            audioElement: { currentTime: 63.5, pause: vi.fn() },
        });

        act(() => {
            getController().skipAfterPlaybackFailure(mediaNetworkError(), {
                failedSongKey,
                failedStart,
                retry,
            });
        });

        expect(audioElement.pause).toHaveBeenCalledTimes(1);
        expect(pendingResumeTimeRef.current).toBe(63.5);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(useStatusMessageStore.getState().message).toMatchObject({ actionLabel: 'ui.retry' });
        expect(retry).not.toHaveBeenCalled();

        // Network recovery clears the status toast and invokes the registered mid-playback retry.
        act(() => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 1,
                reason: 'available',
            });
        });

        expect(useStatusMessageStore.getState().message).toBeNull();
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('clears pending resume on mid-playback retry click and unsubscribes on unmount', () => {
        askForSong(songA);
        const failedSongKey = askedSongKeyRef.current ?? undefined;
        const failedStart = startOfAskedSong();
        usePlaybackStore.setState({
            currentSong: songA,
            playQueue: [songA, songB],
            playerState: PlayerState.PLAYING,
        });

        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });

        const firstRetry = vi.fn();
        const secondRetry = vi.fn();
        const { getController, unmount } = mountQueueController();

        // Case A: Mid-playback retry button clears pending so later network recovery does not double-trigger.
        act(() => {
            getController().skipAfterPlaybackFailure(mediaNetworkError(), {
                failedSongKey,
                failedStart,
                retry: firstRetry,
            });
        });

        const retryAction = useStatusMessageStore.getState().message?.onAction;
        expect(retryAction).toBeTypeOf('function');
        act(() => {
            retryAction?.();
        });

        expect(firstRetry).toHaveBeenCalledTimes(1);
        expect(useStatusMessageStore.getState().message).toBeNull();

        act(() => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 1,
                reason: 'available',
            });
        });
        expect(firstRetry).toHaveBeenCalledTimes(1);

        // Case B: Unmounting cancels subscription and clears pending resume.
        recordAndroidNetworkState({ seq: 3, connected: false, validated: false, transport: 'none', reason: 'lost' });
        act(() => {
            getController().skipAfterPlaybackFailure(mediaNetworkError(), {
                failedSongKey,
                failedStart,
                retry: secondRetry,
            });
        });

        unmount();

        recordAndroidNetworkState({
            seq: 4,
            connected: true,
            validated: true,
            transport: 'cellular',
            networkHandle: '202',
            generation: 2,
            reason: 'available',
        });
        expect(secondRetry).not.toHaveBeenCalled();
    });

    it.each([
        ['retry exhaustion returning operation: audio', { recovered: false as const, failure: unreachableAudio() }],
        ['re-entry guard falling back to mediaFailure', { recovered: false as const }],
    ])('anchors >3000ms recovery retries to MEDIA_ERR_NETWORK failure time and auto-resumes uniformly (%s)', async (_label, recoveryOutcome) => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(songA);
            usePlaybackStore.setState({
                currentSong: songA,
                playQueue: [songA, songB],
                playerState: PlayerState.PLAYING,
            });

            // Initial Wi-Fi followed by Wi-Fi -> Cellular switch BEFORE MEDIA_ERR_NETWORK.
            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 0,
                reason: 'initial',
            });
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'cellular',
                networkHandle: '202',
                generation: 1,
                reason: 'capabilities',
            });

            // 500ms later, <audio> fires MEDIA_ERR_NETWORK and recovery takes 3500ms (> 3000ms window).
            vi.advanceTimersByTime(500);
            const { getController, audioElement, pendingResumeTimeRef } = mountQueueController({
                audioElement: { currentTime: 84.5, pause: vi.fn() },
            });
            const recoverOnlinePlaybackSource = vi.fn()
                .mockImplementationOnce(async () => {
                    vi.advanceTimersByTime(3_500);
                    return recoveryOutcome;
                })
                .mockResolvedValueOnce({ recovered: true });

            await act(async () => {
                await handleOnlineMediaFailure({
                    audioElement: { error: { code: 2 }, currentTime: 84.5 } as unknown as HTMLAudioElement,
                    failedSrc: 'https://cdn.example/net-song-a.mp3',
                    song: songA,
                    autoplay: true,
                    recoverOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                });
            });

            expect(audioElement.pause).toHaveBeenCalledTimes(1);
            expect(pendingResumeTimeRef.current).toBe(84.5);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
            expect(useStatusMessageStore.getState().message).toMatchObject({ actionLabel: 'ui.retry' });
            expect(recoverOnlinePlaybackSource).toHaveBeenCalledTimes(1);

            await act(async () => {
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                await flushMicrotasks();
            });

            expect(recoverOnlinePlaybackSource).toHaveBeenCalledTimes(2);
            expect(recoverOnlinePlaybackSource).toHaveBeenLastCalledWith({
                force: true,
                autoplay: true,
                resumeAt: 84.5,
                bypassMediaCache: false,
            });
            expect(useStatusMessageStore.getState().message).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('auto-resumes when a network switch arrives during the recovery backoff wait', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(songA);
            usePlaybackStore.setState({
                currentSong: songA,
                playQueue: [songA, songB],
                playerState: PlayerState.PLAYING,
            });

            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 0,
                reason: 'initial',
            });

            const { getController } = mountQueueController({
                audioElement: { currentTime: 30, pause: vi.fn() },
            });
            const recoverOnlinePlaybackSource = vi.fn()
                .mockImplementationOnce(async () => {
                    vi.advanceTimersByTime(1_500);
                    // Switch completes mid-recovery, before skipAfterPlaybackFailure is called.
                    recordAndroidNetworkState({
                        seq: 2,
                        connected: true,
                        validated: true,
                        transport: 'cellular',
                        networkHandle: '202',
                        generation: 1,
                        reason: 'capabilities',
                    });
                    vi.advanceTimersByTime(2_000);
                    return { recovered: false as const, failure: unreachableAudio() };
                })
                .mockResolvedValueOnce({ recovered: true });

            await act(async () => {
                await handleOnlineMediaFailure({
                    audioElement: { error: { code: 2 }, currentTime: 30 } as unknown as HTMLAudioElement,
                    failedSrc: 'https://cdn.example/net-song-a.mp3',
                    song: songA,
                    autoplay: true,
                    recoverOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                });
            });

            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

            await act(async () => {
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                await flushMicrotasks();
            });

            expect(recoverOnlinePlaybackSource).toHaveBeenCalledTimes(2);
            expect(useStatusMessageStore.getState().message).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not leave playback stuck in PAUSED when online with no unconsumed network transition', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 0,
                reason: 'initial',
            });

            // Single-song queue: without a wake source, falls back to IDLE with explicit manual retry.
            askForSong(songA);
            useAudioSettingsStore.setState({ loopMode: 'off' });
            usePlaybackStore.setState({
                currentSong: songA,
                playQueue: [songA],
                playerState: PlayerState.PLAYING,
            });

            const { getController } = mountQueueController({
                audioElement: { currentTime: 18, pause: vi.fn() },
            });
            const recoverOnlinePlaybackSource = vi.fn().mockResolvedValue({ recovered: false as const });

            await act(async () => {
                await handleOnlineMediaFailure({
                    audioElement: { error: { code: 2 }, currentTime: 18 } as unknown as HTMLAudioElement,
                    failedSrc: 'https://cdn.example/net-song-a.mp3',
                    song: songA,
                    autoplay: true,
                    recoverOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                });
            });

            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.IDLE);
            expect(useStatusMessageStore.getState().message).toMatchObject({ actionLabel: 'ui.retry' });

            // Multi-song queue: without a wake source, follows existing timed-skip queue policy.
            act(() => {
                usePlaybackStore.setState({
                    currentSong: songA,
                    playQueue: [songA, songB],
                    playerState: PlayerState.PLAYING,
                });
            });
            await act(async () => {
                await handleOnlineMediaFailure({
                    audioElement: { error: { code: 2 }, currentTime: 18 } as unknown as HTMLAudioElement,
                    failedSrc: 'https://cdn.example/net-song-a.mp3',
                    song: songA,
                    autoplay: true,
                    recoverOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                });
            });

            expect(usePlaybackStore.getState().playerState).not.toBe(PlayerState.PAUSED);
            expect(useStatusMessageStore.getState().message).toMatchObject({
                actionLabel: 'status.skipUnavailableAction',
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('drops buffered auto-resume if the user explicitly paused during the recovery backoff wait', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(songA);
            usePlaybackStore.setState({
                currentSong: songA,
                playQueue: [songA, songB],
                playerState: PlayerState.PLAYING,
            });

            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 0,
                reason: 'initial',
            });
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'cellular',
                networkHandle: '202',
                generation: 1,
                reason: 'capabilities',
            });

            vi.advanceTimersByTime(300);
            const { getController } = mountQueueController({
                audioElement: { currentTime: 40, pause: vi.fn() },
            });
            const recoverOnlinePlaybackSource = vi.fn().mockImplementationOnce(async () => {
                vi.advanceTimersByTime(1_000);
                noteExplicitPauseIntent(Date.now());
                vi.advanceTimersByTime(2_500);
                return { recovered: false as const, failure: unreachableAudio() };
            });

            await act(async () => {
                await handleOnlineMediaFailure({
                    audioElement: { error: { code: 2 }, currentTime: 40 } as unknown as HTMLAudioElement,
                    failedSrc: 'https://cdn.example/net-song-a.mp3',
                    song: songA,
                    autoplay: true,
                    recoverOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                });
            });

            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

            await act(async () => {
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS + 500);
                await flushMicrotasks();
            });

            // Explicit user pause during backoff must prevent auto-resume.
            expect(recoverOnlinePlaybackSource).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('pauses in place, preserves pre-captured HLS breakpoint when audio.currentTime is reset, and auto-resumes on network transition', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(songA);
            usePlaybackStore.setState({
                currentSong: songA,
                playQueue: [songA, songB],
                playerState: PlayerState.PLAYING,
            });

            // Simulate Wi-Fi -> Cellular transition that aborts Android native HLS proxy stream.
            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 0,
                reason: 'initial',
            });
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'cellular',
                networkHandle: '202',
                generation: 1,
                reason: 'capabilities',
            });

            vi.advanceTimersByTime(200);
            // Audio element currentTime was already reset to 0 by destroyHlsDeckElement before onFatalError fired.
            const { getController, pendingResumeTimeRef } = mountQueueController({
                audioElement: { currentTime: 0, pause: vi.fn() },
            });
            const recoverOnlinePlaybackSource = vi.fn()
                .mockResolvedValueOnce({ recovered: false as const, failure: unreachableAudio() })
                .mockResolvedValueOnce({ recovered: true as const });

            await act(async () => {
                await handleOnlineMediaFailure({
                    audioElement: { error: null, currentTime: 0 } as unknown as HTMLAudioElement,
                    failedSrc: 'https://cf-hls-media.sndcdn.com/playlist/1/playlist.m3u8',
                    song: songA,
                    autoplay: true,
                    hlsError: {
                        type: 'networkError',
                        details: 'fragLoadError',
                        fatal: true,
                        resumeTimeSec: 112.4,
                    },
                    recoverOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                });
            });

            // Must pause in place (not skip to songB), preserve 112.4s in pendingResumeTimeRef, and expose retry action.
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
            expect(usePlaybackStore.getState().currentSong?.id).toBe(songA.id);
            expect(pendingResumeTimeRef.current).toBe(112.4);
            expect(useStatusMessageStore.getState().message).toMatchObject({ actionLabel: 'ui.retry' });

            // After buffered network resume delay, automatically retries from 112.4s.
            await act(async () => {
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                await flushMicrotasks();
            });

            expect(recoverOnlinePlaybackSource).toHaveBeenCalledTimes(2);
            expect(recoverOnlinePlaybackSource).toHaveBeenNthCalledWith(2, {
                force: true,
                autoplay: true,
                resumeAt: 112.4,
                bypassMediaCache: false,
            });
            expect(useStatusMessageStore.getState().message).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('pauses Navidrome track in place on offline MEDIA_ERR_NETWORK, retains pendingNetworkRecovery, and auto-resumes from breakpoint', async () => {
        askForSong(navidromeSongA);
        usePlaybackStore.setState({
            currentSong: navidromeSongA,
            playQueue: [navidromeSongA, navidromeSongB],
            playerState: PlayerState.PLAYING,
            audioSrc: 'https://navidrome.example/rest/stream?id=nd-1',
        });
        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });

        const { getController, audioElement, shouldAutoPlayRef, pendingResumeTimeRef } = mountQueueController({
            audioElement: { currentTime: 78.25, pause: vi.fn() },
        });
        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef: { current: audioElement as unknown as HTMLAudioElement | null },
            blobUrlRef: { current: null },
            shouldAutoPlayRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: { current: null },
        });

        await act(async () => {
            await handleNavidromeMediaFailure({
                audioElement: { error: { code: 2 }, currentTime: 78.25 } as unknown as HTMLAudioElement,
                song: navidromeSongA,
                autoplay: true,
                recoverNonOnlinePlaybackSource,
                skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                lastAudioRecoverySourceRef: { current: null },
            });
        });

        expect(loadNavidromeSongAudioMock).not.toHaveBeenCalled();
        expect(audioElement.pause).toHaveBeenCalledTimes(1);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(usePlaybackStore.getState().currentSong?.id).toBe(navidromeSongA.id);
        expect(pendingResumeTimeRef.current).toBe(78.25);
        expect(isPendingNetworkRecoveryActive()).toBe(true);
        expect(useStatusMessageStore.getState().message).toMatchObject({ actionLabel: 'ui.retry' });

        // Network recovery triggers auto-resume via recoverNonOnlinePlaybackSource with preserved breakpoint.
        await act(async () => {
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'cellular',
                networkHandle: '202',
                generation: 1,
                reason: 'available',
            });
            await flushMicrotasks();
        });

        expect(loadNavidromeSongAudioMock).toHaveBeenCalledTimes(1);
        expect(usePlaybackStore.getState().audioSrc).toBe('https://navidrome.example/rest/stream?id=nd-1');
        expect(pendingResumeTimeRef.current).toBe(78.25);
        expect(shouldAutoPlayRef.current).toBe(true);
        expect(isPendingNetworkRecoveryActive()).toBe(false);
        expect(useStatusMessageStore.getState().message).toBeNull();
    });

    it('buffers Navidrome HLS fatal networkError within 3s transition window and deduplicates same network generation', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(navidromeSongA);
            usePlaybackStore.setState({
                currentSong: navidromeSongA,
                playQueue: [navidromeSongA, navidromeSongB],
                playerState: PlayerState.PLAYING,
                audioSrc: 'https://navidrome.example/rest/stream?id=nd-1',
            });

            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 0,
                reason: 'initial',
            });
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'cellular',
                networkHandle: '202',
                generation: 1,
                reason: 'capabilities',
            });

            vi.advanceTimersByTime(200);
            const { getController, audioElement, shouldAutoPlayRef, pendingResumeTimeRef } = mountQueueController({
                audioElement: { currentTime: 0, pause: vi.fn() },
            });
            const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
                audioRef: { current: audioElement as unknown as HTMLAudioElement | null },
                blobUrlRef: { current: null },
                shouldAutoPlayRef,
                pendingResumeTimeRef,
                currentOnlineAudioUrlFetchedAtRef: { current: null },
            });
            const lastAudioRecoverySourceRef = { current: null as string | null };

            // First online HLS fatal error runs immediate stream rebuild once.
            await act(async () => {
                await handleNavidromeMediaFailure({
                    audioElement: { error: null, currentTime: 0 } as unknown as HTMLAudioElement,
                    song: navidromeSongA,
                    autoplay: true,
                    hlsError: {
                        type: 'networkError',
                        details: 'fragLoadError',
                        fatal: true,
                        resumeTimeSec: 112.4,
                    },
                    recoverNonOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                    lastAudioRecoverySourceRef,
                });
            });
            expect(loadNavidromeSongAudioMock).toHaveBeenCalledTimes(1);
            expect(pendingResumeTimeRef.current).toBe(112.4);

            // Second fatal error before onPlaying (stream still failing during 3s switch window) -> pauses in place & buffers resume.
            await act(async () => {
                await handleNavidromeMediaFailure({
                    audioElement: { error: null, currentTime: 0 } as unknown as HTMLAudioElement,
                    song: navidromeSongA,
                    autoplay: true,
                    hlsError: {
                        type: 'networkError',
                        details: 'fragLoadError',
                        fatal: true,
                        resumeTimeSec: 112.4,
                    },
                    recoverNonOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                    lastAudioRecoverySourceRef,
                });
            });

            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
            expect(isPendingNetworkRecoveryActive()).toBe(true);
            expect(pendingResumeTimeRef.current).toBe(112.4);

            await act(async () => {
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                await flushMicrotasks();
            });

            expect(loadNavidromeSongAudioMock).toHaveBeenCalledTimes(2);
            expect(isPendingNetworkRecoveryActive()).toBe(false);
            expect(useStatusMessageStore.getState().message).toBeNull();

            // Repeating the same failure under the already-consumed generation 1 does NOT auto-resume again.
            await act(async () => {
                await handleNavidromeMediaFailure({
                    audioElement: { error: null, currentTime: 0 } as unknown as HTMLAudioElement,
                    song: navidromeSongA,
                    autoplay: true,
                    hlsError: {
                        type: 'networkError',
                        details: 'fragLoadError',
                        fatal: true,
                        resumeTimeSec: 112.4,
                    },
                    recoverNonOnlinePlaybackSource,
                    skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
                    lastAudioRecoverySourceRef,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS + 500);
                await flushMicrotasks();
            });

            expect(loadNavidromeSongAudioMock).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('clears Navidrome pendingNetworkRecovery on explicit pause, song switch, or manual retry click', async () => {
        askForSong(navidromeSongA);
        usePlaybackStore.setState({
            currentSong: navidromeSongA,
            playQueue: [navidromeSongA, navidromeSongB],
            playerState: PlayerState.PLAYING,
        });
        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });

        const { getController, audioElement, shouldAutoPlayRef, pendingResumeTimeRef } = mountQueueController({
            audioElement: { currentTime: 45, pause: vi.fn() },
        });
        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef: { current: audioElement as unknown as HTMLAudioElement | null },
            blobUrlRef: { current: null },
            shouldAutoPlayRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: { current: null },
        });

        // Case A: Explicit pause clears pendingNetworkRecovery and blocks later auto-resume.
        await act(async () => {
            await handleNavidromeMediaFailure({
                audioElement: { error: { code: 2 }, currentTime: 45 } as unknown as HTMLAudioElement,
                song: navidromeSongA,
                autoplay: true,
                recoverNonOnlinePlaybackSource,
                skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
            });
        });
        expect(isPendingNetworkRecoveryActive()).toBe(true);

        act(() => {
            noteExplicitPauseIntent(Date.now());
        });
        expect(isPendingNetworkRecoveryActive()).toBe(false);

        await act(async () => {
            recordAndroidNetworkState({ seq: 2, connected: true, validated: true, transport: 'wifi', generation: 1, reason: 'available' });
            await flushMicrotasks();
        });
        expect(loadNavidromeSongAudioMock).not.toHaveBeenCalled();

        // Case B: Switching songs immediately clears pendingNetworkRecovery and blocks later auto-resume.
        recordAndroidNetworkState({ seq: 3, connected: false, validated: false, transport: 'none', reason: 'lost' });
        await act(async () => {
            await handleNavidromeMediaFailure({
                audioElement: { error: { code: 2 }, currentTime: 45 } as unknown as HTMLAudioElement,
                song: navidromeSongA,
                autoplay: true,
                recoverNonOnlinePlaybackSource,
                skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
            });
        });
        expect(isPendingNetworkRecoveryActive()).toBe(true);

        act(() => {
            askForSong(navidromeSongB);
        });
        expect(isPendingNetworkRecoveryActive()).toBe(false);

        await act(async () => {
            recordAndroidNetworkState({ seq: 4, connected: true, validated: true, transport: 'wifi', generation: 2, reason: 'available' });
            await flushMicrotasks();
        });
        expect(loadNavidromeSongAudioMock).not.toHaveBeenCalled();

        // Case C: Manual retry button clears pendingNetworkRecovery and rebuilds stream immediately.
        askForSong(navidromeSongA);
        recordAndroidNetworkState({ seq: 5, connected: false, validated: false, transport: 'none', reason: 'lost' });
        await act(async () => {
            await handleNavidromeMediaFailure({
                audioElement: { error: { code: 2 }, currentTime: 45 } as unknown as HTMLAudioElement,
                song: navidromeSongA,
                autoplay: true,
                recoverNonOnlinePlaybackSource,
                skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
            });
        });
        expect(isPendingNetworkRecoveryActive()).toBe(true);

        const retryAction = useStatusMessageStore.getState().message?.onAction;
        expect(retryAction).toBeTypeOf('function');
        await act(async () => {
            retryAction?.();
            await flushMicrotasks();
        });
        expect(isPendingNetworkRecoveryActive()).toBe(false);
        expect(loadNavidromeSongAudioMock).toHaveBeenCalledTimes(1);
        expect(pendingResumeTimeRef.current).toBe(45);
    });

    it('stops playback without registering pendingNetworkRecovery when Navidrome config is missing', async () => {
        askForSong(navidromeSongA);
        usePlaybackStore.setState({
            currentSong: navidromeSongA,
            playQueue: [navidromeSongA, navidromeSongB],
            playerState: PlayerState.PLAYING,
        });
        recordAndroidNetworkState({ seq: 1, connected: true, validated: true, transport: 'wifi', reason: 'initial' });
        getNavidromeConfigMock.mockReturnValue(null);

        const { getController, audioElement, shouldAutoPlayRef, pendingResumeTimeRef } = mountQueueController({
            audioElement: { currentTime: 30, pause: vi.fn() },
        });
        const { recoverNonOnlinePlaybackSource } = createNonOnlineRecoveryController({
            audioRef: { current: audioElement as unknown as HTMLAudioElement | null },
            blobUrlRef: { current: null },
            shouldAutoPlayRef,
            pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: { current: null },
        });

        await act(async () => {
            await handleNavidromeMediaFailure({
                audioElement: { error: { code: 2 }, currentTime: 30 } as unknown as HTMLAudioElement,
                song: navidromeSongA,
                autoplay: true,
                recoverNonOnlinePlaybackSource,
                skipAfterPlaybackFailure: getController().skipAfterPlaybackFailure,
            });
        });

        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(isPendingNetworkRecoveryActive()).toBe(false);
        expect(useStatusMessageStore.getState().message).toMatchObject({
            type: 'error',
            text: 'status.songServiceNotConfigured',
        });
    });

    it('still checks hasCachedSongAudio when offline even with a prefetched remote URL and enters network recovery pause when uncached', async () => {
        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });
        getPrefetchedDataMock.mockReturnValue({
            songKey: 'online:bodian:net-song-a',
            songId: 'net-song-a',
            audioUrl: 'https://cdn.example/prefetched-net-song-a.mp3',
            audioUrlFetchedAt: Date.now(),
            audioUrlQuality: 'high',
            lyrics: null,
            lyricRaw: null,
            lyricPreferenceSource: null,
            coverUrl: null,
        });
        hasCachedSongAudioMock.mockResolvedValue(false);
        loadOnlineSongAudioMock.mockResolvedValueOnce({ kind: 'unavailable', failure: unreachableAudio() });

        const { getController } = mountQueueController();

        await act(async () => {
            await getController().playSong(songA, [songA, songB], false, { shouldNavigateToPlayer: false });
            await flushMicrotasks();
        });

        expect(hasCachedSongAudioMock).toHaveBeenCalledWith(songA);
        expect(loadOnlineSongAudioMock).toHaveBeenCalledWith(
            songA,
            expect.anything(),
            expect.objectContaining({ audioUrl: 'https://cdn.example/prefetched-net-song-a.mp3' }),
            expect.objectContaining({ bypassMediaCache: true }),
        );
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(isPendingNetworkRecoveryActive()).toBe(true);
    });

    it('checks hasCachedSongAudio when offline with a prefetched remote URL and plays cached audio without bypassing cache', async () => {
        recordAndroidNetworkState({ seq: 1, connected: false, validated: false, transport: 'none', reason: 'lost' });
        getPrefetchedDataMock.mockReturnValue({
            songKey: 'online:bodian:net-song-a',
            songId: 'net-song-a',
            audioUrl: 'https://cdn.example/prefetched-net-song-a.mp3',
            audioUrlFetchedAt: Date.now(),
            audioUrlQuality: 'high',
            lyrics: null,
            lyricRaw: null,
            lyricPreferenceSource: null,
            coverUrl: null,
        });
        hasCachedSongAudioMock.mockResolvedValue(true);
        loadOnlineSongAudioMock.mockResolvedValueOnce({
            kind: 'ok',
            audioSrc: 'blob:cached-net-song-a',
            blobUrl: 'blob:cached-net-song-a',
            fetchedAt: null,
        });

        const { getController } = mountQueueController();

        await act(async () => {
            await getController().playSong(songA, [songA, songB], false, { shouldNavigateToPlayer: false });
            await flushMicrotasks();
        });

        expect(hasCachedSongAudioMock).toHaveBeenCalledWith(songA);
        const callOptions = loadOnlineSongAudioMock.mock.calls[0]?.[3] as { bypassMediaCache?: boolean } | undefined;
        expect(callOptions?.bypassMediaCache).toBeUndefined();
        expect(usePlaybackStore.getState().audioSrc).toBe('blob:cached-net-song-a');
        expect(isPendingNetworkRecoveryActive()).toBe(false);
    });

    it('preserves online fast path by skipping hasCachedSongAudio when online with a prefetched remote URL', async () => {
        recordAndroidNetworkState({ seq: 1, connected: true, validated: true, transport: 'wifi', reason: 'initial' });
        getPrefetchedDataMock.mockReturnValue({
            songKey: 'online:bodian:net-song-a',
            songId: 'net-song-a',
            audioUrl: 'https://cdn.example/prefetched-net-song-a.mp3',
            audioUrlFetchedAt: Date.now(),
            audioUrlQuality: 'high',
            lyrics: null,
            lyricRaw: null,
            lyricPreferenceSource: null,
            coverUrl: null,
        });

        const { getController } = mountQueueController();

        await act(async () => {
            await getController().playSong(songA, [songA, songB], false, { shouldNavigateToPlayer: false });
            await flushMicrotasks();
        });

        expect(hasCachedSongAudioMock).not.toHaveBeenCalled();
        expect(loadOnlineSongAudioMock).toHaveBeenCalledTimes(1);
    });
});
