// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '../../../src/types';
import type { RemoteControlCommand } from '../../../src/types/remoteControl';
import type { VideoExportPreset, VideoExportState } from '../../../src/types/videoExport';

// test/unit/videoExport/useElectronVideoExportController.test.ts
// Deterministic behavioral unit tests for the main Electron window video export controller state machine and cleanup contracts.

const mocks = vi.hoisted(() => ({
    isHifiRoute: vi.fn<() => boolean>(() => false),
    isExternalRoute: vi.fn<() => boolean>(() => false),
    isVideoExportFramePipelineSupported: vi.fn<() => boolean>(() => true),
    createPresetSizedVideoStream: vi.fn<(stream: MediaStream, preset: VideoExportPreset) => { stream: MediaStream; cleanup: () => void }>(),
}));

vi.mock('react-i18next', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-i18next')>()),
    useTranslation: () => ({ t: (key: string) => key }),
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

const { useElectronVideoExportController } = await import('../../../src/hooks/useElectronVideoExportController');
const { usePlaybackStore } = await import('../../../src/stores/usePlaybackStore');
const { useAppChromeStore } = await import('../../../src/stores/useAppChromeStore');
const { useAppViewStore } = await import('../../../src/stores/useAppViewStore');
const { currentTime } = await import('../../../src/stores/motionSignals');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
    static instances: FakeMediaStream[] = [];
    readonly tracks: FakeTrack[];
    readonly getTracks: ReturnType<typeof vi.fn<() => FakeTrack[]>>;

    constructor(tracks: FakeTrack[] = []) {
        this.tracks = [...tracks];
        this.getTracks = vi.fn(() => this.tracks);
        FakeMediaStream.instances.push(this);
    }

    getVideoTracks() {
        return this.tracks.filter(track => track.kind === 'video');
    }

    getAudioTracks() {
        return this.tracks.filter(track => track.kind === 'audio');
    }
}

class FakeMediaRecorder {
    static isTypeSupported = vi.fn<(mimeType: string) => boolean>(() => true);
    static instances: FakeMediaRecorder[] = [];

    state: 'inactive' | 'recording' | 'paused' = 'inactive';
    ondataavailable: ((event: { data: { size: number; arrayBuffer: () => Promise<ArrayBuffer> } }) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onstop: (() => void) | null = null;

    start = vi.fn((_timeslice?: number) => {
        this.state = 'recording';
    });

    stop = vi.fn(() => {
        if (this.state === 'inactive') {
            return;
        }
        this.state = 'inactive';
        this.onstop?.();
    });

    constructor(
        public readonly stream: MediaStream,
        public readonly options?: MediaRecorderOptions,
    ) {
        FakeMediaRecorder.instances.push(this);
    }

    emitChunk(bytes: Uint8Array) {
        const copy = bytes.slice();
        this.ondataavailable?.({
            data: {
                size: copy.byteLength,
                arrayBuffer: async () => copy.buffer,
            },
        });
    }

    emitError() {
        this.state = 'inactive';
        this.onerror?.(new Event('error'));
    }
}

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
    id: 'song-1',
    name: 'Nocturne',
    artists: [{ id: 'artist-1', name: 'Chopin' }],
    album: { id: 'album-1', name: 'Op. 9' },
    durationMs: 10_000,
};

type FakeElectronBridge = {
    chooseVideoExportPath: ReturnType<typeof vi.fn>;
    prepareVideoExportWindow: ReturnType<typeof vi.fn>;
    restoreVideoExportWindow: ReturnType<typeof vi.fn>;
    openVideoExportFile: ReturnType<typeof vi.fn>;
    appendVideoExportChunk: ReturnType<typeof vi.fn>;
    finishVideoExportFile: ReturnType<typeof vi.fn>;
    abortVideoExportFile: ReturnType<typeof vi.fn>;
};

const createFakeElectronBridge = (): FakeElectronBridge => ({
    chooseVideoExportPath: vi.fn(async () => ({
        canceled: false,
        filePath: '/tmp/Nocturne-1920x1080.mp4',
        exportToken: 'tok-1',
    })),
    prepareVideoExportWindow: vi.fn(async () => ({ success: true })),
    restoreVideoExportWindow: vi.fn(async () => undefined),
    openVideoExportFile: vi.fn(async () => 'session-1'),
    appendVideoExportChunk: vi.fn(async () => undefined),
    finishVideoExportFile: vi.fn(async () => undefined),
    abortVideoExportFile: vi.fn(async () => undefined),
});

const createFakeAudioElement = (options?: {
    paused?: boolean;
    loop?: boolean;
    currentTime?: number;
    duration?: number;
    audioStream?: FakeMediaStream;
}) => {
    const audio = document.createElement('audio') as HTMLAudioElement & {
        captureStream?: () => MediaStream;
    };
    let paused = options?.paused ?? true;
    let time = options?.currentTime ?? 2.5;
    const durationVal = options?.duration ?? 10;

    Object.defineProperty(audio, 'paused', {
        configurable: true,
        get: () => paused,
        set: (value: boolean) => {
            paused = value;
        },
    });
    Object.defineProperty(audio, 'currentTime', {
        configurable: true,
        get: () => time,
        set: (value: number) => {
            time = value;
        },
    });
    Object.defineProperty(audio, 'duration', {
        configurable: true,
        get: () => durationVal,
    });

    audio.loop = options?.loop ?? true;
    const pauseSpy = vi.spyOn(audio, 'pause').mockImplementation(() => {
        paused = true;
    });
    const addListenerSpy = vi.spyOn(audio, 'addEventListener');
    const removeListenerSpy = vi.spyOn(audio, 'removeEventListener');

    const stream = options?.audioStream ?? new FakeMediaStream([createFakeTrack('audio')]);
    audio.captureStream = vi.fn(() => stream as unknown as MediaStream);

    return {
        audio,
        audioStream: stream,
        pauseSpy,
        addListenerSpy,
        removeListenerSpy,
        setTime: (nextTime: number) => {
            time = nextTime;
        },
    };
};

describe('useElectronVideoExportController', () => {
    const originalMediaRecorder = globalThis.MediaRecorder;
    const originalMediaStream = globalThis.MediaStream;
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const originalDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const originalElectron = (window as { electron?: unknown }).electron;

    let container: HTMLDivElement;
    let root: Root | null = null;
    let electronBridge: FakeElectronBridge;
    let rawVideoStream: FakeMediaStream;
    let presetVideoStream: FakeMediaStream;
    let presetStreamCleanup: ReturnType<typeof vi.fn<() => void>>;
    let getDisplayMediaMock: ReturnType<typeof vi.fn>;

    const setViewport = (width: number, height: number, dpr = 1) => {
        Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
        Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, writable: true, value: dpr });
    };

    const mountController = (overrides?: {
        isElectronWindow?: boolean;
        audioElement?: HTMLAudioElement | null;
        navigateToPlayer?: () => void;
        pausePlayback?: () => void;
        resumePlayback?: () => Promise<void>;
    }) => {
        const audioRef = { current: overrides && 'audioElement' in overrides ? overrides.audioElement! : createFakeAudioElement().audio };
        const navigateToPlayer = overrides?.navigateToPlayer ?? vi.fn();
        const pausePlayback = overrides?.pausePlayback ?? vi.fn();
        const resumePlayback = overrides?.resumePlayback ?? vi.fn(async () => undefined);

        let latestState!: VideoExportState;
        let latestHandle!: (command: RemoteControlCommand) => boolean;

        const Harness: React.FC = () => {
            const { exportState, handleExportCommand } = useElectronVideoExportController({
                isElectronWindow: overrides?.isElectronWindow ?? true,
                audioRef,
                navigateToPlayer,
                pausePlayback,
                resumePlayback,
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
            navigateToPlayer,
            pausePlayback,
            resumePlayback,
            audioRef,
        };
    };

    const advanceCountdownToRecording = async () => {
        await act(async () => {
            await flushMicrotasks();
        });
        for (let step = 0; step < 3; step += 1) {
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1000);
                await flushMicrotasks();
            });
        }
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        FakeMediaRecorder.instances = [];
        FakeMediaRecorder.isTypeSupported = vi.fn(() => true);
        FakeMediaStream.instances = [];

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

        setViewport(1920, 1080, 1);

        rawVideoStream = new FakeMediaStream([createFakeTrack('video')]);
        presetVideoStream = new FakeMediaStream([createFakeTrack('video')]);
        presetStreamCleanup = vi.fn();

        getDisplayMediaMock = vi.fn(async () => rawVideoStream as unknown as MediaStream);
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            writable: true,
            value: { getDisplayMedia: getDisplayMediaMock },
        });

        mocks.isHifiRoute.mockReturnValue(false);
        mocks.isExternalRoute.mockReturnValue(false);
        mocks.isVideoExportFramePipelineSupported.mockReturnValue(true);
        mocks.createPresetSizedVideoStream.mockImplementation(() => ({
            stream: presetVideoStream as unknown as MediaStream,
            cleanup: presetStreamCleanup,
        }));

        electronBridge = createFakeElectronBridge();
        (window as { electron?: unknown }).electron = electronBridge;

        usePlaybackStore.setState({
            currentSong: defaultSong,
            duration: 10,
        });
        useAppChromeStore.setState({ isPlayerChromeHidden: false });
        useAppViewStore.setState({ isPanelOpen: true });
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
        if (originalElectron === undefined) {
            delete (window as { electron?: unknown }).electron;
        } else {
            (window as { electron?: unknown }).electron = originalElectron;
        }

        usePlaybackStore.setState({ currentSong: null, duration: 0 });
        useAppChromeStore.setState({ isPlayerChromeHidden: false });
        useAppViewStore.setState({ isPanelOpen: false });
        currentTime.set(0);
        document.head.querySelectorAll('style[data-folia-video-export-cursor-guard]').forEach(node => node.remove());
    });

    describe('pre-checks and routing guards', () => {
        it('ignores start-export when not in an Electron window and returns false for unknown commands', async () => {
            const ctrl = mountController({ isElectronWindow: false });

            expect(ctrl.dispatch({ type: 'play-pause' })).toBe(false);
            expect(ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' })).toBe(true);

            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState().status).toBe('idle');
            expect(electronBridge.chooseVideoExportPath).not.toHaveBeenCalled();
        });

        it('blocks export with localized error on HiFi route and external route', async () => {
            mocks.isHifiRoute.mockReturnValue(true);
            const ctrl = mountController();

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'hifi.videoExportUnavailable',
            });
            expect(electronBridge.chooseVideoExportPath).not.toHaveBeenCalled();

            mocks.isHifiRoute.mockReturnValue(false);
            mocks.isExternalRoute.mockReturnValue(true);

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'status.externalVideoExportUnavailable',
            });
        });

        it('returns export.noRecordableContent when audioElement or currentSong is missing', async () => {
            const noAudioCtrl = mountController({ audioElement: null });
            noAudioCtrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(noAudioCtrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'export.noRecordableContent',
            });

            act(() => {
                root!.unmount();
            });
            root = null;

            usePlaybackStore.setState({ currentSong: null });
            const noSongCtrl = mountController();
            noSongCtrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(noSongCtrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'export.noRecordableContent',
            });
        });

        it('returns export.windowRecordingUnsupported when Electron bridge methods or frame pipeline are missing', async () => {
            delete (window as { electron?: unknown }).electron;
            const ctrl = mountController();

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                error: 'export.windowRecordingUnsupported',
            });

            // Restore bridge, but disable frame pipeline support
            (window as { electron?: unknown }).electron = electronBridge;
            mocks.isVideoExportFramePipelineSupported.mockReturnValue(false);

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                error: 'export.windowRecordingUnsupported',
            });

            // Re-enable pipeline, remove one required bridge method
            mocks.isVideoExportFramePipelineSupported.mockReturnValue(true);
            (window as { electron?: Record<string, unknown> }).electron = {
                ...electronBridge,
                abortVideoExportFile: undefined,
            };

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                error: 'export.windowRecordingUnsupported',
            });
        });

        it('ignores re-entrant start-export while another export is running', async () => {
            const chooseDeferred = createDeferred<{ canceled: boolean; filePath?: string; exportToken?: string }>();
            electronBridge.chooseVideoExportPath.mockReturnValueOnce(chooseDeferred.promise);

            const ctrl = mountController();
            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });

            await act(async () => {
                await flushMicrotasks();
            });
            expect(electronBridge.chooseVideoExportPath).toHaveBeenCalledTimes(1);

            chooseDeferred.resolve({ canceled: true });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(ctrl.getState().status).toBe('idle');
        });
    });

    describe('dialog, file pre-open, resize retry, and countdown', () => {
        it('resets to idle without opening a file when save dialog is canceled', async () => {
            electronBridge.chooseVideoExportPath.mockResolvedValueOnce({ canceled: true });
            const ctrl = mountController();

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState().status).toBe('idle');
            expect(electronBridge.openVideoExportFile).not.toHaveBeenCalled();
            expect(electronBridge.prepareVideoExportWindow).not.toHaveBeenCalled();
            expect(electronBridge.abortVideoExportFile).not.toHaveBeenCalled();
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(1);
        });

        it('fails fast without touching the window when openVideoExportFile rejects', async () => {
            electronBridge.openVideoExportFile.mockRejectedValueOnce(new Error('EACCES: read-only disk'));
            const navigateToPlayer = vi.fn();
            const ctrl = mountController({ navigateToPlayer });

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                error: 'EACCES: read-only disk',
            });
            expect(navigateToPlayer).not.toHaveBeenCalled();
            expect(electronBridge.prepareVideoExportWindow).not.toHaveBeenCalled();
            expect(electronBridge.abortVideoExportFile).not.toHaveBeenCalled();
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(1);
        });

        it('retries prepareVideoExportWindow once when first waitForExportViewport times out', async () => {
            // Start with wrong viewport so first waitForExportViewport (1500ms) returns false.
            setViewport(800, 600, 1);
            let prepareCalls = 0;
            electronBridge.prepareVideoExportWindow.mockImplementation(async () => {
                prepareCalls += 1;
                if (prepareCalls === 2) {
                    setViewport(1920, 1080, 1);
                }
                return { success: true };
            });

            const ctrl = mountController();
            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });

            await act(async () => {
                await flushMicrotasks();
            });
            expect(prepareCalls).toBe(1);

            // Advance 1500ms for first waitForExportViewport timeout -> triggers 2nd prepareVideoExportWindow.
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1500);
                await flushMicrotasks();
            });
            expect(prepareCalls).toBe(2);
            expect(ctrl.getState().status).toBe('countdown');
            expect(ctrl.getState().countdown).toBe(3);

            // Cancel cleanly during countdown so no timers leak.
            ctrl.dispatch({ type: 'cancel-export' });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1000);
                await flushMicrotasks();
            });
            expect(ctrl.getState().status).toBe('idle');
        });

        it('aborts and resets to idle when canceled during the 3-second countdown', async () => {
            const fakeAudio = createFakeAudioElement({ paused: true, loop: true, currentTime: 3.5 });
            const ctrl = mountController({ audioElement: fakeAudio.audio });

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({ status: 'countdown', countdown: 3 });
            expect(document.head.querySelector('style[data-folia-video-export-cursor-guard="true"]')).not.toBeNull();
            expect(useAppChromeStore.getState().isPlayerChromeHidden).toBe(true);
            expect(useAppViewStore.getState().isPanelOpen).toBe(false);

            // Advance 1s -> countdown becomes 2
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1000);
                await flushMicrotasks();
            });
            expect(ctrl.getState()).toMatchObject({ status: 'countdown', countdown: 2 });

            // Cancel during countdown -> throws after current 1s wait finishes
            ctrl.dispatch({ type: 'cancel-export' });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1000);
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({ status: 'idle', error: null });
            expect(FakeMediaRecorder.instances).toHaveLength(0);
            expect(electronBridge.abortVideoExportFile).toHaveBeenCalledWith('session-1');
            expect(electronBridge.finishVideoExportFile).not.toHaveBeenCalled();
            expect(presetStreamCleanup).toHaveBeenCalledTimes(1);
            expect(useAppChromeStore.getState().isPlayerChromeHidden).toBe(false);
            expect(document.head.querySelector('style[data-folia-video-export-cursor-guard="true"]')).toBeNull();
            expect(fakeAudio.audio.loop).toBe(true);
            expect(fakeAudio.audio.currentTime).toBe(3.5);
            expect(currentTime.get()).toBe(3.5);
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(1);
        });
    });

    describe('writeChain ordering, progress polling, ended event, and auto-reset', () => {
        it('writes chunks sequentially via writeChain, ignores empty chunks, polls 250ms progress, auto-stops near exportDuration - 0.12, and verifies full finally cleanup', async () => {
            const fakeAudio = createFakeAudioElement({ paused: true, loop: true, currentTime: 4, duration: 10 });
            const ctrl = mountController({ audioElement: fakeAudio.audio });

            const firstChunkDeferred = createDeferred<void>();
            const writtenBytes: number[][] = [];
            electronBridge.appendVideoExportChunk
                .mockImplementationOnce(async (_id: string, buf: ArrayBuffer) => {
                    writtenBytes.push(Array.from(new Uint8Array(buf)));
                    await firstChunkDeferred.promise;
                })
                .mockImplementation(async (_id: string, buf: ArrayBuffer) => {
                    writtenBytes.push(Array.from(new Uint8Array(buf)));
                });

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await advanceCountdownToRecording();

            expect(ctrl.getState().status).toBe('recording');
            expect(FakeMediaRecorder.instances).toHaveLength(1);
            const recorder = FakeMediaRecorder.instances[0];
            expect(recorder.start).toHaveBeenCalledWith(1000);
            expect(ctrl.resumePlayback).toHaveBeenCalledTimes(1);

            // Emit 0-byte chunk (ignored), chunk 1 (blocked), and chunk 2 (queued behind chunk 1)
            recorder.emitChunk(new Uint8Array(0));
            recorder.emitChunk(new Uint8Array([1, 2]));
            recorder.emitChunk(new Uint8Array([3, 4]));
            await act(async () => {
                await flushMicrotasks();
            });
            expect(electronBridge.appendVideoExportChunk).toHaveBeenCalledTimes(1);
            expect(writtenBytes).toEqual([[1, 2]]);

            firstChunkDeferred.resolve();
            await act(async () => {
                await flushMicrotasks();
            });
            expect(electronBridge.appendVideoExportChunk).toHaveBeenCalledTimes(2);
            expect(writtenBytes).toEqual([[1, 2], [3, 4]]);

            // Advance playback to 5s and tick 250ms progress interval
            fakeAudio.setTime(5);
            await act(async () => {
                await vi.advanceTimersByTimeAsync(250);
            });
            expect(ctrl.getState()).toMatchObject({
                status: 'recording',
                elapsed: 5,
                progress: 0.5,
            });

            // Advance playback to 9.88s (exportDuration - 0.12) -> auto-stops recorder
            fakeAudio.setTime(9.88);
            await act(async () => {
                await vi.advanceTimersByTimeAsync(250);
                await flushMicrotasks();
            });

            expect(recorder.stop).toHaveBeenCalledTimes(1);
            expect(ctrl.getState()).toMatchObject({
                status: 'done',
                progress: 1,
                elapsed: 10,
                filePath: '/tmp/Nocturne-1920x1080.mp4',
            });

            // Verify normal-completion finally cleanup contract
            expect(electronBridge.finishVideoExportFile).toHaveBeenCalledWith('session-1');
            expect(electronBridge.abortVideoExportFile).not.toHaveBeenCalled();
            expect(fakeAudio.removeListenerSpy).toHaveBeenCalledWith('ended', expect.any(Function));

            const combinedStream = FakeMediaStream.instances[FakeMediaStream.instances.length - 1];
            expect(presetVideoStream.getTracks).toHaveBeenCalled();
            expect(fakeAudio.audioStream.getTracks).toHaveBeenCalled();
            expect(combinedStream.getTracks).toHaveBeenCalled();
            for (const track of [...presetVideoStream.tracks, ...fakeAudio.audioStream.tracks]) {
                expect(track.stop).toHaveBeenCalled();
            }

            expect(fakeAudio.audio.loop).toBe(true);
            expect(fakeAudio.pauseSpy).toHaveBeenCalledTimes(2); // initial pause + finally restore
            expect(fakeAudio.audio.currentTime).toBe(4);
            expect(currentTime.get()).toBe(4);
            expect(useAppChromeStore.getState().isPlayerChromeHidden).toBe(false);
            expect(document.head.querySelector('style[data-folia-video-export-cursor-guard="true"]')).toBeNull();
            expect(presetStreamCleanup).toHaveBeenCalledTimes(1);
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(1);

            // Auto-reset from 'done' to 'idle' after 3000ms
            await act(async () => {
                await vi.advanceTimersByTimeAsync(2999);
            });
            expect(ctrl.getState().status).toBe('done');
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1);
            });
            expect(ctrl.getState().status).toBe('idle');

            // Verify runningRef was released by starting another export (canceled at dialog)
            electronBridge.chooseVideoExportPath.mockResolvedValueOnce({ canceled: true });
            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });
            expect(electronBridge.chooseVideoExportPath).toHaveBeenCalledTimes(2);
        });

        it('stops recording, aborts open file, cleans up all resources, and auto-resets error after 4s on chunk write failure', async () => {
            const fakeAudio = createFakeAudioElement({ paused: true, loop: true, currentTime: 1.5, duration: 10 });
            const ctrl = mountController({ audioElement: fakeAudio.audio });

            electronBridge.appendVideoExportChunk.mockRejectedValueOnce(new Error('ENOSPC: no space left'));

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await advanceCountdownToRecording();

            const recorder = FakeMediaRecorder.instances[0];
            recorder.emitChunk(new Uint8Array([9, 9]));
            recorder.emitChunk(new Uint8Array([8, 8]));

            await act(async () => {
                await flushMicrotasks();
            });

            expect(recorder.stop).toHaveBeenCalledTimes(1);
            // Second chunk must not be appended after first chunk failed
            expect(electronBridge.appendVideoExportChunk).toHaveBeenCalledTimes(1);
            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'ENOSPC: no space left',
            });

            // Verify error-path finally cleanup contract
            expect(electronBridge.finishVideoExportFile).not.toHaveBeenCalled();
            expect(electronBridge.abortVideoExportFile).toHaveBeenCalledWith('session-1');
            expect(fakeAudio.removeListenerSpy).toHaveBeenCalledWith('ended', expect.any(Function));
            const combinedStream = FakeMediaStream.instances[FakeMediaStream.instances.length - 1];
            expect(presetVideoStream.getTracks).toHaveBeenCalled();
            expect(fakeAudio.audioStream.getTracks).toHaveBeenCalled();
            expect(combinedStream.getTracks).toHaveBeenCalled();
            expect(fakeAudio.audio.loop).toBe(true);
            expect(fakeAudio.audio.currentTime).toBe(1.5);
            expect(currentTime.get()).toBe(1.5);
            expect(useAppChromeStore.getState().isPlayerChromeHidden).toBe(false);
            expect(document.head.querySelector('style[data-folia-video-export-cursor-guard="true"]')).toBeNull();
            expect(presetStreamCleanup).toHaveBeenCalledTimes(1);
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(1);

            // Auto-reset from 'error' to 'idle' after 4000ms
            await act(async () => {
                await vi.advanceTimersByTimeAsync(3999);
            });
            expect(ctrl.getState().status).toBe('error');
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1);
            });
            expect(ctrl.getState().status).toBe('idle');
        });

        it('stops recording on audio ended event and supports startMode=current', async () => {
            const fakeAudio = createFakeAudioElement({ paused: false, loop: false, currentTime: 4, duration: 10 });
            const ctrl = mountController({ audioElement: fakeAudio.audio });

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'current' });
            await advanceCountdownToRecording();

            // startMode='current' keeps currentTime at 4, exportDuration = 10 - 4 = 6
            expect(ctrl.getState().duration).toBe(6);

            const recorder = FakeMediaRecorder.instances[0];
            await act(async () => {
                fakeAudio.audio.dispatchEvent(new Event('ended'));
                await flushMicrotasks();
            });

            expect(recorder.stop).toHaveBeenCalledTimes(1);
            expect(ctrl.getState().status).toBe('done');
            expect(electronBridge.finishVideoExportFile).toHaveBeenCalledWith('session-1');
            // wasPaused was false -> pause() was called once on start, not restored in finally
            expect(fakeAudio.pauseSpy).toHaveBeenCalledTimes(1);
        });

        it('enters error state when no supported export codec is available or window resize fails', async () => {
            FakeMediaRecorder.isTypeSupported.mockReturnValue(false);
            const ctrl = mountController();

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'export.noExportCodec',
            });
            expect(electronBridge.chooseVideoExportPath).not.toHaveBeenCalled();
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(1);

            FakeMediaRecorder.isTypeSupported.mockReturnValue(true);
            electronBridge.prepareVideoExportWindow.mockResolvedValueOnce({ success: false });

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'export.windowResizeFailed',
            });
            expect(electronBridge.abortVideoExportFile).toHaveBeenCalledWith('session-1');
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(2);
        });

        it('finalizes cleanly on stop-export and aborts on recorder.onerror', async () => {
            const fakeAudio = createFakeAudioElement({ paused: false, loop: false, currentTime: 0, duration: 10 });
            const ctrl = mountController({ audioElement: fakeAudio.audio });

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await advanceCountdownToRecording();

            expect(ctrl.dispatch({ type: 'stop-export' })).toBe(true);
            await act(async () => {
                await flushMicrotasks();
            });

            expect(ctrl.getState().status).toBe('done');
            expect(electronBridge.finishVideoExportFile).toHaveBeenCalledWith('session-1');
            expect(electronBridge.abortVideoExportFile).not.toHaveBeenCalled();

            // Next export encounters recorder.onerror
            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await advanceCountdownToRecording();

            const secondRecorder = FakeMediaRecorder.instances[1];
            await act(async () => {
                secondRecorder.emitError();
                await flushMicrotasks();
            });

            expect(ctrl.getState()).toMatchObject({
                status: 'error',
                presetId: defaultPreset.id,
                error: 'export.recorderUnknownError',
            });
            expect(electronBridge.abortVideoExportFile).toHaveBeenCalledWith('session-1');
        });

        it('aborts file and cleans up all resources when canceled mid-recording or when component unmounts', async () => {
            const fakeAudio = createFakeAudioElement({ paused: true, loop: true, currentTime: 2, duration: 10 });
            const ctrl = mountController({ audioElement: fakeAudio.audio });

            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await advanceCountdownToRecording();

            const recorder = FakeMediaRecorder.instances[0];
            ctrl.dispatch({ type: 'cancel-export' });
            await act(async () => {
                await flushMicrotasks();
            });

            expect(recorder.stop).toHaveBeenCalledTimes(1);
            expect(ctrl.getState().status).toBe('idle');
            expect(electronBridge.abortVideoExportFile).toHaveBeenCalledWith('session-1');
            expect(electronBridge.finishVideoExportFile).not.toHaveBeenCalled();
            expect(fakeAudio.removeListenerSpy).toHaveBeenCalledWith('ended', expect.any(Function));
            expect(presetStreamCleanup).toHaveBeenCalledTimes(1);
            expect(useAppChromeStore.getState().isPlayerChromeHidden).toBe(false);
            expect(document.head.querySelector('style[data-folia-video-export-cursor-guard="true"]')).toBeNull();
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(1);

            // Verify interval was cleared: advancing time does not mutate state back to 'recording'
            fakeAudio.setTime(6);
            await act(async () => {
                await vi.advanceTimersByTimeAsync(500);
            });
            expect(ctrl.getState().status).toBe('idle');

            // Start a second recording and unmount mid-recording -> triggers stopActiveExport(true)
            ctrl.dispatch({ type: 'start-export', preset: defaultPreset, startMode: 'from-start' });
            await advanceCountdownToRecording();

            const secondRecorder = FakeMediaRecorder.instances[1];
            act(() => {
                root!.unmount();
            });
            root = null;
            await act(async () => {
                await flushMicrotasks();
            });

            expect(secondRecorder.stop).toHaveBeenCalledTimes(1);
            expect(electronBridge.abortVideoExportFile).toHaveBeenCalledTimes(2);
            expect(electronBridge.restoreVideoExportWindow).toHaveBeenCalledTimes(2);
        });
    });
});
