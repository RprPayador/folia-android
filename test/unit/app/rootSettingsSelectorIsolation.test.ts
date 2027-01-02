// @vitest-environment jsdom
import { act, createElement, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { PlayerState } from '@/types';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { useStageSettingsStore } from '@/stores/useStageSettingsStore';
import type { useTransportCommandRefs } from '@/components/app/playback/bridges/useTransportCommandRefs';

// test/unit/app/rootSettingsSelectorIsolation.test.ts
// 渲染隔离单测：验证修改可视化调参、未消费主题字段、未消费播放器栏字段与未消费桌面字段时，
// 根组件 App 订阅层与 useAppSurfaceOrchestrator 不触发额外重渲染。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    getElectronBridge: vi.fn(),
    useWallHandoffDirector: vi.fn(),
    useRandomVisualizerMode: vi.fn(),
    usePlayerBottomBarOffset: vi.fn(),
    usePlayerBottomBarPositioningEntry: vi.fn(),
    useIdleCursorHide: vi.fn(() => false),
    useLibraryOcclusionSettled: vi.fn(() => false),
}));

vi.mock('@/platform/runtime', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        getElectronBridge: mocks.getElectronBridge,
    };
});
vi.mock('@/components/app/presentation/wallHandoffDirector', () => ({
    useWallHandoffDirector: mocks.useWallHandoffDirector,
}));
vi.mock('@/hooks/useRandomVisualizerMode', () => ({
    useRandomVisualizerMode: mocks.useRandomVisualizerMode,
}));
vi.mock('@/hooks/usePlayerBottomBarOffset', () => ({
    usePlayerBottomBarOffset: mocks.usePlayerBottomBarOffset,
}));
vi.mock('@/hooks/usePlayerBottomBarPositioningEntry', () => ({
    usePlayerBottomBarPositioningEntry: mocks.usePlayerBottomBarPositioningEntry,
}));
vi.mock('@/hooks/useIdleCursorHide', () => ({
    useIdleCursorHide: mocks.useIdleCursorHide,
}));
vi.mock('@/hooks/useLibraryOcclusionSettled', () => ({
    useLibraryOcclusionSettled: mocks.useLibraryOcclusionSettled,
}));

import { useAppSurfaceOrchestrator } from '@/components/app/presentation/useAppSurfaceOrchestrator';

const createSurfaceOptions = () => ({
    t: ((key: string) => key) as TFunction,
    currentView: 'home' as const,
    isSettingsModalOpen: false,
    isSearchOpen: false,
    isAndroidRuntime: false,
    isElectronWindow: false,
    mountDesktopElectronHost: false,
    preloadLattice: vi.fn(() => Promise.resolve()),
    navigateDirectHome: vi.fn(),
    navigateToLattice: vi.fn(),
    navigateToPlayer: vi.fn(),
    navigateToCollection: vi.fn(),
    theme: DEFAULT_THEME,
    bgMode: 'default' as const,
    aiTheme: null,
    customTheme: null,
    playerChromeVisibilityMode: 'auto-hide' as const,
    currentSong: null,
    displaySong: null,
    lyrics: null,
    audioSrc: null,
    coverUrl: null,
    duration: 0,
    playerState: PlayerState.PAUSED,
    playQueue: [],
    playbackRoute: 'web' as const,
    activePlaybackContext: 'main' as const,
    isNowPlayingControlDisabled: false,
    isNowPlayingControlDisabledRef: { current: false } as RefObject<boolean>,
    audioRef: { current: null } as RefObject<HTMLAudioElement | null>,
    transportCommandRefs: {
        togglePlay: { current: vi.fn() },
        nextTrack: { current: vi.fn() },
        prevTrack: { current: vi.fn() },
        seek: { current: vi.fn() },
        setVolume: { current: vi.fn() },
        toggleMute: { current: vi.fn() },
    } as unknown as ReturnType<typeof useTransportCommandRefs>,
    localLibraryCatalog: {
        songs: [],
        albums: [],
        artists: [],
        entities: [],
        isScanning: false,
        scanError: null,
        refresh: vi.fn(),
        hasFolderAccess: false,
        folderName: null,
        selectFolder: vi.fn(),
        clearFolder: vi.fn(),
    } as unknown as Parameters<typeof useAppSurfaceOrchestrator>[0]['localLibraryCatalog'],
    audioAnalysisActiveRef: { current: true } as RefObject<boolean>,
    stageController: {
        stageActiveEntryKind: null,
        stageSource: null,
        nowPlayingConnectionStatus: 'disabled' as const,
        isNowPlayingStageActive: false,
        nowPlayingPaused: false,
        nowPlayingProgressMs: 0,
        nowPlayingProgressQuality: 'coarse' as const,
        nowPlayingTrack: null,
        nowPlayingLyricPayload: null,
        nowPlayingDebugInfo: null,
    } as unknown as Parameters<typeof useAppSurfaceOrchestrator>[0]['stageController'],
});

describe('root settings selector isolation', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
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

    it('does not re-render useAppSurfaceOrchestrator when visualizer tunings or unconsumed theme/chrome/desktop/stage fields change', () => {
        let renderCount = 0;
        const options = createSurfaceOptions();

        const Harness = () => {
            renderCount += 1;
            useAppSurfaceOrchestrator(options);
            return null;
        };

        act(() => {
            root.render(createElement(Harness));
        });
        expect(renderCount).toBe(1);

        // 高频可视化调参滑块与无关可视化字段变更不应触发根界面编排重渲染
        act(() => {
            const vis = useVisualizerSettingsStore.getState();
            vis.handleSetVisualizerOpacity(0.42);
            vis.handleSetBackgroundOpacity(0.66);
            vis.handleSetVisualizerFrameRate(60);
            vis.handleToggleDisableVisualizerVignette(true);
            vis.handleSetClassicTuning({ ...vis.classicTuning, breathingFloatMultiplier: vis.classicTuning.breathingFloatMultiplier + 0.25 });
        });
        expect(renderCount).toBe(1);

        // 未消费的主题字段变更不应触发重渲染
        act(() => {
            const theme = useThemeSettingsStore.getState();
            theme.handleToggleCoverColorBg(!theme.useCoverColorBg);
            theme.handleToggleStaticMode(!theme.staticMode);
            theme.handleToggleAiThemeWordColors(!theme.aiThemeWordColorsEnabled);
        });
        expect(renderCount).toBe(1);

        // 未消费的播放器栏字段变更不应触发重渲染
        act(() => {
            const chrome = usePlayerChromeSettingsStore.getState();
            chrome.handleToggleProgressBarChorusMarker(!chrome.progressBarChorusMarker);
            chrome.handleToggleAlwaysShowPlayerBackButton(!chrome.alwaysShowPlayerBackButton);
            chrome.handleTogglePlayerHeaderBlur(!chrome.playerHeaderBlur);
        });
        expect(renderCount).toBe(1);

        // 未消费的桌面与 Stage 字段变更不应触发重渲染
        act(() => {
            const desktop = useDesktopSettingsStore.getState();
            desktop.handleToggleMinimizeToTray(!desktop.minimizeToTray);
            desktop.handleToggleCloseToTray(!desktop.closeToTray);
            const stage = useStageSettingsStore.getState();
            stage.handleSetStageTrackPillTimeoutSec(stage.stageTrackPillTimeoutSec + 1);
        });
        expect(renderCount).toBe(1);

        // 真正消费的字段（visualizerMode）变更时应正常触发一次更新
        act(() => {
            const vis = useVisualizerSettingsStore.getState();
            vis.handleSetVisualizerMode(vis.visualizerMode === 'classic' ? 'cadenza' : 'classic');
        });
        expect(renderCount).toBe(2);
    });
});
