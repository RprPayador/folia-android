// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidPlayerOverlay, type AndroidPlayerOverlayProps } from '../../../src/components/android/AndroidPlayerOverlay';
import {
    ANDROID_CLASSIC_SPLIT_FOCUS_LIST_STORAGE_KEY,
    useAndroidUiStore,
} from '../../../src/components/android/androidUiStore';
import LatentBackground, { resolveEffectiveLatentDisplayMode } from '../../../src/components/visualizer/backgrounds/latent/LatentBackground';
import LatentBackgroundSettingsCard from '../../../src/components/visualizer/backgrounds/latent/LatentBackgroundSettingsCard';
import {
    ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY,
    hasExplicitStoredLatentDisplayMode,
} from '../../../src/components/visualizer/backgrounds/latent/tuning';
import SplitStageFocusLyrics from '../../../src/components/visualizer/classic/SplitStageFocusLyrics';
import {
    getIntroCountdownSeconds,
    getIntroPreviewLines,
    hasReadableLyricText,
} from '../../../src/components/visualizer/runtime';
import { resolveSubtitleFontSizes } from '../../../src/components/visualizer/subtitleFontSizes';
import { DAYLIGHT_THEME, DEFAULT_THEME } from '../../../src/services/baseThemes';
import { useTypographySettingsStore } from '../../../src/stores/useTypographySettingsStore';
import { useVisualizerSettingsStore } from '../../../src/stores/useVisualizerSettingsStore';
import { DEFAULT_LATENT_BACKGROUND_TUNING, PlayerState, type AudioBands, type LatentBackgroundDisplayMode, type Line, type SongResult, type Theme } from '../../../src/types';

// Unit tests covering the Android SM-X900 split-stage visual upgrade (Solutions 1-4).

vi.mock('@paper-design/shaders-react', () => ({
    MeshGradient: React.forwardRef<HTMLDivElement, Record<string, unknown>>((_props, ref) => (
        React.createElement('div', { ref, 'data-testid': 'mock-mesh-gradient' })
    )),
    Dithering: React.forwardRef<HTMLDivElement, Record<string, unknown>>((_props, ref) => (
        React.createElement('div', { ref, 'data-testid': 'mock-dithering' })
    )),
}));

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
    it('keeps player-visual-surface and visualizer styles 100% full-bleed, scopes safe-area/subtitle/harmony layers to right 58%, and removes .android-split-veil', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');

        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface']");
        expect(css).toMatch(/html\[data-android-stage='split-landscape'\]\s*\[data-testid='player-visual-surface'\][\s\S]*?width:\s*100%/);
        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface'] [data-visualizer-style]");
        expect(css).toMatch(/html\[data-android-stage='split-landscape'\]\s*\[data-testid='player-visual-surface'\]\s*\[data-visualizer-style\]\s*\{[^}]*left:\s*0\s*!important;[^}]*width:\s*100%\s*!important;/);
        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface'] [data-visualizer-safe-area='true']");
        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface'] [data-visualizer-subtitle-overlay='true']");
        expect(css).toContain("html[data-android-stage='split-landscape'] [data-testid='player-visual-surface'] [data-visualizer-harmony-overlay='true']");
        expect(css).toContain('left: var(--folia-split-stage-inset-left, 42%) !important;');
        expect(css).not.toContain('.android-split-backdrop');
        expect(css).not.toContain('.android-split-veil');
        expect(css).not.toContain('--android-split-veil-bg');
        expect(css).toContain('--android-split-text-shadow:');
        expect(css).toContain('.android-split-readable-text');
    });

    it('suppresses default 4x4 dithering on Android unless the user explicitly saved a displayMode', () => {
        expect(resolveEffectiveLatentDisplayMode('both', true, false)).toBe('mesh');
        expect(resolveEffectiveLatentDisplayMode('both', false, false)).toBe('both');
        expect(resolveEffectiveLatentDisplayMode('both', true, true)).toBe('both');
        expect(resolveEffectiveLatentDisplayMode('dithering', true, false)).toBe('dithering');
        expect(resolveEffectiveLatentDisplayMode('mesh', true, false)).toBe('mesh');
    });

    // 主人已定稿 1A，禁止改版：播放页底部工具栏必须为无底框透明图文
    it('removes real-time backdrop-filter blur from .android-glass-chrome and locks 1A frameless transparent .android-utility-dock', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');
        const glassBlock = css.match(/\.android-glass-chrome\s*\{[^}]*\}/)?.[0] ?? '';
        const dockBlock = css.match(/\.android-utility-dock\s*\{[^}]*\}/)?.[0] ?? '';
        const dockItemBlock = css.match(/\.android-dock-item\s*\{[^}]*\}/)?.[0] ?? '';
        const daylightDockItemBlock = css.match(/\.android-player-controls-surface\.is-daylight\s+\.android-dock-item\s*\{[^}]*\}/)?.[0] ?? '';

        expect(glassBlock).not.toBe('');
        expect(dockBlock).not.toBe('');
        expect(glassBlock).not.toContain('backdrop-filter');
        expect(glassBlock).toContain('box-shadow:');

        expect(dockBlock).toContain('background: transparent;');
        expect(dockBlock).toContain('border: none;');
        expect(dockBlock).toContain('box-shadow: none;');
        expect(dockBlock).not.toContain('backdrop-filter');
        expect(dockBlock).not.toContain('linear-gradient');
        expect(dockBlock).not.toMatch(/background:\s*rgba?\(/);

        expect(dockItemBlock).toContain('text-shadow: var(--android-split-text-shadow);');
        expect(daylightDockItemBlock).toContain('text-shadow: var(--android-split-text-shadow);');
    });
});

describe('Android latent explicit displayMode marker, settings card sync & WebView rAF filter guard', () => {
    let container: HTMLDivElement;
    let root: Root;

    const setAndroidRuntime = (enabled: boolean) => {
        const win = window as Window & {
            Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string };
        };
        if (enabled) {
            win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        } else {
            win.Capacitor = undefined;
        }
    };

    const createAudioBands = (): AudioBands => ({
        bass: motionValue(180),
        lowMid: motionValue(140),
        mid: motionValue(160),
        vocal: motionValue(170),
        treble: motionValue(120),
    });

    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        window.localStorage.clear();
        setAndroidRuntime(false);
        useVisualizerSettingsStore.setState({
            latentBackgroundTuning: DEFAULT_LATENT_BACKGROUND_TUNING,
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
        setAndroidRuntime(false);
        window.localStorage.clear();
        vi.restoreAllMocks();
    });

    it('keeps Android default mesh suppression after saving unrelated tuning fields', () => {
        setAndroidRuntime(true);
        const store = useVisualizerSettingsStore.getState();

        store.handleSetLatentBackgroundTuning({ meshSpeed: 1.2 });
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBeNull();
        expect(hasExplicitStoredLatentDisplayMode()).toBe(false);
        expect(resolveEffectiveLatentDisplayMode(
            useVisualizerSettingsStore.getState().latentBackgroundTuning.displayMode,
            true,
            hasExplicitStoredLatentDisplayMode(),
        )).toBe('mesh');

        store.handleSetLatentBackgroundTuning({ colorSource: 'cover-only' });
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBeNull();
        expect(hasExplicitStoredLatentDisplayMode()).toBe(false);
        expect(resolveEffectiveLatentDisplayMode(
            useVisualizerSettingsStore.getState().latentBackgroundTuning.displayMode,
            true,
            hasExplicitStoredLatentDisplayMode(),
        )).toBe('mesh');
    });

    it('records explicit displayMode switch on Android and clears it on reset', () => {
        setAndroidRuntime(true);
        const store = useVisualizerSettingsStore.getState();

        // Invalid displayMode values must not mark explicit choice.
        store.handleSetLatentBackgroundTuning({ displayMode: 'stars' as unknown as LatentBackgroundDisplayMode });
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBeNull();
        expect(hasExplicitStoredLatentDisplayMode()).toBe(false);

        store.handleSetLatentBackgroundTuning({ displayMode: 'both' });
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBe('1');
        expect(hasExplicitStoredLatentDisplayMode()).toBe(true);
        expect(resolveEffectiveLatentDisplayMode(
            useVisualizerSettingsStore.getState().latentBackgroundTuning.displayMode,
            true,
            hasExplicitStoredLatentDisplayMode(),
        )).toBe('both');

        store.handleResetLatentBackgroundTuning();
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBeNull();
        expect(hasExplicitStoredLatentDisplayMode()).toBe(false);
        expect(resolveEffectiveLatentDisplayMode(
            useVisualizerSettingsStore.getState().latentBackgroundTuning.displayMode,
            true,
            hasExplicitStoredLatentDisplayMode(),
        )).toBe('mesh');
    });

    it('preserves legacy Android non-default displayMode configs without touching desktop storage keys', () => {
        setAndroidRuntime(true);
        window.localStorage.setItem('latent_background_tuning', JSON.stringify({
            ...DEFAULT_LATENT_BACKGROUND_TUNING,
            displayMode: 'dithering',
        }));
        expect(hasExplicitStoredLatentDisplayMode()).toBe(true);

        window.localStorage.setItem('latent_background_tuning', JSON.stringify({
            ...DEFAULT_LATENT_BACKGROUND_TUNING,
            displayMode: 'mesh',
        }));
        expect(hasExplicitStoredLatentDisplayMode()).toBe(true);

        window.localStorage.setItem('latent_background_tuning', JSON.stringify({
            ...DEFAULT_LATENT_BACKGROUND_TUNING,
            displayMode: 'both',
        }));
        expect(hasExplicitStoredLatentDisplayMode()).toBe(false);

        // Desktop must never write the Android explicit key.
        setAndroidRuntime(false);
        window.localStorage.clear();
        const store = useVisualizerSettingsStore.getState();
        store.handleSetLatentBackgroundTuning({ displayMode: 'both' });
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBeNull();
        store.handleResetLatentBackgroundTuning();
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBeNull();
    });

    it('syncs LatentBackgroundSettingsCard active displayMode highlight with effective Android mode', () => {
        setAndroidRuntime(true);
        const t = (key: string) => key;

        const renderCard = () => {
            const state = useVisualizerSettingsStore.getState();
            act(() => {
                root.render(React.createElement(LatentBackgroundSettingsCard, {
                    t,
                    tuning: state.latentBackgroundTuning,
                    onTuningChange: state.handleSetLatentBackgroundTuning,
                }));
            });
        };

        renderCard();

        const findModeButton = (labelKey: string) => (
            Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(btn => btn.textContent === labelKey)
        );

        expect(findModeButton('options.latentDisplayMesh')?.getAttribute('aria-pressed')).toBe('true');
        expect(findModeButton('options.latentDisplayBoth')?.getAttribute('aria-pressed')).toBe('false');

        // Clicking "both" explicitly persists the selection and updates highlight.
        act(() => {
            findModeButton('options.latentDisplayBoth')?.click();
        });
        renderCard();
        expect(window.localStorage.getItem(ANDROID_LATENT_DISPLAY_MODE_EXPLICIT_KEY)).toBe('1');
        expect(findModeButton('options.latentDisplayBoth')?.getAttribute('aria-pressed')).toBe('true');
        expect(findModeButton('options.latentDisplayMesh')?.getAttribute('aria-pressed')).toBe('false');

        // Reset restores Android default mesh highlight.
        act(() => {
            useVisualizerSettingsStore.getState().handleResetLatentBackgroundTuning();
        });
        renderCard();
        expect(findModeButton('options.latentDisplayMesh')?.getAttribute('aria-pressed')).toBe('true');
        expect(findModeButton('options.latentDisplayBoth')?.getAttribute('aria-pressed')).toBe('false');
    });

    it('skips per-frame CSS filter writes on meshLayerRef on Android while keeping them on desktop', () => {
        const queuedCallbacks: FrameRequestCallback[] = [];
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
            queuedCallbacks.push(cb);
            return queuedCallbacks.length;
        });
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

        const runOneFrame = () => {
            const cb = queuedCallbacks.shift();
            if (cb) cb(16);
        };

        // Android: transform updates, filter stays untouched.
        setAndroidRuntime(true);
        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: TEST_THEME,
                coverUrl: null,
                audioPower: motionValue(200),
                audioBands: createAudioBands(),
                staticMode: false,
                paused: false,
                tuning: DEFAULT_LATENT_BACKGROUND_TUNING,
            }));
        });
        runOneFrame();

        const androidMeshLayer = container.querySelector('[data-testid="mock-mesh-gradient"]')?.parentElement as HTMLDivElement | null;
        expect(androidMeshLayer).not.toBeNull();
        expect(androidMeshLayer?.style.filter).toBe('');
        expect(androidMeshLayer?.style.transform).toContain('scale(');

        // Desktop: both filter and transform are written.
        act(() => {
            root.unmount();
        });
        queuedCallbacks.length = 0;
        root = createRoot(container);
        setAndroidRuntime(false);
        act(() => {
            root.render(React.createElement(LatentBackground, {
                theme: TEST_THEME,
                coverUrl: null,
                audioPower: motionValue(200),
                audioBands: createAudioBands(),
                staticMode: false,
                paused: false,
                tuning: DEFAULT_LATENT_BACKGROUND_TUNING,
            }));
        });
        runOneFrame();

        const desktopMeshLayer = container.querySelector('[data-testid="mock-mesh-gradient"]')?.parentElement as HTMLDivElement | null;
        expect(desktopMeshLayer).not.toBeNull();
        expect(desktopMeshLayer?.style.filter).toContain('saturate(');
        expect(desktopMeshLayer?.style.filter).toContain('brightness(');
        expect(desktopMeshLayer?.style.transform).toContain('scale(');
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
            classicSplitFocusListEnabled: false,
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
        expect(leftPane?.querySelector('.android-split-veil')).toBeNull();
        expect(leftPane?.querySelector('h2.android-split-readable-text')).not.toBeNull();
        expect(leftPane?.querySelector('p.android-split-readable-text')).not.toBeNull();

        // Safe-centered scrollable vertical rhythm stack inside left pane (outer justify-start + inner my-auto, top bar z-20)
        const leftStack = leftPane?.querySelector('.android-scroll.overflow-y-auto.justify-start');
        expect(leftStack).not.toBeNull();
        expect(leftStack?.firstElementChild?.className).toContain('my-auto');
        expect(leftPane?.querySelector('[data-testid="android-split-top-bar"]')?.className).toContain('z-20');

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

    it('adapts overlay root and split-stage surfaces via semantic tokens when isDaylight is true', () => {
        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({ isDaylight: true })));
        });

        const overlay = container.querySelector('[data-testid="android-player-overlay"]');
        expect(overlay?.className).toContain('is-daylight');
        expect(overlay?.className).not.toContain('text-zinc-900');

        const leftPane = container.querySelector('[data-testid="android-split-stage-left"]');
        expect(leftPane?.className).toContain('android-surface-tokens');
        expect(leftPane?.className).toContain('is-daylight');

        const playBtn = leftPane?.querySelector('[data-testid="android-player-toggle-play"]');
        expect(playBtn?.className).toContain('android-hud-play-btn');
        expect(playBtn?.className).toContain('is-tablet');
        expect(playBtn?.className).not.toContain('bg-zinc-900');

        const dockBtn = leftPane?.querySelector('[data-testid="android-lyric-style-btn"]');
        expect(dockBtn?.className).toContain('android-dock-item');
    });

    it('adapts phone-portrait (1A transparent dock) and phone-landscape action bars (neutral and keep-screen-on active states) via semantic HUD classes', () => {
        const viewports: Array<{ label: 'phone-portrait' | 'phone-landscape'; width: number; height: number }> = [
            { label: 'phone-portrait', width: 390, height: 844 },
            { label: 'phone-landscape', width: 844, height: 390 },
        ];

        for (const vp of viewports) {
            act(() => {
                setViewportSize(vp.width, vp.height);
                useAndroidUiStore.setState({ keepScreenOn: true });
                root.render(React.createElement(AndroidPlayerOverlay, {
                    ...createProps({ isDaylight: true, onOpenLattice: vi.fn() }),
                    key: vp.label,
                }));
            });

            const daylightFooter = container.querySelector('[data-testid="android-player-footer"]');
            expect(daylightFooter?.className).toContain('android-fullscreen-hud');
            expect(daylightFooter?.className).toContain('is-daylight');

            const daylightActions = container.querySelector('[data-testid="android-player-bottom-actions"]');
            expect(daylightActions, `${vp.label} daylight actions`).not.toBeNull();

            const daylightStyleBtn = daylightActions?.querySelector('[data-testid="android-lyric-style-btn"]');
            const daylightQualityBtn = daylightActions?.querySelector('[data-testid="android-quality-btn"]');
            const daylightLatticeBtn = daylightActions?.querySelector('[data-testid="android-player-lattice-btn"]');
            const daylightKeepScreenBtn = daylightActions?.querySelector('[data-testid="android-keep-screen-on-btn"]');

            expect(daylightStyleBtn?.className).not.toContain('text-zinc-900');
            expect(daylightStyleBtn?.className).not.toContain('text-white/92');
            expect(daylightKeepScreenBtn?.className).not.toContain('text-amber-800');
            expect(daylightKeepScreenBtn?.className).not.toContain('text-amber-100');

            if (vp.label === 'phone-portrait') {
                expect(daylightActions?.className).toContain('android-utility-dock');
                for (const btn of [daylightStyleBtn, daylightQualityBtn, daylightLatticeBtn, daylightKeepScreenBtn]) {
                    const tokens = (btn?.className ?? '').split(/\s+/);
                    expect(tokens).toContain('android-dock-item');
                    expect(tokens).not.toContain('android-hud-tile');
                    expect(tokens).not.toContain('border');
                    expect(tokens).not.toContain('rounded-2xl');
                }
                expect(daylightKeepScreenBtn?.className).toContain('is-active');
                expect(daylightKeepScreenBtn?.className).not.toContain('is-warning-active');
            } else {
                expect(daylightStyleBtn?.className).toContain('android-hud-tile');
                expect(daylightQualityBtn?.className).toContain('android-hud-tile');
                expect(daylightLatticeBtn?.className).toContain('android-hud-tile');
                expect(daylightKeepScreenBtn?.className).toContain('android-hud-tile');
                expect(daylightKeepScreenBtn?.className).toContain('is-warning-active');
            }

            // Verify dark mode clears is-daylight while retaining semantic HUD classes
            act(() => {
                root.render(React.createElement(AndroidPlayerOverlay, {
                    ...createProps({ isDaylight: false, onOpenLattice: vi.fn() }),
                    key: vp.label,
                }));
            });

            const darkFooter = container.querySelector('[data-testid="android-player-footer"]');
            expect(darkFooter?.className).not.toContain('is-daylight');
            const darkActions = container.querySelector('[data-testid="android-player-bottom-actions"]');
            const darkStyleBtn = darkActions?.querySelector('[data-testid="android-lyric-style-btn"]');
            const darkKeepScreenBtn = darkActions?.querySelector('[data-testid="android-keep-screen-on-btn"]');

            if (vp.label === 'phone-portrait') {
                expect(darkActions?.className).toContain('android-utility-dock');
                expect(darkStyleBtn?.className).toContain('android-dock-item');
                expect(darkStyleBtn?.className).not.toContain('android-hud-tile');
                expect(darkKeepScreenBtn?.className).toContain('android-dock-item');
                expect(darkKeepScreenBtn?.className).toContain('is-active');
                expect(darkKeepScreenBtn?.className).not.toContain('is-warning-active');
            } else {
                expect(darkStyleBtn?.className).toContain('android-hud-tile');
                expect(darkKeepScreenBtn?.className).toContain('is-warning-active');
            }
        }

        useAndroidUiStore.setState({ keepScreenOn: false });
    });

    it('switches split-stage to compact scrollable mode below 720px height and falls back to fullscreen below 560px height', () => {
        for (const vp of [
            { width: 1024, height: 600 },
            { width: 1180, height: 640 },
        ]) {
            act(() => {
                setViewportSize(vp.width, vp.height);
                useAndroidUiStore.setState({ stageStyle: 'split' });
                root.render(React.createElement(AndroidPlayerOverlay, {
                    ...createProps({ onOpenLattice: vi.fn() }),
                    key: `${vp.width}x${vp.height}`,
                }));
            });

            const leftPane = container.querySelector('[data-testid="android-split-stage-left"]') as HTMLElement | null;
            expect(leftPane).not.toBeNull();
            expect(leftPane?.dataset.compactSplit).toBe('true');
            expect(leftPane?.className).toContain('is-on');

            const compactStack = leftPane?.querySelector('.justify-start.overflow-y-auto');
            expect(compactStack).not.toBeNull();

            const coverFrame = leftPane?.querySelector('.android-cover-frame');
            expect(coverFrame?.parentElement?.className).toContain('clamp(136px,22vw,240px)');
        }

        // Below 560px height, split-stage falls back to fullscreen lyrics even when stageStyle is 'split'.
        act(() => {
            setViewportSize(1024, 500);
            useAndroidUiStore.setState({ stageStyle: 'split' });
            root.render(React.createElement(AndroidPlayerOverlay, {
                ...createProps({ onOpenLattice: vi.fn() }),
                key: '1024x500',
            }));
        });

        expect(document.documentElement.getAttribute('data-android-stage')).toBe('fullscreen');
        expect(container.querySelector('[data-testid="android-player-footer"]')).not.toBeNull();
    });

    it('uses content-sized scrollable capsule strip on phone-landscape and hides inline cloud status suffix to prevent label crushing', () => {
        act(() => {
            setViewportSize(844, 390);
            root.render(React.createElement(AndroidPlayerOverlay, createProps({ onOpenLattice: vi.fn() })));
        });

        const actions = container.querySelector('[data-testid="android-player-bottom-actions"]') as HTMLElement | null;
        expect(actions).not.toBeNull();
        expect(actions?.className).toContain('android-landscape-actions-strip');
        expect(actions?.className).toContain('overflow-x-auto');
        expect(actions?.className).not.toContain('grid-flow-col');
        expect(actions?.className).not.toContain('auto-cols-fr');

        const buttons = Array.from(actions?.querySelectorAll('button') ?? []);
        expect(buttons.length).toBeGreaterThanOrEqual(5);
        for (const btn of buttons) {
            expect(btn.className).toContain('shrink-0');
        }
    });

    it('exposes opt-in classicSplitFocusListEnabled toggle (default off) inside the tablet split-stage lyric style sheet', () => {
        window.localStorage.removeItem(ANDROID_CLASSIC_SPLIT_FOCUS_LIST_STORAGE_KEY);
        useAndroidUiStore.setState({
            stageStyle: 'split',
            classicSplitFocusListEnabled: false,
            isStylePickerOpen: true,
        });

        act(() => {
            root.render(React.createElement(AndroidPlayerOverlay, createProps({ visualizerMode: 'classic' })));
        });

        const toggleBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-classic-split-focus-toggle"]');
        expect(toggleBtn).not.toBeNull();
        expect(toggleBtn?.getAttribute('role')).toBe('switch');
        expect(toggleBtn?.getAttribute('aria-checked')).toBe('false');
        expect(toggleBtn?.getAttribute('aria-pressed')).toBeNull();
        expect(toggleBtn?.className).toContain('min-h-[44px]');
        expect(toggleBtn?.className).toContain('android-sheet-switch-row');
        expect(toggleBtn?.className).not.toContain('android-sheet-option');
        expect(toggleBtn?.innerHTML).not.toContain('bg-sky-500');
        expect(toggleBtn?.innerHTML).not.toContain('bg-zinc-500/40');
        expect(toggleBtn?.innerHTML).not.toContain('bg-white');

        act(() => {
            toggleBtn?.click();
        });

        expect(useAndroidUiStore.getState().classicSplitFocusListEnabled).toBe(true);
        expect(window.localStorage.getItem(ANDROID_CLASSIC_SPLIT_FOCUS_LIST_STORAGE_KEY)).toBe('true');
        expect(toggleBtn?.getAttribute('aria-checked')).toBe('true');
        expect(toggleBtn?.getAttribute('aria-pressed')).toBeNull();
        expect(toggleBtn?.className).toContain('is-active');
        expect(toggleBtn?.innerHTML).not.toContain('bg-sky-500');

        // Clean up persisted state
        act(() => {
            useAndroidUiStore.getState().setClassicSplitFocusListEnabled(false);
        });
        window.localStorage.removeItem(ANDROID_CLASSIC_SPLIT_FOCUS_LIST_STORAGE_KEY);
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

    it('keeps WCAG AA contrast opacities across dark/daylight themes, narrows edge mask, and exposes inline translation without aria-label override', () => {
        const parseHex = (hex: string): [number, number, number] => {
            const clean = hex.replace('#', '');
            return [
                Number.parseInt(clean.slice(0, 2), 16),
                Number.parseInt(clean.slice(2, 4), 16),
                Number.parseInt(clean.slice(4, 6), 16),
            ];
        };
        const compositeContrast = (fgHex: string, bgHex: string, alpha: number): number => {
            const fg = parseHex(fgHex);
            const bg = parseHex(bgHex);
            const blended = fg.map((channel, i) => channel * alpha + bg[i] * (1 - alpha)) as [number, number, number];
            const luminance = (rgb: [number, number, number]) => {
                const [r, g, b] = rgb.map(v => {
                    const s = v / 255;
                    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const l1 = luminance(blended);
            const l2 = luminance(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const lines: Line[] = [
            ...sampleLines(),
            { id: 'line-3', startTime: 28, endTime: 33, fullText: 'Fourth line rises to the sky', words: [] },
            { id: 'line-4', startTime: 34, endTime: 39, fullText: 'Fifth line settles in the night', words: [] },
        ];

        for (const [theme, isDaylight] of [[DEFAULT_THEME, false], [DAYLIGHT_THEME, true]] as const) {
            // 1. Active window lines + inline translation
            act(() => {
                root.render(
                    React.createElement(SplitStageFocusLyrics, {
                        currentTime: motionValue(17.5),
                        lines,
                        activeLine: lines[1],
                        introPreviewLines: [],
                        theme,
                        isDaylight,
                        upcomingFontSize: '1.35rem',
                        translationFontSize: '1.25rem',
                        showSubtitleTranslation: true,
                    }),
                );
            });

            const windowButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-split-lyric-line="true"]'));
            expect(windowButtons.length).toBe(5);
            const expectedOpacities = [0.42, 1, 0.58, 0.4, 0.26];
            windowButtons.forEach((btn, idx) => {
                expect(btn.getAttribute('aria-label')).toBeNull();
                const opacity = Number.parseFloat(btn.style.opacity);
                expect(opacity).toBeCloseTo(expectedOpacities[idx], 2);
                if (idx === 1) {
                    expect(compositeContrast(theme.primaryColor, theme.backgroundColor, opacity)).toBeGreaterThanOrEqual(4.5);
                }
            });

            const activeBtn = windowButtons[1];
            expect(activeBtn.textContent).toContain('Second line');
            expect(activeBtn.textContent).toContain('第二句承载副歌旋律');

            const translationEl = container.querySelector<HTMLElement>('[data-testid="split-stage-active-translation"]');
            expect(translationEl).not.toBeNull();
            const translationOpacity = Number.parseFloat(translationEl?.style.opacity ?? '0');
            expect(translationOpacity).toBeCloseTo(0.88, 2);
            expect(compositeContrast(theme.secondaryColor, theme.backgroundColor, translationOpacity)).toBeGreaterThanOrEqual(4.5);

            // 2. Intro preview lines
            act(() => {
                root.render(
                    React.createElement(SplitStageFocusLyrics, {
                        currentTime: motionValue(2),
                        lines,
                        activeLine: null,
                        introPreviewLines: lines.slice(0, 3),
                        theme,
                        isDaylight,
                        upcomingFontSize: '1.35rem',
                        translationFontSize: '1.25rem',
                    }),
                );
            });

            const introButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button[data-lyric-state="intro-preview"]'));
            expect(introButtons.length).toBe(3);
            const expectedIntroOpacities = [0.92, 0.88, 0.82];
            introButtons.forEach((btn, idx) => {
                expect(btn.getAttribute('aria-label')).toBeNull();
                const opacity = Number.parseFloat(btn.style.opacity);
                expect(opacity).toBeCloseTo(expectedIntroOpacities[idx], 2);
                const fgHex = idx === 0 ? theme.primaryColor : theme.secondaryColor;
                expect(compositeContrast(fgHex, theme.backgroundColor, opacity)).toBeGreaterThanOrEqual(4.5);
            });

            // 3. Waiting fallback text
            act(() => {
                root.render(
                    React.createElement(SplitStageFocusLyrics, {
                        currentTime: motionValue(0),
                        lines: [],
                        activeLine: null,
                        introPreviewLines: [],
                        theme,
                        isDaylight,
                        upcomingFontSize: '1.35rem',
                        translationFontSize: '1.25rem',
                    }),
                );
            });

            const waitingSpan = container.querySelector<HTMLElement>('[data-testid="split-stage-waiting-fallback"] span');
            expect(waitingSpan?.className).toContain('opacity-85');
            expect(compositeContrast(theme.secondaryColor, theme.backgroundColor, 0.85)).toBeGreaterThanOrEqual(4.5);
        }

        // 4. CSS edge mask expanded to 15%-85% and hover/focus-visible opacity raised to 1
        const css = readFileSync(resolve(process.cwd(), 'src/components/visualizer/classic/SplitStageFocusLyrics.css'), 'utf8');
        expect(css).toContain('linear-gradient(to bottom, transparent 0%, #000 15%, #000 85%, transparent 100%)');
        expect(css).not.toContain('#000 5%, #000 95%');
        expect(css).toMatch(/\.split-stage-lyric-btn:hover,\s*\.split-stage-lyric-btn:focus-visible\s*\{[\s\S]*?opacity:\s*1/);
    });
});
