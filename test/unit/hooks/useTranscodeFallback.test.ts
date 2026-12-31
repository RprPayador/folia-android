// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue, type MotionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type LocalSong, type SongResult } from '@/types';
import type {
    PlaybackRecoveryTarget,
    PlaybackRepresentation,
    TranscodeFallbackResult,
} from '@/types/playbackRecovery';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { stubElectronBridge } from '../helpers/electronBridge';

// test/unit/hooks/useTranscodeFallback.test.ts
// Verifies pre-guards, tail/warm/active routing, concurrent request deduplication,
// generationRef cancellation on audioSrc change & unmount, 64-entry failure cache reset, and CANCELLED exemption.

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason: unknown) => void;
}

const createDeferred = <T>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const transcodeMocks = vi.hoisted(() => ({
    startPlayableTranscode: vi.fn(),
    cancelPlayableTranscode: vi.fn(),
    registerPlaybackRepresentation: vi.fn(),
    setStatusMessage: vi.fn(),
}));

vi.mock('@/services/playbackRecovery/playableSourceService', () => ({
    startPlayableTranscode: (...args: unknown[]) => transcodeMocks.startPlayableTranscode(...args),
    cancelPlayableTranscode: (...args: unknown[]) => transcodeMocks.cancelPlayableTranscode(...args),
}));

vi.mock('@/services/playbackRecovery/representationRegistry', () => ({
    registerPlaybackRepresentation: (...args: unknown[]) => transcodeMocks.registerPlaybackRepresentation(...args),
}));

vi.mock('@/stores/useStatusMessageStore', () => ({
    setStatusMessage: (...args: unknown[]) => transcodeMocks.setStatusMessage(...args),
}));

const { useTranscodeFallback } = await import('@/hooks/useTranscodeFallback');

const makeLocalSong = (id: string, revision = 'rev-1'): SongResult => ({
    id,
    name: `Local ${id}`,
    artists: [],
    album: { id: 'alb', name: 'Album', picUrl: '' },
    duration: 180000,
    isLocal: true,
    localRef: { songId: id, fileName: `${id}.flac` },
    sourceRef: { kind: 'local', mediaId: id },
    playbackSourceRevision: revision,
} as unknown as SongResult);

const makeOnlineSong = (id: string): SongResult => ({
    id,
    name: `Online ${id}`,
    artists: [],
    album: { id: 'alb', name: 'Album', picUrl: '' },
    duration: 180000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as SongResult);

const makeAudioElement = (options: {
    src?: string;
    currentSrc?: string;
    errorCode?: number | null;
    currentTime?: number;
    paused?: boolean;
    ended?: boolean;
} = {}): HTMLAudioElement => ({
    currentSrc: options.currentSrc ?? '',
    currentTime: options.currentTime ?? 0,
    paused: options.paused ?? false,
    ended: options.ended ?? false,
    error: options.errorCode != null ? { code: options.errorCode } : null,
    getAttribute: (name: string) => (name === 'src' ? (options.src ?? null) : null),
} as unknown as HTMLAudioElement);

const makeRepresentation = (songKey: string, url = 'folia-transcode://recovered.flac'): PlaybackRepresentation => ({
    songKey,
    sourceRevision: 'rev-1',
    representationId: `rep-${songKey}`,
    kind: 'transcoded',
    url,
    mimeType: 'audio/flac',
    timelineOffsetSec: 0,
});

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

describe('useTranscodeFallback', () => {
    let container: HTMLDivElement;
    let root: Root;
    let restoreElectronBridge: (() => void) | null = null;
    let handleFallback: ((element: HTMLAudioElement) => boolean) | null;
    let currentTime: MotionValue<number>;
    let pendingResumeTimeRef: { current: number | null };
    let shouldAutoPlayRef: { current: boolean };
    let getRecoveryTarget: ReturnType<typeof vi.fn<(element: HTMLAudioElement) => PlaybackRecoveryTarget | null>>;
    let replaceRecoverySource: ReturnType<typeof vi.fn<(element: HTMLAudioElement, failedSource: string, nextSource: string) => boolean>>;
    let clearFailedWarmSource: ReturnType<typeof vi.fn<(element: HTMLAudioElement, failedSource: string) => void>>;
    let abortTransition: ReturnType<typeof vi.fn<() => void>>;
    let handleTailEnded: ReturnType<typeof vi.fn<() => void>>;
    let skipAfterPlaybackFailure: ReturnType<typeof vi.fn<() => void>>;
    const localSongs: LocalSong[] = [];

    const Probe = ({ audioSrc }: { audioSrc: string | null }) => {
        handleFallback = useTranscodeFallback({
            audioSrc,
            localSongs,
            currentTime,
            pendingResumeTimeRef,
            shouldAutoPlayRef,
            getRecoveryTarget,
            replaceRecoverySource,
            clearFailedWarmSource,
            abortTransition,
            handleTailEnded,
            skipAfterPlaybackFailure,
        });
        return null;
    };

    const renderProbe = (audioSrc: string | null = 'file:///initial.flac') => {
        act(() => {
            root.render(createElement(Probe, { audioSrc }));
        });
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        restoreElectronBridge = stubElectronBridge({ requestTranscodeFallback: vi.fn() });

        useAudioSettingsStore.setState({ enableTranscodeFallback: true });
        usePlaybackStore.setState({ playerState: PlayerState.PLAYING });

        transcodeMocks.startPlayableTranscode.mockReset();
        transcodeMocks.cancelPlayableTranscode.mockReset();
        transcodeMocks.registerPlaybackRepresentation.mockReset();
        transcodeMocks.setStatusMessage.mockReset();

        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        currentTime = motionValue(12.5);
        pendingResumeTimeRef = { current: null };
        shouldAutoPlayRef = { current: false };
        getRecoveryTarget = vi.fn<(element: HTMLAudioElement) => PlaybackRecoveryTarget | null>(() => null);
        replaceRecoverySource = vi.fn<(element: HTMLAudioElement, failedSource: string, nextSource: string) => boolean>(() => true);
        clearFailedWarmSource = vi.fn<(element: HTMLAudioElement, failedSource: string) => void>();
        abortTransition = vi.fn<() => void>();
        handleTailEnded = vi.fn<() => void>();
        skipAfterPlaybackFailure = vi.fn<() => void>();
        handleFallback = null;

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        restoreElectronBridge?.();
        restoreElectronBridge = null;
        useAudioSettingsStore.setState({ enableTranscodeFallback: true });
        usePlaybackStore.setState({ playerState: PlayerState.IDLE });
        vi.restoreAllMocks();
    });

    it('rejects ineligible failures via pre-guards (disabled, no electron bridge, non-transcodable error, folia-transcode source, online song)', () => {
        const song = makeLocalSong('loc-1');
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song, source: 'file:///a.flac' });
        renderProbe();

        // 1. Disabled in audio settings.
        act(() => {
            useAudioSettingsStore.setState({ enableTranscodeFallback: false });
        });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///a.flac', errorCode: 3 }))).toBe(false);
        act(() => {
            useAudioSettingsStore.setState({ enableTranscodeFallback: true });
        });

        // 2. Missing window.electron.requestTranscodeFallback.
        stubElectronBridge({});
        expect(handleFallback?.(makeAudioElement({ src: 'file:///a.flac', errorCode: 3 }))).toBe(false);
        stubElectronBridge({ requestTranscodeFallback: vi.fn() });

        // 3. Ineligible media error (MEDIA_ERR_NETWORK = 2, MEDIA_ERR_ABORTED = 1).
        expect(handleFallback?.(makeAudioElement({ src: 'file:///a.flac', errorCode: 2 }))).toBe(false);
        expect(handleFallback?.(makeAudioElement({ src: 'file:///a.flac', errorCode: 1 }))).toBe(false);

        // 4. Already a folia-transcode: URL.
        expect(handleFallback?.(makeAudioElement({ currentSrc: 'folia-transcode://already.flac', errorCode: 4 }))).toBe(false);

        // 5. Online song (neither local nor Navidrome).
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song: makeOnlineSong('net-1'), source: 'https://a.mp3' });
        expect(handleFallback?.(makeAudioElement({ src: 'https://a.mp3', errorCode: 3 }))).toBe(false);

        // 6. Missing recovery target.
        getRecoveryTarget.mockReturnValue(null);
        expect(handleFallback?.(makeAudioElement({ src: 'file:///a.flac', errorCode: 3 }))).toBe(false);

        expect(transcodeMocks.startPlayableTranscode).not.toHaveBeenCalled();
    });

    it('routes tail, warm, and active roles and deduplicates concurrent requests for the same deck and source', async () => {
        const song = makeLocalSong('loc-roles');
        renderProbe();

        // Tail role delegates immediately to handleTailEnded without transcoding.
        getRecoveryTarget.mockReturnValue({ deck: 'B', role: 'tail', song, source: 'file:///tail.flac' });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///tail.flac', errorCode: 3 }))).toBe(true);
        expect(handleTailEnded).toHaveBeenCalledTimes(1);
        expect(transcodeMocks.startPlayableTranscode).not.toHaveBeenCalled();

        // Active role starts playback-priority transcode, aborts transition, deduplicates concurrent calls, and restores resume position.
        const activeDeferred = createDeferred<TranscodeFallbackResult>();
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-active',
            result: activeDeferred.promise,
        });
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song, source: 'file:///active.flac' });
        const activeEl = makeAudioElement({ currentSrc: 'file:///active.flac', errorCode: 3, currentTime: 8 });

        expect(handleFallback?.(activeEl)).toBe(true);
        // Second call while in-flight is deduplicated by activeRequestsRef.
        expect(handleFallback?.(activeEl)).toBe(true);
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledTimes(1);
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledWith(song, 'file:///active.flac', localSongs, 'playback');
        expect(abortTransition).toHaveBeenCalledTimes(1);

        currentTime.set(14.2);
        const rep = makeRepresentation('local:loc-roles');
        activeDeferred.resolve({ ok: true, representation: rep });
        await flushMicrotasks();

        expect(transcodeMocks.registerPlaybackRepresentation).toHaveBeenCalledWith(rep);
        expect(pendingResumeTimeRef.current).toBeCloseTo(14.2, 5);
        expect(shouldAutoPlayRef.current).toBe(true);
        expect(replaceRecoverySource).toHaveBeenCalledWith(activeEl, 'file:///active.flac', rep.url);

        // Warm role starts warm-priority transcode and calls clearFailedWarmSource on failure without aborting active transition.
        const warmDeferred = createDeferred<TranscodeFallbackResult>();
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-warm',
            result: warmDeferred.promise,
        });
        const warmSong = makeLocalSong('loc-warm');
        getRecoveryTarget.mockReturnValue({ deck: 'B', role: 'warm', song: warmSong, source: 'file:///warm.flac' });
        const warmEl = makeAudioElement({ src: 'file:///warm.flac', errorCode: 4 });

        expect(handleFallback?.(warmEl)).toBe(true);
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenLastCalledWith(warmSong, 'file:///warm.flac', localSongs, 'warm');
        expect(abortTransition).toHaveBeenCalledTimes(1);

        warmDeferred.resolve({ ok: false, errorCode: 'FFMPEG_ERROR', message: 'cannot decode' });
        await flushMicrotasks();

        expect(clearFailedWarmSource).toHaveBeenCalledWith(warmEl, 'file:///warm.flac');
        expect(skipAfterPlaybackFailure).not.toHaveBeenCalled();
    });

    it('cancels in-flight transcodes via generationRef on audioSrc change and unmount and discards stale callbacks', async () => {
        const songA = makeLocalSong('loc-gen-a');
        const songB = makeLocalSong('loc-gen-b');
        renderProbe('file:///song-a.flac');

        // Start in-flight transcode, then change audioSrc before it resolves.
        const staleSuccess = createDeferred<TranscodeFallbackResult>();
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-stale-ok',
            result: staleSuccess.promise,
        });
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song: songA, source: 'file:///song-a.flac' });
        const elA = makeAudioElement({ src: 'file:///song-a.flac', errorCode: 3 });

        expect(handleFallback?.(elA)).toBe(true);
        renderProbe('file:///song-b.flac');
        expect(transcodeMocks.cancelPlayableTranscode).toHaveBeenCalledWith('req-stale-ok', 'A:file:///song-a.flac', expect.any(Map));

        // Stale resolve must be ignored.
        staleSuccess.resolve({ ok: true, representation: makeRepresentation('local:loc-gen-a') });
        await flushMicrotasks();
        expect(transcodeMocks.registerPlaybackRepresentation).not.toHaveBeenCalled();
        expect(replaceRecoverySource).not.toHaveBeenCalled();

        // Start another in-flight transcode, change audioSrc before it fails -> stale rejection ignored.
        const staleFailure = createDeferred<TranscodeFallbackResult>();
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-stale-err',
            result: staleFailure.promise,
        });
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song: songB, source: 'file:///song-b.flac' });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///song-b.flac', errorCode: 3 }))).toBe(true);

        renderProbe('file:///song-c.flac');
        staleFailure.resolve({ ok: false, errorCode: 'DECODE_FAIL' });
        await flushMicrotasks();
        expect(skipAfterPlaybackFailure).not.toHaveBeenCalled();

        // Start a request and unmount -> unmount effect cancels in-flight request.
        const unmountDeferred = createDeferred<TranscodeFallbackResult>();
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-unmount',
            result: unmountDeferred.promise,
        });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///song-c.flac', errorCode: 3 }))).toBe(true);
        act(() => {
            root.unmount();
        });
        root = createRoot(container);
        expect(transcodeMocks.cancelPlayableTranscode).toHaveBeenCalledWith('req-unmount', 'A:file:///song-c.flac', expect.any(Map));
    });

    it('remembers failures to skip retries, clears the cache at 64 entries, and exempts CANCELLED errors', async () => {
        renderProbe();

        // 1. CANCELLED error is NOT remembered -> a subsequent attempt starts transcoding again.
        const cancelledSong = makeLocalSong('loc-cancelled');
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song: cancelledSong, source: 'file:///cancelled.flac' });
        const cancelledEl = makeAudioElement({ src: 'file:///cancelled.flac', errorCode: 3 });

        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-cancel-1',
            result: Promise.resolve({ ok: false, errorCode: 'CANCELLED', message: 'cancelled' }),
        });
        expect(handleFallback?.(cancelledEl)).toBe(true);
        await flushMicrotasks();
        expect(skipAfterPlaybackFailure).toHaveBeenCalledTimes(1);

        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-cancel-2',
            result: Promise.resolve({ ok: true, representation: makeRepresentation('local:loc-cancelled') }),
        });
        expect(handleFallback?.(cancelledEl)).toBe(true);
        await flushMicrotasks();
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledTimes(2);
        expect(replaceRecoverySource).toHaveBeenCalledTimes(1);

        // 2. Fill 64 distinct remembered failures (0..63).
        transcodeMocks.startPlayableTranscode.mockClear();
        clearFailedWarmSource.mockClear();
        for (let index = 0; index < 64; index += 1) {
            const song = makeLocalSong(`fail-${index}`);
            const src = `file:///fail-${index}.flac`;
            getRecoveryTarget.mockReturnValue({ deck: 'B', role: 'warm', song, source: src });
            transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
                requestId: `req-fail-${index}`,
                result: Promise.resolve({ ok: false, errorCode: 'FFMPEG_FAILED' }),
            });
            expect(handleFallback?.(makeAudioElement({ src, errorCode: 3 }))).toBe(true);
            await flushMicrotasks();
        }
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledTimes(64);
        expect(clearFailedWarmSource).toHaveBeenCalledTimes(64);

        // Hitting failure #0 again skips transcoding and directly clears warm slot.
        const firstSong = makeLocalSong('fail-0');
        getRecoveryTarget.mockReturnValue({ deck: 'B', role: 'warm', song: firstSong, source: 'file:///fail-0.flac' });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///fail-0.flac', errorCode: 3 }))).toBe(true);
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledTimes(64);
        expect(clearFailedWarmSource).toHaveBeenCalledTimes(65);

        // Also verify active role hitting remembered failure aborts transition and skips immediately.
        abortTransition.mockClear();
        skipAfterPlaybackFailure.mockClear();
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song: firstSong, source: 'file:///fail-0.flac' });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///fail-0.flac', errorCode: 3 }))).toBe(true);
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledTimes(64);
        expect(abortTransition).toHaveBeenCalledTimes(1);
        expect(skipAfterPlaybackFailure).toHaveBeenCalledTimes(1);

        // 3. 65th distinct failure clears the 64-entry set wholesale before inserting #64.
        const song64 = makeLocalSong('fail-64');
        getRecoveryTarget.mockReturnValue({ deck: 'B', role: 'warm', song: song64, source: 'file:///fail-64.flac' });
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-fail-64',
            result: Promise.resolve({ ok: false, errorCode: 'FFMPEG_FAILED' }),
        });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///fail-64.flac', errorCode: 3 }))).toBe(true);
        await flushMicrotasks();
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledTimes(65);

        // Because the set was cleared at 64, fail-0 is no longer remembered and starts a fresh transcode.
        getRecoveryTarget.mockReturnValue({ deck: 'B', role: 'warm', song: firstSong, source: 'file:///fail-0.flac' });
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-retry-0',
            result: Promise.resolve({ ok: true, representation: makeRepresentation('local:fail-0') }),
        });
        expect(handleFallback?.(makeAudioElement({ src: 'file:///fail-0.flac', errorCode: 3 }))).toBe(true);
        await flushMicrotasks();
        expect(transcodeMocks.startPlayableTranscode).toHaveBeenCalledTimes(66);
    });

    it('preserves a newer pendingResumeTimeRef seek written before transcode source replacement completes', async () => {
        const song = makeLocalSong('loc-seek-race');
        renderProbe();

        const deferred = createDeferred<TranscodeFallbackResult>();
        transcodeMocks.startPlayableTranscode.mockReturnValueOnce({
            requestId: 'req-seek-race',
            result: deferred.promise,
        });
        getRecoveryTarget.mockReturnValue({ deck: 'A', role: 'active', song, source: 'file:///seek-race.flac' });
        const activeEl = makeAudioElement({ currentSrc: 'file:///seek-race.flac', errorCode: 3, currentTime: 8 });

        expect(handleFallback?.(activeEl)).toBe(true);

        // User triggers a pre-metadata seek to 96s before transcode finishes; even if currentTime were reset, pending wins.
        pendingResumeTimeRef.current = 96;
        currentTime.set(0);

        deferred.resolve({ ok: true, representation: makeRepresentation('local:loc-seek-race') });
        await flushMicrotasks();

        expect(pendingResumeTimeRef.current).toBe(96);
        expect(replaceRecoverySource).toHaveBeenCalledWith(activeEl, 'file:///seek-race.flac', 'folia-transcode://recovered.flac');
    });
});
