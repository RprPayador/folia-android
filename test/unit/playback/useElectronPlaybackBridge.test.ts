// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type SongResult } from '@/types';
import type { PlayerChromeVisibilityMode, RemoteControlCommand, RemoteControlSnapshot } from '@/types/remoteControl';
import type { VideoExportState } from '@/types/videoExport';
import { currentTime } from '@/stores/motionSignals';
import { useAppChromeStore } from '@/stores/useAppChromeStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { useTypographySettingsStore } from '@/stores/useTypographySettingsStore';
import i18n from '@/i18n/config';
import { stubElectronBridge } from '../helpers/electronBridge';

// test/unit/playback/useElectronPlaybackBridge.test.ts
// 真实挂载 useElectronPlaybackBridge 的确定性行为单测：覆盖标题栏悬停与点击穿透抑制、任务栏按钮转发与状态上报、
// 语音输入暂停与条件恢复、桥接状态拉取与订阅、遥控 500ms 快照与队列/语言去重及失败重置、DPR 变化上报、
// Discord/Stage 1000ms 定时发布与卸载清理、遥控全量命令与五级 seek 优先级仲裁，以及 Stage 控制请求与外部播放转发。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockSeekExternalPlayback = vi.fn<(time: number) => boolean>(() => false);
const mockSeekHifiRoute = vi.fn<(time: number) => boolean>(() => false);
const mockGetObservedMedia = vi.fn((fallback: HTMLAudioElement | null) => fallback);
const mockOpenSettings = vi.fn();
const mockRemoteActionsRead = vi.fn(() => null);
const mockRemoteActionsActivate = vi.fn<(command: unknown) => Promise<void>>(async () => {});
const mockSubscribeRemoteActions = vi.fn<(cb: () => void) => () => void>(() => () => {});
const mockFeedDispose = vi.fn();
const mockFeedRead = vi.fn(() => null);
const mockCanLikeSong = vi.fn(() => true);
const mockGetProviderLabel = vi.fn(() => 'Provider');
const mockPreviewClipStartMs = vi.fn(() => 0);

vi.mock('@/services/onlineMusic/externalPlayback', () => ({
    seekExternalPlayback: (time: number) => mockSeekExternalPlayback(time),
}));

vi.mock('@/components/hifi/hifiRouteTransport', () => ({
    seekHifiRoute: (time: number) => mockSeekHifiRoute(time),
}));

vi.mock('@/services/hifi/hifiMediaShim', () => ({
    getObservedMedia: (fallback: HTMLAudioElement | null) => mockGetObservedMedia(fallback),
}));

vi.mock('@/stores/useSettingsModalStore', () => ({
    openSettings: (...args: unknown[]) => mockOpenSettings(...args),
}));

vi.mock('@/hooks/useRemoteControlActions', () => ({
    useRemoteControlActions: () => ({
        read: () => mockRemoteActionsRead(),
        activate: (command: unknown) => mockRemoteActionsActivate(command),
    }),
}));

vi.mock('@/mods/folium/registries/remoteActions', () => ({
    subscribeRemoteActions: (cb: () => void) => mockSubscribeRemoteActions(cb),
}));

vi.mock('@/components/app/playback/bridges/remoteTrackTransitionFeed', () => ({
    createRemoteTrackTransitionFeed: () => ({
        read: () => mockFeedRead(),
        dispose: () => mockFeedDispose(),
    }),
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        canLikeSong: () => mockCanLikeSong(),
        canPlaySong: () => true,
        getProviderLabel: () => mockGetProviderLabel(),
        getProviderNaming: () => null,
        sourceHasLikes: () => false,
        previewClipStartMsOfAudioSource: () => mockPreviewClipStartMs(),
    },
}));

const { useElectronPlaybackBridge } = await import('@/components/app/playback/bridges/useElectronPlaybackBridge');

const IDLE_EXPORT_STATE: VideoExportState = {
    status: 'idle',
    presetId: null,
    progress: 0,
    elapsed: 0,
    duration: 0,
    countdown: null,
    filePath: null,
    error: null,
};

const makeSong = (id: string, name = `Song ${id}`): SongResult => ({
    id,
    name,
    artists: [{ id: 'a1', name: 'Artist A' }],
    album: { id: 'al1', name: 'Album A' },
    durationMs: 200_000,
});

const createFakeAudio = (src = 'https://cdn.example/track.mp3', duration = 200): HTMLAudioElement => {
    const audio = document.createElement('audio');
    let time = 0;
    Object.defineProperty(audio, 'currentTime', {
        configurable: true,
        get: () => time,
        set: (value: number) => { time = value; },
    });
    Object.defineProperty(audio, 'duration', {
        configurable: true,
        get: () => duration,
    });
    Object.defineProperty(audio, 'currentSrc', {
        configurable: true,
        get: () => src,
    });
    Object.defineProperty(audio, 'src', {
        configurable: true,
        get: () => src,
    });
    document.body.appendChild(audio);
    return audio;
};

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
};

type TaskbarAction = 'play-pause' | 'previous' | 'next';
type StageControlRequest = { requestId: string; action: string; positionMs?: number };

type HarnessProps = {
    isElectronWindow?: boolean;
    playerChromeVisibilityMode?: PlayerChromeVisibilityMode;
    onRemotePlayerChromeVisibilityModeCycle?: () => void;
    onRemotePlayerChromeVisibilityModeSet?: (mode: PlayerChromeVisibilityMode) => void;
    isStagePlayerSnapshotEnabled?: boolean;
    isNowPlayingControlDisabledRef: React.RefObject<boolean>;
    audioRef: React.RefObject<HTMLAudioElement | null>;
    effectiveLoopMode?: 'off' | 'all' | 'one';
    isNowPlayingStageActive?: boolean;
    externalTrackTitle?: string | null;
    externalTrackArtist?: string | null;
    mediaSessionPlayRef: React.RefObject<() => Promise<void>>;
    mediaSessionPauseRef: React.RefObject<() => void>;
    mediaSessionPrevRef: React.RefObject<() => void>;
    mediaSessionNextRef: React.RefObject<() => Promise<void> | void>;
    syncStageLyricsClock?: (timeSec: number, endTimeSec: number, nextPlayerState: PlayerState, startTimeSec?: number) => void;
    taskbarHasTrackRef: React.RefObject<boolean>;
    taskbarPlayerStateRef: React.RefObject<PlayerState>;
    onRemoteExportCommand?: (command: RemoteControlCommand) => boolean;
    onExternalPlayRequest?: (request: unknown) => Promise<void>;
    onRemoteCycleLoopMode?: () => void;
    onRemoteTransitionSeek?: (time: number) => boolean;
    isLiked?: boolean;
    onLike?: () => void;
};

const BridgeHarness: React.FC<HarnessProps> = ({
    isElectronWindow = true,
    playerChromeVisibilityMode = 'auto-hide',
    onRemotePlayerChromeVisibilityModeCycle,
    onRemotePlayerChromeVisibilityModeSet,
    isStagePlayerSnapshotEnabled = false,
    isNowPlayingControlDisabledRef,
    audioRef,
    effectiveLoopMode = 'off',
    isNowPlayingStageActive = false,
    externalTrackTitle = null,
    externalTrackArtist = null,
    mediaSessionPlayRef,
    mediaSessionPauseRef,
    mediaSessionPrevRef,
    mediaSessionNextRef,
    syncStageLyricsClock,
    taskbarHasTrackRef,
    taskbarPlayerStateRef,
    onRemoteExportCommand,
    onExternalPlayRequest,
    onRemoteCycleLoopMode,
    onRemoteTransitionSeek,
    isLiked = false,
    onLike,
}) => {
    useElectronPlaybackBridge({
        isElectronWindow,
        playerChromeVisibilityMode,
        onRemotePlayerChromeVisibilityModeCycle,
        onRemotePlayerChromeVisibilityModeSet,
        isStagePlayerSnapshotEnabled,
        isNowPlayingControlDisabledRef,
        audioRef,
        effectiveLoopMode,
        isNowPlayingStageActive,
        externalTrackTitle,
        externalTrackArtist,
        mediaSessionPlayRef,
        mediaSessionPauseRef,
        mediaSessionPrevRef,
        mediaSessionNextRef,
        syncStageLyricsClock,
        taskbarHasTrackRef,
        taskbarPlayerStateRef,
        exportState: IDLE_EXPORT_STATE,
        onRemoteExportCommand,
        onExternalPlayRequest,
        onRemoteCycleLoopMode,
        onRemoteTransitionSeek,
        publishTrackTransition: false,
        isTrackTransitionAudible: () => false,
        isLiked,
        onLike,
    });
    return null;
};

describe('useElectronPlaybackBridge', () => {
    let container: HTMLDivElement;
    let root: Root;
    let audio: HTMLAudioElement;
    let restoreBridge: () => void;

    let audioRef: React.MutableRefObject<HTMLAudioElement | null>;
    let isNowPlayingControlDisabledRef: React.MutableRefObject<boolean>;
    let taskbarHasTrackRef: React.MutableRefObject<boolean>;
    let taskbarPlayerStateRef: React.MutableRefObject<PlayerState>;
    let playFn: ReturnType<typeof vi.fn<() => Promise<void>>>;
    let pauseFn: ReturnType<typeof vi.fn<() => void>>;
    let prevFn: ReturnType<typeof vi.fn<() => void>>;
    let nextFn: ReturnType<typeof vi.fn<() => Promise<void> | void>>;
    let mediaSessionPlayRef: React.MutableRefObject<() => Promise<void>>;
    let mediaSessionPauseRef: React.MutableRefObject<() => void>;
    let mediaSessionPrevRef: React.MutableRefObject<() => void>;
    let mediaSessionNextRef: React.MutableRefObject<() => Promise<void> | void>;

    let taskbarControlHandler: ((action: TaskbarAction) => void) | null = null;
    let voiceInputHandler: ((state: { active?: boolean }) => void) | null = null;
    let syncStatusHandler: ((status: ElectronPlaybackSyncBridgeStatus) => void) | null = null;
    let remoteCommandHandler: ((command: RemoteControlCommand) => void) | null = null;
    let stageControlHandler: ((request: StageControlRequest) => void) | null = null;
    let stageExternalPlayHandler: ((request: unknown) => void) | null = null;

    let updateTaskbarControlsMock: ReturnType<typeof vi.fn>;
    let getSyncStatusMock: ReturnType<typeof vi.fn<() => Promise<ElectronPlaybackSyncBridgeStatus>>>;
    let publishRemoteSnapshotMock: ReturnType<typeof vi.fn<(snapshot: RemoteControlSnapshot) => Promise<void>>>;
    let reportDprMock: ReturnType<typeof vi.fn<(dpr: number) => Promise<void>>>;
    let publishDiscordMock: ReturnType<typeof vi.fn<() => Promise<void>>>;
    let publishStageSnapshotMock: ReturnType<typeof vi.fn<() => Promise<void>>>;
    let completeStageRequestMock: ReturnType<typeof vi.fn>;
    let unsubscribeTaskbarSpy: ReturnType<typeof vi.fn>;
    let unsubscribeVoiceSpy: ReturnType<typeof vi.fn>;
    let unsubscribeSyncSpy: ReturnType<typeof vi.fn>;
    let unsubscribeRemoteCmdSpy: ReturnType<typeof vi.fn>;
    let unsubscribeStageCtrlSpy: ReturnType<typeof vi.fn>;
    let unsubscribeStageExtSpy: ReturnType<typeof vi.fn>;

    const initialChrome = useAppChromeStore.getState();
    const initialPlayback = usePlaybackStore.getState();
    const initialPlayerChrome = usePlayerChromeSettingsStore.getState();
    const initialTheme = useThemeSettingsStore.getState();
    const initialTypography = useTypographySettingsStore.getState();
    const initialDesktop = useDesktopSettingsStore.getState();
    const originalDprDescriptor = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const originalLanguage = i18n.language;

    const mount = (overrides: Partial<HarnessProps> = {}) => {
        act(() => {
            root.render(React.createElement(BridgeHarness, {
                isNowPlayingControlDisabledRef,
                audioRef,
                mediaSessionPlayRef,
                mediaSessionPauseRef,
                mediaSessionPrevRef,
                mediaSessionNextRef,
                taskbarHasTrackRef,
                taskbarPlayerStateRef,
                ...overrides,
            }));
        });
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();

        mockSeekExternalPlayback.mockReturnValue(false);
        mockSeekHifiRoute.mockReturnValue(false);
        mockGetObservedMedia.mockImplementation((fallback) => fallback);
        mockCanLikeSong.mockReturnValue(true);
        mockPreviewClipStartMs.mockReturnValue(0);
        mockSubscribeRemoteActions.mockReturnValue(vi.fn());

        taskbarControlHandler = null;
        voiceInputHandler = null;
        syncStatusHandler = null;
        remoteCommandHandler = null;
        stageControlHandler = null;
        stageExternalPlayHandler = null;

        updateTaskbarControlsMock = vi.fn(async () => {});
        getSyncStatusMock = vi.fn(async () => ({
            remoteControlOpen: false,
            discordPresenceEnabled: false,
        }));
        publishRemoteSnapshotMock = vi.fn(async () => {});
        reportDprMock = vi.fn(async () => {});
        publishDiscordMock = vi.fn(async () => {});
        publishStageSnapshotMock = vi.fn(async () => {});
        completeStageRequestMock = vi.fn(async () => {});

        unsubscribeTaskbarSpy = vi.fn();
        unsubscribeVoiceSpy = vi.fn();
        unsubscribeSyncSpy = vi.fn();
        unsubscribeRemoteCmdSpy = vi.fn();
        unsubscribeStageCtrlSpy = vi.fn();
        unsubscribeStageExtSpy = vi.fn();

        restoreBridge = stubElectronBridge({
            onTaskbarControl: vi.fn((cb: (action: TaskbarAction) => void) => {
                taskbarControlHandler = cb;
                return unsubscribeTaskbarSpy;
            }),
            updateTaskbarControls: updateTaskbarControlsMock,
            onVoiceInputStateChanged: vi.fn((cb: (state: { active?: boolean }) => void) => {
                voiceInputHandler = cb;
                return unsubscribeVoiceSpy;
            }),
            getPlaybackSyncBridgeStatus: getSyncStatusMock,
            onPlaybackSyncBridgeStatusChanged: vi.fn((cb: (status: ElectronPlaybackSyncBridgeStatus) => void) => {
                syncStatusHandler = cb;
                return unsubscribeSyncSpy;
            }),
            publishRemoteControlSnapshot: publishRemoteSnapshotMock,
            reportDevicePixelRatio: reportDprMock,
            publishDiscordPresenceSnapshot: publishDiscordMock,
            publishStagePlayerSnapshot: publishStageSnapshotMock,
            onRemoteControlCommand: vi.fn((cb: (command: RemoteControlCommand) => void) => {
                remoteCommandHandler = cb;
                return unsubscribeRemoteCmdSpy;
            }),
            onStagePlayerControlRequest: vi.fn((cb: (request: StageControlRequest) => void) => {
                stageControlHandler = cb;
                return unsubscribeStageCtrlSpy;
            }),
            completeStagePlayerControlRequest: completeStageRequestMock,
            onStageExternalPlayRequest: vi.fn((cb: (request: unknown) => void) => {
                stageExternalPlayHandler = cb;
                return unsubscribeStageExtSpy;
            }),
        });

        Object.defineProperty(window, 'devicePixelRatio', {
            configurable: true,
            value: 1,
        });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        audio = createFakeAudio('https://cdn.example/track.mp3', 200);
        audioRef = { current: audio };
        isNowPlayingControlDisabledRef = { current: false };
        taskbarHasTrackRef = { current: true };
        taskbarPlayerStateRef = { current: PlayerState.PLAYING };

        playFn = vi.fn(async () => {});
        pauseFn = vi.fn();
        prevFn = vi.fn();
        nextFn = vi.fn(async () => {});
        mediaSessionPlayRef = { current: playFn };
        mediaSessionPauseRef = { current: pauseFn };
        mediaSessionPrevRef = { current: prevFn };
        mediaSessionNextRef = { current: nextFn };

        currentTime.set(0);

        useAppChromeStore.setState({
            isTitlebarRevealed: false,
            isPlayerChromeHidden: false,
            showTransparentWindowBorder: false,
            isMainWindowClickThroughEnabled: false,
        });
        usePlaybackStore.setState({
            activePlaybackContext: 'main',
            audioSrc: 'https://cdn.example/track.mp3',
            playbackRoute: 'web',
            currentSong: makeSong('s1', 'Track One'),
            lyrics: null,
            cachedCoverUrl: null,
            duration: 200,
            playerState: PlayerState.PLAYING,
            playQueue: [makeSong('s1', 'Track One'), makeSong('s2', 'Track Two')],
            isFmMode: false,
            transitionDisplay: null,
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        audio.remove();
        restoreBridge();
        if (originalDprDescriptor) {
            Object.defineProperty(window, 'devicePixelRatio', originalDprDescriptor);
        }
        Object.defineProperty(i18n, 'language', { configurable: true, value: originalLanguage });
        currentTime.set(0);
        useAppChromeStore.setState({
            isTitlebarRevealed: initialChrome.isTitlebarRevealed,
            isPlayerChromeHidden: initialChrome.isPlayerChromeHidden,
            showTransparentWindowBorder: initialChrome.showTransparentWindowBorder,
            isMainWindowClickThroughEnabled: initialChrome.isMainWindowClickThroughEnabled,
        });
        usePlaybackStore.setState({
            activePlaybackContext: initialPlayback.activePlaybackContext,
            audioSrc: initialPlayback.audioSrc,
            playbackRoute: initialPlayback.playbackRoute,
            currentSong: initialPlayback.currentSong,
            lyrics: initialPlayback.lyrics,
            cachedCoverUrl: initialPlayback.cachedCoverUrl,
            duration: initialPlayback.duration,
            playerState: initialPlayback.playerState,
            playQueue: initialPlayback.playQueue,
            isFmMode: initialPlayback.isFmMode,
            transitionDisplay: initialPlayback.transitionDisplay,
        });
        usePlayerChromeSettingsStore.setState({
            transparentPlayerBackground: initialPlayerChrome.transparentPlayerBackground,
        });
        useThemeSettingsStore.setState({ isDaylight: initialTheme.isDaylight });
        useTypographySettingsStore.setState({ subtitleContentMode: initialTypography.subtitleContentMode });
        useDesktopSettingsStore.setState({ remoteControlLyricLayout: initialDesktop.remoteControlLyricLayout });
        vi.useRealTimers();
    });

    it('reveals titlebar on hover near top edge and suppresses tracking during click-through or non-Electron', async () => {
        mount();
        await flushMicrotasks();

        act(() => {
            window.dispatchEvent(new MouseEvent('mousemove', { clientY: 40 }));
        });
        expect(useAppChromeStore.getState().isTitlebarRevealed).toBe(true);

        act(() => {
            window.dispatchEvent(new MouseEvent('mousemove', { clientY: 80 }));
        });
        expect(useAppChromeStore.getState().isTitlebarRevealed).toBe(false);

        act(() => {
            window.dispatchEvent(new MouseEvent('mousemove', { clientY: 10 }));
        });
        expect(useAppChromeStore.getState().isTitlebarRevealed).toBe(true);

        act(() => {
            window.dispatchEvent(new MouseEvent('mouseleave'));
        });
        expect(useAppChromeStore.getState().isTitlebarRevealed).toBe(false);

        // Click-through enabled: hides and stops tracking
        act(() => {
            useAppChromeStore.setState({ isMainWindowClickThroughEnabled: true });
        });
        act(() => {
            window.dispatchEvent(new MouseEvent('mousemove', { clientY: 10 }));
        });
        expect(useAppChromeStore.getState().isTitlebarRevealed).toBe(false);
    });

    it('forwards taskbar control actions and reports taskbar metadata including external stage tracks', async () => {
        mount({
            isNowPlayingStageActive: true,
            externalTrackTitle: 'Stage Song',
            externalTrackArtist: 'Stage Artist',
            effectiveLoopMode: 'one',
        });
        await flushMicrotasks();

        expect(updateTaskbarControlsMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Stage Song',
            artist: 'Stage Artist',
            loopMode: 'one',
            canCycleLoop: false,
        }));

        // Main playback reports track metadata and canCycleLoop=true
        mount({
            isNowPlayingStageActive: false,
            effectiveLoopMode: 'all',
        });
        await flushMicrotasks();
        expect(updateTaskbarControlsMock).toHaveBeenLastCalledWith(expect.objectContaining({
            title: 'Track One',
            artist: 'Artist A',
            loopMode: 'all',
            canCycleLoop: true,
        }));

        taskbarControlHandler?.('previous');
        expect(prevFn).toHaveBeenCalledTimes(1);

        taskbarControlHandler?.('next');
        expect(nextFn).toHaveBeenCalledTimes(1);

        taskbarControlHandler?.('play-pause');
        expect(pauseFn).toHaveBeenCalledTimes(1);

        // Disabled controls block taskbar actions
        isNowPlayingControlDisabledRef.current = true;
        taskbarControlHandler?.('previous');
        expect(prevFn).toHaveBeenCalledTimes(1);
    });

    it('pauses on voice input when playing and conditionally resumes only when bridge caused the pause', async () => {
        mount();
        await flushMicrotasks();

        // Active voice input while playing -> pauses
        voiceInputHandler?.({ active: true });
        expect(pauseFn).toHaveBeenCalledTimes(1);

        // Voice input ends while still paused -> resumes
        taskbarPlayerStateRef.current = PlayerState.PAUSED;
        voiceInputHandler?.({ active: false });
        expect(playFn).toHaveBeenCalledTimes(1);

        // Ending again without an active pause does not resume
        voiceInputHandler?.({ active: false });
        expect(playFn).toHaveBeenCalledTimes(1);

        // Voice input pauses, but playback was already resumed externally before voice ends -> no extra resume
        taskbarPlayerStateRef.current = PlayerState.PLAYING;
        voiceInputHandler?.({ active: true });
        expect(pauseFn).toHaveBeenCalledTimes(2);
        taskbarPlayerStateRef.current = PlayerState.PLAYING;
        voiceInputHandler?.({ active: false });
        expect(playFn).toHaveBeenCalledTimes(1);

        // Controls disabled during voice end -> does not resume
        taskbarPlayerStateRef.current = PlayerState.PLAYING;
        voiceInputHandler?.({ active: true });
        taskbarPlayerStateRef.current = PlayerState.PAUSED;
        isNowPlayingControlDisabledRef.current = true;
        voiceInputHandler?.({ active: false });
        expect(playFn).toHaveBeenCalledTimes(1);
    });

    it('publishes remote snapshots every 500ms with queue/language dedupe, failure reset, DPR reporting, and Discord/Stage 1000ms intervals', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const unsubscribeRemoteActionsSpy = vi.fn();
        mockSubscribeRemoteActions.mockReturnValue(unsubscribeRemoteActionsSpy);

        mount({ isStagePlayerSnapshotEnabled: true });
        await flushMicrotasks();

        expect(getSyncStatusMock).toHaveBeenCalledTimes(1);
        expect(publishRemoteSnapshotMock).not.toHaveBeenCalled();
        expect(publishDiscordMock).not.toHaveBeenCalled();

        // Subscription update enables remote control & Discord presence
        act(() => {
            syncStatusHandler?.({
                remoteControlOpen: true,
                discordPresenceEnabled: true,
            });
        });
        await flushMicrotasks();

        // Initial remote snapshot carries lyrics and queue; DPR reported once on mount
        expect(publishRemoteSnapshotMock).toHaveBeenCalledTimes(1);
        expect(publishRemoteSnapshotMock.mock.calls[0][0].queue).toHaveLength(2);
        expect(reportDprMock).toHaveBeenCalledTimes(1);
        expect(reportDprMock).toHaveBeenCalledWith(1);

        // Initial Discord + Stage snapshots published immediately
        expect(publishDiscordMock).toHaveBeenCalledTimes(1);
        expect(publishStageSnapshotMock).toHaveBeenCalledTimes(1);

        // Advance 500ms: remote publishes without queue (deduped)
        await act(async () => {
            await vi.advanceTimersByTimeAsync(500);
        });
        expect(publishRemoteSnapshotMock).toHaveBeenCalledTimes(2);
        expect(publishRemoteSnapshotMock.mock.calls[1][0].queue).toBeUndefined();

        // Resize with unchanged DPR publishes snapshot but does not report DPR again
        window.dispatchEvent(new Event('resize'));
        expect(publishRemoteSnapshotMock).toHaveBeenCalledTimes(3);
        expect(reportDprMock).toHaveBeenCalledTimes(1);

        // Resize with changed DPR reports new DPR
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
        window.dispatchEvent(new Event('resize'));
        expect(reportDprMock).toHaveBeenCalledTimes(2);
        expect(reportDprMock).toHaveBeenLastCalledWith(2);

        // Language change forces queue resend; if that publish rejects, remoteQueueSentRef resets so next tick resends queue
        publishRemoteSnapshotMock.mockRejectedValueOnce(new Error('remote ipc fail'));
        Object.defineProperty(i18n, 'language', { configurable: true, value: 'en-US' });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(500);
        });
        await flushMicrotasks();
        const failedCall = publishRemoteSnapshotMock.mock.calls.at(-1)?.[0];
        expect(failedCall?.queue).toHaveLength(2);
        expect(warnSpy).toHaveBeenCalledWith('[Electron] Failed to publish remote control snapshot', expect.any(Error));

        // Next 500ms tick retries sending queue because previous attempt failed
        await act(async () => {
            await vi.advanceTimersByTimeAsync(500);
        });
        const retryCall = publishRemoteSnapshotMock.mock.calls.at(-1)?.[0];
        expect(retryCall?.queue).toHaveLength(2);

        // Discord & Stage 1000ms intervals fired (1000ms elapsed total -> +1 each; 1500ms elapsed -> still +1)
        expect(publishDiscordMock).toHaveBeenCalledTimes(2);
        expect(publishStageSnapshotMock).toHaveBeenCalledTimes(2);

        // Unmount clears all intervals and unsubscribes all listeners
        const remoteCountAtUnmount = publishRemoteSnapshotMock.mock.calls.length;
        const discordCountAtUnmount = publishDiscordMock.mock.calls.length;
        const stageCountAtUnmount = publishStageSnapshotMock.mock.calls.length;

        act(() => {
            root.unmount();
        });
        expect(unsubscribeRemoteActionsSpy).toHaveBeenCalledTimes(1);
        expect(unsubscribeTaskbarSpy).toHaveBeenCalledTimes(1);
        expect(unsubscribeVoiceSpy).toHaveBeenCalledTimes(1);
        expect(unsubscribeSyncSpy).toHaveBeenCalledTimes(1);
        expect(unsubscribeRemoteCmdSpy).toHaveBeenCalledTimes(1);
        expect(unsubscribeStageCtrlSpy).toHaveBeenCalledTimes(1);
        expect(mockFeedDispose).toHaveBeenCalledTimes(1);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(2000);
        });
        expect(publishRemoteSnapshotMock).toHaveBeenCalledTimes(remoteCountAtUnmount);
        expect(publishDiscordMock).toHaveBeenCalledTimes(discordCountAtUnmount);
        expect(publishStageSnapshotMock).toHaveBeenCalledTimes(stageCountAtUnmount);

        warnSpy.mockRestore();
    });

    it('routes all onRemoteControlCommand variants and enforces 5-level seek priority with clamping', async () => {
        const onCycleChrome = vi.fn();
        const onSetChrome = vi.fn();
        const onExportCmd = vi.fn((cmd: RemoteControlCommand) => cmd.type === 'stop-export');
        const onCycleLoop = vi.fn();
        const onLike = vi.fn();
        const onTransitionSeek = vi.fn(() => false);
        const syncStageLyricsClock = vi.fn();

        mount({
            onRemotePlayerChromeVisibilityModeCycle: onCycleChrome,
            onRemotePlayerChromeVisibilityModeSet: onSetChrome,
            onRemoteExportCommand: onExportCmd,
            onRemoteCycleLoopMode: onCycleLoop,
            onLike,
            onRemoteTransitionSeek: onTransitionSeek,
            syncStageLyricsClock,
            isStagePlayerSnapshotEnabled: true,
        });
        await flushMicrotasks();

        // remote-action
        const actionCmd: RemoteControlCommand = { type: 'remote-action', epoch: 'e1', handle: 'h1', trackKey: 'k1' };
        remoteCommandHandler?.(actionCmd);
        expect(mockRemoteActionsActivate).toHaveBeenCalledWith(actionCmd);

        // Queue command ignored here
        remoteCommandHandler?.({ type: 'queue-play', key: 'k1', index: 0 });
        expect(onExportCmd).not.toHaveBeenCalled();

        // Export command handled by callback
        remoteCommandHandler?.({ type: 'stop-export' });
        expect(onExportCmd).toHaveBeenCalledTimes(1);

        // Window chrome, settings, like, loop commands
        act(() => {
            remoteCommandHandler?.({ type: 'set-main-window-border-visible', visible: true });
        });
        expect(useAppChromeStore.getState().showTransparentWindowBorder).toBe(true);

        remoteCommandHandler?.({ type: 'cycle-player-chrome-visibility-mode' });
        expect(onCycleChrome).toHaveBeenCalledTimes(1);

        remoteCommandHandler?.({ type: 'set-player-chrome-visibility-mode', mode: 'always-hidden' });
        expect(onSetChrome).toHaveBeenCalledWith('always-hidden');

        remoteCommandHandler?.({ type: 'open-remote-settings' });
        expect(mockOpenSettings).toHaveBeenCalledWith('options', 'remote');

        remoteCommandHandler?.({ type: 'toggle-like' });
        expect(onLike).toHaveBeenCalledTimes(1);

        remoteCommandHandler?.({ type: 'cycle-loop-mode' });
        expect(onCycleLoop).toHaveBeenCalledTimes(1);

        // Transport commands
        remoteCommandHandler?.({ type: 'previous' });
        expect(prevFn).toHaveBeenCalledTimes(1);
        remoteCommandHandler?.({ type: 'next' });
        expect(nextFn).toHaveBeenCalledTimes(1);
        remoteCommandHandler?.({ type: 'pause' });
        expect(pauseFn).toHaveBeenCalledTimes(1);
        remoteCommandHandler?.({ type: 'play' });
        expect(playFn).toHaveBeenCalledTimes(1);
        taskbarPlayerStateRef.current = PlayerState.PLAYING;
        remoteCommandHandler?.({ type: 'play-pause' });
        expect(pauseFn).toHaveBeenCalledTimes(2);
        taskbarPlayerStateRef.current = PlayerState.PAUSED;
        remoteCommandHandler?.({ type: 'play-pause' });
        expect(playFn).toHaveBeenCalledTimes(2);

        // Seek ignores non-finite values
        remoteCommandHandler?.({ type: 'seek', time: Number.NaN });
        expect(mockSeekExternalPlayback).not.toHaveBeenCalled();

        // Seek level 1: external playback (clamped to upperBound=200)
        mockSeekExternalPlayback.mockReturnValueOnce(true);
        remoteCommandHandler?.({ type: 'seek', time: 999 });
        expect(mockSeekExternalPlayback).toHaveBeenCalledWith(200);
        expect(mockSeekHifiRoute).not.toHaveBeenCalled();
        expect(currentTime.get()).toBe(200);

        // Seek level 2: HiFi route (clamped to >= 0)
        mockSeekHifiRoute.mockReturnValueOnce(true);
        remoteCommandHandler?.({ type: 'seek', time: -10 });
        expect(mockSeekHifiRoute).toHaveBeenCalledWith(0);
        expect(onTransitionSeek).not.toHaveBeenCalled();

        // Seek level 3: AutoMix transition seek
        onTransitionSeek.mockReturnValueOnce(true);
        remoteCommandHandler?.({ type: 'seek', time: 42 });
        expect(onTransitionSeek).toHaveBeenCalledWith(42);
        expect(audio.currentTime).toBe(0);

        // Seek level 4: local <audio> element
        remoteCommandHandler?.({ type: 'seek', time: 75 });
        expect(audio.currentTime).toBe(75);
        expect(currentTime.get()).toBe(75);

        // Seek level 5: stage lyrics clock when no audio element and activePlaybackContext === 'stage'
        audioRef.current = null;
        act(() => {
            usePlaybackStore.setState({ activePlaybackContext: 'stage' });
        });
        remoteCommandHandler?.({ type: 'seek', time: 55 });
        expect(syncStageLyricsClock).toHaveBeenCalledWith(55, 200, PlayerState.PAUSED);

        // Disabled guard blocks transport & like/loop
        isNowPlayingControlDisabledRef.current = true;
        remoteCommandHandler?.({ type: 'toggle-like' });
        remoteCommandHandler?.({ type: 'cycle-loop-mode' });
        remoteCommandHandler?.({ type: 'previous' });
        expect(onLike).toHaveBeenCalledTimes(1);
        expect(onCycleLoop).toHaveBeenCalledTimes(1);
        expect(prevFn).toHaveBeenCalledTimes(1);
    });

    it('handles onStagePlayerControlRequest success/error/disabled paths and forwards onStageExternalPlayRequest', async () => {
        const onExternalPlay = vi.fn(async () => {});
        const syncStageLyricsClock = vi.fn();

        mount({
            isStagePlayerSnapshotEnabled: true,
            onExternalPlayRequest: onExternalPlay,
            syncStageLyricsClock,
        });

        // External play request forwarding
        stageExternalPlayHandler?.({ url: 'https://stage.example/live' });
        expect(onExternalPlay).toHaveBeenCalledWith({ url: 'https://stage.example/live' });

        // Synchronous actions: prev & pause
        stageControlHandler?.({ requestId: 'r-prev', action: 'prev' });
        expect(prevFn).toHaveBeenCalledTimes(1);
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({ requestId: 'r-prev', ok: true, error: null });

        stageControlHandler?.({ requestId: 'r-pause', action: 'pause' });
        expect(pauseFn).toHaveBeenCalledTimes(1);
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({ requestId: 'r-pause', ok: true, error: null });

        // Async next success & resume failure
        stageControlHandler?.({ requestId: 'r-next', action: 'next' });
        await flushMicrotasks();
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({ requestId: 'r-next', ok: true, error: null });

        playFn.mockRejectedValueOnce(new Error('play denied'));
        stageControlHandler?.({ requestId: 'r-resume-fail', action: 'resume' });
        await flushMicrotasks();
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({
            requestId: 'r-resume-fail',
            ok: false,
            error: 'play denied',
        });

        // Stage seek success & snapshot publish rejection
        stageControlHandler?.({ requestId: 'r-seek', action: 'seek', positionMs: 32_500 });
        await flushMicrotasks();
        expect(audio.currentTime).toBe(32.5);
        expect(currentTime.get()).toBe(32.5);
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({ requestId: 'r-seek', ok: true, error: null });

        publishStageSnapshotMock.mockRejectedValueOnce(new Error('stage ipc down'));
        stageControlHandler?.({ requestId: 'r-seek-fail', action: 'seek', positionMs: 12_000 });
        await flushMicrotasks();
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({
            requestId: 'r-seek-fail',
            ok: false,
            error: 'stage ipc down',
        });

        // Unsupported action
        stageControlHandler?.({ requestId: 'r-bad', action: 'teleport' });
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({
            requestId: 'r-bad',
            ok: false,
            error: 'Unsupported Stage player control action: teleport',
        });

        // Disabled guard rejects with error
        isNowPlayingControlDisabledRef.current = true;
        stageControlHandler?.({ requestId: 'r-disabled', action: 'pause' });
        expect(completeStageRequestMock).toHaveBeenLastCalledWith({
            requestId: 'r-disabled',
            ok: false,
            error: 'Player controls are disabled in the current context.',
        });
    });
});
