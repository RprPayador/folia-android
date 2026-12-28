// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AndroidPlayerOverlay,
    FULLSCREEN_HUD_EXIT_MS,
    resolveFullscreenTrackInfoLayout,
    type AndroidPlayerOverlayProps,
} from '../../../src/components/android/AndroidPlayerOverlay';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { WALL_CHROME_IDLE_MS } from '../../../src/components/wall/useWallChromeIdle';
import ClassicVisualizer, {
    resolveClassicMainFontSize,
    resolveClassicPixelFontSize,
    resolveClassicStageTransition,
} from '../../../src/components/visualizer/classic/Visualizer';
import { VisualizerBackdropContext } from '../../../src/components/visualizer/VisualizerBackdrop';
import { useMotionSettingsStore } from '../../../src/stores/useMotionSettingsStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { PlayerState, type AudioBands, type Line, type SongResult, type Theme } from '../../../src/types';

// Unit tests for controls-only split-stage 3.5s idle auto-hide, fullscreen HUD 220ms exit transition,
// focus-within pause guarantees, daylight contrast tokens, and classic dual lyric tree crossfade choreography.

vi.mock('react-i18next', async importOriginal => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({ t: (key: string) => key }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setViewportSize = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
    window.dispatchEvent(new Event('resize'));
};

const makeSong = (id = 'split-track-1'): SongResult => ({
    id,
    name: 'Midnight Promenade',
    artists: [{ name: 'Folia Quartet' }],
    album: { name: 'Tabletop Echoes', picUrl: 'https://example.com/cover.jpg' },
    durationMs: 215000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as SongResult);

const makeLines = (): Line[] => [
    {
        id: 'l-1',
        startTime: 10,
        endTime: 16,
        fullText: 'First verse glides across the stage',
        translation: '第一句歌词滑过舞台',
        words: [
            { text: 'First', startTime: 10, endTime: 11 },
            { text: 'verse', startTime: 11, endTime: 12 },
        ],
    },
    {
        id: 'l-2',
        startTime: 16,
        endTime: 22,
        fullText: 'Second verse enters smoothly',
        translation: '第二句平滑切入',
        words: [{ text: 'Second', startTime: 16, endTime: 18 }],
    },
];

const TEST_THEME: Theme = {
    name: 'Nocturne',
    backgroundColor: '#0e111a',
    primaryColor: '#f8fafc',
    accentColor: '#93c5fd',
    secondaryColor: '#cbd5e1',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const makeAudioBands = (): AudioBands => ({
    bass: motionValue(0),
    lowMid: motionValue(0),
    mid: motionValue(0),
    vocal: motionValue(0),
    treble: motionValue(0),
});

describe('Split-stage controls-only idle auto-hide & fullscreen HUD exit transition', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useThemeSettingsStore.setState({ isDaylight: false });
        useMotionSettingsStore.setState(state => ({
            reducedMotionSurfaces: {
                ...state.reducedMotionSurfaces,
                uiMicroMotion: false,
            },
            followSystemReducedMotion: false,
            systemPrefersReducedMotion: false,
        }));
        useAndroidUiStore.setState({
            stageStyle: 'split',
            isQueueSheetOpen: false,
            isStylePickerOpen: false,
            isQualityPickerOpen: false,
            keepScreenOn: false,
        });
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.documentElement.removeAttribute('data-android-stage');
        document.documentElement.removeAttribute('data-android-player-hud');
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const createProps = (overrides: Partial<AndroidPlayerOverlayProps> = {}): AndroidPlayerOverlayProps => ({
        currentSong: makeSong(),
        coverUrl: 'https://example.com/cover.jpg',
        playerState: PlayerState.PLAYING,
        currentTime: motionValue(32),
        duration: 215,
        loopMode: 'all',
        isLiked: false,
        isLocalLiked: true,
        visualizerMode: 'classic',
        audioQuality: 'lossless',
        playQueue: [makeSong()],
        onBack: vi.fn(),
        onTogglePlay: vi.fn(),
        onPrevTrack: vi.fn(),
        onNextTrack: vi.fn(),
        onSeek: vi.fn(),
        onToggleLoop: vi.fn(),
        onToggleLike: vi.fn(),
        onToggleLocalLike: vi.fn(),
        onToggleCloudLike: vi.fn(),
        onVisualizerModeChange: vi.fn(),
        onAudioQualityChange: vi.fn(),
        onPlaySong: vi.fn(),
        onOpenLattice: vi.fn(),
        onOpenSettings: vi.fn(),
        ...overrides,
    });

    it('auto-hides only the 4 split-stage control groups after 3.5s idle while keeping cover and track metadata visible, wakes on activity, and stays visible when paused or sheet is open', async () => {
        vi.useFakeTimers();
        setViewportSize(1480, 924);
        const onTogglePlay = vi.fn();
        const onNextTrack = vi.fn();
        const onSeek = vi.fn();

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({
                onTogglePlay,
                onNextTrack,
                onSeek,
            })));
        });

        const splitAside = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
        const coverFrame = splitAside.querySelector('.android-cover-frame') as HTMLElement;
        const trackTitle = splitAside.querySelector('h2') as HTMLElement;
        const trackSubtitle = splitAside.querySelector('.android-player-subtitle') as HTMLElement;
        const topBar = splitAside.querySelector('[data-testid="android-split-top-bar"]') as HTMLElement;
        const likeRow = splitAside.querySelector('[data-testid="android-split-like-row"]') as HTMLElement;
        const transport = splitAside.querySelector('[data-testid="android-split-transport"]') as HTMLElement;
        const actionBar = splitAside.querySelector('[data-testid="android-split-action-bar"]') as HTMLElement;
        const controlGroups = [topBar, likeRow, transport, actionBar];

        // Initial active state: panel, cover, metadata, and 4 control groups visible & non-inert; fullscreen HUD NOT mounted.
        expect(container.querySelector('[data-testid="android-player-header"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-player-footer"]')).toBeNull();
        expect(splitAside.getAttribute('data-split-idle')).toBe('false');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        expect(splitAside.className).not.toContain('is-idle-hidden');
        expect(coverFrame.hasAttribute('inert')).toBe(false);
        expect(coverFrame.getAttribute('aria-hidden')).toBeNull();
        expect(trackTitle.textContent).toBe('Midnight Promenade');
        expect(trackSubtitle.textContent).toContain('Folia Quartet');
        for (const group of controlGroups) {
            expect(group.className).toContain('android-split-idle-control');
            expect(group.className).not.toContain('is-idle-hidden');
            expect(group.getAttribute('data-idle-hidden')).toBe('false');
            expect(group.hasAttribute('inert')).toBe(false);
            expect(group.getAttribute('aria-hidden')).toBeNull();
        }
        expect(topBar.className).not.toContain('android-split-secondary-chrome');
        expect(topBar.getAttribute('data-idle-dimmed')).toBeNull();
        expect(actionBar.className).not.toContain('android-split-secondary-chrome');
        expect(actionBar.getAttribute('data-idle-dimmed')).toBeNull();

        // Advance past 3.5s idle threshold while playing -> only the 4 control groups fade out & lock interaction;
        // outer aside, cover frame, and track metadata remain visible and accessible.
        await act(async () => {
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
        });

        expect(splitAside.getAttribute('data-split-idle')).toBe('true');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        expect(splitAside.className).not.toContain('is-idle-hidden');
        expect(coverFrame.hasAttribute('inert')).toBe(false);
        expect(coverFrame.getAttribute('aria-hidden')).toBeNull();
        expect(coverFrame.closest('[inert]')).toBeNull();
        expect(coverFrame.closest('[aria-hidden="true"]')).toBeNull();
        expect(trackTitle.closest('[inert]')).toBeNull();
        expect(trackTitle.closest('[aria-hidden="true"]')).toBeNull();
        expect(trackSubtitle.closest('[inert]')).toBeNull();
        expect(trackSubtitle.closest('[aria-hidden="true"]')).toBeNull();
        for (const group of controlGroups) {
            expect(group.isConnected).toBe(true);
            expect(group.hasAttribute('hidden')).toBe(false);
            expect(group.className).toContain('android-split-idle-control');
            expect(group.className).toContain('is-idle-hidden');
            expect(group.getAttribute('data-idle-hidden')).toBe('true');
            expect(group.hasAttribute('inert')).toBe(true);
            expect(group.getAttribute('aria-hidden')).toBe('true');
        }
        expect(topBar.className).not.toContain('is-idle-dimmed');
        expect(actionBar.className).not.toContain('is-idle-dimmed');

        // Pointer activity wakes all 4 control groups back to interactive full opacity.
        await act(async () => {
            window.dispatchEvent(new Event('pointermove', { bubbles: true }));
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('false');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        expect(splitAside.className).not.toContain('is-idle-hidden');
        for (const group of controlGroups) {
            expect(group.className).not.toContain('is-idle-hidden');
            expect(group.getAttribute('data-idle-hidden')).toBe('false');
            expect(group.hasAttribute('inert')).toBe(false);
            expect(group.getAttribute('aria-hidden')).toBeNull();
        }

        // Controls work once awake.
        const playBtn = transport.querySelector('[data-testid="android-player-toggle-play"]') as HTMLButtonElement;
        const nextBtn = transport.querySelector('button[aria-label="android.actions.next"]') as HTMLButtonElement;
        const scrubberInput = transport.querySelector('.android-scrubber-input') as HTMLInputElement;

        await act(async () => {
            playBtn.click();
            nextBtn.click();
            scrubberInput.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            setter?.call(scrubberInput, '90');
            scrubberInput.dispatchEvent(new Event('change', { bubbles: true }));
            scrubberInput.dispatchEvent(new Event('pointerup', { bubbles: true }));
        });
        expect(onTogglePlay).toHaveBeenCalledTimes(1);
        expect(onNextTrack).toHaveBeenCalledTimes(1);
        expect(onSeek).toHaveBeenCalledWith(90);

        // Staying paused keeps all 4 control groups visible past 3.5s.
        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({
                playerState: PlayerState.PAUSED,
                onTogglePlay,
                onNextTrack,
                onSeek,
            })));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 1000);
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('false');
        for (const group of controlGroups) {
            expect(group.hasAttribute('inert')).toBe(false);
            expect(group.getAttribute('data-idle-hidden')).toBe('false');
        }

        // Opening any bottom sheet while playing also prevents idle auto-hide.
        await act(async () => {
            useAndroidUiStore.setState({ isQueueSheetOpen: true });
            root.render(React.createElement(AndroidPlayerOverlay, createProps({
                playerState: PlayerState.PLAYING,
                onTogglePlay,
                onNextTrack,
                onSeek,
            })));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 1000);
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('false');
        for (const group of controlGroups) {
            expect(group.hasAttribute('inert')).toBe(false);
            expect(group.getAttribute('data-idle-hidden')).toBe('false');
        }
    });

    it('keeps split-stage control groups visible while keyboard focus stays inside top bar, like row, transport, or action bar', async () => {
        vi.useFakeTimers();
        setViewportSize(1480, 924);

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps()));
        });

        const splitAside = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
        const topBar = splitAside.querySelector('[data-testid="android-split-top-bar"]') as HTMLElement;
        const likeRow = splitAside.querySelector('[data-testid="android-split-like-row"]') as HTMLElement;
        const transport = splitAside.querySelector('[data-testid="android-split-transport"]') as HTMLElement;
        const actionBar = splitAside.querySelector('[data-testid="android-split-action-bar"]') as HTMLElement;
        const controlGroups = [topBar, likeRow, transport, actionBar];
        const styleBtn = actionBar.querySelector('[data-testid="android-lyric-style-btn"]') as HTMLButtonElement;

        // Keyboard focus inside bottom action bar -> pauseOnFocusWithin keeps all 4 control groups visible past 3.5s.
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            styleBtn.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 1500);
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('false');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        for (const group of controlGroups) {
            expect(group.hasAttribute('inert')).toBe(false);
            expect(group.getAttribute('aria-hidden')).toBeNull();
            expect(group.getAttribute('data-idle-hidden')).toBe('false');
        }

        // Blur -> after 3.5s only the 4 control groups auto-hide while aside stays non-inert; focusin restores immediately.
        await act(async () => {
            styleBtn.blur();
            window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('true');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        for (const group of controlGroups) {
            expect(group.hasAttribute('inert')).toBe(true);
            expect(group.getAttribute('aria-hidden')).toBe('true');
            expect(group.getAttribute('data-idle-hidden')).toBe('true');
        }

        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            styleBtn.focus();
            window.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('false');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        for (const group of controlGroups) {
            expect(group.hasAttribute('inert')).toBe(false);
            expect(group.getAttribute('aria-hidden')).toBeNull();
            expect(group.getAttribute('data-idle-hidden')).toBe('false');
        }
    });

    it('auto-hides the 4 split-stage control groups 3.5s after touch-resuming from paused while keeping play button focus, and still pauses countdown when resumed via keyboard', async () => {
        vi.useFakeTimers();
        setViewportSize(1480, 924);
        const onTogglePlay = vi.fn();

        // Start in paused state (enabled=false for useWallChromeIdle).
        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({
                playerState: PlayerState.PAUSED,
                onTogglePlay,
            })));
        });

        const splitAside = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement;
        const coverFrame = splitAside.querySelector('.android-cover-frame') as HTMLElement;
        const trackTitle = splitAside.querySelector('h2') as HTMLElement;
        const trackSubtitle = splitAside.querySelector('.android-player-subtitle') as HTMLElement;
        const topBar = splitAside.querySelector('[data-testid="android-split-top-bar"]') as HTMLElement;
        const likeRow = splitAside.querySelector('[data-testid="android-split-like-row"]') as HTMLElement;
        const transport = splitAside.querySelector('[data-testid="android-split-transport"]') as HTMLElement;
        const actionBar = splitAside.querySelector('[data-testid="android-split-action-bar"]') as HTMLElement;
        const controlGroups = [topBar, likeRow, transport, actionBar];
        const playBtn = transport.querySelector('[data-testid="android-player-toggle-play"]') as HTMLButtonElement;

        // Touch tap play button while paused: pointerdown -> focus -> click -> state switches to PLAYING.
        await act(async () => {
            playBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            playBtn.focus();
            playBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            playBtn.click();
        });
        expect(onTogglePlay).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(playBtn);

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({
                playerState: PlayerState.PLAYING,
                onTogglePlay,
            })));
        });
        expect(document.activeElement).toBe(playBtn);

        // After 3.5s, only the 4 control groups enter idle hidden (inert + aria-hidden),
        // while aside, cover, title, artist, and album stay visible and accessible.
        await act(async () => {
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
        });
        expect(document.activeElement).toBe(playBtn);
        expect(splitAside.getAttribute('data-split-idle')).toBe('true');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        expect(splitAside.className).not.toContain('is-idle-hidden');
        expect(coverFrame.hasAttribute('inert')).toBe(false);
        expect(coverFrame.getAttribute('aria-hidden')).toBeNull();
        expect(coverFrame.closest('[inert]')).toBeNull();
        expect(coverFrame.closest('[aria-hidden="true"]')).toBeNull();
        expect(trackTitle.textContent).toBe('Midnight Promenade');
        expect(trackTitle.closest('[inert]')).toBeNull();
        expect(trackTitle.closest('[aria-hidden="true"]')).toBeNull();
        expect(trackSubtitle.textContent).toContain('Folia Quartet');
        expect(trackSubtitle.textContent).toContain('Tabletop Echoes');
        expect(trackSubtitle.closest('[inert]')).toBeNull();
        expect(trackSubtitle.closest('[aria-hidden="true"]')).toBeNull();
        for (const group of controlGroups) {
            expect(group.className).toContain('android-split-idle-control');
            expect(group.className).toContain('is-idle-hidden');
            expect(group.getAttribute('data-idle-hidden')).toBe('true');
            expect(group.hasAttribute('inert')).toBe(true);
            expect(group.getAttribute('aria-hidden')).toBe('true');
        }

        // Return to paused state and resume via keyboard -> keyboard focus keep-alive must pause countdown.
        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({
                playerState: PlayerState.PAUSED,
                onTogglePlay,
            })));
        });
        await act(async () => {
            playBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            playBtn.focus();
            playBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            playBtn.click();
        });
        expect(onTogglePlay).toHaveBeenCalledTimes(2);

        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({
                playerState: PlayerState.PLAYING,
                onTogglePlay,
            })));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 1500);
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('false');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        expect(splitAside.getAttribute('aria-hidden')).toBeNull();
        for (const group of controlGroups) {
            expect(group.hasAttribute('inert')).toBe(false);
            expect(group.getAttribute('aria-hidden')).toBeNull();
            expect(group.getAttribute('data-idle-hidden')).toBe('false');
        }

        // Blurring keyboard focus resumes the 3.5s countdown.
        await act(async () => {
            playBtn.blur();
            window.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
            vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
        });
        expect(splitAside.getAttribute('data-split-idle')).toBe('true');
        expect(splitAside.hasAttribute('inert')).toBe(false);
        for (const group of controlGroups) {
            expect(group.hasAttribute('inert')).toBe(true);
            expect(group.getAttribute('aria-hidden')).toBe('true');
            expect(group.getAttribute('data-idle-hidden')).toBe('true');
        }
    });

    it('fades out fullscreen HUD over 220ms with immediate inert & pointer-events-none when switching back to split-landscape, and handles rapid re-toggle & reduced motion', async () => {
        vi.useFakeTimers();
        setViewportSize(1480, 924);
        useAndroidUiStore.setState({ stageStyle: 'fullscreen' });

        const props = createProps();
        await act(async () => {
            root.render(React.createElement(AndroidPlayerOverlay, props));
        });

        expect(container.querySelector('[data-testid="android-player-header"]')?.getAttribute('data-hud-exiting')).toBe('false');
        expect(container.querySelector('[data-testid="android-player-footer"]')?.getAttribute('data-hud-exiting')).toBe('false');

        // Switch from fullscreen -> split-landscape.
        await act(async () => {
            useAndroidUiStore.setState({ stageStyle: 'split' });
        });

        // Immediately at frame 0: header & footer remain mounted in exiting state with inert + pointer-events-none + android-hud-out.
        const exitingHeader = container.querySelector('[data-testid="android-player-header"]') as HTMLElement | null;
        const exitingFooter = container.querySelector('[data-testid="android-player-footer"]') as HTMLElement | null;
        expect(exitingHeader).not.toBeNull();
        expect(exitingFooter).not.toBeNull();
        expect(exitingHeader?.getAttribute('data-hud-exiting')).toBe('true');
        expect(exitingHeader?.hasAttribute('inert')).toBe(true);
        expect(exitingHeader?.getAttribute('aria-hidden')).toBe('true');
        expect(exitingHeader?.className).toContain('android-hud-out');
        expect(exitingHeader?.className).toContain('pointer-events-none');

        expect(exitingFooter?.getAttribute('data-hud-exiting')).toBe('true');
        expect(exitingFooter?.hasAttribute('inert')).toBe(true);
        expect(exitingFooter?.getAttribute('aria-hidden')).toBe('true');
        expect(exitingFooter?.className).toContain('android-hud-out');
        expect(exitingFooter?.className).toContain('pointer-events-none');

        // No duplicate active control testids during the 220ms overlap.
        expect(container.querySelectorAll('[data-testid="android-player-back"]').length).toBe(1);
        expect(container.querySelectorAll('[data-testid="android-player-toggle-play"]').length).toBe(1);

        // Still mounted halfway through the 220ms exit.
        await act(async () => {
            vi.advanceTimersByTime(Math.floor(FULLSCREEN_HUD_EXIT_MS / 2));
        });
        expect(container.querySelector('[data-testid="android-player-header"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="android-player-footer"]')).not.toBeNull();

        // Unmounts cleanly once 220ms elapses.
        await act(async () => {
            vi.advanceTimersByTime(FULLSCREEN_HUD_EXIT_MS);
        });
        expect(container.querySelector('[data-testid="android-player-header"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-player-footer"]')).toBeNull();

        // Rapid toggle: fullscreen -> split -> fullscreen within 220ms cancels unmount.
        await act(async () => {
            useAndroidUiStore.setState({ stageStyle: 'fullscreen' });
        });
        await act(async () => {
            useAndroidUiStore.setState({ stageStyle: 'split' });
            vi.advanceTimersByTime(80);
            useAndroidUiStore.setState({ stageStyle: 'fullscreen' });
            vi.advanceTimersByTime(FULLSCREEN_HUD_EXIT_MS + 50);
        });
        expect(container.querySelector('[data-testid="android-player-header"]')?.getAttribute('data-hud-exiting')).toBe('false');
        expect(container.querySelector('[data-testid="android-player-footer"]')?.hasAttribute('inert')).toBe(false);

        // Reduced motion: switching fullscreen -> split unmounts fullscreen HUD immediately (0ms).
        await act(async () => {
            useMotionSettingsStore.setState(state => ({
                reducedMotionSurfaces: {
                    ...state.reducedMotionSurfaces,
                    uiMicroMotion: true,
                },
            }));
        });
        await act(async () => {
            useAndroidUiStore.setState({ stageStyle: 'split' });
        });
        expect(container.querySelector('[data-testid="android-player-header"]')).toBeNull();
        expect(container.querySelector('[data-testid="android-player-footer"]')).toBeNull();
    });

    it('preserves fullscreen 3.5s auto-hide and top-left track info rebalancing on phone portrait, phone landscape, and tablet portrait', async () => {
        vi.useFakeTimers();
        const cases: Array<{ label: string; width: number; height: number; isTablet: boolean; isPhoneLandscape: boolean }> = [
            { label: 'phone-portrait', width: 390, height: 844, isTablet: false, isPhoneLandscape: false },
            { label: 'phone-landscape', width: 844, height: 390, isTablet: false, isPhoneLandscape: true },
            { label: 'tablet-portrait', width: 800, height: 1280, isTablet: true, isPhoneLandscape: false },
        ];

        for (const item of cases) {
            setViewportSize(item.width, item.height);
            useAndroidUiStore.setState({ stageStyle: 'auto' });

            await act(async () => {
                root.render(React.createElement(AndroidPlayerOverlay, {
                    ...createProps(),
                    key: item.label,
                }));
            });

            await act(async () => {
                vi.advanceTimersByTime(WALL_CHROME_IDLE_MS + 100);
            });

            const footer = container.querySelector('[data-testid="android-player-footer"]') as HTMLElement;
            const trackInfo = container.querySelector('[data-testid="android-fullscreen-track-info"]') as HTMLElement;
            const expectedLayout = resolveFullscreenTrackInfoLayout({
                isTablet: item.isTablet,
                isPhoneLandscape: item.isPhoneLandscape,
                hudVisible: false,
            });

            expect(footer.hasAttribute('inert'), item.label).toBe(true);
            expect(trackInfo.getAttribute('data-hud-hidden'), item.label).toBe('true');
            expect(trackInfo.style.transform, item.label).toBe(
                `translate3d(${expectedLayout.translateX}px, ${expectedLayout.translateY}px, 0)`,
            );
        }
    });

    it('declares controls-only split idle fade rules, android-hud-out keyframes, and reduced-motion overrides without whole-panel idle hiding in android.css', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        expect(css).not.toContain('--android-split-secondary-idle-opacity');
        expect(css).not.toContain('.android-split-secondary-chrome');
        expect(css).not.toContain('.android-split-panel.is-on.is-idle-hidden');
        expect(css).not.toContain('.android-split-panel.is-idle-hidden');
        expect(css).toContain('.android-split-idle-control');
        expect(css).toContain('.android-split-idle-control.is-idle-hidden');
        expect(css).toContain('.android-split-idle-control.is-idle-hidden *');
        expect(css).toContain('@keyframes android-hud-out');
        expect(css).toContain('.android-hud-out');
        expect(css).toContain('pointer-events: none !important;');
        expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.android-split-idle-control,\s*\.android-split-idle-control\.is-idle-hidden/);
        expect(css).toMatch(/html\[data-reduce-motion~='uiMicroMotion'\][\s\S]*?\.android-split-idle-control,\s*\.android-split-idle-control\.is-idle-hidden/);
        expect(css).toMatch(/html\[data-reduce-motion~='uiMicroMotion'\][\s\S]*?\.android-hud-out/);
    });
});

describe('Classic Visualizer dual lyric tree crossfade choreography', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useMotionSettingsStore.setState(state => ({
            reducedMotionSurfaces: {
                ...state.reducedMotionSurfaces,
                uiMicroMotion: false,
            },
            followSystemReducedMotion: false,
            systemPrefersReducedMotion: false,
        }));
        useAndroidUiStore.setState({ classicSplitFocusListEnabled: false });
        document.documentElement.setAttribute('data-android-stage', 'split-landscape');
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        useAndroidUiStore.setState({ classicSplitFocusListEnabled: false });
        document.documentElement.removeAttribute('data-android-stage');
        vi.restoreAllMocks();
    });

    it('resolves staged exit/enter durations in normal mode and 0ms in reduced motion mode', () => {
        const normal = resolveClassicStageTransition(false);
        expect(normal.exitDuration).toBeGreaterThan(0);
        expect(normal.enterDuration).toBeGreaterThan(0);
        expect(normal.exitDuration + normal.enterDuration).toBeLessThanOrEqual(0.42);

        const reduced = resolveClassicStageTransition(true);
        expect(reduced.exitDuration).toBe(0);
        expect(reduced.enterDuration).toBe(0);
    });

    it('renders original classic glow layout by default in split-landscape and adapts font size to container width', async () => {
        const lines = makeLines();
        expect(resolveClassicPixelFontSize(1, 1480)).toBe(72);
        expect(resolveClassicPixelFontSize(1, 858)).toBeCloseTo(51.48, 2);
        expect(resolveClassicMainFontSize(1, 858)).toBe('clamp(2.250rem, 51.48px, 4.500rem)');
        expect(resolveClassicMainFontSize(1, 1480)).toBe('clamp(2.250rem, 88.80px, 4.500rem)');

        const resizeCallbacks: ResizeObserverCallback[] = [];
        class MockResizeObserver {
            constructor(cb: ResizeObserverCallback) {
                resizeCallbacks.push(cb);
            }
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        vi.stubGlobal('ResizeObserver', MockResizeObserver);
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            cb(0);
            return 1;
        });

        await act(async () => {
            root.render(
                React.createElement(
                    VisualizerBackdropContext.Provider,
                    { value: { pointerArea: null } },
                    React.createElement(ClassicVisualizer, {
                        currentTime: motionValue(11),
                        currentLineIndex: 0,
                        lines,
                        theme: TEST_THEME,
                        audioPower: motionValue(0),
                        audioBands: makeAudioBands(),
                        showText: true,
                    }),
                ),
            );
        });

        const wrapper = container.querySelector('[data-testid="classic-stage-lyrics-transition"]');
        expect(wrapper?.getAttribute('data-stage-tree')).toBe('fullscreen');
        expect(container.querySelector('[data-testid="split-stage-focus-lyrics"]')).toBeNull();
        expect(resizeCallbacks.length).toBeGreaterThan(0);

        // Simulate container resizing to the right 58% split safe-zone width (858px on 1480px tablet).
        await act(async () => {
            for (const cb of resizeCallbacks) {
                cb(
                    [{ contentRect: { width: 858, height: 924 } as DOMRectReadOnly } as ResizeObserverEntry],
                    {} as ResizeObserver,
                );
            }
        });

        expect(container.innerHTML).toContain('51.48px');
        vi.unstubAllGlobals();
    });

    it('orchestrates split <-> fullscreen lyric tree swaps when classicSplitFocusListEnabled is explicitly enabled and respects reduceMicroMotion', async () => {
        const lines = makeLines();
        const renderClassic = () => React.createElement(
            VisualizerBackdropContext.Provider,
            { value: { pointerArea: null } },
            React.createElement(ClassicVisualizer, {
                currentTime: motionValue(11),
                currentLineIndex: 0,
                lines,
                theme: TEST_THEME,
                audioPower: motionValue(0),
                audioBands: makeAudioBands(),
                showText: true,
            }),
        );

        // Explicitly opt in to classic split focus list and enable reduced motion so mode="wait" completes deterministically in JSDOM.
        useAndroidUiStore.setState({ classicSplitFocusListEnabled: true });
        useMotionSettingsStore.setState(state => ({
            reducedMotionSurfaces: {
                ...state.reducedMotionSurfaces,
                uiMicroMotion: true,
            },
        }));
        await act(async () => {
            root.render(renderClassic());
        });

        let wrapper = container.querySelector('[data-testid="classic-stage-lyrics-transition"]');
        expect(wrapper?.getAttribute('data-stage-tree')).toBe('split');
        expect(wrapper?.getAttribute('data-reduced-motion')).toBe('true');
        expect(container.querySelector('[data-testid="split-stage-focus-lyrics"]')).not.toBeNull();

        // Switch data-android-stage -> fullscreen: swaps cleanly to fullscreen tree without overlapping split tree.
        await act(async () => {
            document.documentElement.setAttribute('data-android-stage', 'fullscreen');
            await Promise.resolve();
        });
        await act(async () => {
            await new Promise(resolveDelay => setTimeout(resolveDelay, 30));
        });

        wrapper = container.querySelector('[data-testid="classic-stage-lyrics-transition"]');
        expect(wrapper?.getAttribute('data-stage-tree')).toBe('fullscreen');
        expect(container.querySelector('[data-testid="split-stage-focus-lyrics"]')).toBeNull();

        // Switch back to full motion and verify reduced-motion attribute updates reactively.
        await act(async () => {
            useMotionSettingsStore.setState(state => ({
                reducedMotionSurfaces: {
                    ...state.reducedMotionSurfaces,
                    uiMicroMotion: false,
                },
                followSystemReducedMotion: false,
                systemPrefersReducedMotion: false,
            }));
        });
        wrapper = container.querySelector('[data-testid="classic-stage-lyrics-transition"]');
        expect(wrapper?.getAttribute('data-reduced-motion')).toBe('false');
    });
});
