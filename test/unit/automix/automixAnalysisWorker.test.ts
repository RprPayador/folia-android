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
});
