// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    ANDROID_PENDING_SHARED_CONTENT_GLOBAL,
    type AndroidPluginListenerHandle,
    type FoliaAndroidNativePlugin,
} from '../../../src/platform/runtime';
import {
    useAndroidExternalIntents,
    type UseAndroidExternalIntentsParams,
} from '../../../src/hooks/android-bridge/useAndroidExternalIntents';
import * as externalIntentRouting from '../../../src/hooks/android-bridge/externalIntentRouting';
import { resetAndroidAudioInterruptionStateForTests } from '../../../src/services/androidAudioInterruption';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useSearchNavigationStore } from '../../../src/stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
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

// Direct deterministic unit tests for useAndroidExternalIntents covering deeplink play errors/races,
// voice_search fallback/errors, external audio errors, and listener registration/pending-consume faults.

let activeHarness: SubhookMountHarness<UseAndroidExternalIntentsParams> | null = null;

const resetSharedState = () => {
    vi.useRealTimers();
    resetAndroidAudioInterruptionStateForTests();
    resetAndroidDocumentRootStyles();
    usePlaybackStore.setState({
        currentSong: null,
        playQueue: [],
        audioSrc: null,
        isLoadingToPlay: false,
    });
    useSearchNavigationStore.setState({
        searchQuery: '',
        isSearchOpen: false,
    });
    useSettingsModalStore.setState({
        settingsModalState: { isOpen: false, initialTab: 'options' },
        isUserGuideModalOpen: false,
    });
    useStatusMessageStore.setState({ message: null, held: false });
    const host = window as unknown as Record<string, unknown>;
    host[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = null;
    host[ANDROID_PENDING_SHARED_CONTENT_GLOBAL] = null;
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

describe('useAndroidExternalIntents', () => {
    it('handles deeplink play resolution failure, onPlaySong rejection, and concurrent sequence discard', async () => {
        const failureSpy = vi.spyOn(playbackFailure, 'logPlaybackFailure').mockImplementation(() => undefined);
        const currentSong = createTestSong({ id: 'cur-1', name: 'Current' });
        const songA = createTestSong({ id: 'song-a', name: 'Song A' });
        const songB = createTestSong({ id: 'song-b', name: 'Song B' });
        const resolveErr = new Error('deeplink resolve failed');
        const playSongErr = new Error('deeplink play failed');

        const onPlaySong = vi.fn<() => Promise<void>>()
            .mockRejectedValueOnce(playSongErr)
            .mockResolvedValue(undefined);
        const firstDeferred = createDeferred<externalIntentRouting.PlayDeepLinkResolution>();
        const secondDeferred = createDeferred<externalIntentRouting.PlayDeepLinkResolution>();

        vi.spyOn(externalIntentRouting, 'resolvePlayDeepLinkSong')
            .mockRejectedValueOnce(resolveErr)
            .mockResolvedValueOnce({ kind: 'matched', song: songA, query: 'song-a' })
            .mockImplementationOnce(() => firstDeferred.promise)
            .mockImplementationOnce(() => secondDeferred.promise);

        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs({
            currentSong,
            onPlaySong,
        });

        activeHarness = createSubhookMountHarness(useAndroidExternalIntents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setDismissalRecoveryTick: vi.fn(),
        });

        // 1. Resolution failure logs playback failure.
        await act(async () => {
            fake.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                query: 'fail-me',
                seq: 1,
            });
            await flushMicrotasks();
        });
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: currentSong,
            error: resolveErr,
        }));

        // 2. Matched song whose onPlaySong rejects logs playback failure.
        await act(async () => {
            fake.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                query: 'song-a',
                seq: 2,
            });
            await flushMicrotasks();
        });
        expect(onPlaySong).toHaveBeenCalledWith(songA);
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: songA,
            error: playSongErr,
        }));

        // 3. Concurrent deeplink play: second request supersedes first so late first resolution is discarded.
        onPlaySong.mockClear();
        await act(async () => {
            fake.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                query: 'first-slow',
                seq: 3,
            });
            fake.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                query: 'second-fast',
                seq: 4,
            });
            await flushMicrotasks();
        });

        await act(async () => {
            secondDeferred.resolve({ kind: 'matched', song: songB, query: 'second-fast' });
            firstDeferred.resolve({ kind: 'matched', song: songA, query: 'first-slow' });
            await flushMicrotasks();
        });

        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(songB);
    });

    it('handles voice_search empty resume, matched onPlaySong rejection, and resolution rejection', async () => {
        const failureSpy = vi.spyOn(playbackFailure, 'logPlaybackFailure').mockImplementation(() => undefined);
        const currentSong = createTestSong({ id: 'cur-voice', name: 'Current Voice' });
        const matchedSong = createTestSong({ id: 'voice-hit', name: 'Voice Hit' });
        const playErr = new Error('voice play rejected');
        const resolveErr = new Error('voice search rejected');

        const runPlaySpy = vi.fn();
        const onPlaySong = vi.fn(async () => {
            throw playErr;
        });

        vi.spyOn(externalIntentRouting, 'resolveSongByVoiceSearch')
            .mockResolvedValueOnce({ kind: 'empty' })
            .mockResolvedValueOnce({ kind: 'matched', song: matchedSong, query: 'voice hit' })
            .mockRejectedValueOnce(resolveErr);

        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs({
            currentSong,
            onPlaySong,
        }, {
            runPlayRef: { current: runPlaySpy },
        });

        activeHarness = createSubhookMountHarness(useAndroidExternalIntents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setDismissalRecoveryTick: vi.fn(),
        });

        // 1. Empty voice search resumes current song.
        await act(async () => {
            fake.emitPluginEvent('externalIntent', { kind: 'voice_search', query: '', seq: 10 });
            await flushMicrotasks();
        });
        expect(runPlaySpy).toHaveBeenCalledTimes(1);

        // 2. Matched song with onPlaySong rejection logs playback failure.
        await act(async () => {
            fake.emitPluginEvent('externalIntent', { kind: 'voice_search', query: 'voice hit', seq: 11 });
            await flushMicrotasks();
        });
        expect(onPlaySong).toHaveBeenCalledWith(matchedSong);
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: matchedSong,
            error: playErr,
        }));

        // 3. Resolver rejection logs playback failure.
        await act(async () => {
            fake.emitPluginEvent('externalIntent', { kind: 'voice_search', query: 'explode', seq: 12 });
            await flushMicrotasks();
        });
        expect(failureSpy).toHaveBeenCalledWith(expect.objectContaining({
            stage: 'native-action',
            song: currentSong,
            error: resolveErr,
        }));
    });

    it('surfaces error status messages when audio intent lacks callback, has no songs, or playback rejects', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const audioErr = new Error('external audio decode failed');
        const onPlayExternalAudio = vi.fn(async () => {
            throw audioErr;
        });

        const fake = createFakeFoliaAndroidPlugin();
        const runtime = createAndroidBridgeRuntime(fake.plugin as unknown as FoliaAndroidNativePlugin);
        const refs = createAndroidBridgeSharedRefs({
            onPlayExternalAudio: undefined,
        });

        activeHarness = createSubhookMountHarness(useAndroidExternalIntents);
        await activeHarness.mount({
            runtime,
            refs,
            isPlaybackHydrated: true,
            setDismissalRecoveryTick: vi.fn(),
        });

        // 1. Missing callback -> error toast.
        await act(async () => {
            fake.emitPluginEvent('externalIntent', {
                kind: 'audio',
                audioItems: [{
                    audioUri: 'content://audio/1',
                    displayName: 'demo.flac',
                    mimeType: 'audio/flac',
                    fileSize: 1024,
                }],
                seq: 20,
            });
            await flushMicrotasks();
        });
        expect(useStatusMessageStore.getState().message?.type).toBe('error');

        // 2. Empty audioItems with callback present -> error toast.
        useStatusMessageStore.setState({ message: null, held: false });
        refs.callbacksRef.current = {
            ...refs.callbacksRef.current,
            onPlayExternalAudio,
        };
        await act(async () => {
            fake.emitPluginEvent('externalIntent', {
                kind: 'audio',
                audioItems: [],
                seq: 21,
            });
            await flushMicrotasks();
        });
        expect(useStatusMessageStore.getState().message?.type).toBe('error');
        expect(onPlayExternalAudio).not.toHaveBeenCalled();

        // 3. onPlayExternalAudio rejects -> warns and sets error toast.
        useStatusMessageStore.setState({ message: null, held: false });
        await act(async () => {
            fake.emitPluginEvent('externalIntent', {
                kind: 'audio',
                audioItems: [{
                    audioUri: 'content://audio/2',
                    displayName: 'broken.mp3',
                    mimeType: 'audio/mpeg',
                    fileSize: 2048,
                }],
                seq: 22,
            });
            await flushMicrotasks();
        });
        expect(onPlayExternalAudio).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to play external audio intent', audioErr);
        expect(useStatusMessageStore.getState().message?.type).toBe('error');
    });

    it('logs externalIntent listener and consumePendingExternalIntent rejections and cleans up unmount race', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const listenerErr = new Error('externalIntent listener failed');
        const pendingErr = new Error('consumePendingExternalIntent failed');

        const failingFake = createFakeFoliaAndroidPlugin({
            addListener: () => Promise.reject(listenerErr),
            consumePendingExternalIntent: () => Promise.reject(pendingErr),
        });
        const failingRuntime = createAndroidBridgeRuntime(failingFake.plugin as unknown as FoliaAndroidNativePlugin);
        const failingRefs = createAndroidBridgeSharedRefs();

        activeHarness = createSubhookMountHarness(useAndroidExternalIntents);
        await activeHarness.mount({
            runtime: failingRuntime,
            refs: failingRefs,
            isPlaybackHydrated: true,
            setDismissalRecoveryTick: vi.fn(),
        });

        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to attach externalIntent listener', listenerErr);
        expect(warnSpy).toHaveBeenCalledWith('[AndroidBridge] Failed to consume pending external intent', pendingErr);

        await activeHarness.unmount();
        activeHarness = null;

        // Unmount race: externalIntent addListener resolves after unmount -> handle.remove() called immediately.
        const deferredHandle = createDeferred<AndroidPluginListenerHandle>();
        const lateRemove = vi.fn(async () => undefined);
        const raceFake = createFakeFoliaAndroidPlugin({
            addListener: () => deferredHandle.promise,
        });
        const raceRuntime = createAndroidBridgeRuntime(raceFake.plugin as unknown as FoliaAndroidNativePlugin);
        const raceRefs = createAndroidBridgeSharedRefs();

        activeHarness = createSubhookMountHarness(useAndroidExternalIntents);
        await activeHarness.mount({
            runtime: raceRuntime,
            refs: raceRefs,
            isPlaybackHydrated: true,
            setDismissalRecoveryTick: vi.fn(),
        });
        await activeHarness.unmount();
        activeHarness = null;

        await act(async () => {
            deferredHandle.resolve({ remove: lateRemove });
            await flushMicrotasks();
        });
        expect(lateRemove).toHaveBeenCalledTimes(1);
    });
});
