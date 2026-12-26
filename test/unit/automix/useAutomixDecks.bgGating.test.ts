// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState } from '@/types';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useBackgroundLyricHoldStore } from '@/stores/backgroundLyricHoldStore';
import { DEFAULT_TRANSITION_SETTINGS } from '@/services/automix/transitionStrategy';

// test/unit/automix/useAutomixDecks.bgGating.test.ts
// Verifies paused idle-spin fix, background gating of the 25ms sampler, minimal active-transition
// keep-alive, and foreground balanceMeter cursor reset across decks A and B.

const deckMocks = vi.hoisted(() => {
    const createChainMock = () => ({
        analyser: {
            tick: vi.fn(),
            loudnessDb: () => null,
            levelHistory: () => null,
            tempo: () => null,
            nextBeatIn: () => null,
            reset: vi.fn(),
            dispose: vi.fn(),
        },
        balanceMeter: {
            tick: vi.fn(),
            heardSec: () => 0,
            plays: () => 0,
            wraps: () => 0,
            liveLoudness: () => null,
            play: () => null,
            resetCursor: vi.fn(),
            dispose: vi.fn(),
        },
        configure: vi.fn(),
    });
    return {
        createChainMock,
        chains: [] as ReturnType<typeof createChainMock>[],
        sampleDecks: vi.fn(),
        triggerTailSrc: null as ((src: string | null) => void) | null,
    };
});

vi.mock('@/services/automix/crossfadeGraph', () => ({
    connectAutomixDeck: vi.fn(() => {
        const chain = deckMocks.createChainMock();
        deckMocks.chains.push(chain);
        return chain;
    }),
}));

vi.mock('@/services/automix/automixSession', () => ({
    AUTOMIX_ARM_LEAD_SEC: 4,
    createAutomixSession: (ports: { onTailSrcChange: (src: string | null) => void }) => {
        deckMocks.triggerTailSrc = ports.onTailSrcChange;
        return {
            getActiveDeck: () => 'A' as const,
            getPhase: () => 'idle' as const,
            sampleDecks: (...args: unknown[]) => deckMocks.sampleDecks(...args),
            requestTransition: () => null,
            handleActiveDeckPlaying: vi.fn(),
            handleTailEnded: vi.fn(),
            handleSongChanged: vi.fn(),
            dispose: vi.fn(),
            abort: vi.fn(() => false),
        };
    },
}));

vi.mock('@/services/analysis/modelAvailability', () => ({
    refreshModelAvailability: () => Promise.resolve({ beat_this: false, htdemucs: false, htdemucs_gpu: false }),
}));

vi.mock('@/services/automix/stems', () => ({
    canSeparateStems: () => false,
    clearStemDeadlines: vi.fn(),
    ensureStems: vi.fn(),
    getStemsByKey: () => null,
    setWantedStems: vi.fn(),
    stemWindowKey: () => 'key',
}));

vi.mock('@/services/volumeBalance/balanceMeter', () => ({
    onPlayWrapped: () => () => undefined,
}));

const { useAutomixDecks } = await import('@/services/automix/useAutomixDecks');

describe('useAutomixDecks background gating & paused idle-spin fix', () => {
    let container: HTMLDivElement;
    let root: Root;
    let audioContextRef: { current: AudioContext | null };
    let handle: ReturnType<typeof useAutomixDecks> | null;

    const Harness: React.FC<{ isEnabled?: boolean }> = ({ isEnabled = true }) => {
        const audioRef = React.useRef<HTMLAudioElement | null>(null);
        const currentSongKeyRef = React.useRef<string | number | null>('song-1');
        handle = useAutomixDecks({
            audioRef,
            audioContextRef,
            currentSongKeyRef,
            coverUrl: null,
            loopMode: 'off',
            isEnabled,
            transition: DEFAULT_TRANSITION_SETTINGS,
            onAdvanceTrack: vi.fn(),
        });
        return null;
    };

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        deckMocks.chains.length = 0;
        deckMocks.sampleDecks.mockClear();
        deckMocks.triggerTailSrc = null;
        handle = null;
        audioContextRef = { current: { currentTime: 10 } as AudioContext };

        usePlaybackStore.setState({
            audioSrc: 'https://example.com/a.mp3',
            currentSong: null,
            lyrics: null,
            duration: 180,
            playQueue: [],
            isFmMode: false,
            playerState: PlayerState.PAUSED,
            replayGainMode: 'auto',
            transitionDisplay: null,
        });
        useBackgroundLyricHoldStore.setState({ held: false, background: false, perfCheck: false });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.useRealTimers();
    });

    const mountAndConnectDecks = (isEnabled = true) => {
        act(() => {
            root.render(React.createElement(Harness, { isEnabled }));
        });
        const deckA = document.createElement('audio');
        const deckB = document.createElement('audio');
        act(() => {
            handle?.registerDeckA(deckA);
            handle?.registerDeckB(deckB);
            handle?.connectDecks(audioContextRef.current!, {} as AudioNode);
        });
        expect(deckMocks.chains).toHaveLength(2);
        return { chainA: deckMocks.chains[0], chainB: deckMocks.chains[1] };
    };

    it('does not run the 25ms interval while paused even when replayGainMode is auto', () => {
        const { chainA, chainB } = mountAndConnectDecks(true);

        vi.advanceTimersByTime(500);
        expect(chainA.balanceMeter.tick).not.toHaveBeenCalled();
        expect(chainB.balanceMeter.tick).not.toHaveBeenCalled();
        expect(chainA.analyser.tick).not.toHaveBeenCalled();
        expect(deckMocks.sampleDecks).not.toHaveBeenCalled();
    });

    it('stops 25ms sampling in background when tailSrc is null and resets both balanceMeter cursors on foreground return', () => {
        usePlaybackStore.setState({ playerState: PlayerState.PLAYING, replayGainMode: 'auto' });
        const { chainA, chainB } = mountAndConnectDecks(true);

        // Foreground playing -> 25ms ticks run.
        vi.advanceTimersByTime(100);
        expect(chainA.balanceMeter.tick).toHaveBeenCalledTimes(4);
        expect(chainA.analyser.tick).toHaveBeenCalledTimes(4);
        expect(deckMocks.sampleDecks).toHaveBeenCalledTimes(4);

        // Enter background with no active transition -> timer stops completely.
        chainA.balanceMeter.tick.mockClear();
        chainB.balanceMeter.tick.mockClear();
        chainA.analyser.tick.mockClear();
        deckMocks.sampleDecks.mockClear();
        act(() => {
            useBackgroundLyricHoldStore.setState({ held: true, background: true });
        });
        vi.advanceTimersByTime(500);
        expect(chainA.balanceMeter.tick).not.toHaveBeenCalled();
        expect(chainB.balanceMeter.tick).not.toHaveBeenCalled();
        expect(chainA.analyser.tick).not.toHaveBeenCalled();
        expect(deckMocks.sampleDecks).not.toHaveBeenCalled();

        // Advance AudioContext clock in background, then return to foreground.
        (audioContextRef.current as unknown as { currentTime: number }).currentTime = 70;
        act(() => {
            useBackgroundLyricHoldStore.setState({ held: false, background: false });
        });
        expect(chainA.balanceMeter.resetCursor).toHaveBeenCalledWith(70);
        expect(chainB.balanceMeter.resetCursor).toHaveBeenCalledWith(70);
    });

    it('skips balanceMeter.tick and deckAnalyser.tick during an active background transition while keeping minimal deck-clock sampling', () => {
        usePlaybackStore.setState({ playerState: PlayerState.PLAYING, replayGainMode: 'auto' });
        const { chainA, chainB } = mountAndConnectDecks(true);

        act(() => {
            deckMocks.triggerTailSrc?.('https://example.com/outgoing.mp3');
            useBackgroundLyricHoldStore.setState({ held: true, background: true });
        });

        chainA.balanceMeter.tick.mockClear();
        chainB.balanceMeter.tick.mockClear();
        chainA.analyser.tick.mockClear();
        deckMocks.sampleDecks.mockClear();

        vi.advanceTimersByTime(100);
        expect(chainA.balanceMeter.tick).not.toHaveBeenCalled();
        expect(chainB.balanceMeter.tick).not.toHaveBeenCalled();
        expect(chainA.analyser.tick).not.toHaveBeenCalled();
        expect(deckMocks.sampleDecks).toHaveBeenCalledTimes(4);
    });
});
