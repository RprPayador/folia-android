// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { lyricCurrentTime } from '@/stores/motionSignals';
import { writeLyricOffset } from '@/utils/lyrics/lyricOffsetMemory';
import { useLyricReadHead } from '@/components/app/playback/bridges/useLyricReadHead';

// test/unit/app/useLyricReadHead.test.ts
// Verifies read-head reset on normal song changes, immunity to Automix blend-arm re-renders,
// clock preservation on `handedOver` transition release, reset on cancelled blends, and incoming offset memoization.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeSong = (id: string): SongResult => ({
    id,
    name: `Song ${id}`,
    artists: [],
    album: { id: 'alb', name: 'Album', picUrl: '' },
    duration: 200000,
} as unknown as SongResult);

describe('useLyricReadHead', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latestIncomingOffsetMs: number;
    let logSpy: ReturnType<typeof vi.spyOn>;

    const Probe = ({ globalOffsetMs }: { globalOffsetMs: number }) => {
        latestIncomingOffsetMs = useLyricReadHead(globalOffsetMs);
        return null;
    };

    const renderProbe = (globalOffsetMs: number) => {
        act(() => {
            root.render(createElement(Probe, { globalOffsetMs }));
        });
    };

    beforeEach(() => {
        localStorage.clear();
        lyricCurrentTime.set(0);
        usePlaybackStore.setState({
            currentSong: null,
            transitionDisplay: null,
            transitionEnd: null,
            lyricTimelineOffsetMs: 0,
        });
        latestIncomingOffsetMs = 0;
        logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        writeLyricOffset('song-a', 0);
        writeLyricOffset('song-b', 0);
        writeLyricOffset('song-c', 0);
        localStorage.clear();
        lyricCurrentTime.set(0);
        usePlaybackStore.setState({
            currentSong: null,
            transitionDisplay: null,
            transitionEnd: null,
            lyricTimelineOffsetMs: 0,
        });
        vi.restoreAllMocks();
    });

    it('restores remembered per-song offset and resets lyricCurrentTime to -(perSong + global) / 1000 on normal song change', () => {
        writeLyricOffset('song-a', 300);
        writeLyricOffset('song-b', -150);

        usePlaybackStore.setState({ currentSong: makeSong('song-a') });
        renderProbe(200);

        expect(usePlaybackStore.getState().lyricTimelineOffsetMs).toBe(300);
        expect(lyricCurrentTime.get()).toBeCloseTo(-(300 + 200) / 1000, 6);
        expect(latestIncomingOffsetMs).toBe(500);

        // Advance read-head mid-song, then switch normally to song-b.
        lyricCurrentTime.set(42.5);
        act(() => {
            usePlaybackStore.setState({ currentSong: makeSong('song-b') });
        });

        expect(usePlaybackStore.getState().lyricTimelineOffsetMs).toBe(-150);
        expect(lyricCurrentTime.get()).toBeCloseTo(-(-150 + 200) / 1000, 6);
        expect(latestIncomingOffsetMs).toBe(50);
    });

    it('does not reset read-head during Automix blend arm while displaySongId stays on the outgoing song', () => {
        const songA = makeSong('song-a');
        const songB = makeSong('song-b');
        writeLyricOffset('song-a', 100);
        writeLyricOffset('song-b', 400);

        usePlaybackStore.setState({ currentSong: songA });
        renderProbe(50);
        expect(logSpy).toHaveBeenCalledTimes(1);

        // Simulate playback progressing on song A.
        lyricCurrentTime.set(175.25);
        logSpy.mockClear();

        // Blend arms: transitionDisplay freezes song A as displaySong while currentSong moves to song B.
        act(() => {
            usePlaybackStore.setState({
                transitionDisplay: {
                    song: songA,
                    lyrics: null,
                    coverUrl: null,
                    duration: 200,
                },
                currentSong: songB,
            });
        });

        // Read-head must NOT reset; per-song displayed offset remains song A's; incoming offset reflects song B.
        expect(logSpy).not.toHaveBeenCalled();
        expect(lyricCurrentTime.get()).toBeCloseTo(175.25, 6);
        expect(usePlaybackStore.getState().lyricTimelineOffsetMs).toBe(100);
        expect(latestIncomingOffsetMs).toBe(450);
    });

    it('keeps lyricCurrentTime running while updating lyricTimelineOffsetMs when blend releases with handedOver', () => {
        const songA = makeSong('song-a');
        const songB = makeSong('song-b');
        writeLyricOffset('song-a', 100);
        writeLyricOffset('song-b', 350);

        usePlaybackStore.setState({ currentSong: songA });
        renderProbe(50);

        // Arm blend on song A while loading song B.
        act(() => {
            usePlaybackStore.setState({
                transitionDisplay: {
                    song: songA,
                    lyrics: null,
                    coverUrl: null,
                    duration: 200,
                },
                currentSong: songB,
            });
        });

        // Visualizer bridge already moved the clock onto song B (e.g. 6.4s in).
        lyricCurrentTime.set(6.4);
        logSpy.mockClear();

        // Blend settles with handedOver -> displaySongId switches to song-b.
        act(() => {
            usePlaybackStore.getState().releaseTransitionDisplay('handedOver');
        });

        expect(usePlaybackStore.getState().lyricTimelineOffsetMs).toBe(350);
        expect(lyricCurrentTime.get()).toBeCloseTo(6.4, 6);
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(String(logSpy.mock.calls[0][0])).toContain('kept running: handed over by the blend');
    });

    it('resets lyricCurrentTime normally when a blend ends without handedOver (e.g. cancelled)', () => {
        const songA = makeSong('song-a');
        const songB = makeSong('song-b');
        writeLyricOffset('song-b', 250);

        usePlaybackStore.setState({ currentSong: songA });
        renderProbe(100);

        act(() => {
            usePlaybackStore.setState({
                transitionDisplay: {
                    song: songA,
                    lyrics: null,
                    coverUrl: null,
                    duration: 200,
                },
                currentSong: songB,
            });
        });

        lyricCurrentTime.set(18.5);
        act(() => {
            usePlaybackStore.getState().releaseTransitionDisplay('cancelled');
        });

        expect(usePlaybackStore.getState().lyricTimelineOffsetMs).toBe(250);
        expect(lyricCurrentTime.get()).toBeCloseTo(-(250 + 100) / 1000, 6);
    });

    it('recomputes incomingLyricTimelineOffsetMs on liveSongId, globalOffset, or lyricTimelineOffsetMs edits without re-triggering reset on globalOffset change', () => {
        const songA = makeSong('song-a');
        writeLyricOffset('song-a', 120);

        usePlaybackStore.setState({ currentSong: songA });
        renderProbe(80);
        expect(latestIncomingOffsetMs).toBe(200);

        // Move read-head forward, then change globalLyricTimelineOffsetMs alone.
        lyricCurrentTime.set(33.3);
        logSpy.mockClear();
        renderProbe(180);

        expect(latestIncomingOffsetMs).toBe(300);
        expect(lyricCurrentTime.get()).toBeCloseTo(33.3, 6);
        expect(logSpy).not.toHaveBeenCalled();

        // Editing per-song offset in memory + store triggers recomputation of incomingLyricTimelineOffsetMs.
        writeLyricOffset('song-a', 500);
        act(() => {
            usePlaybackStore.getState().setLyricTimelineOffsetMs(500);
        });
        expect(latestIncomingOffsetMs).toBe(680);
        expect(lyricCurrentTime.get()).toBeCloseTo(33.3, 6);
        expect(logSpy).not.toHaveBeenCalled();
    });
});
