// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import React, { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import type { RemoteControlCommand } from '../../../src/types/remoteControl';
import type {
    AlphaVideoExportProgress,
    AlphaVideoExportResult,
    AlphaVideoFormatId,
    VideoExportPreset,
    VideoExportStartMode,
    VideoExportState,
} from '../../../src/types/videoExport';
import { idleVideoExportState } from '../../../src/types/videoExport';

// test/unit/videoExport/useAlphaVideoExport.test.ts
// Deterministic behavioral unit tests for useAlphaVideoExport and its shared runningRef / command dispatch collaboration with useElectronVideoExportController.

const mocks = vi.hoisted(() => ({
    translations: new Map<string, string>(),
    isHifiRoute: vi.fn<() => boolean>(() => false),
    isExternalRoute: vi.fn<() => boolean>(() => false),
    isVideoExportFramePipelineSupported: vi.fn<() => boolean>(() => true),
    createPresetSizedVideoStream: vi.fn<(stream: MediaStream, preset: VideoExportPreset) => { stream: MediaStream; cleanup: () => void }>(),
}));

vi.mock('react-i18next', async (importOriginal) => ({
    ...(await importOriginal<typeof ReactI18next>()),
    useTranslation: () => ({
        t: (key: string, options?: { defaultValue?: string }) => (
            mocks.translations.get(key) ?? options?.defaultValue ?? key
        ),
    }),
}));

vi.mock('../../../src/services/hifi/hifiPlayback', () => ({
    isHifiRoute: () => mocks.isHifiRoute(),
}));

vi.mock('../../../src/services/onlineMusic/externalPlayback', () => ({
    isExternalRoute: () => mocks.isExternalRoute(),
}));

vi.mock('../../../src/services/videoExportFramePipeline', () => ({
    isVideoExportFramePipelineSupported: () => mocks.isVideoExportFramePipelineSupported(),
    createPresetSizedVideoStream: (stream: MediaStream, preset: VideoExportPreset) => (
        mocks.createPresetSizedVideoStream(stream, preset)
    ),
}));

const { useAlphaVideoExport } = await import('../../../src/hooks/useAlphaVideoExport');
const { useElectronVideoExportController } = await import('../../../src/hooks/useElectronVideoExportController');
const { usePlaybackStore } = await import('../../../src/stores/usePlaybackStore');
const { useAppChromeStore } = await import('../../../src/stores/useAppChromeStore');
const { useAppViewStore } = await import('../../../src/stores/useAppViewStore');
const { currentTime } = await import('../../../src/stores/motionSignals');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const createDeferred = <T,>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const flushMicrotasks = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) {
        await Promise.resolve();
    }
};

const defaultPreset: VideoExportPreset = {
    id: 'landscape-preset-2',
    label: '1920 x 1080',
    width: 1920,
    height: 1080,
    orientation: 'landscape',
};

const defaultSong: SongResult = {
    id: 'song-alpha-1',
    name: '  Clair de Lune  ',
    artists: [{ id: 'artist-1', name: 'Debussy' }],
    album: { id: 'album-1', name: 'Suite bergamasque' },
    durationMs: 120_000,
};

type FakeTrack = {
    kind: 'video' | 'audio';
    stop: ReturnType<typeof vi.fn<() => void>>;
    getSettings: () => { width: number; height: number; frameRate: number };
};

const createFakeTrack = (kind: 'video' | 'audio'): FakeTrack => ({
    kind,
    stop: vi.fn(),
    getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
});

class FakeMediaStream {
    readonly tracks: FakeTrack[];
    constructor(tracks: FakeTrack[] = []) {
        this.tracks = [...tracks];
    }
    getTracks() {
        return this.tracks;
    }
    getVideoTracks() {
        return this.tracks.filter(track => track.kind === 'video');
    }
    getAudioTracks() {
        return this.tracks.filter(track => track.kind === 'audio');
    }
}

class FakeMediaRecorder {
    static isTypeSupported = vi.fn(() => true);
    static instances: FakeMediaRecorder[] = [];
    state: 'inactive' | 'recording' = 'inactive';
    ondataavailable: ((event: { data: { size: number; arrayBuffer: () => Promise<ArrayBuffer> } }) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onstop: (() => void) | null = null;
    start = vi.fn(() => {
        this.state = 'recording';
    });
    stop = vi.fn(() => {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        this.onstop?.();
    });
    constructor() {
        FakeMediaRecorder.instances.push(this);
    }
}

describe('useAlphaVideoExport', () => {
    const originalElectron = (window as { electron?: unknown }).electron;
    const originalMediaRecorder = globalThis.MediaRecorder;
    const originalMediaStream = globalThis.MediaStream;
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

    let container: HTMLDivElement;
    let root: Root | null = null;
    let progressListeners: Array<(progress: AlphaVideoExportProgress) => void>;
    let unsubscribeSpy: ReturnType<typeof vi.fn<() => void>>;
    let startAlphaVideoExportMock: ReturnType<typeof vi.fn>;
    let onAlphaVideoExportProgressMock: ReturnType<typeof vi.fn>;
    let cancelAlphaVideoExportMock: ReturnType<typeof vi.fn>;

    const installAlphaBridge = (overrides?: Record<string, unknown>) => {
        (window as { electron?: unknown }).electron = {
            startAlphaVideoExport: startAlphaVideoExportMock,
            onAlphaVideoExportProgress: onAlphaVideoExportProgressMock,
            cancelAlphaVideoExport: cancelAlphaVideoExportMock,
            ...overrides,
        };
    };

    const mountAlphaHook = () => {
        let latestState: VideoExportState = idleVideoExportState();
        let latestStart!: (preset: VideoExportPreset, startMode: VideoExportStartMode, format: AlphaVideoFormatId) => Promise<void>;
        let latestCancel!: () => boolean;
        let sharedRunningRef!: React.RefObject<boolean>;

        const Harness: React.FC = () => {
            const [exportState, setExportState] = useState<VideoExportState>(idleVideoExportState);
            const runningRef = useRef(false);
            const { startAlphaExport, cancelAlphaExport } = useAlphaVideoExport({ setExportState, runningRef });

            latestState = exportState;
            latestStart = startAlphaExport;
            latestCancel = cancelAlphaExport;
            sharedRunningRef = runningRef;
            return null;
        };

        root = createRoot(container);
        act(() => {
            root!.render(React.createElement(Harness));
        });

        return {
            getState: () => latestState,
            getRunning: () => sharedRunningRef.current,
            setRunning: (value: boolean) => {
                (sharedRunningRef as { current: boolean }).current = value;
            },
            startAlphaExport: (preset: VideoExportPreset, startMode: VideoExportStartMode, format: AlphaVideoFormatId) => (
                latestStart(preset, startMode, format)
            ),
            cancelAlphaExport: () => latestCancel(),
        };
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'log').mockImplementation(() => {});

        mocks.translations.clear();
        mocks.isHifiRoute.mockReturnValue(false);
        mocks.isExternalRoute.mockReturnValue(false);
        mocks.isVideoExportFramePipelineSupported.mockReturnValue(true);

        progressListeners = [];
        unsubscribeSpy = vi.fn();
        startAlphaVideoExportMock = vi.fn(async () => ({ ok: true, outputPath: '/tmp/out.mov' }));
        onAlphaVideoExportProgressMock = vi.fn((listener: (progress: AlphaVideoExportProgress) => void) => {
            progressListeners.push(listener);
            return unsubscribeSpy;
        });
        cancelAlphaVideoExportMock = vi.fn(async () => undefined);

        installAlphaBridge();

        usePlaybackStore.setState({
            currentSong: defaultSong,
            duration: 120,
        });
        useAppChromeStore.setState({ isPlayerChromeHidden: false });
        useAppViewStore.setState({ isPanelOpen: false });
        currentTime.set(0);

        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(() => {
        if (root) {
            act(() => {
                root!.unmount();
            });
            root = null;
        }
        container.remove();

        vi.useRealTimers();
        vi.restoreAllMocks();

        if (originalElectron === undefined) {
            delete (window as { electron?: unknown }).electron;
        } else {
            (window as { electron?: unknown }).electron = originalElectron;
        }
        if (originalMediaRecorder === undefined) {
            delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
        } else {
            Object.defineProperty(globalThis, 'MediaRecorder', {
                configurable: true,
                writable: true,
                value: originalMediaRecorder,
            });
        }
        if (originalMediaStream === undefined) {
            delete (globalThis as { MediaStream?: unknown }).MediaStream;
        } else {
            Object.defineProperty(globalThis, 'MediaStream', {
                configurable: true,
                writable: true,
                value: originalMediaStream,
            });
        }
        if (originalMediaDevices) {
            Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
        } else {
            delete (navigator as { mediaDevices?: unknown }).mediaDevices;
        }
        if (originalInnerWidth) {
            Object.defineProperty(window, 'innerWidth', originalInnerWidth);
        }
        if (originalInnerHeight) {
            Object.defineProperty(window, 'innerHeight', originalInnerHeight);
        }
        if (originalDpr) {
            Object.defineProperty(window, 'devicePixelRatio', originalDpr);
        }

        usePlaybackStore.setState({ currentSong: null, duration: 0 });
        useAppChromeStore.setState({ isPlayerChromeHidden: false });
        useAppViewStore.setState({ isPanelOpen: false });
        currentTime.set(0);
    });

    it('reports unsupported error when Electron alpha export bridge is missing', async () => {
        delete (window as { electron?: unknown }).electron;
        const hook = mountAlphaHook();

        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'from-start', 'prores');
        });

        expect(hook.getState()).toMatchObject({
            kind: 'alpha',
            status: 'error',
            presetId: defaultPreset.id,
            error: 'export.windowRecordingUnsupported',
        });
        expect(hook.getRunning()).toBe(false);
    });

    it('reports noRecordableContent when there is no currentSong', async () => {
        usePlaybackStore.setState({ currentSong: null });
        const hook = mountAlphaHook();

        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'from-start', 'vp9');
        });

        expect(hook.getState()).toMatchObject({
            kind: 'alpha',
            status: 'error',
            presetId: defaultPreset.id,
            error: 'export.noRecordableContent',
        });
        expect(startAlphaVideoExportMock).not.toHaveBeenCalled();
        expect(hook.getRunning()).toBe(false);
    });

    it('computes startSec, endSec, and defaultName for from-start and current modes including blank-title fallback', async () => {
        const hook = mountAlphaHook();

        // from-start with trimmed song title
        currentTime.set(42.5);
        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'from-start', 'prores');
        });

        expect(startAlphaVideoExportMock).toHaveBeenLastCalledWith({
            codec: 'prores',
            width: 1920,
            height: 1080,
            fps: 30,
            startSec: 0,
            endSec: 120,
            defaultName: 'Clair de Lune-1920x1080-alpha',
        });

        // current mode with currentTime = 35 and blank song title
        usePlaybackStore.setState({
            currentSong: { ...defaultSong, name: '   ' },
            duration: 120,
        });
        currentTime.set(35);
        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'current', 'qtrle');
        });

        expect(startAlphaVideoExportMock).toHaveBeenLastCalledWith({
            codec: 'qtrle',
            width: 1920,
            height: 1080,
            fps: 30,
            startSec: 35,
            endSec: 120,
            defaultName: 'folia-export-1920x1080-alpha',
        });

        // currentTime beyond duration -> endSec = 0 (main process determines tail from lyrics)
        currentTime.set(150);
        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'current', 'vp9');
        });
        expect(startAlphaVideoExportMock).toHaveBeenLastCalledWith(
            expect.objectContaining({ startSec: 150, endSec: 0 }),
        );
    });

    it('maps progress updates, ignores rendering messages and late callbacks after activeRef closes, and logs warnings on success', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const exportDeferred = createDeferred<AlphaVideoExportResult>();
        startAlphaVideoExportMock.mockReturnValueOnce(exportDeferred.promise);

        const hook = mountAlphaHook();
        let pendingExport!: Promise<void>;
        act(() => {
            pendingExport = hook.startAlphaExport(defaultPreset, 'from-start', 'prores');
        });
        await act(async () => {
            await flushMicrotasks();
        });

        expect(hook.getState()).toMatchObject({ kind: 'alpha', status: 'preparing', progress: 0 });
        expect(hook.getRunning()).toBe(true);
        expect(progressListeners).toHaveLength(1);
        const emitProgress = progressListeners[0];

        // rendering with message is ignored
        act(() => {
            emitProgress({ phase: 'rendering', frame: 5, totalFrames: 100, percent: 5, message: 'warming up' });
        });
        expect(hook.getState().status).toBe('preparing');

        // rendering without message updates recording progress (clamped to 1)
        act(() => {
            emitProgress({ phase: 'rendering', frame: 50, totalFrames: 100, percent: 50 });
        });
        expect(hook.getState()).toMatchObject({ status: 'recording', progress: 0.5 });

        act(() => {
            emitProgress({ phase: 'rendering', frame: 120, totalFrames: 100, percent: 120 });
        });
        expect(hook.getState()).toMatchObject({ status: 'recording', progress: 1 });

        // done phase -> finalizing
        act(() => {
            emitProgress({ phase: 'done', frame: 100, totalFrames: 100, percent: 100 });
        });
        expect(hook.getState()).toMatchObject({ status: 'finalizing', progress: 1 });

        // Resolve with warnings
        exportDeferred.resolve({
            ok: true,
            outputPath: '/tmp/Clair de Lune-1920x1080-alpha.mov',
            warnings: ['slow encoder'],
        });
        await act(async () => {
            await pendingExport;
        });

        expect(warnSpy).toHaveBeenCalledWith('[VideoExportAlpha] finished with warnings', ['slow encoder']);
        expect(hook.getState()).toMatchObject({
            kind: 'alpha',
            status: 'done',
            progress: 1,
            filePath: '/tmp/Clair de Lune-1920x1080-alpha.mov',
        });
        expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
        expect(hook.getRunning()).toBe(false);

        // Late callback fired after completion (activeRef.current === false) must be ignored
        act(() => {
            emitProgress({ phase: 'rendering', frame: 10, totalFrames: 100, percent: 10 });
        });
        expect(hook.getState()).toMatchObject({
            status: 'done',
            progress: 1,
        });
    });

    it('handles canceled/cancelled results, cancelAlphaExport calls, localized error codes, and thrown rejections', async () => {
        const hook = mountAlphaHook();

        // Inactive cancel returns false without touching bridge
        expect(hook.cancelAlphaExport()).toBe(false);
        expect(cancelAlphaVideoExportMock).not.toHaveBeenCalled();

        // Active cancel invokes cancelAlphaVideoExport and returns true
        const cancelDeferred = createDeferred<AlphaVideoExportResult>();
        startAlphaVideoExportMock.mockReturnValueOnce(cancelDeferred.promise);
        let pending!: Promise<void>;
        act(() => {
            pending = hook.startAlphaExport(defaultPreset, 'from-start', 'prores');
        });
        await act(async () => {
            await flushMicrotasks();
        });

        expect(hook.cancelAlphaExport()).toBe(true);
        expect(cancelAlphaVideoExportMock).toHaveBeenCalledTimes(1);

        cancelDeferred.resolve({ ok: false, cancelled: true });
        await act(async () => {
            await pending;
        });
        expect(hook.getState()).toEqual(idleVideoExportState());
        expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
        expect(hook.getRunning()).toBe(false);

        // Localized error code mapping via mods.errors.<code>
        mocks.translations.set('mods.errors.ffmpeg_not_found', '未找到 FFmpeg');
        startAlphaVideoExportMock.mockResolvedValueOnce({ ok: false, error: 'ffmpeg_not_found' });
        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'from-start', 'prores');
        });
        expect(hook.getState()).toMatchObject({
            kind: 'alpha',
            status: 'error',
            error: '未找到 FFmpeg',
        });

        // Unknown error code falls back to defaultValue (the code itself)
        startAlphaVideoExportMock.mockResolvedValueOnce({ ok: false, error: 'UNKNOWN_CODE' });
        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'from-start', 'prores');
        });
        expect(hook.getState()).toMatchObject({
            kind: 'alpha',
            status: 'error',
            error: 'UNKNOWN_CODE',
        });

        // Missing error code or thrown exception maps to remote.error
        mocks.translations.set('remote.error', '远程导出失败');
        startAlphaVideoExportMock.mockRejectedValueOnce(new Error('IPC boom'));
        await act(async () => {
            await hook.startAlphaExport(defaultPreset, 'from-start', 'prores');
        });
        expect(hook.getState()).toMatchObject({
            kind: 'alpha',
            status: 'error',
            error: '远程导出失败',
        });
        expect(hook.getRunning()).toBe(false);
    });

    describe('collaboration with useElectronVideoExportController via handleExportCommand', () => {
        const setupControllerEnv = () => {
            FakeMediaRecorder.instances = [];
            Object.defineProperty(globalThis, 'MediaRecorder', {
                configurable: true,
                writable: true,
                value: FakeMediaRecorder,
            });
            Object.defineProperty(globalThis, 'MediaStream', {
                configurable: true,
                writable: true,
                value: FakeMediaStream,
            });
            Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1920 });
            Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 1080 });
            Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: 1 });

            const rawVideoStream = new FakeMediaStream([createFakeTrack('video')]);
            const presetVideoStream = new FakeMediaStream([createFakeTrack('video')]);
            mocks.createPresetSizedVideoStream.mockReturnValue({
                stream: presetVideoStream as unknown as MediaStream,
                cleanup: vi.fn(),
            });
            Object.defineProperty(navigator, 'mediaDevices', {
                configurable: true,
                writable: true,
                value: { getDisplayMedia: vi.fn(async () => rawVideoStream as unknown as MediaStream) },
            });

            const chooseVideoExportPath = vi.fn(async () => ({
                canceled: false,
                filePath: '/tmp/window.mp4',
                exportToken: 'tok-window',
            }));
            const prepareVideoExportWindow = vi.fn(async () => ({ success: true }));
            const restoreVideoExportWindow = vi.fn(async () => undefined);
            const openVideoExportFile = vi.fn(async () => 'win-session-1');
            const appendVideoExportChunk = vi.fn(async () => undefined);
            const finishVideoExportFile = vi.fn(async () => undefined);
            const abortVideoExportFile = vi.fn(async () => undefined);

            installAlphaBridge({
                chooseVideoExportPath,
                prepareVideoExportWindow,
                restoreVideoExportWindow,
                openVideoExportFile,
                appendVideoExportChunk,
                finishVideoExportFile,
                abortVideoExportFile,
            });

            const audio = document.createElement('audio') as HTMLAudioElement & {
                captureStream?: () => MediaStream;
            };
            Object.defineProperty(audio, 'paused', { configurable: true, get: () => true });
            Object.defineProperty(audio, 'duration', { configurable: true, get: () => 10 });
            vi.spyOn(audio, 'pause').mockImplementation(() => {});
            audio.captureStream = vi.fn(() => new FakeMediaStream([createFakeTrack('audio')]) as unknown as MediaStream);

            let latestState: VideoExportState = idleVideoExportState();
            let latestHandle!: (command: RemoteControlCommand) => boolean;

            const Harness: React.FC = () => {
                const audioRef = useRef<HTMLAudioElement | null>(audio);
                const { exportState, handleExportCommand } = useElectronVideoExportController({
                    isElectronWindow: true,
                    audioRef,
                    navigateToPlayer: vi.fn(),
                    pausePlayback: vi.fn(),
                    resumePlayback: vi.fn(async () => undefined),
                });
                latestState = exportState;
                latestHandle = handleExportCommand;
                return null;
            };

            root = createRoot(container);
            act(() => {
                root!.render(React.createElement(Harness));
            });

            return {
                getState: () => latestState,
                dispatch: (command: RemoteControlCommand) => {
                    let handled = false;
                    act(() => {
                        handled = latestHandle(command);
                    });
                    return handled;
                },
                chooseVideoExportPath,
                abortVideoExportFile,
            };
        };

        it('enforces shared runningRef mutual exclusion and routes cancel-export to the active export mode', async () => {
            const alphaDeferred = createDeferred<AlphaVideoExportResult>();
            startAlphaVideoExportMock.mockReturnValueOnce(alphaDeferred.promise);

            const ctrl = setupControllerEnv();

            // 1. Start alpha export -> blocks concurrent normal window export
            expect(ctrl.dispatch({
                type: 'start-export',
                preset: defaultPreset,
                startMode: 'from-start',
                alphaFormat: 'prores',
            })).toBe(true);
            await act(async () => {
                await flushMicrotasks();
            });
            expect(ctrl.getState()).toMatchObject({ kind: 'alpha', status: 'preparing' });

            // Attempt normal window export while alpha is running -> ignored by shared runningRef
            ctrl.dispatch({
                type: 'start-export',
                preset: defaultPreset,
                startMode: 'from-start',
            });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(ctrl.chooseVideoExportPath).not.toHaveBeenCalled();

            // cancel-export routes to cancelAlphaExport -> calls cancelAlphaVideoExport
            expect(ctrl.dispatch({ type: 'cancel-export' })).toBe(true);
            expect(cancelAlphaVideoExportMock).toHaveBeenCalledTimes(1);

            alphaDeferred.resolve({ ok: false, canceled: true });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(ctrl.getState().status).toBe('idle');

            // 2. Start normal window export -> blocks concurrent alpha export
            ctrl.dispatch({
                type: 'start-export',
                preset: defaultPreset,
                startMode: 'from-start',
            });
            await act(async () => {
                await flushMicrotasks();
            });
            for (let i = 0; i < 3; i += 1) {
                await act(async () => {
                    await vi.advanceTimersByTimeAsync(1000);
                    await flushMicrotasks();
                });
            }
            expect(ctrl.getState().status).toBe('recording');
            expect(FakeMediaRecorder.instances).toHaveLength(1);

            // Attempt alpha export while window recording is active -> ignored by shared runningRef
            ctrl.dispatch({
                type: 'start-export',
                preset: defaultPreset,
                startMode: 'from-start',
                alphaFormat: 'vp9',
            });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(startAlphaVideoExportMock).toHaveBeenCalledTimes(1);

            // cancel-export falls through cancelAlphaExport()===false to stopActiveExport(true)
            expect(ctrl.dispatch({ type: 'cancel-export' })).toBe(true);
            await act(async () => {
                await flushMicrotasks();
            });
            expect(cancelAlphaVideoExportMock).toHaveBeenCalledTimes(1);
            expect(FakeMediaRecorder.instances[0].stop).toHaveBeenCalledTimes(1);
            expect(ctrl.abortVideoExportFile).toHaveBeenCalledWith('win-session-1');
            expect(ctrl.getState().status).toBe('idle');
        });
    });
});
