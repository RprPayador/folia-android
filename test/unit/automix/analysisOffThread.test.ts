import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MelSpectrogram } from '@/services/analysis/beatThis';
import type { TrackProfile } from '@/services/automix/trackProfile';

// test/unit/automix/analysisOffThread.test.ts
// Covers the off-thread Automix analysis scheduler: silent fallback when Worker is unavailable,
// singleton Worker reuse with id-matched replies, and permanent decline() on construction,
// onerror, or postMessage failures settling all pending requests back to the main thread.

const { melSpectrogramMock, analyseTrackMock, measureProgramLoudnessMock } = vi.hoisted(() => ({
    melSpectrogramMock: vi.fn(),
    analyseTrackMock: vi.fn(),
    measureProgramLoudnessMock: vi.fn(),
}));

vi.mock('@/services/analysis/beatThis', () => ({
    melSpectrogram: (...args: unknown[]) => melSpectrogramMock(...args),
}));

vi.mock('@/services/automix/trackProfile', () => ({
    analyseTrack: (...args: unknown[]) => analyseTrackMock(...args),
}));

vi.mock('@/services/automix/signalAnalysis', () => ({
    measureProgramLoudness: (...args: unknown[]) => measureProgramLoudnessMock(...args),
}));

interface PostedMessage {
    id: number;
    kind: 'mel' | 'profile' | 'loudness';
    [key: string]: unknown;
}

class FakeWorker {
    static instances: FakeWorker[] = [];

    readonly url: URL | string;
    readonly options: WorkerOptions | undefined;
    readonly posted: PostedMessage[] = [];
    readonly terminate = vi.fn();
    onmessage: ((event: MessageEvent<{ id: number; result?: unknown; error?: string }>) => void) | null = null;
    onerror: ((event: { message?: string }) => void) | null = null;
    postMessageImpl: ((message: PostedMessage) => void) | null = null;

    constructor(url: URL | string, options?: WorkerOptions) {
        this.url = url;
        this.options = options;
        FakeWorker.instances.push(this);
    }

    postMessage(message: PostedMessage): void {
        if (this.postMessageImpl) {
            this.postMessageImpl(message);
            return;
        }
        this.posted.push(message);
    }

    emitMessage(data: { id: number; result?: unknown; error?: string }): void {
        this.onmessage?.({ data } as MessageEvent<{ id: number; result?: unknown; error?: string }>);
    }

    emitError(message?: string): void {
        this.onerror?.({ message });
    }
}

const makeMel = (value: number): MelSpectrogram => ({
    data: new Float32Array([value]),
    frames: 1,
});

const makeProfile = (tempoBpm: number): TrackProfile => ({
    tempoBpm,
} as unknown as TrackProfile);

const loadSubject = async () => import('@/services/automix/analysisOffThread');

describe('analysisOffThread', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        FakeWorker.instances = [];
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('silently falls back to main thread when Worker is undefined', async () => {
        vi.stubGlobal('Worker', undefined);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });

        const mainMel = makeMel(1);
        const mainProfile = makeProfile(124);
        const mainLoudness = { loudness: -14.2, peak: 0.92 };
        melSpectrogramMock.mockResolvedValue(mainMel);
        analyseTrackMock.mockResolvedValue(mainProfile);
        measureProgramLoudnessMock.mockReturnValue(mainLoudness);

        const subject = await loadSubject();
        const mono = new Float32Array([0.1, 0.2]);
        const mid = new Float32Array([0.3, 0.4]);
        const side = new Float32Array([0.05, -0.05]);

        expect(await subject.melSpectrogramOffThread(mono)).toBe(mainMel);
        expect(await subject.analyseTrackOffThread(mono, 22050, { side })).toBe(mainProfile);
        expect(await subject.measureProgramLoudnessOffThread(mid, side, 22050)).toEqual(mainLoudness);

        expect(melSpectrogramMock).toHaveBeenCalledWith(mono);
        expect(analyseTrackMock).toHaveBeenCalledWith(mono, 22050, { side });
        expect(measureProgramLoudnessMock).toHaveBeenCalledWith(mid, side, 22050);
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('reuses a singleton Worker, matches out-of-order replies by id, and ignores unknown ids', async () => {
        vi.stubGlobal('Worker', FakeWorker);

        const subject = await loadSubject();
        const mono = new Float32Array([0.2, -0.2]);
        const mid = new Float32Array([0.4, 0.5]);

        const workerMel = makeMel(9);
        const workerProfile = makeProfile(128);
        const workerLoudness = { loudness: -11.5, peak: 0.88 };

        const melPromise = subject.melSpectrogramOffThread(mono);
        const profilePromise = subject.analyseTrackOffThread(mono, 22050);
        const loudnessPromise = subject.measureProgramLoudnessOffThread(mid, null, 22050);

        expect(FakeWorker.instances).toHaveLength(1);
        const worker = FakeWorker.instances[0];
        expect(worker.options).toEqual({ type: 'module' });
        expect(String(worker.url)).toContain('automixAnalysis.worker.ts');
        expect(worker.posted).toHaveLength(3);

        const [melMsg, profileMsg, loudnessMsg] = worker.posted;
        expect(melMsg).toMatchObject({ kind: 'mel', mono });
        expect(profileMsg).toMatchObject({ kind: 'profile', mono, sampleRate: 22050, options: {} });
        expect(loudnessMsg).toMatchObject({ kind: 'loudness', mid, side: null, sampleRate: 22050 });
        expect(new Set([melMsg.id, profileMsg.id, loudnessMsg.id]).size).toBe(3);

        // Unknown id must be ignored without settling active requests.
        worker.emitMessage({ id: 99999, result: makeMel(999) });
        worker.emitMessage({ id: loudnessMsg.id, result: workerLoudness });
        worker.emitMessage({ id: melMsg.id, result: workerMel });
        worker.emitMessage({ id: profileMsg.id, result: workerProfile });

        expect(await melPromise).toBe(workerMel);
        expect(await profilePromise).toBe(workerProfile);
        expect(await loudnessPromise).toEqual(workerLoudness);

        expect(melSpectrogramMock).not.toHaveBeenCalled();
        expect(analyseTrackMock).not.toHaveBeenCalled();
        expect(measureProgramLoudnessMock).not.toHaveBeenCalled();

        // A per-request error reply falls back to main thread without declining the Worker.
        const fallbackMel = makeMel(42);
        melSpectrogramMock.mockResolvedValueOnce(fallbackMel);
        const failedReplyPromise = subject.melSpectrogramOffThread(mono);
        const retryMsg = worker.posted[3];
        worker.emitMessage({ id: retryMsg.id, error: 'transient failure' });
        expect(await failedReplyPromise).toBe(fallbackMel);
        expect(worker.terminate).not.toHaveBeenCalled();
    });

    it('declines permanently and falls back to main thread when Worker constructor throws', async () => {
        const constructSpy = vi.fn();
        function ThrowingWorker() {
            constructSpy();
            throw new Error('module worker blocked');
        }
        vi.stubGlobal('Worker', ThrowingWorker);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });

        const mainMel = makeMel(3);
        const mainLoudness = { loudness: -16, peak: 0.7 };
        melSpectrogramMock.mockResolvedValue(mainMel);
        measureProgramLoudnessMock.mockReturnValue(mainLoudness);

        const subject = await loadSubject();
        const mono = new Float32Array([0.1]);

        expect(await subject.melSpectrogramOffThread(mono)).toBe(mainMel);
        expect(constructSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(String(warnSpy.mock.calls[0][0])).toContain('module worker blocked');

        // Subsequent calls must not attempt to construct Worker again.
        expect(await subject.measureProgramLoudnessOffThread(mono, null, 22050)).toEqual(mainLoudness);
        expect(constructSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it('declines on worker.onerror, terminates Worker, settles all pending promises, and locks off-thread', async () => {
        vi.stubGlobal('Worker', FakeWorker);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });

        const mainMel = makeMel(5);
        const mainProfile = makeProfile(118);
        const mainLoudness = { loudness: -13.1, peak: 0.8 };
        melSpectrogramMock.mockResolvedValue(mainMel);
        analyseTrackMock.mockResolvedValue(mainProfile);
        measureProgramLoudnessMock.mockReturnValue(mainLoudness);

        const subject = await loadSubject();
        const mono = new Float32Array([0.5, -0.5]);

        const melPromise = subject.melSpectrogramOffThread(mono);
        const profilePromise = subject.analyseTrackOffThread(mono, 22050);
        const worker = FakeWorker.instances[0];

        worker.emitError('script load failed');

        expect(await melPromise).toBe(mainMel);
        expect(await profilePromise).toBe(mainProfile);
        expect(worker.terminate).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(String(warnSpy.mock.calls[0][0])).toContain('script load failed');

        // Permanent decline lock prevents creating a second Worker.
        expect(await subject.measureProgramLoudnessOffThread(mono, null, 22050)).toEqual(mainLoudness);
        expect(FakeWorker.instances).toHaveLength(1);
    });

    it('declines on postMessage structured-clone error, terminates Worker, settles concurrent pending promises, and locks off-thread', async () => {
        vi.stubGlobal('Worker', FakeWorker);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });

        const mainMel = makeMel(7);
        const mainProfile = makeProfile(132);
        const mainLoudness = { loudness: -10.5, peak: 0.95 };
        melSpectrogramMock.mockResolvedValue(mainMel);
        analyseTrackMock.mockResolvedValue(mainProfile);
        measureProgramLoudnessMock.mockReturnValue(mainLoudness);

        const subject = await loadSubject();
        const mono = new Float32Array([0.25, 0.75]);

        const firstPromise = subject.melSpectrogramOffThread(mono);
        const worker = FakeWorker.instances[0];

        // Second postMessage throws a structured-clone error while first is still pending.
        worker.postMessageImpl = () => {
            throw new Error('DataCloneError');
        };
        const secondPromise = subject.analyseTrackOffThread(mono, 22050);

        expect(await firstPromise).toBe(mainMel);
        expect(await secondPromise).toBe(mainProfile);
        expect(worker.terminate).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(String(warnSpy.mock.calls[0][0])).toContain('DataCloneError');

        // Permanent decline lock stays active for all future calls.
        expect(await subject.measureProgramLoudnessOffThread(mono, null, 22050)).toEqual(mainLoudness);
        expect(FakeWorker.instances).toHaveLength(1);
    });
});
