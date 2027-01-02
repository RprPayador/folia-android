import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MelSpectrogram } from '@/services/analysis/beatThis';
import type { TrackProfile } from '@/services/automix/trackProfile';

// test/unit/automix/automixAnalysisWorker.test.ts
// Covers automixAnalysis.worker.ts message dispatching for mel (including zero-copy ArrayBuffer
// transfer), loudness, profile, and error wrapping into { id, error } responses.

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

interface FakeWorkerScope {
    onmessage: ((event: MessageEvent<unknown>) => Promise<void> | void) | null;
    postMessage: ReturnType<typeof vi.fn>;
}

const loadWorker = async (): Promise<FakeWorkerScope> => {
    const fakeSelf: FakeWorkerScope = {
        onmessage: null,
        postMessage: vi.fn(),
    };
    vi.stubGlobal('self', fakeSelf);
    await import('@/workers/automixAnalysis.worker');
    return fakeSelf;
};

describe('automixAnalysis.worker', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('dispatches mel requests and transfers mel.data.buffer without copying', async () => {
        const fakeSelf = await loadWorker();
        const mono = new Float32Array([0.1, -0.1, 0.2]);
        const mel: MelSpectrogram = { data: new Float32Array([1, 2, 3, 4]), frames: 2 };
        melSpectrogramMock.mockResolvedValue(mel);

        await fakeSelf.onmessage?.({ data: { id: 1, kind: 'mel', mono } } as MessageEvent<unknown>);

        expect(melSpectrogramMock).toHaveBeenCalledWith(mono);
        expect(fakeSelf.postMessage).toHaveBeenCalledTimes(1);
        expect(fakeSelf.postMessage).toHaveBeenCalledWith(
            { id: 1, result: mel },
            { transfer: [mel.data.buffer] },
        );
    });

    it('dispatches loudness requests with all parameters and posts { id, result }', async () => {
        const fakeSelf = await loadWorker();
        const mid = new Float32Array([0.2, 0.3]);
        const side = new Float32Array([-0.1, 0.1]);
        const loudness = { loudness: -14.5, peak: 0.89 };
        measureProgramLoudnessMock.mockReturnValue(loudness);

        await fakeSelf.onmessage?.({
            data: { id: 2, kind: 'loudness', mid, side, sampleRate: 22050 },
        } as MessageEvent<unknown>);

        expect(measureProgramLoudnessMock).toHaveBeenCalledWith(mid, side, 22050);
        expect(fakeSelf.postMessage).toHaveBeenCalledTimes(1);
        expect(fakeSelf.postMessage).toHaveBeenCalledWith({ id: 2, result: loudness });
    });

    it('dispatches profile requests with options and posts { id, result }', async () => {
        const fakeSelf = await loadWorker();
        const mono = new Float32Array([0.4, -0.4]);
        const options = { side: new Float32Array([0.05, -0.05]) };
        const profile = { tempoBpm: 126 } as unknown as TrackProfile;
        analyseTrackMock.mockResolvedValue(profile);

        await fakeSelf.onmessage?.({
            data: { id: 3, kind: 'profile', mono, sampleRate: 22050, options },
        } as MessageEvent<unknown>);

        expect(analyseTrackMock).toHaveBeenCalledWith(mono, 22050, options);
        expect(fakeSelf.postMessage).toHaveBeenCalledTimes(1);
        expect(fakeSelf.postMessage).toHaveBeenCalledWith({ id: 3, result: profile });
    });

    it('catches rejected and synchronous errors and replies with { id, error }', async () => {
        const fakeSelf = await loadWorker();
        const mono = new Float32Array([0.1]);

        melSpectrogramMock.mockRejectedValueOnce(new Error('mel boom'));
        await expect(
            fakeSelf.onmessage?.({ data: { id: 10, kind: 'mel', mono } } as MessageEvent<unknown>),
        ).resolves.toBeUndefined();
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(1, { id: 10, error: 'Error: mel boom' });

        measureProgramLoudnessMock.mockImplementationOnce(() => {
            throw new Error('loudness sync boom');
        });
        await expect(
            fakeSelf.onmessage?.({
                data: { id: 11, kind: 'loudness', mid: mono, side: null, sampleRate: 22050 },
            } as MessageEvent<unknown>),
        ).resolves.toBeUndefined();
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(2, { id: 11, error: 'Error: loudness sync boom' });

        analyseTrackMock.mockRejectedValueOnce(new Error('profile boom'));
        await expect(
            fakeSelf.onmessage?.({
                data: { id: 12, kind: 'profile', mono, sampleRate: 22050, options: {} },
            } as MessageEvent<unknown>),
        ).resolves.toBeUndefined();
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(3, { id: 12, error: 'Error: profile boom' });
    });

    it('caches PCM buffers per sessionId across loudness, mel, profile, and clears on release', async () => {
        const fakeSelf = await loadWorker();
        const mid = new Float32Array([0.1, 0.2, 0.3, 0.4]);
        const side = new Float32Array([0.05, -0.05, 0.02, -0.02]);
        const loudness = { loudness: -13.2, peak: 0.91 };
        const mel: MelSpectrogram = { data: new Float32Array([1, 2, 3, 4]), frames: 2 };
        const profile = { tempoBpm: 122 } as unknown as TrackProfile;
        measureProgramLoudnessMock.mockReturnValue(loudness);
        melSpectrogramMock.mockResolvedValue(mel);
        analyseTrackMock.mockResolvedValue(profile);

        await fakeSelf.onmessage?.({
            data: { id: 1, kind: 'load', sessionId: 7, mid, side, sampleRate: 22050 },
        } as MessageEvent<unknown>);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(1, { id: 1, result: true });

        await fakeSelf.onmessage?.({
            data: { id: 2, kind: 'loudness', sessionId: 7 },
        } as MessageEvent<unknown>);
        expect(measureProgramLoudnessMock).toHaveBeenCalledWith(mid, side, 22050);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(2, { id: 2, result: loudness });

        await fakeSelf.onmessage?.({
            data: { id: 3, kind: 'mel', sessionId: 7 },
        } as MessageEvent<unknown>);
        expect(melSpectrogramMock).toHaveBeenCalledWith(mid);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(
            3,
            { id: 3, result: mel },
            { transfer: [mel.data.buffer] },
        );

        await fakeSelf.onmessage?.({
            data: { id: 4, kind: 'profile', sessionId: 7, options: { partial: false, grid: null, gridless: true } },
        } as MessageEvent<unknown>);
        expect(analyseTrackMock).toHaveBeenCalledWith(mid, 22050, {
            partial: false,
            grid: null,
            gridless: true,
            side,
        });
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(4, { id: 4, result: profile });

        await fakeSelf.onmessage?.({
            data: { id: 5, kind: 'release', sessionId: 7 },
        } as MessageEvent<unknown>);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(5, { id: 5, result: true });

        // Once released, further session requests fail without touching stale buffers.
        await fakeSelf.onmessage?.({
            data: { id: 6, kind: 'mel', sessionId: 7 },
        } as MessageEvent<unknown>);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(6, {
            id: 6,
            error: 'Error: Unknown analysis session 7',
        });
    });

    it('evicts prior session buffers when a new session is loaded without prior release', async () => {
        const fakeSelf = await loadWorker();
        const mid1 = new Float32Array([0.1, 0.2]);
        const mid2 = new Float32Array([0.3, 0.4]);

        await fakeSelf.onmessage?.({
            data: { id: 1, kind: 'load', sessionId: 1, mid: mid1, side: null, sampleRate: 22050 },
        } as MessageEvent<unknown>);
        await fakeSelf.onmessage?.({
            data: { id: 2, kind: 'load', sessionId: 2, mid: mid2, side: null, sampleRate: 22050 },
        } as MessageEvent<unknown>);

        await fakeSelf.onmessage?.({
            data: { id: 3, kind: 'loudness', sessionId: 1 },
        } as MessageEvent<unknown>);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(3, {
            id: 3,
            error: 'Error: Unknown analysis session 1',
        });
    });

    it('returns owned session buffers via transfer on session error and returns mono on transferred mel error', async () => {
        const fakeSelf = await loadWorker();
        const mid = new Float32Array([0.2, 0.4]);
        const side = new Float32Array([0.1, -0.1]);

        await fakeSelf.onmessage?.({
            data: { id: 1, kind: 'load', sessionId: 3, mid, side, sampleRate: 22050 },
        } as MessageEvent<unknown>);

        analyseTrackMock.mockRejectedValueOnce(new Error('profile failed'));
        await fakeSelf.onmessage?.({
            data: { id: 2, kind: 'profile', sessionId: 3, options: {} },
        } as MessageEvent<unknown>);

        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(
            2,
            { id: 2, error: 'Error: profile failed', returned: { mid, side } },
            { transfer: [mid.buffer, side.buffer] },
        );

        // Session must also be removed from the worker table after returning its buffers.
        await fakeSelf.onmessage?.({
            data: { id: 3, kind: 'mel', sessionId: 3 },
        } as MessageEvent<unknown>);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(3, {
            id: 3,
            error: 'Error: Unknown analysis session 3',
        });

        // Standalone mel with transfer: true returns mono.buffer on error.
        const mono = new Float32Array([0.5, -0.5]);
        melSpectrogramMock.mockRejectedValueOnce(new Error('mel transfer boom'));
        await fakeSelf.onmessage?.({
            data: { id: 4, kind: 'mel', mono, transfer: true },
        } as MessageEvent<unknown>);
        expect(fakeSelf.postMessage).toHaveBeenNthCalledWith(
            4,
            { id: 4, error: 'Error: mel transfer boom', returnedMono: mono },
            { transfer: [mono.buffer] },
        );
    });
});
