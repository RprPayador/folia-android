// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type * as ReactI18next from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loadOnlineSongAudioMock = vi.hoisted(() => vi.fn());
const loadOnlineSongLyricsMock = vi.hoisted(() => vi.fn());

vi.mock('react-i18next', async importOriginal => ({
    ...await importOriginal<typeof ReactI18next>(),
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/components/app/playback/source/songAudioSource', () => ({
    loadOnlineSongAudio: (...args: unknown[]) => loadOnlineSongAudioMock(...args),
}));

vi.mock('@/services/onlinePlayback', () => ({
    applyOnlineAudioSourceMetadata: (song: unknown) => song,
    loadOnlineSongLyrics: (...args: unknown[]) => loadOnlineSongLyricsMock(...args),
}));

vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getCachedSongCoverUrl: async () => null,
    hasCachedSongAudio: async () => false,
}));

vi.mock('@/services/prefetchService', () => ({
    getPrefetchedData: () => null,
    prefetchNearbySongs: vi.fn(async () => undefined),
    invalidateAndRefetch: vi.fn(async () => undefined),
    refreshPrefetchAfterQueueEdit: vi.fn(),
}));

vi.mock('@/utils/onlineLyricsState', () => ({
    loadOnlineLyricsState: async () => null,
}));

import { askForSong, askedSongKeyRef, startOfAskedSong } from '@/components/app/playback/currentSong';
import { usePlaybackQueueController } from '@/components/app/playback/start/usePlaybackQueueController';
import { recordAndroidNetworkState, resetAndroidNetworkStateForTests } from '@/services/androidNetworkState';
import { mediaFailureOf, onlineFailureOf } from '@/services/onlineMusic/failure/onlineFailureCase';
import { omni } from '@/services/onlineMusic/omni';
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

        loadOnlineSongAudioMock.mockImplementation(async (song: SongResult) => ({
            kind: 'ok',
            audioSrc: `https://cdn.example/${String(song.id)}.mp3`,
            fetchedAt: 1_000,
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
});
