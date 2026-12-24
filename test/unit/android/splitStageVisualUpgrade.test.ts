// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidPlayerOverlay, type AndroidPlayerOverlayProps } from '../../../src/components/android/AndroidPlayerOverlay';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { resolveEffectiveLatentDisplayMode } from '../../../src/components/visualizer/backgrounds/latent/LatentBackground';
import SplitStageFocusLyrics from '../../../src/components/visualizer/classic/SplitStageFocusLyrics';
import {
    getIntroCountdownSeconds,
    getIntroPreviewLines,
    hasReadableLyricText,
} from '../../../src/components/visualizer/runtime';
import { resolveSubtitleFontSizes } from '../../../src/components/visualizer/subtitleFontSizes';
import { useTypographySettingsStore } from '../../../src/stores/useTypographySettingsStore';
import { PlayerState, type Line, type SongResult, type Theme } from '../../../src/types';

// Unit tests covering the Android SM-X900 split-stage visual upgrade (Solutions 1-4).

vi.mock('react-i18next', async importOriginal => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, fallback?: string) => (typeof fallback === 'string' ? fallback : key),
        }),
    };
});

const TEST_THEME: Theme = {
    name: 'Test Theme',
    backgroundColor: '#12151f',
    primaryColor: '#f8fafc',
    accentColor: '#93c5fd',
    secondaryColor: '#cbd5e1',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const sampleSong = (): SongResult => ({
    id: 'song-1',
    name: 'Nocturne in Blue',
    artists: [{ name: 'Folia Ensemble' }],
    album: { name: 'Tablet Sessions', picUrl: 'https://example.com/cover.jpg' },
    sourceRef: { kind: 'online', providerId: 'cloud-source', mediaId: 'song-1' },
} as unknown as SongResult);

const sampleLines = (): Line[] => [
    {
        id: 'line-0',
        startTime: 10,
        endTime: 15,
        fullText: 'First opening line of the song',
        translation: '歌曲的第一句歌词',
        words: [
            { text: 'First', startTime: 10, endTime: 11 },
            { text: 'opening', startTime: 11, endTime: 12.5 },
            { text: 'line', startTime: 12.5, endTime: 14 },
        ],
    },
    {
        id: 'line-1',
        startTime: 16,
        endTime: 21,
        fullText: 'Second line carries the chorus forward',
        translation: '第二句承载副歌旋律',
        words: [
            { text: 'Second', startTime: 16, endTime: 17 },
            { text: 'line', startTime: 17, endTime: 18 },
        ],
    },
    {
        id: 'line-2',
        startTime: 22,
        endTime: 27,
        fullText: 'Third line fades into the evening',
        words: [{ text: 'Third', startTime: 22, endTime: 24 }],
    },
];

const setViewportSize = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
    window.dispatchEvent(new Event('resize'));
};

describe('Solution 1: Unified full-bleed background, lyric safe-zone & Android shader defaults', () => {
    it('keeps player-visual-surface full-bleed and scopes right-58% framing to foreground lyric & harmony layers', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');

        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface']");
        expect(css).toMatch(/html\[data-android-stage='split-landscape'\]\s*\[data-testid='player-visual-surface'\][\s\S]*?width:\s*100%/);
        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface'] [data-visualizer-style]");
        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface'] [data-visualizer-harmony-overlay='true']");
        expect(css).toContain('width: 58%');
        expect(css).not.toContain('.android-split-backdrop');
        expect(css).toContain('.android-split-veil');
    });

    it('suppresses default 4x4 dithering on Android unless the user explicitly saved a displayMode', () => {
        expect(resolveEffectiveLatentDisplayMode('both', true, false)).toBe('mesh');
        expect(resolveEffectiveLatentDisplayMode('both', false, false)).toBe('both');
        expect(resolveEffectiveLatentDisplayMode('both', true, true)).toBe('both');
        expect(resolveEffectiveLatentDisplayMode('dithering', true, false)).toBe('dithering');
        expect(resolveEffectiveLatentDisplayMode('mesh', true, false)).toBe('mesh');
    });
});

describe('Solutions 2 & 3: Centered vertical rhythm, dual-theme adaptation & single-row utility dock', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        setViewportSize(1480, 924);
        useAndroidUiStore.setState({
            stageStyle: 'split',
            isQueueSheetOpen: false,
            isStylePickerOpen: false,
            isQualityPickerOpen: false,
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        document.documentElement.removeAttribute('data-android-stage');
    });

    const createProps = (overrides: Partial<AndroidPlayerOverlayProps> = {}): AndroidPlayerOverlayProps => ({
        currentSong: sampleSong(),
        coverUrl: 'https://example.com/cover.jpg',
        playerState: PlayerState.PAUSED,
        currentTime: motionValue(32),
        duration: 215,
        loopMode: 'all',
        isLiked: false,
        isLocalLiked: true,
        visualizerMode: 'classic',
        audioQuality: 'lossless',
        playQueue: [sampleSong()],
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
        onOpenSettings: vi.fn(),
        ...overrides,
    });

    it('renders unified centered left pane, light-glass top chrome, and single-row equal-width utility dock in tablet landscape', () => {
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({ isDaylight: false })));
        });

        const overlay = container.querySelector('[data-testid="android-player-overlay"]');
        expect(overlay).not.toBeNull();
        expect(overlay?.className).not.toContain('is-daylight');

        const leftPane = container.querySelector('[data-testid="android-split-stage-left"]');
        expect(leftPane).not.toBeNull();
        expect(leftPane?.querySelector('.android-split-backdrop')).toBeNull();
        expect(leftPane?.querySelector('.android-split-veil')).not.toBeNull();

        // Centered vertical rhythm stack inside left pane (no my-auto dead space)
        const leftStack = leftPane?.querySelector('.flex-1.flex.flex-col.items-center.justify-center');
        expect(leftStack).not.toBeNull();
        expect(leftPane?.innerHTML).not.toContain('my-auto');

        // Enlarged responsive album cover
        const coverFrame = leftPane?.querySelector('.android-cover-frame');
        expect(coverFrame).not.toBeNull();
        expect(coverFrame?.parentElement?.className).toContain('clamp(280px,34vw,400px)');

        // Top chrome uses light-glass class without heavy bg-black/35
        const backBtn = leftPane?.querySelector('[data-testid="android-player-back"]');
        expect(backBtn?.className).toContain('android-glass-chrome');
        expect(backBtn?.className).not.toContain('bg-black/35');

        // Single-row equal-width utility dock (no flex-wrap)
        const dock = leftPane?.querySelector('[data-testid="android-player-bottom-actions"]');
        expect(dock).not.toBeNull();
        expect(dock?.className).toContain('android-utility-dock');
        expect(dock?.className).toContain('grid-flow-col');
        expect(dock?.className).toContain('auto-cols-fr');
        expect(dock?.className).not.toContain('flex-wrap');

        // Core testids and aria states preserved
        expect(leftPane?.querySelector('[data-testid="android-dual-like-row"]')).not.toBeNull();
        expect(leftPane?.querySelector('[data-testid="android-player-toggle-play"]')).not.toBeNull();
        expect(leftPane?.querySelector('[data-testid="android-stage-mode-toggle"]')).not.toBeNull();
        expect(leftPane?.querySelector('[data-testid="android-keep-screen-on-btn"]')?.getAttribute('aria-pressed')).toBe('false');
        expect(leftPane?.querySelector('[data-testid="android-queue-btn"]')).not.toBeNull();
    });

    it('adapts overlay root and typography surfaces when isDaylight is true', () => {
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({ isDaylight: true })));
        });

        const overlay = container.querySelector('[data-testid="android-player-overlay"]');
        expect(overlay?.className).toContain('is-daylight');

        const leftPane = container.querySelector('[data-testid="android-split-stage-left"]');
        expect(leftPane?.innerHTML).toContain('text-zinc-900');

        const playBtn = leftPane?.querySelector('[data-testid="android-player-toggle-play"]');
        expect(playBtn?.className).toContain('bg-zinc-900');
    });

    it('adapts phone-portrait and phone-landscape action bars (neutral and keep-screen-on active states) to daylight and dark themes', () => {
        const viewports: Array<{ label: string; width: number; height: number }> = [
            { label: 'phone-portrait', width: 390, height: 844 },
            { label: 'phone-landscape', width: 844, height: 390 },
        ];

        for (const vp of viewports) {
            act(() => {
                setViewportSize(vp.width, vp.height);
                useAndroidUiStore.setState({ keepScreenOn: true });
                root.render(React.createElement(AndroidPlayerOverlay, createProps({ isDaylight: true, onOpenLattice: vi.fn() })));
            });

            const daylightActions = container.querySelector('[data-testid="android-player-bottom-actions"]');
            expect(daylightActions, `${vp.label} daylight actions`).not.toBeNull();

            const daylightStyleBtn = daylightActions?.querySelector('[data-testid="android-lyric-style-btn"]');
            expect(daylightStyleBtn?.className).toContain('text-zinc-900');
            expect(daylightStyleBtn?.className).not.toContain('text-white/92');

            const daylightQualityBtn = daylightActions?.querySelector('[data-testid="android-quality-btn"]');
            expect(daylightQualityBtn?.className).toContain('text-zinc-900');
            expect(daylightQualityBtn?.className).not.toContain('text-white/92');

            const daylightLatticeBtn = daylightActions?.querySelector('[data-testid="android-player-lattice-btn"]');
            expect(daylightLatticeBtn?.className).toContain('text-zinc-900');
            expect(daylightLatticeBtn?.className).not.toContain('text-white/92');

            const daylightKeepScreenBtn = daylightActions?.querySelector('[data-testid="android-keep-screen-on-btn"]');
            expect(daylightKeepScreenBtn?.className).toContain('text-amber-800');
            expect(daylightKeepScreenBtn?.className).not.toContain('text-amber-100');

            // Verify dark mode retains light ink classes
            act(() => {
                root.render(React.createElement(AndroidPlayerOverlay, createProps({ isDaylight: false, onOpenLattice: vi.fn() })));
            });

            const darkActions = container.querySelector('[data-testid="android-player-bottom-actions"]');
            const darkStyleBtn = darkActions?.querySelector('[data-testid="android-lyric-style-btn"]');
            expect(darkStyleBtn?.className).toContain('text-white/92');

            const darkKeepScreenBtn = darkActions?.querySelector('[data-testid="android-keep-screen-on-btn"]');
            expect(darkKeepScreenBtn?.className).toContain('text-amber-100');
        }

        useAndroidUiStore.setState({ keepScreenOn: false });
    });
});

describe('Solution 4: Multi-line focus-scrolling lyrics, intro preview & subtitle typography', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it('computes intro preview lines and countdown seconds from runtime helpers', () => {
        const lines = sampleLines();
        expect(hasReadableLyricText('Hello')).toBe(true);
        expect(hasReadableLyricText('   ...   ')).toBe(false);

        const previews = getIntroPreviewLines(lines, 2, 2);
        expect(previews.map(line => line.id)).toEqual(['line-0', 'line-1']);
        expect(getIntroCountdownSeconds(lines, 2.3)).toBeCloseTo(7.7, 5);
        expect(getIntroCountdownSeconds(lines, 12)).toBe(0);
    });

    it('uses refined subtitle caps and disables upcoming blur by default', () => {
        const sizes = resolveSubtitleFontSizes(1);
        expect(sizes.translationFontSize).toBe('clamp(1.125rem, 2.600vw, 1.625rem)');
        expect(sizes.upcomingFontSize).toBe('clamp(1.000rem, 2.200vw, 1.500rem)');
        expect(useTypographySettingsStore.getState().subtitleUpcomingLyricsBlur).toBe(false);
    });

    it('renders intro countdown dots and opening preview lines before the first active line', () => {
        const lines = sampleLines();
        const onSeek = vi.fn();

        act(() => {
            root.render(
                React.createElement(SplitStageFocusLyrics, {
                    currentTime: motionValue(3),
                    lines,
                    activeLine: null,
                    introPreviewLines: lines.slice(0, 2),
                    theme: TEST_THEME,
                    upcomingFontSize: '1.35rem',
                    translationFontSize: '1.25rem',
                    onLyricLineSeek: onSeek,
                }),
            );
        });

        expect(container.querySelector('[data-testid="split-stage-intro-countdown"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="split-stage-intro-preview"]')).not.toBeNull();
        expect(container.textContent).toContain('First opening line of the song');
        expect(container.textContent).toContain('Second line carries the chorus forward');
    });

    it('renders active focus line with inline translation and seeks on click and keyboard arrows', () => {
        const lines = sampleLines();
        const onSeek = vi.fn();

        act(() => {
            root.render(
                React.createElement(SplitStageFocusLyrics, {
                    currentTime: motionValue(17.5),
                    lines,
                    activeLine: lines[1],
                    introPreviewLines: [],
                    theme: TEST_THEME,
                    upcomingFontSize: '1.35rem',
                    translationFontSize: '1.25rem',
                    showSubtitleTranslation: true,
                    onLyricLineSeek: onSeek,
                }),
            );
        });

        const stage = container.querySelector('[data-testid="split-stage-focus-lyrics"]');
        expect(stage).not.toBeNull();

        const activeBtn = container.querySelector('[data-lyric-state="active"]');
        expect(activeBtn).not.toBeNull();
        expect(activeBtn?.getAttribute('aria-current')).toBe('true');
        expect(activeBtn?.textContent).toContain('第二句承载副歌旋律');

        // Click next line to seek
        const lineButtons = Array.from(container.querySelectorAll('button'));
        const thirdLineBtn = lineButtons.find(btn => btn.textContent?.includes('Third line fades'));
        expect(thirdLineBtn).toBeDefined();
        act(() => {
            thirdLineBtn?.click();
        });
        expect(onSeek).toHaveBeenCalledWith(22);

        // Keyboard ArrowUp moves focus to previous lyric line button
        const firstLineBtn = lineButtons.find(btn => btn.textContent?.includes('First opening line'));
        expect(firstLineBtn).toBeDefined();
        act(() => {
            (activeBtn as HTMLButtonElement | null)?.focus();
            activeBtn?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        });
        expect(document.activeElement).toBe(firstLineBtn);
    });
});
