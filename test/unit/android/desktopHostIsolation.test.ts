// @vitest-environment jsdom
import React, { act, lazy, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAndroidApp } from '../../../src/utils/androidRuntime';
import {
    createEmptyLyricApiStatus,
    createEmptyObsBrowserSourceStatus,
    resolveInitialWindowPlaybackHandoffStatus,
    shouldMountDesktopElectronHost,
    type DesktopElectronHostProps,
    type DesktopObsBridgeState,
} from '../../../src/components/app/desktop/desktopHostGate';
import { PlayerState } from '../../../src/types';
import type { LyricApiStatus } from '../../../src/types/lyricApi';
import type { ObsBrowserSourceStatus } from '../../../src/types/obsBrowserSource';
import type { WindowPlaybackHandoffRestoreStatus } from '../../../src/components/app/playback/restore/useElectronWindowPlaybackHandoff';

// Verifies DesktopElectronHost conditional gating and isolation across Android, Web, and Electron runtimes.

const hookSpies = vi.hoisted(() => ({
    useElectronDisplaySleepBlocker: vi.fn(),
    useMacWallpaperHitRegions: vi.fn(),
    useElectronWindowChrome: vi.fn(),
    useElectronWindowPlaybackHandoff: vi.fn(),
    useHifiPlaybackBridge: vi.fn(),
    useHifiMpris: vi.fn(),
    useHifiMediaSessionKeepAlive: vi.fn(),
    useHifiWebRouteNotice: vi.fn(),
    useElectronVideoExportController: vi.fn(),
    useStagePlayerSearchBridge: vi.fn(),
    useElectronPlaybackBridge: vi.fn(),
    useRemoteQueueCommands: vi.fn(),
    useObsBrowserSourcePublisher: vi.fn(),
    useLyricApiPublisher: vi.fn(),
    legacyModelsPromptRender: vi.fn(),
}));

const toggleTransparentSpy = vi.hoisted(() => vi.fn(async () => {}));
const publishStageUpdateSpy = vi.hoisted(() => vi.fn(async () => null));
const refreshObsStatusSpy = vi.hoisted(() => vi.fn<() => Promise<ObsBrowserSourceStatus>>(async () => ({
    enabled: true,
    port: 32123,
    token: 'tok',
    url: 'http://127.0.0.1:32123',
    clientCount: 1,
})));
const setLyricApiEnabledSpy = vi.hoisted(() => vi.fn<(enabled: boolean) => Promise<LyricApiStatus>>(async (enabled) => ({
    enabled,
    running: enabled,
    port: 32109,
    url: enabled ? 'http://127.0.0.1:32109' : null,
    error: null,
})));

vi.mock('../../../src/hooks/useElectronDisplaySleepBlocker', () => ({
    useElectronDisplaySleepBlocker: (...args: unknown[]) => hookSpies.useElectronDisplaySleepBlocker(...args),
}));

vi.mock('../../../src/hooks/useMacWallpaperHitRegions', () => ({
    useMacWallpaperHitRegions: (...args: unknown[]) => hookSpies.useMacWallpaperHitRegions(...args),
}));

vi.mock('../../../src/hooks/useElectronWindowChrome', () => ({
    useElectronWindowChrome: (...args: unknown[]) => hookSpies.useElectronWindowChrome(...args),
}));

vi.mock('../../../src/components/app/playback/restore/useElectronWindowPlaybackHandoff', () => ({
    useElectronWindowPlaybackHandoff: (...args: unknown[]) => {
        hookSpies.useElectronWindowPlaybackHandoff(...args);
        return {
            restoreStatus: 'restored' as WindowPlaybackHandoffRestoreStatus,
            toggleTransparentModeWithHandoff: toggleTransparentSpy,
        };
    },
}));

vi.mock('../../../src/components/hifi/useHifiPlaybackBridge', () => ({
    useHifiPlaybackBridge: (...args: unknown[]) => hookSpies.useHifiPlaybackBridge(...args),
}));

vi.mock('../../../src/components/hifi/useHifiMpris', () => ({
    useHifiMpris: (...args: unknown[]) => hookSpies.useHifiMpris(...args),
}));

vi.mock('../../../src/components/hifi/useHifiMediaSessionKeepAlive', () => ({
    useHifiMediaSessionKeepAlive: (...args: unknown[]) => hookSpies.useHifiMediaSessionKeepAlive(...args),
}));

vi.mock('../../../src/components/hifi/useHifiWebRouteNotice', () => ({
    useHifiWebRouteNotice: (...args: unknown[]) => hookSpies.useHifiWebRouteNotice(...args),
}));

vi.mock('../../../src/hooks/useElectronVideoExportController', () => ({
    useElectronVideoExportController: (...args: unknown[]) => {
        hookSpies.useElectronVideoExportController(...args);
        return {
            exportState: {
                status: 'idle',
                kind: 'window',
                presetId: null,
                progress: 0,
                elapsed: 0,
                duration: 0,
                countdown: null,
                filePath: null,
                error: null,
            },
            handleExportCommand: vi.fn(() => false),
        };
    },
}));

vi.mock('../../../src/components/app/stage/useStagePlayerSearchBridge', () => ({
    useStagePlayerSearchBridge: (...args: unknown[]) => hookSpies.useStagePlayerSearchBridge(...args),
}));

vi.mock('../../../src/components/app/playback/bridges/useElectronPlaybackBridge', () => ({
    useElectronPlaybackBridge: (...args: unknown[]) => {
        hookSpies.useElectronPlaybackBridge(...args);
        return {
            publishStagePlayerPlaybackUpdate: publishStageUpdateSpy,
        };
    },
}));

vi.mock('../../../src/components/app/playback/bridges/useRemoteQueueCommands', () => ({
    useRemoteQueueCommands: (...args: unknown[]) => hookSpies.useRemoteQueueCommands(...args),
}));

vi.mock('../../../src/hooks/useObsBrowserSourcePublisher', () => ({
    useObsBrowserSourcePublisher: (...args: unknown[]) => {
        hookSpies.useObsBrowserSourcePublisher(...args);
        return {
            obsBrowserSourceStatus: {
                enabled: true,
                port: 32123,
                token: 'tok',
                url: 'http://127.0.0.1:32123',
                clientCount: 1,
            },
            isObsBrowserSourceRendering: true,
            refreshObsBrowserSourceStatus: refreshObsStatusSpy,
        };
    },
}));

vi.mock('../../../src/hooks/useLyricApiPublisher', () => ({
    useLyricApiPublisher: (...args: unknown[]) => {
        hookSpies.useLyricApiPublisher(...args);
        return {
            lyricApiStatus: {
                enabled: true,
                running: true,
                port: 32109,
                url: 'http://127.0.0.1:32109',
                error: null,
            },
            setLyricApiEnabled: setLyricApiEnabledSpy,
        };
    },
}));

vi.mock('../../../src/components/modal/LegacyModelsPrompt', () => ({
    default: () => {
        hookSpies.legacyModelsPromptRender();
        return React.createElement('div', { 'data-testid': 'legacy-models-prompt-mock' });
    },
}));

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

const setElectronBridge = (bridge: Record<string, unknown> | null) => {
    const win = window as unknown as { electron?: Record<string, unknown> };
    if (bridge) {
        win.electron = bridge;
    } else {
        delete win.electron;
    }
};

const createHostProps = (
    overrides: Partial<DesktopElectronHostProps> = {},
): DesktopElectronHostProps => ({
    isElectronWindow: true,
    isDaylight: false,
    automixEnabled: true,
    transitionMode: 'automix',
    preventDisplaySleepDuringPlayback: false,
    isPlaying: false,
    wallpaperMode: false,
    audioRef: { current: null },
    getDisplayAudioElement: () => null,
    mainPlaybackSnapshotRef: { current: null },
    stageStatus: null,
    stageSource: null,
    stageLyricsClockRef: { current: { startTimeSec: 0, endTimeSec: 0, baseTimeSec: 0, startedAtMs: null } },
    nowPlayingTrack: null,
    nowPlayingLyricPayload: null,
    nowPlayingPaused: true,
    nowPlayingProgressMs: 0,
    nowPlayingProgressQuality: 'coarse',
    getNowPlayingDisplayTime: () => 0,
    restoreStagePlaybackHandoff: async () => {},
    setLyrics: () => {},
    setIsLyricsLoading: () => {},
    blobUrlRef: { current: null },
    shouldAutoPlayRef: { current: false },
    pendingResumeTimeRef: { current: null },
    lastAudioRecoverySourceRef: { current: null },
    currentOnlineAudioUrlFetchedAtRef: { current: null },
    applyTransparentPlayerBackground: vi.fn(),
    restoreCachedThemeForSong: async () => null,
    persistLastPlaybackCache: async () => {},
    navigateToPlayer: () => {},
    pausePlayback: () => {},
    resumePlayback: async () => {},
    handleNextTrack: () => {},
    playSong: (async () => {}) as unknown as DesktopElectronHostProps['playSong'],
    isLyricsLoading: false,
    effectiveLoopMode: 'off',
    isFmMode: false,
    mediaSessionOptions: {} as DesktopElectronHostProps['mediaSessionOptions'],
    playerChromeVisibilityMode: 'auto-hide',
    onRemotePlayerChromeVisibilityModeCycle: () => {},
    onRemotePlayerChromeVisibilityModeSet: () => {},
    isNowPlayingControlDisabledRef: { current: false },
    isNowPlayingStageActive: false,
    mediaSessionPlayRef: { current: async () => {} },
    mediaSessionPauseRef: { current: () => {} },
    mediaSessionPrevRef: { current: () => {} },
    mediaSessionNextRef: { current: () => {} },
    getSyntheticStageLyricsTime: () => 0,
    syncStageLyricsClock: () => {},
    taskbarHasTrackRef: { current: false },
    taskbarPlayerStateRef: { current: PlayerState.PAUSED },
    effectiveLyricTimelineOffsetMs: 0,
    onExternalPlayRequest: async () => {},
    onRemoteCycleLoopMode: () => {},
    onRemoteTransitionSeek: () => false,
    isTrackTransitionAudible: () => false,
    isLiked: false,
    onLike: () => {},
    remoteQueueActions: {} as DesktopElectronHostProps['remoteQueueActions'],
    playQueue: [],
    displayCoverUrl: null,
    visualizerTheme: {} as DesktopElectronHostProps['visualizerTheme'],
    visualizerSubtitleTheme: {} as DesktopElectronHostProps['visualizerSubtitleTheme'],
    shouldHidePlayerTranslationSubtitle: false,
    visualizerGeometrySeed: 'seed',
    lyrics: null,
    audioSrc: null,
    onWindowPlaybackHandoffRestoreStatusChange: vi.fn(),
    toggleTransparentModeWithHandoffRef: { current: async () => {} },
    publishStagePlayerPlaybackUpdateRef: { current: async () => {} },
    onObsBridgeStateChange: vi.fn(),
    refreshObsBrowserSourceStatusRef: { current: async () => createEmptyObsBrowserSourceStatus() },
    onLyricApiStatusChange: vi.fn(),
    setLyricApiEnabledRef: { current: async () => createEmptyLyricApiStatus() },
    ...overrides,
});

describe('DesktopElectronHost runtime gating & isolation', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        vi.clearAllMocks();
        setNativeAndroid(false);
        setElectronBridge(null);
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
        setElectronBridge(null);
    });

    it('gates DesktopElectronHost strictly to non-Android Electron windows', () => {
        expect(shouldMountDesktopElectronHost(false, true)).toBe(true);
        expect(shouldMountDesktopElectronHost(false, false)).toBe(false);
        expect(shouldMountDesktopElectronHost(true, false)).toBe(false);
        expect(shouldMountDesktopElectronHost(true, true)).toBe(false);
    });

    it('resolves initial window playback handoff status without blocking Android or Web', () => {
        setElectronBridge({ consumeWindowPlaybackHandoff: vi.fn() });
        expect(resolveInitialWindowPlaybackHandoffStatus(false)).toBe('none');
        expect(resolveInitialWindowPlaybackHandoffStatus(true)).toBe('checking');

        setElectronBridge({});
        expect(resolveInitialWindowPlaybackHandoffStatus(true)).toBe('none');
    });

    it('returns safe disabled defaults for OBS and Lyric API status', () => {
        expect(createEmptyObsBrowserSourceStatus()).toEqual({
            enabled: false,
            port: 0,
            token: null,
            url: null,
            clientCount: 0,
        });
        expect(createEmptyLyricApiStatus()).toEqual({
            enabled: false,
            running: false,
            port: 32109,
            url: null,
            error: null,
        });
    });

    it('never loads or invokes Electron/OBS/HiFi hooks on Android native runtime', async () => {
        setNativeAndroid(true);
        const setAutomixEnabled = vi.fn();
        // Even if a stray window.electron object exists, Android runtime must stay isolated.
        setElectronBridge({ setAutomixEnabled });

        const loaderSpy = vi.fn(() => import('../../../src/components/app/desktop/DesktopElectronHost'));
        const LazyDesktopHost = lazy(loaderSpy);
        const hostProps = createHostProps({ isElectronWindow: true });

        const Harness = () => {
            const mountDesktop = shouldMountDesktopElectronHost(isAndroidApp(), true);
            if (!mountDesktop) {
                return React.createElement('div', { 'data-testid': 'android-no-desktop-host' });
            }
            return React.createElement(
                Suspense,
                { fallback: null },
                React.createElement(LazyDesktopHost, hostProps),
            );
        };

        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(Harness));
        });

        expect(container!.querySelector('[data-testid="android-no-desktop-host"]')).not.toBeNull();
        expect(loaderSpy).not.toHaveBeenCalled();
        expect(setAutomixEnabled).not.toHaveBeenCalled();
        for (const spy of Object.values(hookSpies)) {
            expect(spy).not.toHaveBeenCalled();
        }
    });

    it('does not load DesktopElectronHost on plain Web runtime without window.electron', async () => {
        setNativeAndroid(false);
        setElectronBridge(null);

        const loaderSpy = vi.fn(() => import('../../../src/components/app/desktop/DesktopElectronHost'));
        const LazyDesktopHost = lazy(loaderSpy);
        const hostProps = createHostProps({ isElectronWindow: false });

        const Harness = () => {
            const isElectronWindow = Boolean((window as unknown as { electron?: unknown }).electron);
            if (!shouldMountDesktopElectronHost(isAndroidApp(), isElectronWindow)) {
                return React.createElement('div', { 'data-testid': 'web-no-desktop-host' });
            }
            return React.createElement(
                Suspense,
                { fallback: null },
                React.createElement(LazyDesktopHost, hostProps),
            );
        };

        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(Harness));
        });

        expect(container!.querySelector('[data-testid="web-no-desktop-host"]')).not.toBeNull();
        expect(loaderSpy).not.toHaveBeenCalled();
        for (const spy of Object.values(hookSpies)) {
            expect(spy).not.toHaveBeenCalled();
        }
    });

    it('loads DesktopElectronHost on Desktop Electron and bridges all hooks, statuses, and ref callbacks', async () => {
        setNativeAndroid(false);
        const setAutomixEnabled = vi.fn();
        setElectronBridge({ setAutomixEnabled });

        const onRestoreStatus = vi.fn<(status: WindowPlaybackHandoffRestoreStatus) => void>();
        const onObsState = vi.fn<(state: DesktopObsBridgeState) => void>();
        const onLyricApiStatus = vi.fn<(status: LyricApiStatus) => void>();
        const applyTransparent = vi.fn();
        const hostProps = createHostProps({
            isElectronWindow: true,
            automixEnabled: true,
            transitionMode: 'automix',
            applyTransparentPlayerBackground: applyTransparent,
            onWindowPlaybackHandoffRestoreStatusChange: onRestoreStatus,
            onObsBridgeStateChange: onObsState,
            onLyricApiStatusChange: onLyricApiStatus,
        });

        let loadPromise: Promise<{ default: React.ComponentType<DesktopElectronHostProps> }> | null = null;
        const loaderSpy = vi.fn(() => {
            loadPromise = import('../../../src/components/app/desktop/DesktopElectronHost');
            return loadPromise;
        });
        const LazyDesktopHost = lazy(loaderSpy);

        const Harness = () => {
            const isElectronWindow = Boolean((window as unknown as { electron?: unknown }).electron);
            if (!shouldMountDesktopElectronHost(isAndroidApp(), isElectronWindow)) {
                return null;
            }
            return React.createElement(
                Suspense,
                { fallback: null },
                React.createElement(LazyDesktopHost, hostProps),
            );
        };

        root = createRoot(container!);
        await act(async () => {
            root!.render(React.createElement(Harness));
        });
        await act(async () => {
            if (loadPromise) {
                await loadPromise;
            }
        });
        await act(async () => {
            await Promise.resolve();
        });

        expect(loaderSpy).toHaveBeenCalledTimes(1);
        expect(container!.querySelector('[data-testid="legacy-models-prompt-mock"]')).not.toBeNull();
        expect(setAutomixEnabled).toHaveBeenCalledWith(true);

        expect(hookSpies.useElectronDisplaySleepBlocker).toHaveBeenCalledTimes(1);
        expect(hookSpies.useMacWallpaperHitRegions).toHaveBeenCalledTimes(1);
        expect(hookSpies.useElectronWindowChrome).toHaveBeenCalledTimes(1);
        expect(hookSpies.useElectronWindowPlaybackHandoff).toHaveBeenCalledTimes(1);
        expect(hookSpies.useHifiPlaybackBridge).toHaveBeenCalledTimes(1);
        expect(hookSpies.useHifiMpris).toHaveBeenCalledTimes(1);
        expect(hookSpies.useHifiMediaSessionKeepAlive).toHaveBeenCalledTimes(1);
        expect(hookSpies.useHifiWebRouteNotice).toHaveBeenCalledTimes(1);
        expect(hookSpies.useElectronVideoExportController).toHaveBeenCalledTimes(1);
        expect(hookSpies.useStagePlayerSearchBridge).toHaveBeenCalledTimes(1);
        expect(hookSpies.useElectronPlaybackBridge).toHaveBeenCalledTimes(1);
        expect(hookSpies.useRemoteQueueCommands).toHaveBeenCalledTimes(1);
        expect(hookSpies.useObsBrowserSourcePublisher).toHaveBeenCalledTimes(1);
        expect(hookSpies.useLyricApiPublisher).toHaveBeenCalledTimes(1);
        expect(hookSpies.legacyModelsPromptRender).toHaveBeenCalledTimes(1);

        expect(onRestoreStatus).toHaveBeenCalledWith('restored');
        expect(onObsState).toHaveBeenCalledWith({
            status: {
                enabled: true,
                port: 32123,
                token: 'tok',
                url: 'http://127.0.0.1:32123',
                clientCount: 1,
            },
            isRendering: true,
        });
        expect(onLyricApiStatus).toHaveBeenCalledWith({
            enabled: true,
            running: true,
            port: 32109,
            url: 'http://127.0.0.1:32109',
            error: null,
        });

        await hostProps.toggleTransparentModeWithHandoffRef.current(true);
        expect(toggleTransparentSpy).toHaveBeenCalledWith(true);

        await hostProps.publishStagePlayerPlaybackUpdateRef.current();
        expect(publishStageUpdateSpy).toHaveBeenCalledTimes(1);

        const obsStatus = await hostProps.refreshObsBrowserSourceStatusRef.current();
        expect(refreshObsStatusSpy).toHaveBeenCalledTimes(1);
        expect(obsStatus.enabled).toBe(true);

        const lyricStatus = await hostProps.setLyricApiEnabledRef.current(false);
        expect(setLyricApiEnabledSpy).toHaveBeenCalledWith(false);
        expect(lyricStatus.enabled).toBe(false);

        // Unmount resets refs to safe fallback implementations
        await act(async () => {
            root!.unmount();
        });
        root = null;

        await hostProps.toggleTransparentModeWithHandoffRef.current(false);
        expect(applyTransparent).toHaveBeenCalledWith(false);

        const fallbackObs = await hostProps.refreshObsBrowserSourceStatusRef.current();
        expect(fallbackObs).toEqual(createEmptyObsBrowserSourceStatus());

        const fallbackLyric = await hostProps.setLyricApiEnabledRef.current(true);
        expect(fallbackLyric).toEqual(createEmptyLyricApiStatus());
    });
});
