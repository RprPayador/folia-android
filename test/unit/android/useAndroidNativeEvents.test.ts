// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState } from '../../../src/types';
import type {
    AndroidAppInfo,
    AndroidAudioInterruptionEvent,
    AndroidNetworkStateEvent,
    AndroidPluginListenerHandle,
    AndroidSystemBarsState,
    FoliaAndroidNativePlugin,
} from '../../../src/platform/runtime';
import { useAndroidNativeEvents, type UseAndroidNativeEventsParams } from '../../../src/hooks/android-bridge/useAndroidNativeEvents';
import * as mediaResolution from '../../../src/hooks/android-bridge/mediaResolution';
import * as externalIntentRouting from '../../../src/hooks/android-bridge/externalIntentRouting';
import {
    markTransientInterruptionPause,
    resetAndroidAudioInterruptionStateForTests,
} from '../../../src/services/androidAudioInterruption';
import {
    getAndroidNetworkState,
    resetAndroidNetworkStateForTests,
} from '../../../src/services/androidNetworkState';
import { useAndroidVersionStore } from '../../../src/components/android/androidVersionStore';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';
import * as playbackFailure from '../../../src/utils/playbackFailure';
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

// Direct deterministic unit tests for useAndroidNativeEvents covering startup query faults,
// mediaAction async degradation, audio interruption auto-resume/conflict, listener isolation, and readiness retry.

let activeHarness: SubhookMountHarness<UseAndroidNativeEventsParams> | null = null;

const resetSharedState = () => {
    vi.useRealTimers();
    resetAndroidAudioInterruptionStateForTests();
    resetAndroidNetworkStateForTests();
    resetAndroidDocumentRootStyles();
    useAndroidVersionStore.setState({ nativeAppInfo: null });
    usePlaybackStore.setState({
        currentSong: null,
        playQueue: [],
        audioSrc: null,
        isLoadingToPlay: false,
    });
    useStatusMessageStore.setState({ message: null, held: false });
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

describe('useAndroidNativeEvents', () => {
    it('tolerates rejections from all 4 startup queries and ignores late resolutions after unmount', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const insetsErr = new Error('insets failed');
        const appInfoErr = new Error('app info failed');
        const interruptionErr = new Error('interruption failed');
        const networkErr = new Error('network failed');

        const fake = createFakeFoliaAndroidPlugin({
            getSafeAreaInsets: () => Promise.reject(insetsErr),
            getAppInfo: () => Promise.reject(appInfoErr),
            getAudioInterruptionState: () => Promise.reject(interruptionErr),
            getNetworkState: () => Promise.reject(networkErr),
        });
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs();

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });

        expect(document.documentElement.getAttribute('data-android-app')).toBe('true');
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to read safe-area insets', insetsErr);
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to read installed app info', appInfoErr);
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to read audio interruption state', interruptionErr);
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to read network state', networkErr);

        await activeHarness.unmount();
        activeHarness = null;
        expect(document.documentElement.getAttribute('data-android-app')).toBeNull();

        // Late startup query resolutions after unmount must not mutate DOM or stores.
        const insetsDeferred = createDeferred<AndroidSystemBarsState>();
        const appInfoDeferred = createDeferred<AndroidAppInfo>();
        const interruptionDeferred = createDeferred<AndroidAudioInterruptionEvent>();
        const networkDeferred = createDeferred<AndroidNetworkStateEvent>();
        const lateFake = createFakeFoliaAndroidPlugin({
            getSafeAreaInsets: () => insetsDeferred.promise,
            getAppInfo: () => appInfoDeferred.promise,
            getAudioInterruptionState: () => interruptionDeferred.promise,
            getNetworkState: () => networkDeferred.promise,
        });
        const lateRuntime = createAndroidBridgeRuntime(lateFake.plugin as unknown as FoliaAndroidNativePlugin);
        const lateRefs = createAndroidBridgeSharedRefs();
        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime: lateRuntime,
            refs: lateRefs,
            isPlaybackHydrated: false,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });
        await activeHarness.unmount();
        activeHarness = null;

        await act(async () => {
            insetsDeferred.resolve({
                top: 42,
                right: 0,
                bottom: 0,
                left: 0,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            });
            appInfoDeferred.resolve({ versionName: '9.9.9', versionCode: 999 });
            interruptionDeferred.resolve({ active: true, phase: 'began', kind: 'call' });
            networkDeferred.resolve({ connected: false, validated: false, transport: 'none' });
            await flushMicrotasks();
        });

        expect(document.documentElement.style.getPropertyValue('--android-safe-top')).toBe('');
        expect(useAndroidVersionStore.getState().nativeAppInfo).toBeNull();
        expect(getAndroidNetworkState()).toBeNull();
    });

    it('degrades gracefully and logs failures for async mediaAction rejections (playFromMediaId, playFromSearch, next, previous)', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const failureSpy = vi.spyOn(playbackFailure, 'logPlaybackFailure').mockImplementation(() => undefined);
        const currentSong = createTestSong({ id: 'current-1', name: 'Current Track' });
        const matchedSong = createTestSong({ id: 'matched-2', name: 'Matched Track' });

        const resolveMediaErr = new Error('resolve mediaId failed');
        const playSongErr = new Error('playSong failed');
        const voiceErr = new Error('voice search failed');
        const nextErr = new Error('next failed');
        const prevErr = new Error('prev failed');

        const onPlaySong = vi.fn(async () => {
            throw playSongErr;
        });
        const onNext = vi.fn(async () => {
            throw nextErr;
        });
        const onPrev = vi.fn(() => Promise.reject(prevErr) as unknown as void);
        const runPlaySpy = vi.fn();

        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs({
            currentSong,
            onPlaySong,
            onNext,
            onPrev,
            playerState: PlayerState.PAUSED,
        }, {
            runPlayRef: { current: runPlaySpy },
        });

        const resolveMediaSpy = vi.spyOn(mediaResolution, 'resolveSongByMediaId')
            .mockRejectedValueOnce(resolveMediaErr)
            .mockResolvedValueOnce(matchedSong);
        const voiceSearchSpy = vi.spyOn(externalIntentRouting, 'resolveSongByVoiceSearch')
            .mockRejectedValueOnce(voiceErr)
            .mockResolvedValueOnce({ kind: 'matched', song: matchedSong, query: 'matched' });

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });

        await act(async () => {
            fake.emitPluginEvent('mediaAction', { action: 'playFromMediaId', mediaId: 'netease:missing', seq: 1 });
            await flushMicrotasks();
        });
        expect(resolveMediaSpy).toHaveBeenCalledTimes(1);
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: currentSong,
            error: resolveMediaErr,
        }));
        expect(runPlaySpy).toHaveBeenCalledWith({ reconcileNativeOnFailure: true });

        await act(async () => {
            fake.emitPluginEvent('mediaAction', { action: 'playFromMediaId', mediaId: 'matched-2', seq: 2 });
            await flushMicrotasks();
        });
        expect(onPlaySong).toHaveBeenCalledWith(matchedSong);
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: matchedSong,
            error: playSongErr,
        }));

        await act(async () => {
            fake.emitPluginEvent('mediaAction', { action: 'playFromSearch', query: 'broken', seq: 3 });
            await flushMicrotasks();
        });
        expect(voiceSearchSpy).toHaveBeenCalledTimes(1);
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: currentSong,
            error: voiceErr,
        }));

        await act(async () => {
            fake.emitPluginEvent('mediaAction', { action: 'playFromSearch', query: 'matched', seq: 4 });
            await flushMicrotasks();
        });
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: matchedSong,
            error: playSongErr,
        }));

        await act(async () => {
            fake.emitPluginEvent('mediaAction', { action: 'next', seq: 5 });
            fake.emitPluginEvent('mediaAction', { action: 'previous', seq: 6 });
            await flushMicrotasks();
        });
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: currentSong,
            error: nextErr,
        }));
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: currentSong,
            error: prevErr,
        }));
    });

    it('handles audioInterruption ended auto-resume, onPlay rejection logging, conflict ignore, and becoming_noisy pause', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
        const failureSpy = vi.spyOn(playbackFailure, 'logPlaybackFailure').mockImplementation(() => undefined);
        const currentSong = createTestSong({ id: 'int-1', name: 'Interruption Track' });
        const resumeErr = new Error('resume play rejected');
        const onPlay = vi.fn<() => Promise<void>>()
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(resumeErr);
        const onPause = vi.fn();

        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs({
            currentSong,
            onPlay,
            onPause,
        });

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });

        // 1. Transient interruption ended -> auto-resumes via onPlay.
        markTransientInterruptionPause(Date.now());
        await act(async () => {
            fake.emitPluginEvent('audioInterruption', {
                seq: 1,
                active: false,
                phase: 'ended',
                kind: 'call',
                timestampMs: Date.now(),
            });
            await flushMicrotasks();
        });
        expect(onPlay).toHaveBeenCalledTimes(1);
        expect(onPause).not.toHaveBeenCalled();

        // 2. Transient interruption ended when onPlay rejects -> logs playback failure.
        vi.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
        markTransientInterruptionPause(Date.now());
        await act(async () => {
            fake.emitPluginEvent('audioInterruption', {
                seq: 2,
                active: false,
                phase: 'ended',
                kind: 'external_playback',
                timestampMs: Date.now(),
            });
            await flushMicrotasks();
        });
        expect(onPlay).toHaveBeenCalledTimes(2);
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: currentSong,
            error: resumeErr,
        }));

        // 3. Conflict event is ignored (no pause, no play).
        vi.setSystemTime(new Date('2026-01-01T00:02:00.000Z'));
        await act(async () => {
            fake.emitPluginEvent('audioInterruption', {
                seq: 3,
                active: false,
                phase: 'conflict',
                kind: 'external_media_conflict',
                timestampMs: Date.now(),
            });
            await flushMicrotasks();
        });
        expect(onPlay).toHaveBeenCalledTimes(2);
        expect(onPause).not.toHaveBeenCalled();

        // 4. Becoming noisy immediately pauses playback.
        vi.setSystemTime(new Date('2026-01-01T00:03:00.000Z'));
        await act(async () => {
            fake.emitPluginEvent('audioInterruption', {
                seq: 4,
                active: false,
                phase: 'noisy',
                kind: 'becoming_noisy',
                timestampMs: Date.now(),
            });
            await flushMicrotasks();
        });
        expect(onPause).toHaveBeenCalledWith({ immediate: true });
    });

    it('cleans up late-resolving listeners on unmount and isolates single listener registration failures', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        // Case A: unmount before pending addListener promises resolve -> removes each late handle.
        const deferredAudio = createDeferred<AndroidPluginListenerHandle>();
        const deferredNetwork = createDeferred<AndroidPluginListenerHandle>();
        const lateAudioRemove = vi.fn(async () => undefined);
        const lateNetworkRemove = vi.fn(async () => undefined);

        const raceFake = createFakeFoliaAndroidPlugin({
            addListener: (eventName, listener, defaultAddListener) => {
                if (eventName === 'audioInterruption') return deferredAudio.promise;
                if (eventName === 'networkStateChanged') return deferredNetwork.promise;
                return defaultAddListener(eventName, listener);
            },
        });
        const raceRuntime = createAndroidBridgeRuntime(raceFake.plugin as unknown as FoliaAndroidNativePlugin);
        const raceRefs = createAndroidBridgeSharedRefs();

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime: raceRuntime,
            refs: raceRefs,
            isPlaybackHydrated: true,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });
        await activeHarness.unmount();
        activeHarness = null;

        await act(async () => {
            deferredAudio.resolve({ remove: lateAudioRemove });
            deferredNetwork.resolve({ remove: lateNetworkRemove });
            await flushMicrotasks();
        });
        expect(lateAudioRemove).toHaveBeenCalledTimes(1);
        expect(lateNetworkRemove).toHaveBeenCalledTimes(1);

        // Case B: audioInterruption fails, but mediaAction & the other 3 listeners still attach and work.
        const interruptionRegErr = new Error('audioInterruption attach failed');
        const isolatedFake = createFakeFoliaAndroidPlugin({
            addListener: (eventName, listener, defaultAddListener) => {
                if (eventName === 'audioInterruption') {
                    return Promise.reject(interruptionRegErr);
                }
                return defaultAddListener(eventName, listener);
            },
        });
        const isolatedRuntime = createAndroidBridgeRuntime(isolatedFake.plugin as unknown as FoliaAndroidNativePlugin);
        const isolatedRefs = createAndroidBridgeSharedRefs();

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime: isolatedRuntime,
            refs: isolatedRefs,
            isPlaybackHydrated: true,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });

        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] Failed to attach audioInterruption listener',
            interruptionRegErr,
        );
        expect(isolatedFake.plugin.notifyMediaBridgeReady).toHaveBeenCalledTimes(1);
        await act(async () => {
            isolatedFake.emitPluginEvent('safeAreaInsetsChanged', {
                top: 28,
                right: 0,
                bottom: 16,
                left: 0,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            });
            await flushMicrotasks();
        });
        expect(document.documentElement.style.getPropertyValue('--android-safe-top')).toBe('28px');

        await activeHarness.unmount();
        activeHarness = null;
        resetAndroidDocumentRootStyles();

        // Case C: mediaAction fails -> remaining 4 listeners still attach, but notifyMediaBridgeReady is NOT called.
        const mediaRegErr = new Error('mediaAction attach failed');
        const mediaFailFake = createFakeFoliaAndroidPlugin({
            addListener: (eventName, listener, defaultAddListener) => {
                if (eventName === 'mediaAction') {
                    return Promise.reject(mediaRegErr);
                }
                return defaultAddListener(eventName, listener);
            },
        });
        const mediaFailRuntime = createAndroidBridgeRuntime(mediaFailFake.plugin as unknown as FoliaAndroidNativePlugin);
        const mediaFailRefs = createAndroidBridgeSharedRefs();

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime: mediaFailRuntime,
            refs: mediaFailRefs,
            isPlaybackHydrated: true,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });

        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] Failed to attach mediaAction listener',
            mediaRegErr,
        );
        expect(mediaFailFake.plugin.notifyMediaBridgeReady).not.toHaveBeenCalled();
        expect(mediaFailRefs.bridgeReadyNotifiedRef.current).toBe(false);

        await act(async () => {
            mediaFailFake.emitPluginEvent('safeAreaInsetsChanged', {
                top: 36,
                right: 0,
                bottom: 0,
                left: 0,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            });
            await flushMicrotasks();
        });
        expect(document.documentElement.style.getPropertyValue('--android-safe-top')).toBe('36px');
    });

    it('resets bridgeReadyNotifiedRef when notifyMediaBridgeReady rejects so a subsequent hydration retry succeeds', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const readyErr = new Error('bridge not ready yet');
        const notifyMock = vi.fn()
            .mockRejectedValueOnce(readyErr)
            .mockResolvedValueOnce({ pendingAction: { action: 'play', seq: 77 } });
        const runPlaySpy = vi.fn();

        const fake = createFakeFoliaAndroidPlugin({
            notifyMediaBridgeReady: notifyMock,
        });
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs({}, {
            runPlayRef: { current: runPlaySpy },
        });
        const setIsQueueShuffled = vi.fn();
        const setDismissalRecoveryTick = vi.fn();

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setIsQueueShuffled,
            setDismissalRecoveryTick,
        });

        expect(notifyMock).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to notify native media bridge readiness', readyErr);
        expect(refs.bridgeReadyNotifiedRef.current).toBe(false);

        // Re-trigger readiness effect via hydration state transition.
        await activeHarness.rerender({
            runtime,
            refs,
            isPlaybackHydrated: false,
            setIsQueueShuffled,
            setDismissalRecoveryTick,
        });
        await activeHarness.rerender({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setIsQueueShuffled,
            setDismissalRecoveryTick,
        });

        expect(notifyMock).toHaveBeenCalledTimes(2);
        expect(refs.bridgeReadyNotifiedRef.current).toBe(true);
        expect(runPlaySpy).toHaveBeenCalledWith({ reconcileNativeOnFailure: true });
    });

    it('treats toggle during loading-to-play buffering as pause instead of calling runPlayRef', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const onPause = vi.fn();
        const runPlaySpy = vi.fn();
        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs({
            playerState: PlayerState.PAUSED,
            onPause,
        }, {
            runPlayRef: { current: runPlaySpy },
        });

        activeHarness = createSubhookMountHarness(useAndroidNativeEvents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setIsQueueShuffled: vi.fn(),
            setDismissalRecoveryTick: vi.fn(),
        });

        usePlaybackStore.setState({ isLoadingToPlay: true });
        await act(async () => {
            fake.emitPluginEvent('mediaAction', { action: 'toggle', seq: 1 });
            await flushMicrotasks();
        });
        expect(onPause).toHaveBeenCalledTimes(1);
        expect(runPlaySpy).not.toHaveBeenCalled();

        usePlaybackStore.setState({ isLoadingToPlay: false });
        await act(async () => {
            fake.emitPluginEvent('mediaAction', { action: 'toggle', seq: 2 });
            await flushMicrotasks();
        });
        expect(onPause).toHaveBeenCalledTimes(1);
        expect(runPlaySpy).toHaveBeenCalledTimes(1);
        expect(runPlaySpy).toHaveBeenCalledWith({ reconcileNativeOnFailure: true });
    });
});
