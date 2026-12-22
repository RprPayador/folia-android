// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProgressBar from '../../../src/components/ProgressBar';
import { AndroidScrubber } from '../../../src/components/android/AndroidPlayerOverlay';

// test/unit/components/progressBarAccessibility.test.ts
// Verifies accessible naming, aria-valuetext, focus-visible sibling structure, and coarse debounced keyboard seeking.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...(actual as Record<string, unknown>),
        useTranslation: () => ({
            t: (key: string) => (key === 'android.actions.seekProgress' ? 'Playback progress' : key),
        }),
    };
});

vi.mock('../../../src/mods/folium/registries/progress', () => ({
    FoliumProgressButtons: () => null,
    FoliumProgressLayers: () => null,
    useFoliumProgressContext: () => ({}),
}));

vi.mock('../../../src/components/song-notes/SongNoteProgress', () => ({
    SongNoteMarks: () => null,
}));

vi.mock('../../../src/components/progressChorusMarker', () => ({
    useChorusMarkerFraction: () => null,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('ProgressBar and AndroidScrubber accessibility', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.useRealTimers();
    });

    it('renders ProgressBar with localized aria-label, aria-valuetext, and peer-before-siblings DOM order', async () => {
        const currentTime = motionValue(65);
        const onSeek = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(ProgressBar, {
                    currentTime,
                    duration: 200,
                    onSeek,
                }),
            );
        });

        const track = container.querySelector('[data-folium-part="progress.track"]');
        const input = container.querySelector('input[type="range"]') as HTMLInputElement | null;
        expect(track).not.toBeNull();
        expect(input).not.toBeNull();
        expect(track?.firstElementChild).toBe(input);
        expect(input?.getAttribute('aria-label')).toBe('Playback progress');
        expect(input?.getAttribute('aria-valuetext')).toBe('01:05 / 03:20');
        expect(input?.className).toContain('peer');
        expect(input?.className).not.toMatch(/\bz-10\b/);
        expect(track?.innerHTML).toContain('peer-focus-visible:');
    });

    it('handles zero or NaN duration safely without invalid aria-valuetext', async () => {
        const currentTime = motionValue(Number.NaN);

        await act(async () => {
            root.render(
                React.createElement(ProgressBar, {
                    currentTime,
                    duration: 0,
                    onSeek: vi.fn(),
                }),
            );
        });

        const input = container.querySelector('input[type="range"]');
        expect(input?.getAttribute('aria-valuetext')).toBe('00:00 / 00:00');
    });

    it('supports coarse keyboard stepping and debounced seek settle in ProgressBar', async () => {
        const currentTime = motionValue(30);
        const onSeek = vi.fn();
        const onSeekStart = vi.fn();
        const onSeekEnd = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(ProgressBar, {
                    currentTime,
                    duration: 120,
                    onSeek,
                    onSeekStart,
                    onSeekEnd,
                }),
            );
        });

        const input = container.querySelector('input[type="range"]') as HTMLInputElement;

        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        });

        expect(onSeekStart).toHaveBeenCalledTimes(1);
        expect(onSeek).not.toHaveBeenCalled();
        expect(input.getAttribute('aria-valuetext')).toBe('00:40 / 02:00');

        await act(async () => {
            vi.advanceTimersByTime(150);
        });
        expect(onSeek).toHaveBeenCalledTimes(1);
        expect(onSeek).toHaveBeenLastCalledWith(40);
        expect(onSeekEnd).toHaveBeenCalledTimes(1);

        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true }));
            input.dispatchEvent(new KeyboardEvent('keyup', { key: 'PageUp', bubbles: true, cancelable: true }));
        });
        expect(onSeek).toHaveBeenLastCalledWith(55);

        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
            input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Home', bubbles: true, cancelable: true }));
        });
        expect(onSeek).toHaveBeenLastCalledWith(0);

        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
            input.dispatchEvent(new KeyboardEvent('keyup', { key: 'End', bubbles: true, cancelable: true }));
        });
        expect(onSeek).toHaveBeenLastCalledWith(120);
    });

    it('suppresses keyboard seeking when ProgressBar is disabled', async () => {
        const currentTime = motionValue(20);
        const onSeek = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(ProgressBar, {
                    currentTime,
                    duration: 100,
                    onSeek,
                    disabled: true,
                }),
            );
        });

        const input = container.querySelector('input[type="range"]') as HTMLInputElement;
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
            vi.advanceTimersByTime(200);
        });
        expect(onSeek).not.toHaveBeenCalled();
    });

    it('renders AndroidScrubber with aria-valuetext, input-before-track DOM order, and coarse debounced keyboard seeking', async () => {
        const currentTime = motionValue(45);
        const onSeek = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(AndroidScrubber, {
                    currentTime,
                    safeDuration: 180,
                    onSeek,
                    seekLabel: 'Playback progress',
                }),
            );
        });

        const scrubber = container.querySelector('.android-scrubber');
        const input = container.querySelector('input.android-scrubber-input') as HTMLInputElement | null;
        const track = container.querySelector('.android-scrubber-track');
        expect(scrubber?.firstElementChild).toBe(input);
        expect(track).not.toBeNull();
        expect(input?.getAttribute('aria-label')).toBe('Playback progress');
        expect(input?.getAttribute('aria-valuetext')).toBe('0:45 / 3:00');

        await act(async () => {
            input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true }));
        });
        expect(onSeek).not.toHaveBeenCalled();
        expect(input?.getAttribute('aria-valuetext')).toBe('1:00 / 3:00');

        await act(async () => {
            vi.advanceTimersByTime(150);
        });
        expect(onSeek).toHaveBeenCalledTimes(1);
        expect(onSeek).toHaveBeenLastCalledWith(60);
    });
});
