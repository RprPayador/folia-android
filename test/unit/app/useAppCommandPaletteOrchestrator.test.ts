// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricSegmentationActions } from '@/components/app/playback/createLyricSegmentationActions';
import type { CommandPaletteContext } from '@/components/command-palette/types';
import type { AppView } from '@/stores/useAppViewStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { useAndroidUiStore } from '@/components/android/androidUiStore';

// test/unit/app/useAppCommandPaletteOrchestrator.test.ts
// 验证命令面板跨子域编排 Hook 的上下文装配、播放控制动作绑定、
// canUseTransitionPerformance 能力查询、FM 选择器与阻塞态控制。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    stemsSupported: false,
    useCommandPalette: vi.fn<(options: { isBlocked: boolean; context: CommandPaletteContext }) => Record<string, unknown>>(),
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
    useCommandPalette: (options: { isBlocked: boolean; context: CommandPaletteContext }) => mocks.useCommandPalette(options),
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

describe('useAppCommandPaletteOrchestrator', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: ReturnType<typeof useAppCommandPaletteOrchestrator> | null;
    const togglePlay = vi.fn();
    const handleNextTrack = vi.fn(() => Promise.resolve());
    const handlePrevTrack = vi.fn();
    const toggleLoop = vi.fn();
    const lyricSegmentationActions: LyricSegmentationActions = {
        save: vi.fn(() => Promise.resolve()),
        reset: vi.fn(() => Promise.resolve()),
    };

    const Probe = ({
        currentView = 'home',
        isSettingsModalOpen = false,
        isPersonalFmModeSupported = false,
        mountFoliumMainWindowHost = false,
    }: {
        currentView?: AppView;
        isSettingsModalOpen?: boolean;
        isPersonalFmModeSupported?: boolean;
        mountFoliumMainWindowHost?: boolean;
    }) => {
        latest = useAppCommandPaletteOrchestrator({
            currentView,
            isSettingsModalOpen,
            isLyricMatchOpen: false,
            hasPendingUnavailableReplacement: false,
            isElectronWindow: true,
            mountFoliumMainWindowHost,
            theme: DEFAULT_THEME,
            isDaylight: false,
            transparentPlayerBackground: false,
            activeProviderId: 'netease',
            audioQuality: 'lossless',
            localSongs: [],
            localLibraryCatalog: { entities: [], assignments: [] } as unknown as Parameters<typeof useAppCommandPaletteOrchestrator>[0]['localLibraryCatalog'],
            currentSong: null,
            displaySong: null,
            lyrics: null,
            playQueue: [],
            isLyricsLoading: false,
            isNowPlayingControlDisabled: false,
            isFoliaSongLiked: () => false,
            starredNavidromeSongIds: new Set(),
            isPersonalFmModeSupported,
            setPersonalFmSelection: vi.fn(() => Promise.resolve()),
            isGeneratingTheme: false,
            themeGenerationSource: 'cover',
            handleToggleDaylight: vi.fn(),
            generateAITheme: vi.fn(() => Promise.resolve({ status: 'generated' as const, applied: true })),
            handleThemeGenerationSourceChange: vi.fn(),
            handleSaveLyricFilterPattern: vi.fn(() => Promise.resolve()),
            toggleTransparentModeWithHandoff: vi.fn(() => Promise.resolve()),
            lyricSegmentationActions,
            navigateToHome: vi.fn(),
            navigateToPlayer: vi.fn(),
            navigateToLattice: vi.fn(),
            navigateToSearch: vi.fn(),
            navigateBackFromPlayer: vi.fn(),
            navigateBackFromLattice: vi.fn(),
            backCollection: vi.fn(),
            closeSearchView: vi.fn(),
            handlePreviewVolume: vi.fn(),
            resumePlayback: vi.fn(() => Promise.resolve()),
            pausePlayback: vi.fn(),
            togglePlay,
            toggleLoop,
            seekMainAudio: vi.fn(),
            handleMonetLyricLineSeek: vi.fn(),
            handleNextTrack,
            handlePrevTrack,
            playSong: vi.fn(() => Promise.resolve()),
            addOnlineSongToQueue: vi.fn(),
            shuffleQueue: vi.fn(),
            clearQueue: vi.fn(),
            applyQueueBatchOperation: vi.fn(() => true),
            removeQueueSong: vi.fn(),
            moveQueueSongToNext: vi.fn(),
            moveQueueSongToEnd: vi.fn(),
            moveQueueSong: vi.fn(),
            saveCurrentQueueAsPlaylist: vi.fn(() => Promise.resolve()),
            persistLastPlaybackCache: vi.fn(() => Promise.resolve()),
            handleChangeReplayGainMode: vi.fn(),
            handleAutoMatchBestLyricForCurrentSong: vi.fn(() => Promise.resolve(true)),
            handleToggleCurrentSongPureMusicMark: vi.fn(() => Promise.resolve(true)),
            handleLike: vi.fn(() => Promise.resolve()),
        });
        return null;
    };

    beforeEach(() => {
        latest = null;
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
        useAndroidUiStore.setState({
            useClassicGrid: false,
            manualImmersiveOverride: null,
        });
        Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
        vi.restoreAllMocks();
    });

    it('exposes canUseTransitionPerformance from transitionCapabilities and wires playback actions into context', () => {
        mocks.stemsSupported = true;

        act(() => {
            root.render(createElement(Probe));
        });

        expect(latest?.canUseTransitionPerformance()).toBe(true);
        expect(latest?.commandPaletteContext.settings.canUseTransitionPerformance()).toBe(true);

        mocks.stemsSupported = false;
        expect(latest?.canUseTransitionPerformance()).toBe(false);

        latest?.commandPaletteContext.playback.togglePlay();
        latest?.commandPaletteContext.playback.next();
        latest?.commandPaletteContext.playback.prev();
        latest?.commandPaletteContext.playback.toggleLoop();

        expect(togglePlay).toHaveBeenCalledTimes(1);
        expect(handleNextTrack).toHaveBeenCalledTimes(1);
        expect(handlePrevTrack).toHaveBeenCalledTimes(1);
        expect(toggleLoop).toHaveBeenCalledTimes(1);
    });

    it('gates command palette blocking state, FM mode picker, window actions, and Folium host actions', async () => {
        act(() => {
            root.render(createElement(Probe, {
                isSettingsModalOpen: true,
                isPersonalFmModeSupported: true,
                mountFoliumMainWindowHost: true,
            }));
        });

        expect(mocks.useCommandPalette).toHaveBeenLastCalledWith(expect.objectContaining({
            isBlocked: true,
        }));
        expect(latest?.handleOpenFmModePicker).toBeTypeOf('function');
        latest?.handleOpenFmModePicker?.();
        expect(mocks.openCommandById).toHaveBeenCalledTimes(1);

        expect(latest?.foliumHostActions).not.toBeNull();

        await act(async () => {
            const toggledAlwaysOnTop = await latest?.commandPaletteContext.navigation.toggleMainWindowAlwaysOnTop();
            const toggledFullscreen = await latest?.commandPaletteContext.navigation.toggleBrowserFullscreen();
            expect(toggledAlwaysOnTop).toBe(true);
            expect(toggledFullscreen).toBe(true);
        });

        expect(mocks.getMainWindowAlwaysOnTop).toHaveBeenCalledTimes(1);
        expect(mocks.setMainWindowAlwaysOnTop).toHaveBeenCalledWith(true);
        expect(mocks.toggleFullscreenWindow).toHaveBeenCalledTimes(1);
    });

    it('toggles Android manualImmersiveOverride when Electron bridge is absent on Android runtime', async () => {
        mocks.getElectronBridge.mockReturnValue(null);
        mocks.isAndroidRuntime.mockReturnValue(true);

        act(() => {
            root.render(createElement(Probe, { currentView: 'home' }));
        });

        let firstResult = false;
        await act(async () => {
            firstResult = await latest?.commandPaletteContext.navigation.toggleBrowserFullscreen() ?? false;
        });
        expect(firstResult).toBe(true);
        const afterFirst = useAndroidUiStore.getState().manualImmersiveOverride;
        expect(afterFirst).toBe(true);

        let secondResult = false;
        await act(async () => {
            secondResult = await latest?.commandPaletteContext.navigation.toggleBrowserFullscreen() ?? false;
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
            entered = await latest?.commandPaletteContext.navigation.toggleBrowserFullscreen() ?? false;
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
            exited = await latest?.commandPaletteContext.navigation.toggleBrowserFullscreen() ?? false;
        });
        expect(exited).toBe(true);
        expect(exitFullscreen).toHaveBeenCalledTimes(1);

        // Return false when fullscreen API rejects
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        exitFullscreen.mockRejectedValueOnce(new Error('fullscreen rejected'));
        let failedResult = true;
        await act(async () => {
            failedResult = await latest?.commandPaletteContext.navigation.toggleBrowserFullscreen() ?? true;
        });
        expect(failedResult).toBe(false);
    });
});
