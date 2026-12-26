// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type LyricData, type StageLyricsSession } from '@/types';
import {
    audioBands,
    audioPower,
    beatImpact,
    currentTime,
    downbeatImpact,
    lyricCurrentTime,
} from '@/stores/motionSignals';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useBackgroundLyricHoldStore } from '@/components/app/backgroundThrottling/backgroundLyricHoldStore';

// test/unit/playback/usePlaybackVisualizerBridge.test.ts
// Verifies on-demand event-driven frame loop start/stop, idle MotionValue settling, paused seek sync, and route/transition keep-alive.

const mockIsExternalPlaybackSounding = vi.fn(() => false);
const mockGetExternalPosition = vi.fn(() => 0);
const mockGetHifiPosition = vi.fn(() => 0);
const mockTickBeatFx = vi.fn();
const mockUseBeatFxTrack = vi.fn(() => false);

vi.mock('@/services/onlineMusic/externalPlayback', () => ({
    getExternalPosition: () => mockGetExternalPosition(),
    isExternalPlaybackSounding: () => mockIsExternalPlaybackSounding(),
}));

vi.mock('@/services/hifi/hifiPlayback', () => ({
    getHifiPosition: () => mockGetHifiPosition(),
}));

vi.mock('@/services/beatFx/beatFxLive', () => ({
    tickBeatFx: (...args: unknown[]) => mockTickBeatFx(...args),
}));

vi.mock('@/hooks/useBeatFxTrack', () => ({
    useBeatFxTrack: () => mockUseBeatFxTrack(),
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        audioSourceMetadataVersion: () => 0,
        previewClipStartMsOfAudioSource: () => 0,
    },
}));

const { usePlaybackVisualizerBridge } = await import('@/components/app/playback/bridges/usePlaybackVisualizerBridge');

type BridgeHarnessProps = {
    audioElement: HTMLAudioElement;
    isTransitionAudible?: () => boolean;
    isAudioAnalysisActive?: () => boolean;
    getDisplayElement?: () => HTMLAudioElement | null;
    isNowPlayingStageActive?: boolean;
    isPlayerCapStageActive?: boolean;
    stageActiveEntryKind?: string | null;
    stageLyricsSession?: StageLyricsSession | null;
    getNowPlayingDisplayTime?: () => number;
    getPlayerCapDisplayTime?: () => number;
    getSyntheticStageLyricsTime?: () => number;
};

const sampleLyrics: LyricData = {
    isWordByWord: false,
    lines: [
        { startTime: 0, endTime: 5, fullText: 'Line 0', words: [] },
        { startTime: 5, endTime: 10, fullText: 'Line 1', words: [] },
        { startTime: 10, endTime: 15, fullText: 'Line 2', words: [] },
    ],
};

function createFakeAudio(options: { paused?: boolean; ended?: boolean; currentTime?: number } = {}): HTMLAudioElement {
    const audio = document.createElement('audio');
    let paused = options.paused ?? true;
    let ended = options.ended ?? false;
    let time = options.currentTime ?? 0;

    Object.defineProperty(audio, 'paused', {
        configurable: true,
        get: () => paused,
        set: (value: boolean) => { paused = value; },
    });
    Object.defineProperty(audio, 'ended', {
        configurable: true,
        get: () => ended,
        set: (value: boolean) => { ended = value; },
    });
    Object.defineProperty(audio, 'currentTime', {
        configurable: true,
        get: () => time,
        set: (value: number) => { time = value; },
    });

    document.body.appendChild(audio);
    return audio;
}

describe('usePlaybackVisualizerBridge on-demand frame loop', () => {
    let container: HTMLDivElement;
    let root: Root;
    let rafCallbacks: Map<number, FrameRequestCallback>;
    let nextRafId: number;
    let rafCallCount: number;

    const flushNextFrame = () => {
        const entries = Array.from(rafCallbacks.entries());
        rafCallbacks.clear();
        for (const [, cb] of entries) {
            cb(performance.now());
        }
    };

    const BridgeHarness: React.FC<BridgeHarnessProps> = ({
        audioElement,
        isTransitionAudible = () => false,
        isAudioAnalysisActive = () => true,
        getDisplayElement,
        isNowPlayingStageActive = false,
        isPlayerCapStageActive = false,
        stageActiveEntryKind = null,
        stageLyricsSession = null,
        getNowPlayingDisplayTime = () => 0,
        getPlayerCapDisplayTime = () => 0,
        getSyntheticStageLyricsTime = () => 0,
    }) => {
        const audioRef = React.useRef<HTMLAudioElement | null>(audioElement);
        audioRef.current = audioElement;
        const analyserRef = React.useRef<AnalyserNode | null>(null);
        const animationFrameRef = React.useRef<number>(0);
        const stageLyricsClockRef = React.useRef({
            startTimeSec: 0,
            endTimeSec: 60,
            baseTimeSec: 0,
            startedAtMs: null as number | null,
        });

        usePlaybackVisualizerBridge({
            audioRef,
            analyserRef,
            animationFrameRef,
            effectiveLoopMode: 'off',
            isNowPlayingStageActive,
            isPlayerCapStageActive,
            stageActiveEntryKind,
            stageLyricsSession,
            stageLyricsClockRef,
            getSyntheticStageLyricsTime,
            syncStageLyricsClock: vi.fn(),
            getNowPlayingDisplayTime,
            getPlayerCapDisplayTime,
            syncNowPlayingClock: vi.fn(),
            lyricTimelineOffsetMs: 0,
            isTransitionAudible,
            isAudioAnalysisActive,
            getDisplayElement,
        });
        return null;
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        rafCallbacks = new Map();
        nextRafId = 1;
        rafCallCount = 0;

        vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
            rafCallCount += 1;
            const id = nextRafId;
            nextRafId += 1;
            rafCallbacks.set(id, cb);
            return id;
        }));
        vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => {
            rafCallbacks.delete(id);
        }));

        mockIsExternalPlaybackSounding.mockReturnValue(false);
        mockGetExternalPosition.mockReturnValue(0);
        mockGetHifiPosition.mockReturnValue(0);
        mockTickBeatFx.mockReset();
        mockUseBeatFxTrack.mockReturnValue(false);

        usePlaybackStore.setState({
            activePlaybackContext: 'main',
            playerState: PlayerState.PAUSED,
            playbackRoute: 'web',
            duration: 180,
            lyrics: sampleLyrics,
            currentLineIndex: -1,
            transitionDisplay: null,
            transitionEnd: null,
        });
        useBackgroundLyricHoldStore.setState({ held: false });

        audioPower.set(42);
        audioBands.bass.set(30);
        audioBands.lowMid.set(25);
        audioBands.mid.set(20);
        audioBands.vocal.set(15);
        audioBands.treble.set(10);
        audioBands.spectrum.set(new Uint8Array([1, 2, 3]));
        beatImpact.set(0.5);
        downbeatImpact.set(0.8);
        currentTime.set(0);
        lyricCurrentTime.set(0);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        document.querySelectorAll('audio').forEach(node => node.remove());
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('stops scheduling requestAnimationFrame and MotionValue writes when paused or occluded on Android Home', () => {
        const audio = createFakeAudio({ paused: true });
        mockUseBeatFxTrack.mockReturnValue(true);

        act(() => {
            root.render(React.createElement(BridgeHarness, {
                audioElement: audio,
                isAudioAnalysisActive: () => false,
            }));
        });

        // Initial idle settle resets signals to resting state without scheduling rAF.
        expect(audioPower.get()).toBe(0);
        expect(audioBands.bass.get()).toBe(0);
        expect(audioBands.lowMid.get()).toBe(0);
        expect(audioBands.mid.get()).toBe(0);
        expect(audioBands.vocal.get()).toBe(0);
        expect(audioBands.treble.get()).toBe(0);
        expect(audioBands.spectrum.get().length).toBe(0);
        expect(mockTickBeatFx).toHaveBeenCalledWith(null, undefined);
        expect(beatImpact.get()).toBe(0);
        expect(downbeatImpact.get()).toBe(0);
        expect(rafCallCount).toBe(0);
        expect(rafCallbacks.size).toBe(0);

        // Spy on MotionValue.set over a 10-second idle window: 0 rAF calls and 0 signal writes.
        const powerSpy = vi.spyOn(audioPower, 'set');
        const bassSpy = vi.spyOn(audioBands.bass, 'set');
        const lowMidSpy = vi.spyOn(audioBands.lowMid, 'set');
        const midSpy = vi.spyOn(audioBands.mid, 'set');
        const vocalSpy = vi.spyOn(audioBands.vocal, 'set');
        const trebleSpy = vi.spyOn(audioBands.treble, 'set');

        vi.advanceTimersByTime(10_000);
        flushNextFrame();

        expect(rafCallCount).toBe(0);
        expect(powerSpy).not.toHaveBeenCalled();
        expect(bassSpy).not.toHaveBeenCalled();
        expect(lowMidSpy).not.toHaveBeenCalled();
        expect(midSpy).not.toHaveBeenCalled();
        expect(vocalSpy).not.toHaveBeenCalled();
        expect(trebleSpy).not.toHaveBeenCalled();
    });

    it('wakes immediately on play event, runs while playing, and stops after pause', () => {
        const audio = createFakeAudio({ paused: true, currentTime: 6.2 });

        act(() => {
            root.render(React.createElement(BridgeHarness, { audioElement: audio }));
        });
        expect(rafCallCount).toBe(0);

        // Start playing and dispatch capture-phase play event.
        (audio as unknown as { paused: boolean }).paused = false;
        act(() => {
            audio.dispatchEvent(new Event('play'));
        });

        expect(currentTime.get()).toBeCloseTo(6.2, 5);
        expect(lyricCurrentTime.get()).toBeCloseTo(6.2, 5);
        expect(usePlaybackStore.getState().currentLineIndex).toBe(1);
        expect(rafCallCount).toBe(1);
        expect(rafCallbacks.size).toBe(1);

        // Next frame advances playback.
        (audio as unknown as { currentTime: number }).currentTime = 11.5;
        flushNextFrame();
        expect(currentTime.get()).toBeCloseTo(11.5, 5);
        expect(usePlaybackStore.getState().currentLineIndex).toBe(2);
        expect(rafCallCount).toBe(2);

        // Pause playback -> next tick settles resting values and stops scheduling.
        (audio as unknown as { paused: boolean }).paused = true;
        flushNextFrame();
        const rafCountAfterPause = rafCallCount;
        expect(rafCallbacks.size).toBe(0);
        expect(audioPower.get()).toBe(0);

        vi.advanceTimersByTime(10_000);
        expect(rafCallCount).toBe(rafCountAfterPause);
    });

    it('syncs currentTime, lyricCurrentTime, and currentLineIndex on paused seeked and loadedmetadata events', () => {
        const audio = createFakeAudio({ paused: true, currentTime: 0 });

        act(() => {
            root.render(React.createElement(BridgeHarness, { audioElement: audio }));
        });
        expect(rafCallCount).toBe(0);

        (audio as unknown as { currentTime: number }).currentTime = 7.4;
        act(() => {
            audio.dispatchEvent(new Event('seeked'));
        });
        expect(currentTime.get()).toBeCloseTo(7.4, 5);
        expect(lyricCurrentTime.get()).toBeCloseTo(7.4, 5);
        expect(usePlaybackStore.getState().currentLineIndex).toBe(1);
        expect(rafCallCount).toBe(0);

        (audio as unknown as { currentTime: number }).currentTime = 12.1;
        act(() => {
            audio.dispatchEvent(new Event('loadedmetadata'));
        });
        expect(currentTime.get()).toBeCloseTo(12.1, 5);
        expect(lyricCurrentTime.get()).toBeCloseTo(12.1, 5);
        expect(usePlaybackStore.getState().currentLineIndex).toBe(2);
        expect(rafCallCount).toBe(0);
    });

    it('keeps the frame loop alive during automix transition, HiFi route, external route, and Stage clocks', () => {
        const audio = createFakeAudio({ paused: true });
        let transitionAudible = false;

        act(() => {
            root.render(React.createElement(BridgeHarness, {
                audioElement: audio,
                isTransitionAudible: () => transitionAudible,
            }));
        });
        expect(rafCallCount).toBe(0);

        // 1. Automix transition keeps loop running when transitionDisplay or isTransitionAudible is active.
        transitionAudible = true;
        act(() => {
            usePlaybackStore.setState({ transitionDisplay: { song: {} as never, lyrics: sampleLyrics } as never });
        });
        expect(rafCallCount).toBeGreaterThan(0);
        expect(rafCallbacks.size).toBe(1);

        // End transition -> loop stops.
        transitionAudible = false;
        act(() => {
            usePlaybackStore.setState({ transitionDisplay: null });
        });
        expect(rafCallbacks.size).toBe(0);

        // 2. HiFi route wakes loop.
        mockGetHifiPosition.mockReturnValue(8.2);
        act(() => {
            usePlaybackStore.setState({ playbackRoute: 'hifi' });
        });
        expect(currentTime.get()).toBeCloseTo(8.2, 5);
        expect(rafCallbacks.size).toBe(1);

        // Back to web paused -> loop stops.
        act(() => {
            usePlaybackStore.setState({ playbackRoute: 'web' });
        });
        expect(rafCallbacks.size).toBe(0);

        // 3. Stage NowPlaying clock prop wakes loop.
        act(() => {
            root.render(React.createElement(BridgeHarness, {
                audioElement: audio,
                isNowPlayingStageActive: true,
                getNowPlayingDisplayTime: () => 13.5,
            }));
        });
        expect(currentTime.get()).toBeCloseTo(13.5, 5);
        expect(rafCallbacks.size).toBe(1);
    });

    it('stops 250ms currentTime writes while backgroundHold is true and syncs immediately on foreground return', () => {
        const audio = createFakeAudio({ paused: false, currentTime: 2.0 });
        usePlaybackStore.setState({ playerState: PlayerState.PLAYING });

        act(() => {
            root.render(React.createElement(BridgeHarness, { audioElement: audio }));
        });
        expect(currentTime.get()).toBeCloseTo(2.0, 5);
        expect(usePlaybackStore.getState().currentLineIndex).toBe(0);

        // Enter background hold: rAF stops and no 250ms HELD_TICK_MS currentTime writes happen.
        const currentTimeSpy = vi.spyOn(currentTime, 'set');
        act(() => {
            useBackgroundLyricHoldStore.setState({ held: true, background: true });
        });
        expect(rafCallbacks.size).toBe(0);

        (audio as unknown as { currentTime: number }).currentTime = 12.4;
        vi.advanceTimersByTime(5_000);
        expect(currentTimeSpy).not.toHaveBeenCalled();

        // Return to foreground: immediately syncs currentTime, lyricCurrentTime, and currentLineIndex.
        act(() => {
            useBackgroundLyricHoldStore.setState({ held: false, background: false });
        });
        expect(currentTime.get()).toBeCloseTo(12.4, 5);
        expect(lyricCurrentTime.get()).toBeCloseTo(12.4, 5);
        expect(usePlaybackStore.getState().currentLineIndex).toBe(2);
        expect(rafCallbacks.size).toBe(1);
    });

    it('keeps Stage synthetic clock end-of-track ticks running while backgroundHold is true', () => {
        const audio = createFakeAudio({ paused: true, currentTime: 0 });
        let stageTime = 179.0;
        usePlaybackStore.setState({ playerState: PlayerState.PLAYING, duration: 180 });

        act(() => {
            useBackgroundLyricHoldStore.setState({ held: true, background: true });
            root.render(React.createElement(BridgeHarness, {
                audioElement: audio,
                isNowPlayingStageActive: true,
                getNowPlayingDisplayTime: () => stageTime,
            }));
        });
        expect(currentTime.get()).toBeCloseTo(179.0, 5);

        // Advance past duration -> 250ms timer still runs for Stage clock and pauses at end.
        stageTime = 180.5;
        act(() => {
            vi.advanceTimersByTime(300);
        });
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
    });
});
