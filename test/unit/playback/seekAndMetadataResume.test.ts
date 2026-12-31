import { describe, expect, it } from 'vitest';
import {
    applyMainAudioSeek,
    consumeLoadedMetadataResumeTime,
    normalizePlaybackTime,
    READY_STATE_HAVE_METADATA,
} from '@/components/app/playback/seekAndMetadataResume';

// Unit tests for pre-metadata main audio seek staging and loadedmetadata resume application.

describe('seekAndMetadataResume', () => {
    it('normalizes negative and non-finite timestamps to zero', () => {
        expect(normalizePlaybackTime(-10)).toBe(0);
        expect(normalizePlaybackTime(Number.NaN)).toBe(0);
        expect(normalizePlaybackTime(Number.POSITIVE_INFINITY)).toBe(0);
        expect(normalizePlaybackTime(42.5)).toBe(42.5);
    });

    it('stages seek target into pendingResumeTimeRef when readyState < HAVE_METADATA and lands it on loadedmetadata', () => {
        const audioElement = { readyState: 0, currentTime: 0, duration: Number.NaN };
        const pendingResumeTimeRef = { current: null as number | null };
        let uiTime = 0;

        const seekResult = applyMainAudioSeek({
            audioElement,
            time: 83.25,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        expect(seekResult).toEqual({ appliedImmediately: false, targetTime: 83.25 });
        expect(pendingResumeTimeRef.current).toBe(83.25);
        expect(uiTime).toBe(83.25);
        expect(audioElement.currentTime).toBe(0);

        audioElement.readyState = READY_STATE_HAVE_METADATA;
        audioElement.duration = 210;

        const metadataResult = consumeLoadedMetadataResumeTime({
            audioElement,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        expect(metadataResult).toEqual({ consumed: true, appliedTime: 83.25 });
        expect(audioElement.currentTime).toBe(83.25);
        expect(uiTime).toBe(83.25);
        expect(pendingResumeTimeRef.current).toBeNull();
    });

    it('applies seek directly and clears stale pendingResumeTimeRef when readyState >= HAVE_METADATA', () => {
        const audioElement = { readyState: READY_STATE_HAVE_METADATA, currentTime: 10, duration: 200 };
        const pendingResumeTimeRef = { current: 55 as number | null };
        let uiTime = 10;

        const seekResult = applyMainAudioSeek({
            audioElement,
            time: 120.5,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        expect(seekResult).toEqual({ appliedImmediately: true, targetTime: 120.5 });
        expect(audioElement.currentTime).toBe(120.5);
        expect(uiTime).toBe(120.5);
        expect(pendingResumeTimeRef.current).toBeNull();
    });

    it('overwrites an existing transcode recovery breakpoint when user seeks before metadata is ready', () => {
        const audioElement = { readyState: 0, currentTime: 0, duration: Number.NaN };
        const pendingResumeTimeRef = { current: 31.4 as number | null };
        let uiTime = 31.4;

        applyMainAudioSeek({
            audioElement,
            time: 104,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        expect(pendingResumeTimeRef.current).toBe(104);
        expect(uiTime).toBe(104);

        audioElement.readyState = READY_STATE_HAVE_METADATA;
        audioElement.duration = 180;

        const metadataResult = consumeLoadedMetadataResumeTime({
            audioElement,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        expect(metadataResult).toEqual({ consumed: true, appliedTime: 104 });
        expect(audioElement.currentTime).toBe(104);
        expect(uiTime).toBe(104);
        expect(pendingResumeTimeRef.current).toBeNull();
    });

    it('does not leak an unconsumed pre-seek across a track switch that resets pendingResumeTimeRef', () => {
        const audioElement = { readyState: 0, currentTime: 0, duration: Number.NaN };
        const pendingResumeTimeRef = { current: null as number | null };
        let uiTime = 0;

        applyMainAudioSeek({
            audioElement,
            time: 72,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });
        expect(pendingResumeTimeRef.current).toBe(72);

        // Track switch clears pendingResumeTimeRef before the next track's loadedmetadata fires.
        pendingResumeTimeRef.current = null;
        audioElement.duration = 195;

        const metadataResult = consumeLoadedMetadataResumeTime({
            audioElement,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        expect(metadataResult).toEqual({ consumed: false, appliedTime: 0 });
        expect(audioElement.currentTime).toBe(0);
        expect(uiTime).toBe(0);
    });

    it('clamps out-of-range pending seek target safely against actual audio duration on loadedmetadata', () => {
        const audioElement = { readyState: 0, currentTime: 0, duration: Number.NaN };
        const pendingResumeTimeRef = { current: null as number | null };
        let uiTime = 0;

        applyMainAudioSeek({
            audioElement,
            time: 300,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        audioElement.readyState = READY_STATE_HAVE_METADATA;
        audioElement.duration = 120;

        const metadataResult = consumeLoadedMetadataResumeTime({
            audioElement,
            pendingResumeTimeRef,
            setCurrentTime: nextTime => { uiTime = nextTime; },
        });

        expect(metadataResult).toEqual({ consumed: true, appliedTime: 119.75 });
        expect(audioElement.currentTime).toBe(119.75);
        expect(uiTime).toBe(119.75);
        expect(pendingResumeTimeRef.current).toBeNull();
    });
});
