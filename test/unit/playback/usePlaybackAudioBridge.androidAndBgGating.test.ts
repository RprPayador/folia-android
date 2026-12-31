// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type ReplayGainMode, type SongResult } from '@/types';
import { resolveAudioEqualizerSettings } from '@/utils/audioEqualizer';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { useAutomixSettingsStore } from '@/stores/useAutomixSettingsStore';
import { useStemMixerStore } from '@/stores/useStemMixerStore';
import { useBackgroundLyricHoldStore } from '@/stores/backgroundLyricHoldStore';
import {
    consumeTransientInterruptionResume,
    hasPendingTransientInterruptionResume,
    recordAndroidAudioInterruption,
    resetAndroidAudioInterruptionStateForTests,
} from '@/services/androidAudioInterruption';

// test/unit/playback/usePlaybackAudioBridge.androidAndBgGating.test.ts
// Verifies Android native <audio> passthrough gating, reactive mid-playback Web Audio attachment,
// single createMediaElementSource invariant, and background 500ms BALANCE_POLL_MS gating.

const mockIsAndroidApp = vi.fn(() => true);
const mockBuildPlaybackGraph = vi.fn();
const mockBalanceApply = vi.fn<(...args: unknown[]) => { gainDb: number; estimated: boolean }>(() => ({
    gainDb: -2.5,
    estimated: false,
}));
const mockBalanceReset = vi.fn();
const mockRampGain = vi.fn();
const mockApplyEqSettings = vi.fn();
const mockEqualizerGraphApply = vi.fn();
const mockEqualizerGraphDispose = vi.fn();
const mockEffectChainApply = vi.fn();
const mockEffectChainDispose = vi.fn();

vi.mock('@/platform/runtime', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        isAndroidRuntime: () => mockIsAndroidApp(),
    };
});

vi.mock('@/services/playbackGraph', () => ({
    buildPlaybackGraph: (...args: unknown[]) => mockBuildPlaybackGraph(...args),
}));

vi.mock('@/services/audioEqualizerGraph', () => ({
    applyAudioEqualizerSettings: (...args: unknown[]) => mockApplyEqSettings(...args),
    planAudioEqualizerApply: () => ({ defer: false, timeConstant: 0.015 }),
}));

vi.mock('@/services/automix/crossfadeGraph', () => ({
    rampGain: (...args: unknown[]) => mockRampGain(...args),
}));

vi.mock('@/services/volumeBalance/balancePlay', () => ({
    createBalancePlay: () => ({
        apply: (...args: unknown[]) => mockBalanceApply(...args),
        reset: () => mockBalanceReset(),
    }),
}));

vi.mock('@/services/automix/profileService', () => ({
    onTrackProfile: () => () => undefined,
}));

vi.mock('@/services/volumeBalance/balanceRecords', () => ({
    onBalanceRecord: () => () => undefined,
}));

vi.mock('@/services/volumeBalance/balanceMeter', () => ({
    onPlayWrapped: () => () => undefined,
}));

vi.mock('@/services/audioOutputSink', () => ({
    applySavedAudioOutputToContext: () => Promise.resolve(),
}));

vi.mock('@/services/playbackFade', () => ({
    captureTransportIntentMark: () => 0,
    getLastExplicitPauseIntentAt: () => 0,
    markProgrammaticPause: vi.fn(),
    registerPlaybackFadeGraph: vi.fn(),
    wasExplicitlyPausedSince: () => false,
}));

vi.mock('@/services/sceneSound/roomStage', () => ({
    registerRoomSlot: vi.fn(),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    initReactI18next: { type: '3rdParty', init: vi.fn() },
}));

const { usePlaybackAudioBridge } = await import('@/components/app/playback/bridges/usePlaybackAudioBridge');

const SAMPLE_SONG: SongResult = {
    id: 'song-1',
    name: 'Test Track',
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album', coverUrl: '' },
    durationMs: 200_000,
};

describe('usePlaybackAudioBridge Android passthrough & background poll gating', () => {
    let container: HTMLDivElement;
    let root: Root;
    let audioContextInstances: Array<{
        state: AudioContextState;
        currentTime: number;
        resume: ReturnType<typeof vi.fn>;
        createAnalyser: ReturnType<typeof vi.fn>;
    }>;
    let bridgeHandle: ReturnType<typeof usePlaybackAudioBridge> | null;
    let audioContextRef: { current: AudioContext | null };
    let analyserRef: { current: AnalyserNode | null };
    let gainNodeRef: { current: GainNode | null };
    let connectDecks: ReturnType<typeof vi.fn>;
    let syncOutputGain: ReturnType<typeof vi.fn>;
    let audioElement: HTMLAudioElement;

    const emptyLocalSongs: never[] = [];
    const activeChainStub = { replayGain: { gain: { value: 1 } } } as never;
    const getActiveChain = () => activeChainStub;
    const getTargetPlaybackVolume = () => 0.8;
    const getCoverUrl = () => null;

    const Harness: React.FC = () => {
        const audioRef = React.useRef<HTMLAudioElement | null>(audioElement);
        audioRef.current = audioElement;
        const shouldAutoPlayRef = React.useRef(false);
        const suppressAutoplayRef = React.useRef(false);

        bridgeHandle = usePlaybackAudioBridge({
            audioRef,
            localSongs: emptyLocalSongs,
            isLyricsLoading: false,
            shouldAutoPlayRef,
            audioContextRef,
            analyserRef,
            gainNodeRef,
            connectDecks: connectDecks as unknown as (context: AudioContext, output: AudioNode) => boolean,
            getActiveChain,
            suppressAutoplayRef,
            isAutoplayHeld: false,
            syncOutputGain: syncOutputGain as unknown as (targetVolume: number, smoothing?: number) => void,
            getTargetPlaybackVolume,
            getCoverUrl,
        });
        return null;
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        audioContextInstances = [];
        bridgeHandle = null;
        audioContextRef = { current: null };
        analyserRef = { current: null };
        gainNodeRef = { current: null };
        connectDecks = vi.fn(() => true);
        syncOutputGain = vi.fn();

        audioElement = document.createElement('audio');
        Object.defineProperty(audioElement, 'paused', { configurable: true, get: () => false });
        Object.defineProperty(audioElement, 'ended', { configurable: true, get: () => false });
        audioElement.play = vi.fn(() => Promise.resolve());
        audioElement.pause = vi.fn();
        audioElement.load = vi.fn();

        mockIsAndroidApp.mockReturnValue(true);
        mockBalanceApply.mockClear();
        mockBalanceReset.mockClear();
        mockRampGain.mockClear();
        mockApplyEqSettings.mockClear();
        mockEqualizerGraphApply.mockClear();
        mockEqualizerGraphDispose.mockClear();
        mockEffectChainApply.mockClear();
        mockEffectChainDispose.mockClear();

        mockBuildPlaybackGraph.mockImplementation(({ equalizerNodesRef, connectDecks: connect }: {
            equalizerNodesRef: { current: BiquadFilterNode[] };
            connectDecks: (ctx: AudioContext, out: AudioNode) => boolean;
        }) => {
            equalizerNodesRef.current = [{ gain: { value: 0 } } as unknown as BiquadFilterNode];
            const decksConnected = connect(audioContextRef.current!, {} as AudioNode);
            return {
                gainNode: { gain: { value: 1 } } as unknown as GainNode,
                fadeNode: { gain: { value: 1 } } as unknown as GainNode,
                equalizerGraph: {
                    apply: mockEqualizerGraphApply,
                    isBypassed: () => false,
                    dispose: mockEqualizerGraphDispose,
                },
                effectChain: {
                    apply: mockEffectChainApply,
                    dispose: mockEffectChainDispose,
                },
                decksConnected,
            };
        });

        class FakeAudioContext {
            state: AudioContextState = 'suspended';
            currentTime = 1;
            resume = vi.fn(() => {
                this.state = 'running';
                return Promise.resolve();
            });
            createAnalyser = vi.fn(() => ({ fftSize: 2048, smoothingTimeConstant: 0.6 }));
            constructor() {
                audioContextInstances.push(this);
            }
        }
        vi.stubGlobal('AudioContext', FakeAudioContext);

        usePlaybackStore.setState({
            audioSrc: 'https://example.com/song.mp3',
            reloadToken: 0,
            currentSong: SAMPLE_SONG,
            playerState: PlayerState.PLAYING,
            replayGainMode: 'off',
        });
        useAudioSettingsStore.setState({
            enableMediaCache: false,
            audioEqualizerSettings: resolveAudioEqualizerSettings({ enabled: false }),
            audioEqualizerModCurve: null,
            audioEqualizerModCurveSuspended: false,
            audioEqualizerChangeOrigin: { kind: 'user' },
        });
        useAutomixSettingsStore.setState({ automixEnabled: false });
        useStemMixerStore.setState({ stemMixerEnabled: false });
        useBackgroundLyricHoldStore.setState({ held: false, background: false, perfCheck: false });
        resetAndroidAudioInterruptionStateForTests();
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        resetAndroidAudioInterruptionStateForTests();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('skips AudioContext creation on Android when all DSP switches are off, and attaches on desktop', () => {
        act(() => {
            root.render(React.createElement(Harness));
        });

        act(() => {
            bridgeHandle?.setupAudioAnalyzer();
        });
        expect(audioContextRef.current).toBeNull();
        expect(audioContextInstances).toHaveLength(0);
        expect(connectDecks).not.toHaveBeenCalled();

        // Non-Android attaches immediately.
        mockIsAndroidApp.mockReturnValue(false);
        act(() => {
            root.render(React.createElement(Harness));
        });
        act(() => {
            bridgeHandle?.setupAudioAnalyzer();
        });
        expect(audioContextRef.current).not.toBeNull();
        expect(audioContextInstances).toHaveLength(1);
        expect(connectDecks).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['equalizer', () => useAudioSettingsStore.setState({ audioEqualizerSettings: resolveAudioEqualizerSettings({ enabled: true }) })],
        ['replayGain', () => usePlaybackStore.setState({ replayGainMode: 'auto' as ReplayGainMode })],
        ['automix', () => useAutomixSettingsStore.setState({ automixEnabled: true })],
        ['stemMixer', () => useStemMixerStore.setState({ stemMixerEnabled: true })],
    ])('reactively attaches Web Audio mid-playback on Android when %s is enabled without double-attaching', (_label, enableDsp) => {
        act(() => {
            root.render(React.createElement(Harness));
        });
        expect(audioContextRef.current).toBeNull();
        expect(audioContextInstances).toHaveLength(0);

        act(() => {
            enableDsp();
        });

        expect(audioContextRef.current).not.toBeNull();
        expect(audioContextInstances).toHaveLength(1);
        expect(audioContextInstances[0].resume).toHaveBeenCalledTimes(1);
        expect(connectDecks).toHaveBeenCalledTimes(1);
        expect(syncOutputGain).toHaveBeenCalledWith(0.8, 0);

        // Enabling additional DSP switches or calling setupAudioAnalyzer again never re-creates AudioContext.
        act(() => {
            useAutomixSettingsStore.setState({ automixEnabled: true });
            useStemMixerStore.setState({ stemMixerEnabled: true });
            bridgeHandle?.setupAudioAnalyzer();
        });
        expect(audioContextInstances).toHaveLength(1);
        expect(connectDecks).toHaveBeenCalledTimes(1);
    });

    it('pauses 500ms BALANCE_POLL_MS in background and immediately refreshes applyReplayGain on foreground return', () => {
        usePlaybackStore.setState({ replayGainMode: 'auto' });

        act(() => {
            root.render(React.createElement(Harness));
        });
        expect(audioContextRef.current).not.toBeNull();

        mockBalanceApply.mockClear();
        vi.advanceTimersByTime(1500);
        expect(mockBalanceApply).toHaveBeenCalledTimes(3);

        // Enter background -> 500ms interval stops.
        mockBalanceApply.mockClear();
        act(() => {
            useBackgroundLyricHoldStore.setState({ held: true, background: true });
        });
        vi.advanceTimersByTime(2500);
        expect(mockBalanceApply).not.toHaveBeenCalled();

        // Return to foreground -> immediate applyReplayGain() refresh, then 500ms polling resumes.
        act(() => {
            useBackgroundLyricHoldStore.setState({ held: false, background: false });
        });
        expect(mockBalanceApply).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1000);
        expect(mockBalanceApply).toHaveBeenCalledTimes(3);
    });

    it('debounces unexpected background pause retry and aborts if external_media_conflict arrives in time', async () => {
        const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });

        try {
            let shouldAutoPlayRefCurrent = true;
            const BgHarness: React.FC = () => {
                const audioRef = React.useRef<HTMLAudioElement | null>(audioElement);
                audioRef.current = audioElement;
                const shouldAutoPlayRef = React.useRef(shouldAutoPlayRefCurrent);
                shouldAutoPlayRef.current = shouldAutoPlayRefCurrent;
                const suppressAutoplayRef = React.useRef(false);

                bridgeHandle = usePlaybackAudioBridge({
                    audioRef,
                    localSongs: emptyLocalSongs,
                    isLyricsLoading: false,
                    shouldAutoPlayRef,
                    audioContextRef,
                    analyserRef,
                    gainNodeRef,
                    connectDecks: connectDecks as unknown as (context: AudioContext, output: AudioNode) => boolean,
                    getActiveChain,
                    suppressAutoplayRef,
                    isAutoplayHeld: false,
                    syncOutputGain: syncOutputGain as unknown as (targetVolume: number, smoothing?: number) => void,
                    getTargetPlaybackVolume,
                    getCoverUrl,
                });
                return null;
            };

            const bgSrc1 = 'https://example.com/bg-track-1.mp3';
            audioElement.src = bgSrc1;
            usePlaybackStore.setState({
                audioSrc: bgSrc1,
                reloadToken: 1,
                currentSong: SAMPLE_SONG,
                playerState: PlayerState.PLAYING,
            });

            await act(async () => {
                root.render(React.createElement(BgHarness));
                await Promise.resolve();
            });
            expect(audioElement.play).toHaveBeenCalledTimes(1);

            // Simulate third-party media app pausing <audio> during the 3.5s background guard window.
            audioElement.dispatchEvent(new Event('pause'));
            // Must not synchronously steal audio focus back before debounce elapses.
            expect(audioElement.play).toHaveBeenCalledTimes(1);

            // Native passive conflict event arrives 280ms later (after native 200ms confirm + bridge dispatch,
            // still well inside the 480ms frontend retry debounce window).
            vi.advanceTimersByTime(280);
            expect(audioElement.play).toHaveBeenCalledTimes(1);
            recordAndroidAudioInterruption({
                seq: 1,
                serviceGeneration: 1,
                active: false,
                phase: 'conflict',
                kind: 'external_media_conflict',
            });

            await act(async () => {
                vi.advanceTimersByTime(300);
                await Promise.resolve();
            });
            expect(audioElement.play).toHaveBeenCalledTimes(1);

            // Without external conflict, a fresh background track transition still recovers once after the 480ms debounce.
            resetAndroidAudioInterruptionStateForTests();
            const bgSrc2 = 'https://example.com/bg-track-2.mp3';
            audioElement.src = bgSrc2;
            shouldAutoPlayRefCurrent = true;
            usePlaybackStore.setState({
                audioSrc: bgSrc2,
                reloadToken: 2,
                currentSong: SAMPLE_SONG,
                playerState: PlayerState.PLAYING,
            });
            await act(async () => {
                root.render(React.createElement(BgHarness));
                await Promise.resolve();
            });
            expect(audioElement.play).toHaveBeenCalledTimes(2);

            audioElement.dispatchEvent(new Event('pause'));
            expect(audioElement.play).toHaveBeenCalledTimes(2);

            // Still waiting inside the 480ms debounce window.
            await act(async () => {
                vi.advanceTimersByTime(400);
                await Promise.resolve();
            });
            expect(audioElement.play).toHaveBeenCalledTimes(2);

            // Once 480ms elapses with no conflict, retries play once.
            await act(async () => {
                vi.advanceTimersByTime(100);
                await Promise.resolve();
            });
            expect(audioElement.play).toHaveBeenCalledTimes(3);
        } finally {
            if (originalVisibility) {
                Object.defineProperty(document, 'visibilityState', originalVisibility);
            } else {
                Reflect.deleteProperty(document, 'visibilityState');
            }
        }
    });

    it('marks transient interruption resume when autoplay is intercepted by active navigation/call interruption and resumes on ended', async () => {
        const nextSrc = 'https://example.com/auto-next-track.mp3';
        audioElement.src = nextSrc;

        recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'external_playback',
            timestampMs: Date.now(),
        });

        const shouldAutoPlayRefCurrent = true;
        const AutoplayHarness: React.FC = () => {
            const audioRef = React.useRef<HTMLAudioElement | null>(audioElement);
            audioRef.current = audioElement;
            const shouldAutoPlayRef = React.useRef(shouldAutoPlayRefCurrent);
            shouldAutoPlayRef.current = shouldAutoPlayRefCurrent;
            const suppressAutoplayRef = React.useRef(false);

            bridgeHandle = usePlaybackAudioBridge({
                audioRef,
                localSongs: emptyLocalSongs,
                isLyricsLoading: false,
                shouldAutoPlayRef,
                audioContextRef,
                analyserRef,
                gainNodeRef,
                connectDecks: connectDecks as unknown as (context: AudioContext, output: AudioNode) => boolean,
                getActiveChain,
                suppressAutoplayRef,
                isAutoplayHeld: false,
                syncOutputGain: syncOutputGain as unknown as (targetVolume: number, smoothing?: number) => void,
                getTargetPlaybackVolume,
                getCoverUrl,
            });
            return null;
        };

        usePlaybackStore.setState({
            audioSrc: nextSrc,
            reloadToken: 1,
            currentSong: SAMPLE_SONG,
            playerState: PlayerState.PLAYING,
        });

        await act(async () => {
            root.render(React.createElement(AutoplayHarness));
            await Promise.resolve();
        });

        expect(audioElement.play).not.toHaveBeenCalled();
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(hasPendingTransientInterruptionResume()).toBe(true);

        // When navigation/call ends, consumeTransientInterruptionResume() returns true so native bridge triggers onPlay().
        recordAndroidAudioInterruption({
            seq: 2,
            serviceGeneration: 1,
            active: false,
            phase: 'ended',
            kind: 'external_playback',
            timestampMs: Date.now(),
        });
        expect(consumeTransientInterruptionResume()).toBe(true);
        expect(consumeTransientInterruptionResume()).toBe(false);
    });

    it('does not mark transient interruption resume when blocked by becoming_noisy, external_media_conflict, or explicit pause suppression', async () => {
        const renderAutoplayAttempt = async (options: { src: string; reloadToken: number; suppressAutoplay?: boolean }) => {
            audioElement.src = options.src;
            const AttemptHarness: React.FC = () => {
                const audioRef = React.useRef<HTMLAudioElement | null>(audioElement);
                audioRef.current = audioElement;
                const shouldAutoPlayRef = React.useRef(true);
                const suppressAutoplayRef = React.useRef(Boolean(options.suppressAutoplay));

                bridgeHandle = usePlaybackAudioBridge({
                    audioRef,
                    localSongs: emptyLocalSongs,
                    isLyricsLoading: false,
                    shouldAutoPlayRef,
                    audioContextRef,
                    analyserRef,
                    gainNodeRef,
                    connectDecks: connectDecks as unknown as (context: AudioContext, output: AudioNode) => boolean,
                    getActiveChain,
                    suppressAutoplayRef,
                    isAutoplayHeld: false,
                    syncOutputGain: syncOutputGain as unknown as (targetVolume: number, smoothing?: number) => void,
                    getTargetPlaybackVolume,
                    getCoverUrl,
                });
                return null;
            };

            usePlaybackStore.setState({
                audioSrc: options.src,
                reloadToken: options.reloadToken,
                currentSong: SAMPLE_SONG,
                playerState: PlayerState.PLAYING,
            });

            await act(async () => {
                root.render(React.createElement(AttemptHarness));
                await Promise.resolve();
            });
        };

        // Case 1: becoming_noisy concurrent with active call interruption -> must NOT mark resume.
        recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
            timestampMs: Date.now(),
        });
        recordAndroidAudioInterruption({
            seq: 2,
            serviceGeneration: 1,
            active: true,
            phase: 'noisy',
            kind: 'becoming_noisy',
            timestampMs: Date.now(),
        });
        await renderAutoplayAttempt({ src: 'https://example.com/noisy-track.mp3', reloadToken: 10 });
        expect(audioElement.play).not.toHaveBeenCalled();
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(hasPendingTransientInterruptionResume()).toBe(false);

        // Case 2: external_media_conflict -> must NOT mark resume.
        resetAndroidAudioInterruptionStateForTests();
        recordAndroidAudioInterruption({
            seq: 3,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: Date.now(),
        });
        await renderAutoplayAttempt({ src: 'https://example.com/conflict-track.mp3', reloadToken: 11 });
        expect(audioElement.play).not.toHaveBeenCalled();
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(hasPendingTransientInterruptionResume()).toBe(false);

        // Case 3: explicit pause suppression (suppressAutoplayRef = true) during active call -> must NOT mark resume.
        resetAndroidAudioInterruptionStateForTests();
        recordAndroidAudioInterruption({
            seq: 4,
            serviceGeneration: 1,
            active: true,
            phase: 'began',
            kind: 'call',
            timestampMs: Date.now(),
        });
        await renderAutoplayAttempt({
            src: 'https://example.com/suppressed-track.mp3',
            reloadToken: 12,
            suppressAutoplay: true,
        });
        expect(audioElement.play).not.toHaveBeenCalled();
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(hasPendingTransientInterruptionResume()).toBe(false);
    });

    it('allows explicit autoplay through Android conflict and transient interruption windows while blocking auto with console.warn', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const renderWithSource = async (options: {
                src: string;
                reloadToken: number;
                source: 'explicit' | 'auto';
                isLyricsLoading?: boolean;
            }) => {
                audioElement.src = options.src;
                const autoPlaySourceRef = { current: options.source as 'explicit' | 'auto' };
                const shouldAutoPlayRef = { current: true };
                const SourceHarness: React.FC = () => {
                    const audioRef = React.useRef<HTMLAudioElement | null>(audioElement);
                    audioRef.current = audioElement;
                    const suppressAutoplayRef = React.useRef(false);

                    bridgeHandle = usePlaybackAudioBridge({
                        audioRef,
                        localSongs: emptyLocalSongs,
                        isLyricsLoading: options.isLyricsLoading ?? false,
                        shouldAutoPlayRef,
                        autoPlaySourceRef,
                        audioContextRef,
                        analyserRef,
                        gainNodeRef,
                        connectDecks: connectDecks as unknown as (context: AudioContext, output: AudioNode) => boolean,
                        getActiveChain,
                        suppressAutoplayRef,
                        isAutoplayHeld: false,
                        syncOutputGain: syncOutputGain as unknown as (targetVolume: number, smoothing?: number) => void,
                        getTargetPlaybackVolume,
                        getCoverUrl,
                    });
                    return null;
                };

                usePlaybackStore.setState({
                    audioSrc: options.src,
                    reloadToken: options.reloadToken,
                    currentSong: SAMPLE_SONG,
                    playerState: PlayerState.IDLE,
                });

                await act(async () => {
                    root.render(React.createElement(SourceHarness));
                    await Promise.resolve();
                });

                return { autoPlaySourceRef, shouldAutoPlayRef };
            };

            // 1. Explicit start bypasses external_media_conflict and resets autoPlaySourceRef to 'auto'.
            recordAndroidAudioInterruption({
                seq: 1,
                serviceGeneration: 1,
                active: false,
                phase: 'conflict',
                kind: 'external_media_conflict',
                timestampMs: Date.now(),
            });
            const explicitConflict = await renderWithSource({
                src: 'https://example.com/explicit-conflict.mp3',
                reloadToken: 20,
                source: 'explicit',
            });
            expect(audioElement.play).toHaveBeenCalledTimes(1);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
            expect(explicitConflict.autoPlaySourceRef.current).toBe('auto');
            expect(explicitConflict.shouldAutoPlayRef.current).toBe(false);
            expect(warnSpy).not.toHaveBeenCalled();

            // 2. Auto start in external_media_conflict window is blocked with console.warn diagnostic log.
            await renderWithSource({
                src: 'https://example.com/auto-conflict.mp3',
                reloadToken: 21,
                source: 'auto',
            });
            expect(audioElement.play).toHaveBeenCalledTimes(1);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
            expect(warnSpy).toHaveBeenCalledWith(
                expect.stringContaining('[PlaybackAudioBridge]'),
                expect.objectContaining({
                    autoPlaySource: 'auto',
                    reason: expect.stringContaining('external_media_conflict'),
                    interruptionKind: 'none',
                }),
            );

            // 3. Auto start during active transient interruption is blocked with console.warn and marks resume.
            warnSpy.mockClear();
            resetAndroidAudioInterruptionStateForTests();
            recordAndroidAudioInterruption({
                seq: 2,
                serviceGeneration: 1,
                active: true,
                phase: 'began',
                kind: 'call',
                timestampMs: Date.now(),
            });
            await renderWithSource({
                src: 'https://example.com/auto-call.mp3',
                reloadToken: 22,
                source: 'auto',
            });
            expect(audioElement.play).toHaveBeenCalledTimes(1);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
            expect(hasPendingTransientInterruptionResume()).toBe(true);
            expect(warnSpy).toHaveBeenCalledWith(
                expect.stringContaining('[PlaybackAudioBridge]'),
                expect.objectContaining({
                    autoPlaySource: 'auto',
                    reason: 'external_transient_interruption',
                    interruptionKind: 'call',
                }),
            );

            // 4. Explicit start during active transient interruption still plays immediately.
            warnSpy.mockClear();
            await renderWithSource({
                src: 'https://example.com/explicit-call.mp3',
                reloadToken: 23,
                source: 'explicit',
            });
            expect(audioElement.play).toHaveBeenCalledTimes(2);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
            expect(warnSpy).not.toHaveBeenCalled();

            // 5. Foreground isLyricsLoading: true no longer blocks autoplay once audioSrc is ready.
            resetAndroidAudioInterruptionStateForTests();
            await renderWithSource({
                src: 'https://example.com/foreground-lyrics-loading.mp3',
                reloadToken: 24,
                source: 'explicit',
                isLyricsLoading: true,
            });
            expect(audioElement.play).toHaveBeenCalledTimes(3);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        } finally {
            warnSpy.mockRestore();
        }
    });
});
