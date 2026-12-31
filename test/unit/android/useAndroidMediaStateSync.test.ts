// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import type { FoliaAndroidNativePlugin } from '../../../src/platform/runtime';
import {
    useAndroidMediaStateSync,
    type UseAndroidMediaStateSyncParams,
} from '../../../src/hooks/android-bridge/useAndroidMediaStateSync';
import * as mediaResolution from '../../../src/hooks/android-bridge/mediaResolution';
import { resetAndroidAudioInterruptionStateForTests } from '../../../src/services/androidAudioInterruption';
import {
    createDeferred,
    createFakeFoliaAndroidPlugin,
    resetAndroidDocumentRootStyles,
} from './fakeFoliaAndroidPlugin';
import {
    createAndroidBridgeRuntime,
    createAndroidBridgeSharedRefs,
    createSubhookMountHarness,
    createTestSong,
    flushMicrotasks,
    type SubhookMountHarness,
} from './androidBridgeSubhookHarness';

// Direct deterministic unit tests for useAndroidMediaStateSync covering error tolerance,
// 192KB inline cover filtering, dual-stream count, network recovery gating, local cover races, and throttled sync.

let activeHarness: SubhookMountHarness<UseAndroidMediaStateSyncParams> | null = null;

const createBaseSyncParams = (
    overrides: Partial<UseAndroidMediaStateSyncParams>,
): UseAndroidMediaStateSyncParams => ({
    runtime: createAndroidBridgeRuntime(null),
    refs: createAndroidBridgeSharedRefs(),
    isPlaybackHydrated: true,
    currentSong: createTestSong(),
    cachedCoverUrl: null,
    duration: 180,
    currentTime: motionValue(12),
    unknownArtistLabel: 'Unknown Artist',
    isPlaying: false,
    isBuffering: false,
    pendingNetworkRecovery: false,
    effectiveIsPlaying: false,
    effectiveRepeatMode: 'off',
    effectiveShuffleMode: 'none',
    playQueue: [],
    storeAudioSrc: 'https://cdn.example.com/track.mp3',
    dismissalRecoveryTick: 0,
    ...overrides,
});

const resetSharedState = () => {
    vi.useRealTimers();
    resetAndroidAudioInterruptionStateForTests();
    resetAndroidDocumentRootStyles();
};

beforeEach(() => {
    resetSharedState();
});

afterEach(async () => {
    if (activeHarness) {
        await activeHarness.unmount();
        activeHarness = null;
    }
    resetSharedState();
    vi.restoreAllMocks();
});

describe('useAndroidMediaStateSync', () => {
    it('warns without throwing when clearMediaState and updateMediaState reject', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const clearErr = new Error('clearMediaState failed');
        const updateErr = new Error('updateMediaState failed');

        const fake = createFakeFoliaAndroidPlugin();
        fake.plugin.clearMediaState.mockRejectedValue(clearErr);
        fake.plugin.updateMediaState.mockRejectedValue(updateErr);
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();

        activeHarness = createSubhookMountHarness(useAndroidMediaStateSync);
        await activeHarness.mount(createBaseSyncParams({
            runtime,
            refs,
            currentSong: null,
            isPlaybackHydrated: true,
        }));
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to clear media state', clearErr);

        await activeHarness.rerender(createBaseSyncParams({
            runtime,
            refs,
            currentSong: createTestSong({ id: 'sync-err' }),
            isPlaybackHydrated: true,
        }));
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to sync media state', updateErr);
    });

    it('filters inline data-URL covers exceeding MAX_INLINE_COVER_DATA_URL_LENGTH (192KB)', async () => {
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();
        const prefix = 'data:image/png;base64,';
        const withinLimit = prefix + 'A'.repeat(mediaResolution.MAX_INLINE_COVER_DATA_URL_LENGTH - prefix.length);
        const overLimit = prefix + 'A'.repeat(mediaResolution.MAX_INLINE_COVER_DATA_URL_LENGTH - prefix.length + 1);
        const song = createTestSong({ id: 'cover-limit', album: { id: 'a1', name: 'Album', coverUrl: '' } });

        activeHarness = createSubhookMountHarness(useAndroidMediaStateSync);
        await activeHarness.mount(createBaseSyncParams({
            runtime,
            refs,
            currentSong: song,
            cachedCoverUrl: withinLimit,
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            coverUrl: withinLimit,
        }));

        await activeHarness.rerender(createBaseSyncParams({
            runtime,
            refs,
            currentSong: song,
            cachedCoverUrl: overLimit,
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            coverUrl: '',
        }));
    });

    it('reports activeMediaStreamCount=2 during isShowingTail and gates pendingNetworkRecovery on idle playback', async () => {
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();
        const song = createTestSong({ id: 'tail-stream' });

        activeHarness = createSubhookMountHarness(useAndroidMediaStateSync);

        // Playing with tail -> activeMediaStreamCount: 2, pendingNetworkRecovery: false.
        await activeHarness.mount(createBaseSyncParams({
            runtime,
            refs,
            currentSong: song,
            isPlaying: true,
            isBuffering: false,
            effectiveIsPlaying: true,
            isShowingTail: true,
            pendingNetworkRecovery: true,
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            activeMediaStreamCount: 2,
            pendingNetworkRecovery: false,
        }));

        // Buffering with tail -> activeMediaStreamCount: 2, pendingNetworkRecovery: false.
        await activeHarness.rerender(createBaseSyncParams({
            runtime,
            refs,
            currentSong: song,
            isPlaying: false,
            isBuffering: true,
            effectiveIsPlaying: true,
            isShowingTail: true,
            pendingNetworkRecovery: true,
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            activeMediaStreamCount: 2,
            pendingNetworkRecovery: false,
        }));

        // Playing without tail -> activeMediaStreamCount: 1.
        await activeHarness.rerender(createBaseSyncParams({
            runtime,
            refs,
            currentSong: song,
            isPlaying: true,
            isBuffering: false,
            effectiveIsPlaying: true,
            isShowingTail: false,
            pendingNetworkRecovery: true,
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            activeMediaStreamCount: 1,
            pendingNetworkRecovery: false,
        }));

        // Neither playing nor buffering -> activeMediaStreamCount: 0, pendingNetworkRecovery: true.
        await activeHarness.rerender(createBaseSyncParams({
            runtime,
            refs,
            currentSong: song,
            isPlaying: false,
            isBuffering: false,
            effectiveIsPlaying: false,
            isShowingTail: true,
            pendingNetworkRecovery: true,
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            activeMediaStreamCount: 0,
            pendingNetworkRecovery: true,
        }));
    });

    it('discards stale local cover resolutions after unmount or notification dismissal', async () => {
        const coverDeferredA = createDeferred<string>();
        const coverDeferredB = createDeferred<string>();
        vi.spyOn(mediaResolution, 'resolveAndroidLocalCoverDataUrl')
            .mockImplementationOnce(() => coverDeferredA.promise)
            .mockImplementationOnce(() => coverDeferredB.promise);

        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();
        const songA = createTestSong({ id: 'local-a', album: { id: 'la', name: 'Local A', coverUrl: '' } });

        // Case 1: unmounted while local cover resolution is in flight -> stale result ignored.
        activeHarness = createSubhookMountHarness(useAndroidMediaStateSync);
        await activeHarness.mount(createBaseSyncParams({
            runtime,
            refs,
            currentSong: songA,
            cachedCoverUrl: '/__folia_cover/a.jpg',
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenCalledTimes(1);

        await activeHarness.unmount();
        activeHarness = null;

        await act(async () => {
            coverDeferredA.resolve('data:image/jpeg;base64,STALE_A');
            await flushMicrotasks();
        });
        expect(fake.plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(refs.localCoverCacheRef.current).toBeNull();

        // Case 2: notification dismissed before local cover resolves -> does not push stale state.
        const refs2 = createAndroidBridgeSharedRefs();
        const songB = createTestSong({ id: 'local-b', album: { id: 'lb', name: 'Local B', coverUrl: '' } });
        fake.plugin.updateMediaState.mockClear();

        activeHarness = createSubhookMountHarness(useAndroidMediaStateSync);
        await activeHarness.mount(createBaseSyncParams({
            runtime,
            refs: refs2,
            currentSong: songB,
            cachedCoverUrl: '/__folia_cover/b.jpg',
        }));
        expect(fake.plugin.updateMediaState).toHaveBeenCalledTimes(1);

        refs2.dismissalControllerRef.current?.onClose(false, () => undefined);
        expect(refs2.dismissalControllerRef.current?.getState()).toBe('dismissed');

        await act(async () => {
            coverDeferredB.resolve('data:image/jpeg;base64,LATE_B');
            await flushMicrotasks();
        });
        expect(refs2.localCoverCacheRef.current).toEqual({
            rawCover: '/__folia_cover/b.jpg',
            dataUrl: 'data:image/jpeg;base64,LATE_B',
        });
        expect(fake.plugin.updateMediaState).toHaveBeenCalledTimes(1);
    });

    it('throttles timeupdate and interval progress pushes using POSITION_SYNC_INTERVAL_MS', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();
        const audioEl = document.createElement('audio');
        Object.defineProperty(audioEl, 'duration', { value: 200, configurable: true });
        Object.defineProperty(audioEl, 'currentTime', { value: 15, writable: true, configurable: true });
        const currentTime = motionValue(15);

        activeHarness = createSubhookMountHarness(useAndroidMediaStateSync);
        await activeHarness.mount(createBaseSyncParams({
            runtime,
            refs,
            currentSong: createTestSong({ id: 'throttle-track' }),
            currentTime,
            duration: 200,
            isPlaying: true,
            effectiveIsPlaying: true,
            getDisplayAudioElement: () => audioEl,
        }));

        // Initial full push includes coverUrl and queue.
        expect(fake.plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(fake.plugin.updateMediaState.mock.calls[0]?.[0]).toMatchObject({
            positionMs: 15_000,
            coverUrl: expect.any(String),
            queue: expect.any(Array),
        });

        // timeupdate before 10s interval is throttled.
        await act(async () => {
            vi.advanceTimersByTime(5_000);
            currentTime.set(20);
            audioEl.dispatchEvent(new Event('timeupdate'));
            await flushMicrotasks();
        });
        expect(fake.plugin.updateMediaState).toHaveBeenCalledTimes(1);

        // Reaching 10s triggers the interval progress-only heartbeat (omits unchanged coverUrl & queue).
        await act(async () => {
            vi.advanceTimersByTime(5_000);
            await flushMicrotasks();
        });
        expect(fake.plugin.updateMediaState).toHaveBeenCalledTimes(2);
        const secondPayload = fake.plugin.updateMediaState.mock.calls[1]?.[0];
        expect(secondPayload).toMatchObject({ positionMs: 20_000 });
        expect(secondPayload).not.toHaveProperty('coverUrl');
        expect(secondPayload).not.toHaveProperty('queue');
    });
});
