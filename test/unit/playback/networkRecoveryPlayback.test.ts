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
import {
    BUFFERED_NETWORK_RESUME_DELAY_MS,
    createNetworkResumeController,
    RECENT_NETWORK_TRANSITION_WINDOW_MS,
} from '@/components/app/playback/start/networkResumeBuffer';
import { askForSong, askedSongKeyRef, startOfAskedSong } from '@/components/app/playback/currentSong';
import { captureTransportIntentMark, noteExplicitPauseIntent } from '@/services/playbackFade';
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

    it('auto-resumes once via short-window buffer when native network switch arrives before playback error', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(song);
            const failedStart = startOfAskedSong();
            const songKey = askedSongKeyRef.current;

            const onBeforeResume = vi.fn();
            const resume = vi.fn();
            const controller = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume,
            });
            const unsub = subscribeNetworkRecovery(() => controller.handleNetworkRecovery());

            try {
                // Initial Wi-Fi snapshot.
                recordAndroidNetworkState({
                    seq: 1,
                    connected: true,
                    validated: true,
                    transport: 'wifi',
                    networkHandle: '101',
                    generation: 0,
                    reason: 'initial',
                });

                // 1) Native switches Wi-Fi -> Cellular BEFORE <audio> emits MEDIA_ERR_NETWORK.
                recordAndroidNetworkState({
                    seq: 2,
                    connected: true,
                    validated: true,
                    transport: 'cellular',
                    networkHandle: '202',
                    generation: 1,
                    reason: 'capabilities',
                });
                expect(resume).not.toHaveBeenCalled();

                // 2) 150ms later, MEDIA_ERR_NETWORK pauses playback and registers pending resume.
                vi.advanceTimersByTime(150);
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                });

                // Short-window buffer schedules one controlled auto-resume.
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS - 1);
                expect(resume).not.toHaveBeenCalled();
                vi.advanceTimersByTime(1);
                expect(onBeforeResume).toHaveBeenCalledTimes(1);
                expect(resume).toHaveBeenCalledTimes(1);

                // 3) Loop guard: if playback fails again within 3s under the SAME generation (1), do NOT auto-resume again.
                vi.advanceTimersByTime(200);
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                });
                vi.advanceTimersByTime(RECENT_NETWORK_TRANSITION_WINDOW_MS);
                expect(resume).toHaveBeenCalledTimes(1);

                // 4) A NEW network transition (generation 2, e.g. VPN toggle) wakes up the paused track once more.
                recordAndroidNetworkState({
                    seq: 3,
                    connected: true,
                    validated: true,
                    transport: 'vpn',
                    networkHandle: '303',
                    generation: 2,
                    reason: 'capabilities',
                });
                expect(resume).toHaveBeenCalledTimes(2);
            } finally {
                unsub();
                controller.clear();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('cancels buffered auto-resume when user explicitly pauses or switches songs during the short window', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(song);
            const failedStart = startOfAskedSong();
            const songKey = askedSongKeyRef.current;

            const resume = vi.fn();
            const controller = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume: vi.fn(),
            });

            // Establish initial state then trigger a Captive Portal validation transition.
            recordAndroidNetworkState({
                seq: 1,
                connected: true,
                validated: false,
                transport: 'wifi',
                networkHandle: '101',
                generation: 0,
            });
            recordAndroidNetworkState({
                seq: 2,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '101',
                generation: 1,
            });

            // Case A: User explicitly pauses during the buffered delay -> must NOT auto-resume.
            controller.registerPending({
                songKey,
                failedStart,
                transportIntent: captureTransportIntentMark(),
                resume,
            });
            vi.advanceTimersByTime(50);
            noteExplicitPauseIntent(Date.now());
            vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
            expect(resume).not.toHaveBeenCalled();
            expect(controller.hasPending()).toBe(false);

            // Case B: New transition arrives, failure registers pending, user switches to another song -> must NOT auto-resume.
            recordAndroidNetworkState({
                seq: 3,
                connected: true,
                validated: true,
                transport: 'wifi',
                networkHandle: '102',
                generation: 2,
            });
            controller.registerPending({
                songKey,
                failedStart,
                transportIntent: captureTransportIntentMark(),
                resume,
            });
            vi.advanceTimersByTime(50);
            askForSong(otherSong);
            vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
            expect(resume).not.toHaveBeenCalled();
            expect(controller.hasPending()).toBe(false);

            controller.clear();
        } finally {
            vi.useRealTimers();
        }
    });
});
