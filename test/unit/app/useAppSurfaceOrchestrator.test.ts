// @vitest-environment jsdom
import { act, createElement, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { PlayerState } from '@/types';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { useAppViewStore, type AppView } from '@/stores/useAppViewStore';
import { useAppChromeStore } from '@/stores/useAppChromeStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { useWallHandoffStore } from '@/stores/useWallHandoffStore';
import type { useTransportCommandRefs } from '@/components/app/playback/bridges/useTransportCommandRefs';

// test/unit/app/useAppSurfaceOrchestrator.test.ts
// 验证视图层与跨端壳层编排 Hook 的播放器面板离开自动收起、Home/Lattice/Player 显隐切换、
// 桌面透明窗口回退、主窗口穿透切换回调及 AppShell 属性装配。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    setMainWindowClickThroughEnabled: vi.fn<(enabled: boolean) => Promise<void>>(),
    setMainWindowClickThroughUnlockHover: vi.fn<(hovered: boolean) => Promise<void>>(),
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

describe('useAppSurfaceOrchestrator', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: ReturnType<typeof useAppSurfaceOrchestrator> | null;
    const t = ((key: string) => key) as unknown as TFunction;
    const audioRef: RefObject<HTMLAudioElement | null> = { current: null };
    const audioAnalysisActiveRef: RefObject<boolean> = { current: true };
    const isNowPlayingControlDisabledRef: RefObject<boolean> = { current: false };
    const transportCommandRefs: ReturnType<typeof useTransportCommandRefs> = {
        mediaSessionPlayRef: { current: vi.fn() },
        mediaSessionPauseRef: { current: vi.fn() },
        mediaSessionPrevRef: { current: vi.fn() },
        mediaSessionNextRef: { current: vi.fn() },
        taskbarHasTrackRef: { current: false },
        taskbarPlayerStateRef: { current: PlayerState.IDLE },
    };

    const Probe = ({
        currentView = 'home',
        isElectronWindow = true,
        mountDesktopElectronHost = false,
    }: {
        currentView?: AppView;
        isElectronWindow?: boolean;
        mountDesktopElectronHost?: boolean;
    }) => {
        latest = useAppSurfaceOrchestrator({
            t,
            currentView,
            isSettingsModalOpen: false,
            isAndroidRuntime: false,
            isElectronWindow,
            mountDesktopElectronHost,
            preloadLattice: vi.fn(() => Promise.resolve()),
            navigateDirectHome: vi.fn(),
            navigateToLattice: vi.fn(),
            navigateToPlayer: vi.fn(),
            navigateToCollection: vi.fn(),
            theme: DEFAULT_THEME,
            bgMode: 'default',
            aiTheme: null,
            customTheme: null,
            playerChromeVisibilityMode: 'auto-hide',
            currentSong: null,
            displaySong: null,
            lyrics: null,
            audioSrc: null,
            coverUrl: null,
            duration: 0,
            playerState: PlayerState.IDLE,
            playQueue: [],
            playbackRoute: 'web',
            activePlaybackContext: 'main',
            isNowPlayingControlDisabled: false,
            isNowPlayingControlDisabledRef,
            audioRef,
            transportCommandRefs,
            localLibraryCatalog: { entities: [], assignments: [] } as unknown as Parameters<typeof useAppSurfaceOrchestrator>[0]['localLibraryCatalog'],
            audioAnalysisActiveRef,
            stageController: {
                stageActiveEntryKind: null,
                stageSource: null,
                nowPlayingConnectionStatus: 'connected',
                isNowPlayingStageActive: false,
                nowPlayingPaused: false,
                nowPlayingProgressMs: 0,
                nowPlayingProgressQuality: 'coarse',
                nowPlayingTrack: null,
                nowPlayingLyricPayload: null,
                nowPlayingDebugInfo: {} as Parameters<typeof useAppSurfaceOrchestrator>[0]['stageController']['nowPlayingDebugInfo'],
            },
        });
        return null;
    };

    beforeEach(() => {
        latest = null;
        mocks.setMainWindowClickThroughEnabled.mockReset().mockResolvedValue(undefined);
        mocks.setMainWindowClickThroughUnlockHover.mockReset().mockResolvedValue(undefined);
        mocks.getElectronBridge.mockReset().mockReturnValue({
            setMainWindowClickThroughEnabled: mocks.setMainWindowClickThroughEnabled,
            setMainWindowClickThroughUnlockHover: mocks.setMainWindowClickThroughUnlockHover,
        });

        useAppViewStore.setState({
            isPanelOpen: false,
            isHomeFullyHidden: false,
        });
        useAppChromeStore.setState({
            isTitlebarRevealed: true,
            showTransparentWindowBorder: false,
            isMainWindowClickThroughEnabled: false,
            isClickThroughToggleHotspotActive: false,
            isPlayerPanelGuideHotspotActive: false,
            isPlayerChromeHidden: false,
        });
        usePlayerChromeSettingsStore.setState({
            transparentPlayerBackground: false,
            enablePlayerPageNativeBlur: false,
        });
        useDesktopSettingsStore.setState({
            wallpaperMode: false,
        });
        useWallHandoffStore.setState({
            session: null,
            homePeer: null,
        });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        vi.useRealTimers();
        act(() => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('auto-closes player panel when leaving player view and clears guide hotspot when panel opens', () => {
        useAppViewStore.setState({ isPanelOpen: true });
        useAppChromeStore.setState({ isPlayerPanelGuideHotspotActive: true });

        act(() => {
            root.render(createElement(Probe, { currentView: 'player' }));
        });
        expect(useAppViewStore.getState().isPanelOpen).toBe(true);
        expect(useAppChromeStore.getState().isPlayerPanelGuideHotspotActive).toBe(false);

        act(() => {
            root.render(createElement(Probe, { currentView: 'home' }));
        });
        expect(useAppViewStore.getState().isPanelOpen).toBe(false);
    });

    it('toggles Home visibility and delays isHomeFullyHidden when entering player view', () => {
        vi.useFakeTimers();

        act(() => {
            root.render(createElement(Probe, { currentView: 'home' }));
        });
        expect(latest?.shouldShowHomeSurface).toBe(true);
        expect(latest?.isHomeSurfaceRevealed).toBe(true);
        expect(useAppViewStore.getState().isHomeFullyHidden).toBe(false);

        act(() => {
            root.render(createElement(Probe, { currentView: 'player' }));
        });
        expect(latest?.shouldShowHomeSurface).toBe(false);
        expect(latest?.appShellProps.isPlayerView).toBe(true);
        expect(useAppViewStore.getState().isHomeFullyHidden).toBe(false);

        act(() => {
            vi.advanceTimersByTime(350);
        });
        expect(useAppViewStore.getState().isHomeFullyHidden).toBe(true);
    });

    it('falls back to direct transparent player background toggle when desktop electron host is unmounted', async () => {
        act(() => {
            root.render(createElement(Probe, { mountDesktopElectronHost: false }));
        });

        await act(async () => {
            await latest?.toggleTransparentModeWithHandoff(true);
        });
        expect(usePlayerChromeSettingsStore.getState().transparentPlayerBackground).toBe(true);
    });

    it('toggles main window click-through via Electron bridge and assembles AppShell props', () => {
        usePlayerChromeSettingsStore.setState({ transparentPlayerBackground: true });

        act(() => {
            root.render(createElement(Probe, { currentView: 'player', isElectronWindow: true }));
        });

        expect(latest?.appShellProps.usesCustomWindowChrome).toBe(true);
        expect(latest?.appShellProps.useCustomWindowRadius).toBe(true);
        expect(latest?.appShellProps.showMainWindowClickThroughToggle).toBe(true);

        // Enable click-through
        act(() => {
            latest?.appShellProps.onToggleMainWindowClickThrough();
        });
        expect(mocks.setMainWindowClickThroughEnabled).toHaveBeenCalledWith(true);
        expect(mocks.setMainWindowClickThroughUnlockHover).not.toHaveBeenCalled();

        // Disable click-through: clears hotspot and disables unlock hover
        act(() => {
            useAppChromeStore.setState({
                isMainWindowClickThroughEnabled: true,
                isClickThroughToggleHotspotActive: true,
            });
        });
        act(() => {
            latest?.appShellProps.onToggleMainWindowClickThrough();
        });
        expect(useAppChromeStore.getState().isClickThroughToggleHotspotActive).toBe(false);
        expect(mocks.setMainWindowClickThroughEnabled).toHaveBeenCalledWith(false);
        expect(mocks.setMainWindowClickThroughUnlockHover).toHaveBeenCalledWith(false);
    });
});
