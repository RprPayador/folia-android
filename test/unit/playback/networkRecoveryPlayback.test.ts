import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loadAudioSourceMock = vi.hoisted(() => vi.fn());
const setAudioSrcMock = vi.hoisted(() => vi.fn());
const setPlayQueueMock = vi.hoisted(() => vi.fn());
const playbackState = vi.hoisted(() => ({ playQueue: [] as unknown[] }));

vi.mock('@/services/onlinePlayback', () => ({
    loadOnlineSongAudioSource: loadAudioSourceMock,
    applyOnlineAudioSourceMetadata: (song: unknown, replayGain?: unknown) => (replayGain ? { ...(song as object), replayGain } : song),
}));
vi.mock('@/stores/usePlaybackStore', () => ({
    usePlaybackStore: { getState: () => playbackState },
    setAudioSrc: setAudioSrcMock,
    reloadAudioSrc: setAudioSrcMock,
    setCurrentSong: vi.fn(),
    setPlayQueue: setPlayQueueMock,
}));

import { createOnlineRecoveryController, type OnlineRecovery } from '@/components/app/playback/restore/createOnlineRecoveryController';
import { askForSong } from '@/components/app/playback/currentSong';
import {
    mediaFailureOf,
    onlineFailureOf,
    shouldPauseForNetworkRecovery,
    stopsPlayback,
} from '@/services/onlineMusic/failure/onlineFailureCase';
import {
    isNetworkDefinitelyOffline,
    recordAndroidNetworkState,
    resetAndroidNetworkStateForTests,
    subscribeNetworkRecovery,
} from '@/services/androidNetworkState';
import type { SongResult } from '@/types';

// test/unit/playback/networkRecoveryPlayback.test.ts

const song: SongResult = {
    id: 'qq-net-1',
    name: 'Net Song',
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 180_000,
    qqMid: '004Th6td4LaoZs',
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: '004Th6td4LaoZs' },
};

const otherSong: SongResult = {
    id: 'qq-net-2',
    name: 'Other Song',
    artists: [],
    album: { id: 'album', name: 'Album' },
    durationMs: 180_000,
    qqMid: '000OtherSongMid',
    sourceRef: { kind: 'online', providerId: 'qq', mediaId: '000OtherSongMid' },
};

const unreachableAudio = () => onlineFailureOf({ operation: 'audio', providerId: 'qq' }, { detail: { case: 'unreachable' } });

const createController = (autoRetryDelaysMs: number[] = [10, 20]) => {
    const sleepCalls: number[] = [];
    const audioRef = { current: { currentTime: 42, currentSrc: 'https://cdn.example/1.mp3' } as HTMLAudioElement | null };
    const shouldAutoPlayRef = { current: false };
    const pendingResumeTimeRef = { current: null as number | null };
    const recoveryRef = { current: new Map<string, Promise<OnlineRecovery>>() };
    const lastAudioRecoverySourceRef = { current: null as string | null };

    askForSong(song);
    const controller = createOnlineRecoveryController({
        audioQuality: 'high',
        currentSong: song,
        audioSrc: 'https://cdn.example/1.mp3',
        audioRef,
        blobUrlRef: { current: null },
        shouldAutoPlayRef,
        pendingResumeTimeRef,
        onlinePlaybackRecoveryRef: recoveryRef,
        lastAudioRecoverySourceRef,
        currentOnlineAudioUrlFetchedAtRef: { current: null },
        persistLastPlaybackCache: vi.fn(async () => undefined),
        onlineAudioUrlTtlMs: 60_000,
        onlineAudioUrlRefreshBufferMs: 5_000,
        autoRetryDelaysMs,
        retrySleep: async (ms) => {
            sleepCalls.push(ms);
        },
    });
    return { controller, sleepCalls, pendingResumeTimeRef };
};

describe('network recovery policy & state machine', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        loadAudioSourceMock.mockReset();
        resetAndroidNetworkStateForTests();
    });

    afterEach(() => {
        resetAndroidNetworkStateForTests();
    });

    it('shouldPauseForNetworkRecovery preserves unreachable contract while pausing offline or on MEDIA_ERR_NETWORK', () => {
        const audioUnreachable = unreachableAudio();
        const mediaNetworkErr = mediaFailureOf({ code: 2 }, 'qq');
        const signInNeeded = onlineFailureOf({ operation: 'audio', providerId: 'qq' }, { detail: { case: 'sign-in-needed' } });

        // Baseline contract preserved
        expect(stopsPlayback(audioUnreachable)).toBe(false);

        // Online audio-lookup unreachable keeps countdown skip
        expect(shouldPauseForNetworkRecovery(audioUnreachable, false)).toBe(false);
        // Confirmed offline pauses in place
        expect(shouldPauseForNetworkRecovery(audioUnreachable, true)).toBe(true);
        // Mid-playback MEDIA_ERR_NETWORK pauses in place preserving breakpoint
        expect(shouldPauseForNetworkRecovery(mediaNetworkErr, false)).toBe(true);
        // Non-unreachable failures do not use network-recovery pause
        expect(shouldPauseForNetworkRecovery(signInNeeded, true)).toBe(false);
    });

    it('deduplicates native network snapshots and notifies recovery on offline->online and Wi-Fi->cellular switches', () => {
        const recovered: string[] = [];
        const unsub = subscribeNetworkRecovery(state => {
            recovered.push(`${state.transport}:${state.reason}`);
        });

        expect(recordAndroidNetworkState({ seq: 1, connected: true, transport: 'wifi', reason: 'initial' })).toBe(true);
        expect(isNetworkDefinitelyOffline()).toBe(false);
        expect(recovered).toEqual([]);

        // Duplicate seq ignored
        expect(recordAndroidNetworkState({ seq: 1, connected: false, transport: 'none', reason: 'lost' })).toBe(false);
        expect(isNetworkDefinitelyOffline()).toBe(false);

        // Disconnect
        expect(recordAndroidNetworkState({ seq: 2, connected: false, transport: 'none', reason: 'lost' })).toBe(true);
        expect(isNetworkDefinitelyOffline()).toBe(true);
        expect(recovered).toEqual([]);

        // Reconnect on cellular -> recovery emitted
        expect(recordAndroidNetworkState({ seq: 3, connected: true, transport: 'cellular', reason: 'available' })).toBe(true);
        expect(isNetworkDefinitelyOffline()).toBe(false);
        expect(recovered).toEqual(['cellular:available']);

        // Switch cellular -> wifi -> recovery emitted
        expect(recordAndroidNetworkState({ seq: 4, connected: true, transport: 'wifi', reason: 'capabilities' })).toBe(true);
        expect(recovered).toEqual(['cellular:available', 'wifi:capabilities']);

        unsub();
    });

    it('retries bounded autoRetryDelaysMs on transient unreachable errors and succeeds on retry', async () => {
        const { controller, sleepCalls } = createController([10, 20]);
        loadAudioSourceMock
            .mockResolvedValueOnce({ kind: 'unavailable', failure: unreachableAudio() })
            .mockResolvedValueOnce({ kind: 'ok', audioSrc: 'https://cdn.example/1-recovered.mp3' });

        const result = await controller.recoverOnlinePlaybackSource({
            failedSrc: 'https://cdn.example/1.mp3',
            resumeAt: 42,
            autoplay: true,
        });

        expect(result).toEqual({ recovered: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(2);
        expect(sleepCalls).toEqual([10]);
        expect(setAudioSrcMock).toHaveBeenCalledWith('https://cdn.example/1-recovered.mp3');
    });

    it('skips bounded retries immediately when network is definitely offline', async () => {
        recordAndroidNetworkState({ seq: 1, connected: false, transport: 'none', reason: 'lost' });
        const { controller, sleepCalls } = createController([10, 20]);
        loadAudioSourceMock.mockResolvedValue({ kind: 'unavailable', failure: unreachableAudio() });

        const result = await controller.recoverOnlinePlaybackSource({
            failedSrc: 'https://cdn.example/1.mp3',
            autoplay: true,
        });

        expect(result).toMatchObject({ recovered: false, failure: { case: 'unreachable' } });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(1);
        expect(sleepCalls).toEqual([]);
    });

    it('aborts bounded retries immediately if the user switches songs during retry backoff', async () => {
        const { controller } = createController([10, 20]);
        let called = 0;
        loadAudioSourceMock.mockImplementation(async () => {
            called += 1;
            if (called === 1) {
                askForSong(otherSong);
            }
            return { kind: 'unavailable', failure: unreachableAudio() };
        });

        const result = await controller.recoverOnlinePlaybackSource({
            failedSrc: 'https://cdn.example/1.mp3',
            autoplay: true,
        });

        expect(result).toEqual({ recovered: false, stale: true });
        expect(loadAudioSourceMock).toHaveBeenCalledTimes(1);
    });
});
