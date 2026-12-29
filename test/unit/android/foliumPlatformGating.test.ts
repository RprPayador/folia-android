// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Theme } from '../../../src/types';
import { isAndroidRuntime } from '../../../src/platform/runtime';
import { isModsBridgeAvailable } from '../../../src/mods/ipc';
import { shouldMountFoliumMainWindowHost } from '../../../src/mods/runtime/FoliumMainWindowHost';
import type { FoliumAppActions } from '../../../src/mods/runtime/hostActions';
import { builtinSourcesSettled } from '../../../src/services/onlineMusic/sourceReadiness';

// test/unit/android/foliumPlatformGating.test.ts
// Verifies runtime Folium platform gating across bootstrap, mainWindowStart, FoliumMainWindowHost,
// useFoliumHostBridge, AppDialogs (PerfCheckOffer), and AppOverlays (HifiSignalPathPanel).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setNativeAndroid = (enabled: boolean) => {
    const win = window as unknown as { Capacitor?: unknown };
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        delete win.Capacitor;
    }
};

const setModsBridge = (enabled: boolean) => {
    const win = window as unknown as { electron?: Record<string, unknown> };
    if (enabled) {
        win.electron = {
            mods: {
                pushRuntimeSnapshot: vi.fn(async () => {}),
            },
        };
    } else {
        delete win.electron;
    }
};

const flushMicrotasks = async (turns = 6): Promise<void> => {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
    }
};

const createDummyActions = (): FoliumAppActions => ({
    play: vi.fn(),
    pause: vi.fn(),
    toggle: vi.fn(),
    seek: vi.fn(),
    seekToLyricTime: vi.fn(),
    next: vi.fn(),
    previous: vi.fn(),
    playSong: vi.fn(),
    playQueueSong: vi.fn(),
    enqueue: vi.fn(),
    navigateToPlayer: vi.fn(),
    navigateToHome: vi.fn(),
    navigateBackFromPlayer: vi.fn(),
    navigateBackFromLattice: vi.fn(),
    backCollection: vi.fn(),
    closeSearchView: vi.fn(),
    shuffleQueue: vi.fn(),
    toggleLike: vi.fn(),
    openVolume: vi.fn(),
    isLiked: false,
    controlsDisabled: false,
    isLyricsLoading: false,
    persistQueue: vi.fn(async () => {}),
    refreshQueuePrefetch: vi.fn(),
});

const BOOTSTRAP_MOCK_MODULES = [
    '../../../src/i18n/config',
    '../../../src/index.css',
    '../../../src/stores/useMotionSettingsStore',
    '../../../src/components/AppSplashGate',
    '../../../src/components/RootErrorBoundary',
    '../../../src/components/MotionConfigRoot',
    '../../../src/services/localCoverRuntime',
    '../../../src/components/app/home/foliumHomePageDismissal',
    '../../../src/library/app/installLibrarySuiteChromeCommands',
    '../../../src/components/command-palette/providerSearchCommandsInstaller',
    '../../../src/components/command-palette/sourceSwitchCommandsInstaller',
    '../../../src/components/command-palette/songNoteTagCommandsInstaller',
    '../../../src/mods/ipc',
    '../../../src/services/onlineMusic/web',
    '../../../src/mods/runtime/mainWindowStart',
    '../../../src/utils/nativeDragGuard',
    '../../../src/components/visualizer/prewarmVisualizers',
    '../../../src/services/navidromeServerPreset',
    '../../../src/services/navidromeService',
    '../../../src/stores/useLibraryStore',
    '../../../src/services/uiZoomRuntime',
    '../../../src/utils/startupRecovery',
    '../../../src/utils/appSurface',
    '../../../src/App',
    'react-dom/client',
] as const;

describe('src/bootstrap.tsx bootFolium platform gating', () => {
    const roots: Root[] = [];
    const containers: HTMLDivElement[] = [];

    afterEach(async () => {
        for (const root of roots.splice(0)) {
            await act(async () => {
                root.unmount();
            });
        }
        for (const container of containers.splice(0)) {
            container.remove();
        }
        document.body.innerHTML = '';
        for (const modulePath of BOOTSTRAP_MOCK_MODULES) {
            vi.doUnmock(modulePath);
        }
        vi.resetModules();
        vi.clearAllMocks();
    });

    const runBootstrapWithModsBridge = async (hasModsBridge: boolean) => {
        vi.resetModules();
        const rootEl = document.createElement('div');
        rootEl.id = 'root';
        document.body.appendChild(rootEl);
        containers.push(rootEl);

        const installFoliumHomePageDismissal = vi.fn();
        const startFoliumForMainWindow = vi.fn(async () => undefined);
        const registerWebSources = vi.fn();
        const renderSpy = vi.fn();

        vi.doMock('../../../src/i18n/config', () => ({}));
        vi.doMock('../../../src/index.css', () => ({}));
        vi.doMock('../../../src/stores/useMotionSettingsStore', () => ({}));
        vi.doMock('../../../src/components/AppSplashGate', () => ({
            default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        }));
        vi.doMock('../../../src/components/RootErrorBoundary', () => ({
            default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        }));
        vi.doMock('../../../src/components/MotionConfigRoot', () => ({
            MotionConfigRoot: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        }));
        vi.doMock('../../../src/services/localCoverRuntime', () => ({ initializeLocalCoverRuntime: vi.fn() }));
        vi.doMock('../../../src/components/app/home/foliumHomePageDismissal', () => ({ installFoliumHomePageDismissal }));
        vi.doMock('../../../src/library/app/installLibrarySuiteChromeCommands', () => ({ installLibrarySuiteChromeCommands: vi.fn() }));
        vi.doMock('../../../src/components/command-palette/providerSearchCommandsInstaller', () => ({ installProviderSearchCommands: vi.fn() }));
        vi.doMock('../../../src/components/command-palette/sourceSwitchCommandsInstaller', () => ({ installSourceSwitchCommands: vi.fn() }));
        vi.doMock('../../../src/components/command-palette/songNoteTagCommandsInstaller', () => ({ installSongNoteTagCommands: vi.fn() }));
        vi.doMock('../../../src/mods/ipc', () => ({ isModsBridgeAvailable: () => hasModsBridge }));
        vi.doMock('../../../src/services/onlineMusic/web', () => ({ registerWebSources }));
        vi.doMock('../../../src/mods/runtime/mainWindowStart', () => ({
            noteFoliumFirstScreenMounted: vi.fn(),
            startFoliumForMainWindow,
        }));
        vi.doMock('../../../src/utils/nativeDragGuard', () => ({ installNativeDragGuard: vi.fn() }));
        vi.doMock('../../../src/components/visualizer/prewarmVisualizers', () => ({
            prewarmSavedVisualizer: vi.fn(),
            prewarmVisualizersWhenIdle: vi.fn(),
        }));
        vi.doMock('../../../src/services/navidromeServerPreset', () => ({
            bootNavidromeServerPreset: vi.fn(async () => 'skipped'),
        }));
        vi.doMock('../../../src/services/navidromeService', () => ({ isNavidromeEnabled: () => false }));
        vi.doMock('../../../src/stores/useLibraryStore', () => ({ setNavidromeEnabledState: vi.fn() }));
        vi.doMock('../../../src/services/uiZoomRuntime', () => ({ installUiZoom: vi.fn() }));
        vi.doMock('../../../src/utils/startupRecovery', () => ({
            runStartupStep: (_scope: string, _label: string, step: () => void) => {
                step();
                return true;
            },
        }));
        vi.doMock('../../../src/utils/appSurface', () => ({
            isMainAppSurface: true,
            isObsBrowserSourceSurface: false,
            isPerfCheckSurface: false,
            isRemoteControlSurface: false,
            obsSourceKind: null,
        }));
        vi.doMock('../../../src/App', () => ({
            default: () => React.createElement('div', { 'data-testid': 'main-app' }),
        }));
        vi.doMock('react-dom/client', () => ({
            default: {
                createRoot: () => ({ render: renderSpy }),
            },
        }));

        await import('../../../src/bootstrap');
        await new Promise((resolve) => setTimeout(resolve, 0));
        await flushMicrotasks();

        return {
            installFoliumHomePageDismissal,
            startFoliumForMainWindow,
            registerWebSources,
            renderSpy,
        };
    };

    it('skips installFoliumHomePageDismissal and startFoliumForMainWindow when mods bridge is unavailable (Android/Web)', async () => {
        const result = await runBootstrapWithModsBridge(false);

        expect(result.registerWebSources).toHaveBeenCalledTimes(1);
        expect(result.installFoliumHomePageDismissal).not.toHaveBeenCalled();
        expect(result.startFoliumForMainWindow).not.toHaveBeenCalled();
        expect(result.renderSpy).toHaveBeenCalledTimes(1);
    });

    it('invokes installFoliumHomePageDismissal and startFoliumForMainWindow on Desktop Electron with mods bridge', async () => {
        const result = await runBootstrapWithModsBridge(true);

        expect(result.registerWebSources).not.toHaveBeenCalled();
        expect(result.installFoliumHomePageDismissal).toHaveBeenCalledTimes(1);
        expect(result.startFoliumForMainWindow).toHaveBeenCalledTimes(1);
        expect(result.startFoliumForMainWindow).toHaveBeenCalledWith({ firstScreenWaitMs: 1500 });
        expect(result.renderSpy).toHaveBeenCalledTimes(1);
    });
});

const MAIN_WINDOW_START_MOCK_MODULES = [
    '../../../src/mods/runtime/clientLoader',
    '../../../src/mods/runtime/sourceStatesSync',
    '../../../src/mods/runtime/sourceSwitches',
    '../../../src/mods/folium/shared',
    '../../../src/mods/folium/registries/commandPaletteSync',
    '../../../src/mods/runtime/faultNotice',
    '../../../src/mods/runtime/hostEvents',
    '../../../src/mods/runtime/hostAccount',
    '../../../src/mods/runtime/omni/hostOmni',
    '../../../src/mods/runtime/equalizer/hostEqualizer',
    '../../../src/mods/runtime/visualizer/hostVisualizer',
    '../../../src/mods/runtime/theme/hostTheme',
    '../../../src/mods/runtime/missingEntries',
    '../../../src/mods/market/useModMarketStore',
    '../../../src/stores/useDesktopSettingsStore',
] as const;

describe('startFoliumForMainWindow defense-in-depth early return', () => {
    afterEach(() => {
        setModsBridge(false);
        for (const modulePath of MAIN_WINDOW_START_MOCK_MODULES) {
            vi.doUnmock(modulePath);
        }
        vi.resetModules();
        vi.clearAllMocks();
    });

    it('returns early without invoking host installers or mod update checks when window.electron.mods is absent', async () => {
        setModsBridge(false);
        vi.resetModules();

        const installCommandPaletteSync = vi.fn();
        const installHostEvents = vi.fn();
        const installHostAccount = vi.fn();
        const initFoliumClients = vi.fn(async () => undefined);
        const startModUpdateCheck = vi.fn();

        vi.doMock('../../../src/mods/runtime/clientLoader', () => ({
            foliumSourceClientsSettled: vi.fn(async () => undefined),
            initFoliumClients,
            onFoliumClientStarted: vi.fn(),
        }));
        vi.doMock('../../../src/mods/runtime/sourceStatesSync', () => ({
            installFoliumSourceStatesSync: vi.fn(async () => false),
        }));
        vi.doMock('../../../src/mods/runtime/sourceSwitches', () => ({
            installDefaultSourcePlaybackStop: vi.fn(),
            installSourcesStoppingListener: vi.fn(),
        }));
        vi.doMock('../../../src/mods/folium/shared', () => ({
            FOLIUM_SHARED_LIMITS: { source: { start: { firstScreenMs: 3000 } } },
        }));
        vi.doMock('../../../src/mods/folium/registries/commandPaletteSync', () => ({
            installFoliumCommandPaletteSync: installCommandPaletteSync,
        }));
        vi.doMock('../../../src/mods/runtime/faultNotice', () => ({
            installFoliumFaultNotice: vi.fn(),
        }));
        vi.doMock('../../../src/mods/runtime/hostEvents', () => ({
            installFoliumHostEvents: installHostEvents,
        }));
        vi.doMock('../../../src/mods/runtime/hostAccount', () => ({
            installFoliumHostAccount: installHostAccount,
        }));
        vi.doMock('../../../src/mods/runtime/omni/hostOmni', () => ({
            installFoliumHostOmni: vi.fn(),
        }));
        vi.doMock('../../../src/mods/runtime/equalizer/hostEqualizer', () => ({
            installFoliumHostEqualizer: vi.fn(),
        }));
        vi.doMock('../../../src/mods/runtime/visualizer/hostVisualizer', () => ({
            installFoliumHostVisualizer: vi.fn(),
        }));
        vi.doMock('../../../src/mods/runtime/theme/hostTheme', () => ({
            installFoliumHostTheme: vi.fn(),
        }));
        vi.doMock('../../../src/mods/runtime/missingEntries', () => ({
            restoreSavedFoliumSelections: vi.fn(),
        }));
        vi.doMock('../../../src/mods/market/useModMarketStore', () => ({
            startModUpdateCheck,
        }));
        vi.doMock('../../../src/stores/useDesktopSettingsStore', () => ({
            useDesktopSettingsStore: { getState: () => ({ modSystemEnabled: false }) },
        }));

        const { startFoliumForMainWindow } = await import('../../../src/mods/runtime/mainWindowStart');
        await startFoliumForMainWindow({ firstScreenWaitMs: 1500 });

        expect(installCommandPaletteSync).not.toHaveBeenCalled();
        expect(installHostEvents).not.toHaveBeenCalled();
        expect(installHostAccount).not.toHaveBeenCalled();
        expect(initFoliumClients).not.toHaveBeenCalled();
        expect(startModUpdateCheck).not.toHaveBeenCalled();
        await expect(builtinSourcesSettled()).resolves.toBeUndefined();
    }, 15_000);
});

describe('FoliumMainWindowHost and useFoliumHostBridge isolation', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        setNativeAndroid(false);
        setModsBridge(false);
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        setNativeAndroid(false);
        setModsBridge(false);
        vi.restoreAllMocks();
    });

    it('mounts FoliumMainWindowHost strictly when non-Android and mods bridge is available', () => {
        expect(shouldMountFoliumMainWindowHost(false, true)).toBe(true);
        expect(shouldMountFoliumMainWindowHost(false, false)).toBe(false);
        expect(shouldMountFoliumMainWindowHost(true, false)).toBe(false);
        expect(shouldMountFoliumMainWindowHost(true, true)).toBe(false);
    });

    it('does not subscribe to currentTime on Android even if useFoliumHostBridge is invoked directly', async () => {
        setNativeAndroid(true);
        const { currentTime: activeCurrentTime } = await import('../../../src/stores/motionSignals');
        const onSpy = vi.spyOn(activeCurrentTime, 'on');
        const { useFoliumHostBridge } = await import('../../../src/mods/runtime/hostBridge');

        const Probe: React.FC = () => {
            useFoliumHostBridge({ animationIntensity: 'standard' } as unknown as Theme, false);
            return null;
        };

        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(Probe));
        });

        expect(onSpy).not.toHaveBeenCalled();
    });

    it('mounts FoliumMainWindowHost and subscribes to currentTime on Desktop Electron with mods bridge', async () => {
        setNativeAndroid(false);
        setModsBridge(true);
        const { currentTime: activeCurrentTime } = await import('../../../src/stores/motionSignals');
        const onSpy = vi.spyOn(activeCurrentTime, 'on');
        const { default: FoliumMainWindowHost } = await import('../../../src/mods/runtime/FoliumMainWindowHost');
        const actions = createDummyActions();

        const Harness: React.FC = () => {
            if (!shouldMountFoliumMainWindowHost(isAndroidRuntime(), isModsBridgeAvailable())) {
                return null;
            }
            return React.createElement(FoliumMainWindowHost, {
                theme: { animationIntensity: 'standard' } as unknown as Theme,
                isDaylight: false,
                setTheme: vi.fn(),
                actions,
            });
        };

        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(Harness));
        });

        expect(onSpy).toHaveBeenCalledWith('change', expect.any(Function));
    });
});

describe('AppDialogs (PerfCheckOffer) and AppOverlays (HifiSignalPathPanel) Android gating', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        setNativeAndroid(false);
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        setNativeAndroid(false);
        vi.doUnmock('../../../src/components/perfCheck/PerfCheckOffer');
        vi.doUnmock('../../../src/components/modal/SettingsModal');
        vi.doUnmock('../../../src/components/modal/lyric-match/LyricMatchDialog');
        vi.doUnmock('../../../src/components/modal/UnavailableReplacementDialog');
        vi.doUnmock('../../../src/components/shared/ConfirmDialog');
        vi.doUnmock('../../../src/components/hifi/HifiSignalPathPanel');
        vi.doUnmock('../../../src/components/FloatingPlayerControls');
        vi.doUnmock('../../../src/components/app/search/SearchWorkspace');
        vi.doUnmock('../../../src/components/app/overlays/DevDebugOverlayHost');
        vi.doUnmock('../../../src/components/debug/MemoryMonitorWindow');
        vi.doUnmock('../../../src/components/app/overlays/NowPlayingToast');
        vi.resetModules();
        vi.clearAllMocks();
    });

    it('omits PerfCheckOffer on Android and mounts it on Desktop/Web in AppDialogs', async () => {
        vi.resetModules();
        const perfCheckRender = vi.fn();

        vi.doMock('../../../src/components/perfCheck/PerfCheckOffer', () => ({
            default: () => {
                perfCheckRender();
                return React.createElement('div', { 'data-testid': 'perf-check-offer-mock' });
            },
        }));
        vi.doMock('../../../src/components/modal/SettingsModal', () => ({ default: () => null }));
        vi.doMock('../../../src/components/modal/lyric-match/LyricMatchDialog', () => ({ default: () => null }));
        vi.doMock('../../../src/components/modal/UnavailableReplacementDialog', () => ({ default: () => null }));
        vi.doMock('../../../src/components/shared/ConfirmDialog', () => ({ default: () => null }));

        const { default: AppDialogs } = await import('../../../src/components/app/dialogs/AppDialogs');
        const emptyModel = {
            statusToast: null,
            lyricMatchDialog: null,
            unavailableReplacementDialog: null,
            settingsDialog: null,
            wallpaperEntryConfirmDialog: null,
        };

        // Android: must not mount PerfCheckOffer.
        setNativeAndroid(true);
        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(AppDialogs, { model: emptyModel }));
        });
        await flushMicrotasks();
        expect(perfCheckRender).not.toHaveBeenCalled();
        expect(container!.querySelector('[data-testid="perf-check-offer-mock"]')).toBeNull();

        await act(async () => {
            root!.unmount();
        });

        // Desktop/Web: mounts PerfCheckOffer.
        setNativeAndroid(false);
        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(AppDialogs, { model: emptyModel }));
        });
        await flushMicrotasks();
        expect(perfCheckRender).toHaveBeenCalledTimes(1);
        expect(container!.querySelector('[data-testid="perf-check-offer-mock"]')).not.toBeNull();
    });

    it('omits HifiSignalPathPanel on Android and mounts it on Desktop/Web in AppOverlays', async () => {
        vi.resetModules();
        const hifiPanelRender = vi.fn();

        vi.doMock('../../../src/components/hifi/HifiSignalPathPanel', () => ({
            default: () => {
                hifiPanelRender();
                return React.createElement('div', { 'data-testid': 'hifi-signal-path-panel-mock' });
            },
        }));
        vi.doMock('../../../src/components/FloatingPlayerControls', () => ({ default: () => null }));
        vi.doMock('../../../src/components/app/search/SearchWorkspace', () => ({ default: () => null }));
        vi.doMock('../../../src/components/app/overlays/DevDebugOverlayHost', () => ({ default: () => null }));
        vi.doMock('../../../src/components/debug/MemoryMonitorWindow', () => ({ default: () => null }));
        vi.doMock('../../../src/components/app/overlays/NowPlayingToast', () => ({ default: () => null }));

        const { default: AppOverlays } = await import('../../../src/components/app/overlays/AppOverlays');
        const emptyModel = {
            searchOverlay: null,
            debugOverlay: null,
            memoryMonitor: null,
            floatingControls: null,
            nowPlayingToast: null,
        };

        // Android: must not mount HifiSignalPathPanel.
        setNativeAndroid(true);
        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(AppOverlays, { model: emptyModel }));
        });
        expect(hifiPanelRender).not.toHaveBeenCalled();
        expect(container!.querySelector('[data-testid="hifi-signal-path-panel-mock"]')).toBeNull();

        await act(async () => {
            root!.unmount();
        });

        // Desktop/Web: mounts HifiSignalPathPanel.
        setNativeAndroid(false);
        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(AppOverlays, { model: emptyModel }));
        });
        expect(hifiPanelRender).toHaveBeenCalledTimes(1);
        expect(container!.querySelector('[data-testid="hifi-signal-path-panel-mock"]')).not.toBeNull();
    });
});
