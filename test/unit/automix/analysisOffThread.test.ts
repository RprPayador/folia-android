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
    kind: 'load' | 'release' | 'mel' | 'profile' | 'loudness';
    [key: string]: unknown;
}

interface WorkerReply {
    id: number;
    result?: unknown;
    error?: string;
    returned?: { mid: Float32Array; side: Float32Array | null };
    returnedMono?: Float32Array;
}

class FakeWorker {
    static instances: FakeWorker[] = [];

    readonly url: URL | string;
    readonly options: WorkerOptions | undefined;
    readonly posted: PostedMessage[] = [];
    readonly transfers: Array<ArrayBuffer[] | undefined> = [];
    readonly terminate = vi.fn();
    onmessage: ((event: MessageEvent<WorkerReply>) => void) | null = null;
    onerror: ((event: { message?: string }) => void) | null = null;
    postMessageImpl: ((message: PostedMessage, transfer?: ArrayBuffer[]) => void) | null = null;

    constructor(url: URL | string, options?: WorkerOptions) {
        this.url = url;
        this.options = options;
        FakeWorker.instances.push(this);
    }

    postMessage(message: PostedMessage, transfer?: ArrayBuffer[]): void {
        if (this.postMessageImpl) {
            this.postMessageImpl(message, transfer);
            return;
        }
        this.transfers.push(transfer ? [...transfer] : undefined);
        if (transfer && transfer.length > 0) {
            const cloned = structuredClone(message, { transfer });
            this.posted.push(cloned);
            return;
        }
        this.posted.push(message);
    }

    emitMessage(data: WorkerReply): void {
        this.onmessage?.({ data } as MessageEvent<WorkerReply>);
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

    it('transfers mid and side once in openTrackAnalysisSession, reuses sessionId, and releases once', async () => {
        vi.stubGlobal('Worker', FakeWorker);

        const subject = await loadSubject();
        const mid = new Float32Array([0.1, 0.2, 0.3, 0.4]);
        const side = new Float32Array([0.05, -0.05, 0.02, -0.02]);
        const midBuf = mid.buffer;
        const sideBuf = side.buffer;

        const session = subject.openTrackAnalysisSession(mid, side, 22050);

        // Main-thread views are detached immediately on transfer.
        expect(mid.byteLength).toBe(0);
        expect(side.byteLength).toBe(0);

        const worker = FakeWorker.instances[0];
        expect(worker.posted).toHaveLength(1);
        expect(worker.transfers[0]).toEqual([midBuf, sideBuf]);
        const loadMsg = worker.posted[0];
        expect(loadMsg.kind).toBe('load');
        expect(loadMsg.sampleRate).toBe(22050);
        expect(Array.from(loadMsg.mid as Float32Array)).toEqual(Array.from(new Float32Array([0.1, 0.2, 0.3, 0.4])));
        expect(Array.from(loadMsg.side as Float32Array)).toEqual(Array.from(new Float32Array([0.05, -0.05, 0.02, -0.02])));

        const flushMicrotasks = async () => {
            for (let i = 0; i < 4; i += 1) await Promise.resolve();
        };

        const workerLoudness = { loudness: -14, peak: 0.9 };
        const workerMel = makeMel(11);
        const workerProfile = makeProfile(125);

        worker.emitMessage({ id: loadMsg.id, result: true });

        const loudnessPromise = session.measureProgramLoudness();
        await flushMicrotasks();
        const loudnessMsg = worker.posted[1];
        expect(loudnessMsg).toMatchObject({ kind: 'loudness', sessionId: loadMsg.sessionId });
        expect(loudnessMsg.mid).toBeUndefined();
        expect(loudnessMsg.side).toBeUndefined();
        expect(worker.transfers[1]).toBeUndefined();
        worker.emitMessage({ id: loudnessMsg.id, result: workerLoudness });
        expect(await loudnessPromise).toEqual(workerLoudness);

        const melPromise = session.melSpectrogram();
        await flushMicrotasks();
        const melMsg = worker.posted[2];
        expect(melMsg).toMatchObject({ kind: 'mel', sessionId: loadMsg.sessionId });
        expect(melMsg.mono).toBeUndefined();
        worker.emitMessage({ id: melMsg.id, result: workerMel });
        expect(await melPromise).toBe(workerMel);

        const profilePromise = session.analyseTrack({ partial: false, grid: null, gridless: true });
        await flushMicrotasks();
        const profileMsg = worker.posted[3];
        expect(profileMsg).toMatchObject({
            kind: 'profile',
            sessionId: loadMsg.sessionId,
            options: { partial: false, grid: null, gridless: true },
        });
        expect(profileMsg.mono).toBeUndefined();
        worker.emitMessage({ id: profileMsg.id, result: workerProfile });
        expect(await profilePromise).toBe(workerProfile);

        // release() sends a single release message and is idempotent.
        session.release();
        session.release();
        expect(worker.posted).toHaveLength(5);
        expect(worker.posted[4]).toMatchObject({ kind: 'release', sessionId: loadMsg.sessionId });
    });

    it('deduplicates shared ArrayBuffer references and copies partial subarray views before transferring', async () => {
        vi.stubGlobal('Worker', FakeWorker);

        const subject = await loadSubject();

        // Duplicate full-buffer reference (mid === side): transfer list contains buffer only once.
        const sharedFull = new Float32Array([0.2, 0.4]);
        const sharedBuf = sharedFull.buffer;
        const dupSession = subject.openTrackAnalysisSession(sharedFull, sharedFull, 22050);
        const worker = FakeWorker.instances[0];
        expect(worker.transfers[0]).toEqual([sharedBuf]);
        expect(sharedFull.byteLength).toBe(0);
        dupSession.release();

        // Partial subarray view: copies slice so parent backing buffer stays intact.
        const parent = new Float32Array([1, 2, 3, 4, 5, 6]);
        const slice = parent.subarray(1, 4);
        const workerMel = makeMel(8);
        const melPromise = subject.melSpectrogramOffThread(slice, { transfer: true });
        const melMsg = worker.posted[2];
        expect(parent.byteLength).toBe(6 * 4);
        expect(Array.from(slice)).toEqual([2, 3, 4]);
        expect(Array.from(melMsg.mono as Float32Array)).toEqual([2, 3, 4]);
        expect(worker.transfers[2]).toHaveLength(1);
        expect(worker.transfers[2]?.[0]).not.toBe(parent.buffer);
        worker.emitMessage({ id: melMsg.id, result: workerMel });
        expect(await melPromise).toBe(workerMel);
    });

    it('falls back to main thread for openTrackAnalysisSession when Worker is undefined', async () => {
        vi.stubGlobal('Worker', undefined);

        const mainLoudness = { loudness: -15.2, peak: 0.85 };
        const mainMel = makeMel(2);
        const mainProfile = makeProfile(116);
        measureProgramLoudnessMock.mockReturnValue(mainLoudness);
        melSpectrogramMock.mockResolvedValue(mainMel);
        analyseTrackMock.mockResolvedValue(mainProfile);

        const subject = await loadSubject();
        const mid = new Float32Array([0.1, 0.2]);
        const side = new Float32Array([0.02, -0.02]);
        const session = subject.openTrackAnalysisSession(mid, side, 22050);

        expect(mid.byteLength).toBe(8);
        expect(await session.measureProgramLoudness()).toEqual(mainLoudness);
        expect(await session.melSpectrogram()).toBe(mainMel);
        expect(await session.analyseTrack({ partial: false })).toBe(mainProfile);
        session.release();

        expect(measureProgramLoudnessMock).toHaveBeenCalledWith(mid, side, 22050);
        expect(melSpectrogramMock).toHaveBeenCalledWith(mid);
        expect(analyseTrackMock).toHaveBeenCalledWith(mid, 22050, { partial: false, side });
    });

    it('restores returned buffers on worker error and falls back cleanly without detached views', async () => {
        vi.stubGlobal('Worker', FakeWorker);

        const mainLoudness = { loudness: -12.5, peak: 0.9 };
        const mainProfile = makeProfile(130);
        const mainMel = makeMel(55);
        measureProgramLoudnessMock.mockReturnValue(mainLoudness);
        analyseTrackMock.mockResolvedValue(mainProfile);
        melSpectrogramMock.mockResolvedValue(mainMel);

        const subject = await loadSubject();
        const mid = new Float32Array([0.3, 0.6]);
        const side = new Float32Array([0.1, -0.1]);
        const session = subject.openTrackAnalysisSession(mid, side, 22050);
        const worker = FakeWorker.instances[0];
        const loadMsg = worker.posted[0];
        worker.emitMessage({ id: loadMsg.id, result: true });

        const loudnessPromise = session.measureProgramLoudness();
        for (let i = 0; i < 4; i += 1) await Promise.resolve();
        const loudnessMsg = worker.posted[1];
        const returnedMid = loadMsg.mid as Float32Array;
        const returnedSide = loadMsg.side as Float32Array;
        worker.emitMessage({
            id: loudnessMsg.id,
            error: 'worker loudness failure',
            returned: { mid: returnedMid, side: returnedSide },
        });

        expect(await loudnessPromise).toEqual(mainLoudness);
        expect(measureProgramLoudnessMock).toHaveBeenCalledWith(returnedMid, returnedSide, 22050);

        // Subsequent calls on the same session reuse the restored main-thread buffers.
        expect(await session.analyseTrack({ partial: false })).toBe(mainProfile);
        expect(analyseTrackMock).toHaveBeenCalledWith(returnedMid, 22050, { partial: false, side: returnedSide });
        session.release();

        // Standalone melSpectrogramOffThread with transfer: true also restores returnedMono on error.
        const mono = new Float32Array([0.7, -0.7]);
        const melPromise = subject.melSpectrogramOffThread(mono, { transfer: true });
        expect(mono.byteLength).toBe(0);
        const melMsg = worker.posted[2];
        const returnedMono = melMsg.mono as Float32Array;
        worker.emitMessage({ id: melMsg.id, error: 'mel failed', returnedMono });
        expect(await melPromise).toBe(mainMel);
        expect(melSpectrogramMock).toHaveBeenCalledWith(returnedMono);
    });

    it('rejects cleanly instead of computing on detached zero-byte views when worker crashes after transfer', async () => {
        vi.stubGlobal('Worker', FakeWorker);
        vi.spyOn(console, 'warn').mockImplementation(() => { });

        const subject = await loadSubject();
        const mid = new Float32Array([0.4, 0.5]);
        const side = new Float32Array([0.1, -0.1]);
        const session = subject.openTrackAnalysisSession(mid, side, 22050);
        const worker = FakeWorker.instances[0];
        const loadMsg = worker.posted[0];
        worker.emitMessage({ id: loadMsg.id, result: true });

        const loudnessPromise = session.measureProgramLoudness();
        for (let i = 0; i < 4; i += 1) await Promise.resolve();
        worker.emitError('worker crashed mid-flight');

        await expect(loudnessPromise).rejects.toThrow(/taking PCM buffer ownership/);
        expect(measureProgramLoudnessMock).not.toHaveBeenCalled();
        session.release();
    });

    it('rejects standalone transferred melSpectrogramOffThread cleanly if worker crashes after transfer', async () => {
        vi.stubGlobal('Worker', FakeWorker);
        vi.spyOn(console, 'warn').mockImplementation(() => { });

        const subject = await loadSubject();
        const mono = new Float32Array([0.2, 0.4, 0.6]);
        const melPromise = subject.melSpectrogramOffThread(mono, { transfer: true });
        expect(mono.byteLength).toBe(0);

        const worker = FakeWorker.instances[0];
        worker.emitError('worker OOM');

        await expect(melPromise).rejects.toThrow(/taking PCM buffer ownership/);
        expect(melSpectrogramMock).not.toHaveBeenCalled();
    });
});
