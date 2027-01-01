// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricSegmentationActions } from '@/components/app/playback/createLyricSegmentationActions';
import type { CommandPaletteContext } from '@/components/command-palette/types';
import { useAppViewStore, type AppView } from '@/stores/useAppViewStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { useAndroidUiStore } from '@/components/android/androidUiStore';

// test/unit/app/useAppCommandPaletteOrchestrator.test.ts
// 验证命令面板宿主编排 Hook 与外部命令桥接的上下文快照装配、播放控制动作绑定、
// canUseTransitionPerformance 能力查询、FM 选择器、阻塞态控制及 props 引用稳定性。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    stemsSupported: false,
    useCommandPalette: vi.fn<(options: { isBlocked: boolean; context?: CommandPaletteContext; getContext?: () => CommandPaletteContext }) => Record<string, unknown>>(),
    openCommandById: vi.fn<(id: string) => void>(),
    invokeCommandById: vi.fn<(id: string) => boolean>(),
    canInvokeCommandById: vi.fn<(id: string) => boolean>(),
    getElectronBridge: vi.fn(),
    isAndroidRuntime: vi.fn<() => boolean>(),
    toggleFullscreenWindow: vi.fn<() => Promise<boolean>>(),
    getMainWindowAlwaysOnTop: vi.fn<() => Promise<boolean>>(),
    setMainWindowAlwaysOnTop: vi.fn<(enabled: boolean) => Promise<void>>(),
}));

vi.mock('@/services/automix/stems', () => ({
    transitionCapabilities: () => ({ stems: mocks.stemsSupported }),
}));
vi.mock('@/components/command-palette/useCommandPalette', () => ({
    useCommandPalette: (options: { isBlocked: boolean; context?: CommandPaletteContext; getContext?: () => CommandPaletteContext }) => mocks.useCommandPalette(options),
}));
vi.mock('@/platform/runtime', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        getElectronBridge: mocks.getElectronBridge,
        isAndroidRuntime: mocks.isAndroidRuntime,
    };
});

import { DEFAULT_THEME } from '@/services/baseThemes';
import { useAppCommandPaletteOrchestrator } from '@/components/app/command-palette-context/useAppCommandPaletteOrchestrator';
import { useAppCommandPaletteBridge } from '@/components/app/command-palette-context/useAppCommandPaletteBridge';
import type { CommandPaletteHostOptions } from '@/components/app/command-palette-context/buildAppCommandPaletteContextDeps';

describe('useAppCommandPaletteOrchestrator', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: ReturnType<typeof useAppCommandPaletteOrchestrator> | null;
    let latestBridge: ReturnType<typeof useAppCommandPaletteBridge> | null;
    const togglePlay = vi.fn();
    const handleNextTrack = vi.fn(() => Promise.resolve());
    const handlePrevTrack = vi.fn();
    const toggleLoop = vi.fn();
    const lyricSegmentationActions: LyricSegmentationActions = {
        save: vi.fn(() => Promise.resolve()),
        reset: vi.fn(() => Promise.resolve()),
    };

    const buildOptions = ({
        currentView = 'home',
        isSettingsModalOpen = false,
        isPersonalFmModeSupported = false,
    }: {
        currentView?: AppView;
        isSettingsModalOpen?: boolean;
        isPersonalFmModeSupported?: boolean;
    }): CommandPaletteHostOptions => ({
        currentView,
        isSettingsModalOpen,
        isLyricMatchOpen: false,
        hasPendingUnavailableReplacement: false,
        isElectronWindow: true,
        theme: DEFAULT_THEME,
        isDaylight: false,
        transparentPlayerBackground: false,
        activeProviderId: 'netease',
        localSongs: [],
        localLibraryCatalog: { entities: [], assignments: [] } as unknown as CommandPaletteHostOptions['localLibraryCatalog'],
        currentSong: null,
        isDisplaySongLiked: false,
        isPersonalFmModeSupported,
        setPersonalFmSelection: vi.fn(() => Promise.resolve()),
        canGenerateAITheme: false,
        isGeneratingTheme: false,
        generateCurrentSongTheme: vi.fn(),
        toggleDaylightMode: vi.fn(),
        themeGenerationSource: 'cover',
        handleThemeGenerationSourceChange: vi.fn(),
        handleSaveLyricFilterPattern: vi.fn(() => Promise.resolve()),
        toggleTransparentModeWithHandoff: vi.fn(() => Promise.resolve()),
        lyricSegmentationActions,
        navigateToHome: vi.fn(),
        navigateToPlayer: vi.fn(),
        navigateToLattice: vi.fn(),
        navigateToSearch: vi.fn(),
        handlePreviewVolume: vi.fn(),
        togglePlay,
        toggleLoop,
        handleNextTrack,
        handlePrevTrack,
        playSong: vi.fn(() => Promise.resolve()),
        shuffleQueue: vi.fn(),
        clearQueue: vi.fn(),
        applyQueueBatchOperation: vi.fn(() => true),
        removeQueueSong: vi.fn(),
        moveQueueSongToNext: vi.fn(),
        moveQueueSongToEnd: vi.fn(),
        handleChangeReplayGainMode: vi.fn(),
        handleAutoMatchBestLyricForCurrentSong: vi.fn(() => Promise.resolve(true)),
        handleToggleCurrentSongPureMusicMark: vi.fn(() => Promise.resolve(true)),
        handleLike: vi.fn(() => Promise.resolve()),
    });

    const Probe = ({
        currentView = 'home',
        isSettingsModalOpen = false,
        isPersonalFmModeSupported = false,
    }: {
        currentView?: AppView;
        isSettingsModalOpen?: boolean;
        isPersonalFmModeSupported?: boolean;
    }) => {
        const options = buildOptions({ currentView, isSettingsModalOpen, isPersonalFmModeSupported });
        latest = useAppCommandPaletteOrchestrator(options);
        latestBridge = useAppCommandPaletteBridge(options);
        return null;
    };

    beforeEach(() => {
        latest = null;
        latestBridge = null;
        mocks.stemsSupported = false;
        mocks.openCommandById.mockReset();
        mocks.invokeCommandById.mockReset().mockReturnValue(true);
        mocks.canInvokeCommandById.mockReset().mockReturnValue(true);
        mocks.toggleFullscreenWindow.mockReset().mockResolvedValue(true);
        mocks.getMainWindowAlwaysOnTop.mockReset().mockResolvedValue(false);
        mocks.setMainWindowAlwaysOnTop.mockReset().mockResolvedValue(undefined);
        mocks.getElectronBridge.mockReset().mockReturnValue({
            toggleFullscreenWindow: mocks.toggleFullscreenWindow,
            getMainWindowAlwaysOnTop: mocks.getMainWindowAlwaysOnTop,
            setMainWindowAlwaysOnTop: mocks.setMainWindowAlwaysOnTop,
        });
        mocks.isAndroidRuntime.mockReset().mockReturnValue(false);
        mocks.useCommandPalette.mockReset().mockReturnValue({
            isOpen: false,
            open: vi.fn(),
            close: vi.fn(),
            query: '',
            setQuery: vi.fn(),
            commitQuery: vi.fn(),
            isComposing: false,
            setIsComposing: vi.fn(),
            activeIndex: 0,
            setActiveIndex: vi.fn(),
            activeCommand: null,
            setActiveCommand: vi.fn(),
            activePreview: null,
            availableCommands: [],
            matches: [],
            pinnedCommands: [],
            isExecuting: false,
            executeActive: vi.fn(),
            executeMatch: vi.fn(),
            executePinnedCommand: vi.fn(),
            openCommandById: mocks.openCommandById,
            invokeCommandById: mocks.invokeCommandById,
            canInvokeCommandById: mocks.canInvokeCommandById,
        });
        togglePlay.mockReset();
        handleNextTrack.mockReset().mockResolvedValue(undefined);
        handlePrevTrack.mockReset();
        toggleLoop.mockReset();

        useAppViewStore.setState({
            isCommandPaletteOpen: false,
            commandPaletteRequest: { seq: 0, kind: 'root' },
        });
        useSearchNavigationStore.setState({
            isSearchOpen: false,
            searchSourceTab: 'online',
        });
        useAndroidUiStore.setState({
            useClassicGrid: false,
            manualImmersiveOverride: null,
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
        useAppViewStore.setState({
            isCommandPaletteOpen: false,
            commandPaletteRequest: { seq: 0, kind: 'root' },
        });
        useAndroidUiStore.setState({
            useClassicGrid: false,
            manualImmersiveOverride: null,
        });
        Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
        vi.restoreAllMocks();
    });

    it('exposes canUseTransitionPerformance from transitionCapabilities and wires playback actions into context snapshot', () => {
        mocks.stemsSupported = true;

        act(() => {
            root.render(createElement(Probe));
        });

        const snapshot = latest?.getCommandPaletteContextSnapshot();
        expect(latest?.canUseTransitionPerformance()).toBe(true);
        expect(snapshot?.settings.canUseTransitionPerformance()).toBe(true);

        mocks.stemsSupported = false;
        expect(latest?.canUseTransitionPerformance()).toBe(false);

        snapshot?.playback.togglePlay();
        snapshot?.playback.next();
        snapshot?.playback.prev();
        snapshot?.playback.toggleLoop();

        expect(togglePlay).toHaveBeenCalledTimes(1);
        expect(handleNextTrack).toHaveBeenCalledTimes(1);
        expect(handlePrevTrack).toHaveBeenCalledTimes(1);
        expect(toggleLoop).toHaveBeenCalledTimes(1);
    });

    it('gates command palette blocking state, FM mode picker via bridge, and window actions', async () => {
        act(() => {
            root.render(createElement(Probe, {
                isSettingsModalOpen: true,
                isPersonalFmModeSupported: true,
            }));
        });

        expect(mocks.useCommandPalette).toHaveBeenLastCalledWith(expect.objectContaining({
            isBlocked: true,
        }));
        expect(latestBridge?.handleOpenFmModePicker).toBeTypeOf('function');
        latestBridge?.handleOpenFmModePicker?.();
        const request = useAppViewStore.getState().commandPaletteRequest;
        expect(request?.kind).toBe('command');
        expect(request?.kind === 'command' ? request.commandId : '').toBeTruthy();

        const snapshot = latest?.getCommandPaletteContextSnapshot();
        await act(async () => {
            const toggledAlwaysOnTop = await snapshot?.navigation.toggleMainWindowAlwaysOnTop();
            const toggledFullscreen = await snapshot?.navigation.toggleBrowserFullscreen();
            expect(toggledAlwaysOnTop).toBe(true);
            expect(toggledFullscreen).toBe(true);
        });

        expect(mocks.getMainWindowAlwaysOnTop).toHaveBeenCalledTimes(1);
        expect(mocks.setMainWindowAlwaysOnTop).toHaveBeenCalledWith(true);
        expect(mocks.toggleFullscreenWindow).toHaveBeenCalledTimes(1);
    });

    it('keeps commandPaletteProps and composition callbacks referentially stable across idle re-renders', () => {
        const stableReturn = {
            isOpen: false,
            open: vi.fn(),
            close: vi.fn(),
            query: '',
            setQuery: vi.fn(),
            commitQuery: vi.fn(),
            isComposing: false,
            setIsComposing: vi.fn(),
            activeIndex: 0,
            setActiveIndex: vi.fn(),
            activeCommand: null,
            setActiveCommand: vi.fn(),
            activePreview: null,
            availableCommands: [],
            matches: [],
            pinnedCommands: [],
            isExecuting: false,
            executeActive: vi.fn(),
            executeMatch: vi.fn(),
            executePinnedCommand: vi.fn(),
            openCommandById: mocks.openCommandById,
            invokeCommandById: mocks.invokeCommandById,
            canInvokeCommandById: mocks.canInvokeCommandById,
        };
        mocks.useCommandPalette.mockReturnValue(stableReturn);

        act(() => {
            root.render(createElement(Probe));
        });
        const firstProps = latest?.commandPaletteProps;
        const firstOnCompositionStart = firstProps?.onCompositionStart;
        const firstOnCompositionEnd = firstProps?.onCompositionEnd;
        expect(latest?.activeContextDeps).toBeNull();
        expect(useAppViewStore.getState().isCommandPaletteOpen).toBe(false);

        act(() => {
            root.render(createElement(Probe));
        });
        expect(latest?.commandPaletteProps).toBe(firstProps);
        expect(latest?.commandPaletteProps.onCompositionStart).toBe(firstOnCompositionStart);
        expect(latest?.commandPaletteProps.onCompositionEnd).toBe(firstOnCompositionEnd);
    });

    it('toggles Android manualImmersiveOverride when Electron bridge is absent on Android runtime', async () => {
        mocks.getElectronBridge.mockReturnValue(null);
        mocks.isAndroidRuntime.mockReturnValue(true);

        act(() => {
            root.render(createElement(Probe, { currentView: 'home' }));
        });

        let firstResult = false;
        await act(async () => {
            firstResult = await latest?.getCommandPaletteContextSnapshot().navigation.toggleBrowserFullscreen() ?? false;
        });
        expect(firstResult).toBe(true);
        const afterFirst = useAndroidUiStore.getState().manualImmersiveOverride;
        expect(afterFirst).toBe(true);

        let secondResult = false;
        await act(async () => {
            secondResult = await latest?.getCommandPaletteContextSnapshot().navigation.toggleBrowserFullscreen() ?? false;
        });
        expect(secondResult).toBe(true);
        expect(useAndroidUiStore.getState().manualImmersiveOverride).toBeNull();
    });

    it('uses browser Fullscreen API to enter, exit, and return false on failure when Electron bridge is absent', async () => {
        mocks.getElectronBridge.mockReturnValue(null);
        mocks.isAndroidRuntime.mockReturnValue(false);

        const requestFullscreen = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
        const exitFullscreen = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
        Object.defineProperty(document.documentElement, 'requestFullscreen', {
            value: requestFullscreen,
            configurable: true,
        });
        Object.defineProperty(document, 'exitFullscreen', {
            value: exitFullscreen,
            configurable: true,
        });
        Object.defineProperty(document, 'fullscreenElement', {
            value: null,
            configurable: true,
        });

        act(() => {
            root.render(createElement(Probe));
        });

        // Enter fullscreen when document.fullscreenElement is null
        let entered = false;
        await act(async () => {
            entered = await latest?.getCommandPaletteContextSnapshot().navigation.toggleBrowserFullscreen() ?? false;
        });
        expect(entered).toBe(true);
        expect(requestFullscreen).toHaveBeenCalledTimes(1);
        expect(exitFullscreen).not.toHaveBeenCalled();

        // Exit fullscreen when document.fullscreenElement is present
        Object.defineProperty(document, 'fullscreenElement', {
            value: document.documentElement,
            configurable: true,
        });
        let exited = false;
        await act(async () => {
            exited = await latest?.getCommandPaletteContextSnapshot().navigation.toggleBrowserFullscreen() ?? false;
        });
        expect(exited).toBe(true);
        expect(exitFullscreen).toHaveBeenCalledTimes(1);

        // Return false when fullscreen API rejects
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        exitFullscreen.mockRejectedValueOnce(new Error('fullscreen rejected'));
        let failedResult = true;
        await act(async () => {
            failedResult = await latest?.getCommandPaletteContextSnapshot().navigation.toggleBrowserFullscreen() ?? true;
        });
        expect(failedResult).toBe(false);
    });
});
