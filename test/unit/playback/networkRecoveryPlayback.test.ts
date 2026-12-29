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
    NETWORK_RECOVERY_MAX_WAIT_WINDOW_MS,
    RECENT_NETWORK_TRANSITION_WINDOW_MS,
} from '@/components/app/playback/start/networkResumeBuffer';
import { askForSong, askedSongKeyRef, startOfAskedSong } from '@/components/app/playback/currentSong';
import { captureTransportIntentMark, noteExplicitPauseIntent, subscribeExplicitPauseIntent } from '@/services/playbackFade';
import {
    mediaFailureOf,
    onlineFailureOf,
    shouldPauseForNetworkRecovery,
    stopsPlayback,
} from '@/services/onlineMusic/failure/onlineFailureCase';
import {
    isNetworkDefinitelyOffline,
    isPendingNetworkRecoveryActive,
    recordAndroidNetworkState,
    resetAndroidNetworkStateForTests,
    subscribeNetworkRecovery,
    subscribePendingNetworkRecovery,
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
        // Mid-playback HLS fatal networkError (without 4xx) pauses in place preserving breakpoint
        const hlsNetworkErr = mediaFailureOf(null, 'qq', { type: 'networkError', details: 'fragLoadError', fatal: true });
        const hlsForbiddenErr = mediaFailureOf(null, 'qq', { type: 'networkError', details: 'manifestLoadError', fatal: true, httpStatus: 403 });
        const hlsDecodeErr = mediaFailureOf(null, 'qq', { type: 'mediaError', details: 'bufferStalledError', fatal: true });
        expect(shouldPauseForNetworkRecovery(hlsNetworkErr, false)).toBe(true);
        expect(shouldPauseForNetworkRecovery(hlsForbiddenErr, true)).toBe(false);
        expect(shouldPauseForNetworkRecovery(hlsDecodeErr, true)).toBe(false);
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

    it('retains pending resume when network drops offline before buffered timer expires and resumes on later recovery', () => {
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

                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                });
                expect(controller.hasPending()).toBe(true);

                // Network drops back offline before the buffered delay expires.
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS - 50);
                recordAndroidNetworkState({
                    seq: 3,
                    connected: false,
                    validated: false,
                    transport: 'none',
                    reason: 'lost',
                });

                // Timer fires while offline -> must NOT resume, and must KEEP pending for later recovery.
                vi.advanceTimersByTime(50);
                expect(onBeforeResume).not.toHaveBeenCalled();
                expect(resume).not.toHaveBeenCalled();
                expect(controller.hasPending()).toBe(true);

                // Later online recovery wakes up the retained pending resume once.
                recordAndroidNetworkState({
                    seq: 4,
                    connected: true,
                    validated: true,
                    transport: 'wifi',
                    networkHandle: '303',
                    generation: 2,
                    reason: 'available',
                });
                expect(onBeforeResume).toHaveBeenCalledTimes(1);
                expect(resume).toHaveBeenCalledTimes(1);
                expect(controller.hasPending()).toBe(false);
            } finally {
                unsub();
                controller.clear();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('rejects buffered auto-resume on clock rollback (elapsedMs < 0) and when outside recentWindowMs', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'));
            askForSong(song);
            const failedStart = startOfAskedSong();
            const songKey = askedSongKeyRef.current;

            const onBeforeResume = vi.fn();
            const resume = vi.fn();
            let currentNow = 10_000;
            const recentRecovery = {
                generation: 1,
                timestampMs: 10_500, // Future relative to currentNow -> elapsedMs = -500 (clock rollback)
                seq: 2,
                transport: 'cellular' as const,
            };

            const controller = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume,
                now: () => currentNow,
                getLastRecovery: () => recentRecovery,
                isOffline: () => false,
            });

            try {
                // Case A: Clock rollback (elapsedMs < 0) keeps pending but does NOT schedule buffered timer.
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                });
                expect(controller.hasPending()).toBe(true);
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS + RECENT_NETWORK_TRANSITION_WINDOW_MS);
                expect(onBeforeResume).not.toHaveBeenCalled();
                expect(resume).not.toHaveBeenCalled();
                expect(controller.hasPending()).toBe(true);

                // Case B: Recovery older than recentWindowMs (elapsedMs > recentWindowMs) does NOT schedule buffered timer.
                currentNow = recentRecovery.timestampMs + RECENT_NETWORK_TRANSITION_WINDOW_MS + 1;
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                });
                expect(controller.hasPending()).toBe(true);
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS + RECENT_NETWORK_TRANSITION_WINDOW_MS);
                expect(onBeforeResume).not.toHaveBeenCalled();
                expect(resume).not.toHaveBeenCalled();
                expect(controller.hasPending()).toBe(true);
            } finally {
                controller.clear();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('isolates consumed generations per songKey and deduplicates songKey=null under the __unknown__ bucket', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            const onBeforeResume = vi.fn();
            const resumeA = vi.fn();
            const resumeB = vi.fn();
            const resumeUnknown = vi.fn();

            const controller = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume,
            });

            try {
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

                // 1) Song A consumes generation 1.
                askForSong(song);
                const songAKey = askedSongKeyRef.current;
                const songAStart = startOfAskedSong();
                controller.registerPending({
                    songKey: songAKey,
                    failedStart: songAStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: resumeA,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resumeA).toHaveBeenCalledTimes(1);

                // Re-registering Song A under the same generation 1 is blocked.
                controller.registerPending({
                    songKey: songAKey,
                    failedStart: songAStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: resumeA,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resumeA).toHaveBeenCalledTimes(1);

                // 2) Switching to Song B within the same generation 1 is isolated and allowed once.
                askForSong(otherSong);
                const songBKey = askedSongKeyRef.current;
                const songBStart = startOfAskedSong();
                controller.registerPending({
                    songKey: songBKey,
                    failedStart: songBStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: resumeB,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resumeB).toHaveBeenCalledTimes(1);

                // Re-registering Song B under the same generation 1 is blocked.
                controller.registerPending({
                    songKey: songBKey,
                    failedStart: songBStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: resumeB,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resumeB).toHaveBeenCalledTimes(1);

                // 3) songKey=null uses the isolated __unknown__ bucket: allowed once for generation 1, then blocked.
                controller.registerPending({
                    songKey: null,
                    failedStart: songBStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: resumeUnknown,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resumeUnknown).toHaveBeenCalledTimes(1);

                controller.registerPending({
                    songKey: null,
                    failedStart: songBStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: resumeUnknown,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resumeUnknown).toHaveBeenCalledTimes(1);

                // A newer generation (2) wakes up the __unknown__ bucket again.
                recordAndroidNetworkState({
                    seq: 3,
                    connected: true,
                    validated: true,
                    transport: 'wifi',
                    networkHandle: '303',
                    generation: 2,
                    reason: 'capabilities',
                });
                controller.handleNetworkRecovery();
                expect(resumeUnknown).toHaveBeenCalledTimes(2);
            } finally {
                controller.clear();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('overwrites the previous buffered timer on consecutive registerPending calls and drops stale callbacks', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
            askForSong(song);
            const failedStart = startOfAskedSong();
            const songKey = askedSongKeyRef.current;

            const onBeforeResume = vi.fn();
            const firstResume = vi.fn();
            const secondResume = vi.fn();
            const staleResume = vi.fn();
            const finalResume = vi.fn();

            const controller = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume,
            });

            try {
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

                // Register first pending, then supersede it partway through the delay.
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: firstResume,
                });
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS - 50);
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: secondResume,
                });

                // At the first timer's original deadline, neither callback should have fired.
                vi.advanceTimersByTime(50);
                expect(firstResume).not.toHaveBeenCalled();
                expect(secondResume).not.toHaveBeenCalled();

                // At the second timer's deadline, only the latest callback executes.
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS - 50);
                expect(firstResume).not.toHaveBeenCalled();
                expect(secondResume).toHaveBeenCalledTimes(1);
                expect(onBeforeResume).toHaveBeenCalledTimes(1);
                expect(controller.hasPending()).toBe(false);

                // Defensive check: even if a superseded timer callback still fires, `pending !== nextPending` drops it.
                recordAndroidNetworkState({
                    seq: 3,
                    connected: true,
                    validated: true,
                    transport: 'wifi',
                    networkHandle: '303',
                    generation: 2,
                    reason: 'capabilities',
                });
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: staleResume,
                });
                vi.advanceTimersByTime(100);
                const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementationOnce(() => undefined);
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume: finalResume,
                });
                clearTimeoutSpy.mockRestore();

                // The stale timer fires first and is ignored; only finalResume runs at its own deadline.
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS - 100);
                expect(staleResume).not.toHaveBeenCalled();
                expect(finalResume).not.toHaveBeenCalled();

                vi.advanceTimersByTime(100);
                expect(staleResume).not.toHaveBeenCalled();
                expect(finalResume).toHaveBeenCalledTimes(1);
                expect(onBeforeResume).toHaveBeenCalledTimes(2);
            } finally {
                controller.clear();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('anchors short-window matching to failedAtMs across long recovery retries and returns whether a wake source exists', () => {
        vi.useFakeTimers();
        try {
            let currentNow = 10_000;
            let offline = false;
            let recentRecovery: {
                generation: number;
                timestampMs: number;
                seq: number;
                transport: 'wifi' | 'cellular';
            } | null = null;

            askForSong(song);
            const failedStart = startOfAskedSong();
            const songKey = askedSongKeyRef.current;

            const onBeforeResume = vi.fn();
            const resume = vi.fn();
            const controller = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume,
                now: () => currentNow,
                getLastRecovery: () => recentRecovery,
                isOffline: () => offline,
            });

            try {
                // 1) Network switch happened 500ms before MEDIA_ERR_NETWORK (at 9500ms),
                //    failure started at 10000ms, recovery retries exhausted 3500ms later (at 13500ms > 3000ms).
                recentRecovery = { generation: 1, timestampMs: 9_500, seq: 2, transport: 'cellular' };
                currentNow = 13_500;
                const registeredBefore = controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: 10_000,
                });
                expect(registeredBefore).toBe(true);
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resume).toHaveBeenCalledTimes(1);

                // Same generation cannot trigger again and returns false.
                const registeredDuplicate = controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: 10_000,
                });
                expect(registeredDuplicate).toBe(false);

                // 2) Network switch happened DURING recovery wait (at 12000ms, between failedAtMs=10000 and now=14000).
                recentRecovery = { generation: 2, timestampMs: 12_000, seq: 3, transport: 'wifi' };
                currentNow = 14_000;
                const registeredDuring = controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: 10_000,
                });
                expect(registeredDuring).toBe(true);
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resume).toHaveBeenCalledTimes(2);

                // 3) Network switch happened >3000ms BEFORE failedAtMs -> outside window, returns false.
                recentRecovery = { generation: 3, timestampMs: 6_999, seq: 4, transport: 'cellular' };
                currentNow = 14_000;
                const registeredExpired = controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: 10_000,
                });
                expect(registeredExpired).toBe(false);
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resume).toHaveBeenCalledTimes(2);

                // 4) Clock rollback: recent.timestampMs > currentNow -> returns false.
                recentRecovery = { generation: 4, timestampMs: 15_000, seq: 5, transport: 'wifi' };
                currentNow = 14_000;
                const registeredRollback = controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: 10_000,
                });
                expect(registeredRollback).toBe(false);
                vi.advanceTimersByTime(BUFFERED_NETWORK_RESUME_DELAY_MS);
                expect(resume).toHaveBeenCalledTimes(2);

                // 5) Confirmed offline always returns true so later online transition can wake it up.
                offline = true;
                recentRecovery = null;
                const registeredOffline = controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: 10_000,
                });
                expect(registeredOffline).toBe(true);
            } finally {
                controller.clear();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('publishes pendingNetworkRecovery state, enforces bounded wait window, and clears on explicit pause', () => {
        vi.useFakeTimers();
        try {
            let currentNow = 50_000;
            let offline = true;
            askForSong(song);
            const failedStart = startOfAskedSong();
            const songKey = askedSongKeyRef.current;

            const transitions: boolean[] = [];
            const unsubPending = subscribePendingNetworkRecovery(() => {
                transitions.push(isPendingNetworkRecoveryActive());
            });

            const resume = vi.fn();
            const controller = createNetworkResumeController({
                getAskedSongKey: () => askedSongKeyRef.current,
                getStartOfAskedSong: () => startOfAskedSong(),
                onBeforeResume: vi.fn(),
                now: () => currentNow,
                getLastRecovery: () => null,
                isOffline: () => offline,
            });
            const unsubExplicitPause = subscribeExplicitPauseIntent(() => {
                controller.clear();
            });

            try {
                expect(isPendingNetworkRecoveryActive()).toBe(false);

                // 1) Offline pending registration publishes pendingNetworkRecovery=true.
                expect(controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: currentNow,
                })).toBe(true);
                expect(isPendingNetworkRecoveryActive()).toBe(true);
                expect(transitions).toEqual([true]);

                // 2) Recovery within NETWORK_RECOVERY_MAX_WAIT_WINDOW_MS resumes and clears pending flag.
                currentNow += 3 * 60 * 1000;
                offline = false;
                controller.handleNetworkRecovery();
                expect(resume).toHaveBeenCalledTimes(1);
                expect(isPendingNetworkRecoveryActive()).toBe(false);
                expect(transitions).toEqual([true, false]);

                // 3) Pending recovery older than NETWORK_RECOVERY_MAX_WAIT_WINDOW_MS expires without auto-resuming.
                offline = true;
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: currentNow,
                });
                expect(isPendingNetworkRecoveryActive()).toBe(true);

                currentNow += NETWORK_RECOVERY_MAX_WAIT_WINDOW_MS + 1;
                offline = false;
                controller.handleNetworkRecovery();
                expect(resume).toHaveBeenCalledTimes(1);
                expect(controller.hasPending()).toBe(false);
                expect(isPendingNetworkRecoveryActive()).toBe(false);

                // 4) Explicit user pause immediately clears pending recovery and publishes false.
                offline = true;
                controller.registerPending({
                    songKey,
                    failedStart,
                    transportIntent: captureTransportIntentMark(),
                    resume,
                    failedAtMs: currentNow,
                });
                expect(isPendingNetworkRecoveryActive()).toBe(true);

                noteExplicitPauseIntent(currentNow + 100);
                expect(controller.hasPending()).toBe(false);
                expect(isPendingNetworkRecoveryActive()).toBe(false);
            } finally {
                unsubExplicitPause();
                unsubPending();
                controller.clear();
            }
        } finally {
            vi.useRealTimers();
        }
    });
});
