import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BeatThisWgslManifest } from '@/services/analysis/beatThisWgsl/runtime';
import type { HtdemucsWgslManifest } from '@/services/analysis/htdemucsWgsl/runtime';

// test/unit/analysis/beatThisGpuWorker.test.ts
// Covers beatThisGpu.worker.ts without real WebGPU hardware: device discovery and feature
// negotiation, precision routing (beat_this f16 vs htdemucs forced f32), device/model error
// scopes, model cache reuse, device.lost cleanup, unload/dispose memory release, buffer transfers,
// and non-blocking percussive energy degradation during beat runs.

const { beatThisCreateMock, htdemucsCreateMock, runPercussiveEnergyMock } = vi.hoisted(() => ({
    beatThisCreateMock: vi.fn(),
    htdemucsCreateMock: vi.fn(),
    runPercussiveEnergyMock: vi.fn(),
}));

vi.mock('@/services/analysis/beatThisWgsl/runtime', () => ({
    BeatThisWgsl: {
        create: (...args: unknown[]) => beatThisCreateMock(...args),
    },
}));

vi.mock('@/services/analysis/htdemucsWgsl/runtime', () => ({
    HtdemucsWgsl: {
        create: (...args: unknown[]) => htdemucsCreateMock(...args),
    },
}));

vi.mock('@/services/analysis/beatThisWgsl/percussive', () => ({
    runPercussiveEnergy: (...args: unknown[]) => runPercussiveEnergyMock(...args),
}));

interface FakeWorkerScope {
    onmessage: ((event: MessageEvent<unknown>) => Promise<void> | void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    requestAnimationFrame?: (callback: () => void) => number;
}

interface FakeDevice {
    destroy: ReturnType<typeof vi.fn>;
    lost: Promise<{ reason: string; message: string }>;
}

interface FakeGpuHarness {
    adapter: {
        features: Set<string>;
        info: { vendor: string; architecture: string };
        requestDevice: ReturnType<typeof vi.fn>;
    };
    device: FakeDevice;
    requestAdapter: ReturnType<typeof vi.fn>;
    triggerLost: (info: { reason: string; message: string }) => void;
}

const createGpuHarness = (options: {
    features?: string[];
    vendor?: string;
    architecture?: string;
} = {}): FakeGpuHarness => {
    let resolveLost: ((info: { reason: string; message: string }) => void) | null = null;
    const lost = new Promise<{ reason: string; message: string }>((resolve) => {
        resolveLost = resolve;
    });
    const device: FakeDevice = {
        destroy: vi.fn(),
        lost,
    };
    const adapter = {
        features: new Set(options.features ?? []),
        info: {
            vendor: options.vendor ?? 'apple',
            architecture: options.architecture ?? 'metal-3',
        },
        requestDevice: vi.fn(async () => device),
    };
    const requestAdapter = vi.fn(async () => adapter);
    return {
        adapter,
        device,
        requestAdapter,
        triggerLost: (info) => {
            resolveLost?.(info);
        },
    };
};

const loadWorker = async (options: {
    gpu?: { requestAdapter: ReturnType<typeof vi.fn> } | undefined;
    platform?: string;
} = {}): Promise<FakeWorkerScope> => {
    const fakeSelf: FakeWorkerScope = {
        onmessage: null,
        postMessage: vi.fn(),
    };
    vi.stubGlobal('self', fakeSelf);
    vi.stubGlobal('navigator', {
        gpu: options.gpu,
        platform: options.platform ?? 'MacIntel',
    });
    await import('@/workers/beatThisGpu.worker');
    return fakeSelf;
};

const send = async (fakeSelf: FakeWorkerScope, data: Record<string, unknown>): Promise<void> => {
    await fakeSelf.onmessage?.({ data } as MessageEvent<unknown>);
};

const flushMicrotasks = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
};

const dummyWeights = new Uint8Array([1, 2, 3, 4]);
const dummyBeatManifest = {
    hyper_parameters: { transformer_dim: 64, n_layers: 1, stem_dim: 32, ff_mult: 2 },
    tensors: {},
    bytes: 4,
} as BeatThisWgslManifest;
const dummyHtdemucsManifest = {
    segment: 172032,
    tensors: {},
    bytes: 4,
} as HtdemucsWgslManifest;

describe('beatThisGpu.worker', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('reports scope: device when navigator.gpu is missing or requestAdapter returns null', async () => {
        const noGpuSelf = await loadWorker({ gpu: undefined });
        await send(noGpuSelf, {
            id: 1,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });
        expect(noGpuSelf.postMessage).toHaveBeenLastCalledWith({
            id: 1,
            error: 'no WebGPU in this worker',
            scope: 'device',
        });

        await send(noGpuSelf, {
            id: 2,
            kind: 'percussive',
            mel: new Float32Array(128),
            frames: 1,
        });
        expect(noGpuSelf.postMessage).toHaveBeenLastCalledWith({
            id: 2,
            error: 'no WebGPU in this worker',
            scope: 'device',
        });

        vi.resetModules();
        const requestAdapter = vi.fn(async () => null);
        const noAdapterSelf = await loadWorker({ gpu: { requestAdapter } });
        await send(noAdapterSelf, {
            id: 3,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });
        expect(requestAdapter).toHaveBeenCalledWith({ powerPreference: 'high-performance' });
        expect(noAdapterSelf.postMessage).toHaveBeenLastCalledWith({
            id: 3,
            error: 'no WebGPU adapter',
            scope: 'device',
        });

        await send(noAdapterSelf, {
            id: 4,
            kind: 'percussive',
            mel: new Float32Array(128),
            frames: 1,
        });
        expect(noAdapterSelf.postMessage).toHaveBeenLastCalledWith({
            id: 4,
            error: 'no WebGPU adapter',
            scope: 'device',
        });
    });

    it('negotiates shader-f16 and timestamp-query, routes beat_this to f16 storage, and forces htdemucs to f32', async () => {
        const gpu = createGpuHarness({
            features: ['shader-f16', 'timestamp-query'],
            vendor: 'apple',
            architecture: 'm4',
        });
        const beatModel = { bytes: 1024, run: vi.fn(), destroy: vi.fn() };
        const htdemucsModel = { bytes: 4096, run: vi.fn(), destroy: vi.fn() };
        beatThisCreateMock.mockResolvedValue(beatModel);
        htdemucsCreateMock.mockResolvedValue(htdemucsModel);

        const fakeSelf = await loadWorker({ gpu: { requestAdapter: gpu.requestAdapter }, platform: 'MacIntel' });

        await send(fakeSelf, {
            id: 1,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });

        expect(gpu.adapter.requestDevice).toHaveBeenCalledWith({
            requiredFeatures: ['shader-f16', 'timestamp-query'],
        });
        expect(beatThisCreateMock).toHaveBeenCalledWith(
            gpu.device,
            dummyWeights,
            dummyBeatManifest,
            { f16: 'storage' },
        );
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({
            id: 1,
            result: 'apple m4 f16',
            bytes: 1024,
        });

        // htdemucs is always built in f32 with all four sources even on an f16-capable device.
        await send(fakeSelf, {
            id: 2,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });

        expect(htdemucsCreateMock).toHaveBeenCalledWith(
            gpu.device,
            dummyWeights,
            dummyHtdemucsManifest,
            { sources: [0, 1, 2, 3] },
        );
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({
            id: 2,
            result: 'apple m4 f32',
            bytes: 4096,
        });
        expect(gpu.adapter.requestDevice).toHaveBeenCalledTimes(1);
    });

    it('falls back to f32 for beat_this when shader-f16 is absent and reuses cached models', async () => {
        const gpu = createGpuHarness({
            features: ['timestamp-query'],
            vendor: 'nvidia',
            architecture: 'blackwell',
        });
        const beatModel = { bytes: 2048, run: vi.fn(), destroy: vi.fn() };
        const htdemucsModel = { bytes: 8192, run: vi.fn(), destroy: vi.fn() };
        beatThisCreateMock.mockResolvedValue(beatModel);
        htdemucsCreateMock.mockResolvedValue(htdemucsModel);

        const fakeSelf = await loadWorker({ gpu: { requestAdapter: gpu.requestAdapter }, platform: 'Win32' });

        await send(fakeSelf, {
            id: 1,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });
        expect(gpu.adapter.requestDevice).toHaveBeenCalledWith({
            requiredFeatures: ['timestamp-query'],
        });
        expect(beatThisCreateMock).toHaveBeenCalledWith(
            gpu.device,
            dummyWeights,
            dummyBeatManifest,
            { f16: undefined },
        );
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({
            id: 1,
            result: 'nvidia blackwell',
            bytes: 2048,
        });

        // Repeated load reuses cached beat_this without calling create again.
        await send(fakeSelf, {
            id: 2,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });
        expect(beatThisCreateMock).toHaveBeenCalledTimes(1);
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({
            id: 2,
            result: 'nvidia blackwell',
            bytes: 2048,
        });

        // Repeated load reuses cached htdemucs without calling create again.
        await send(fakeSelf, {
            id: 3,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });
        await send(fakeSelf, {
            id: 4,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });
        expect(htdemucsCreateMock).toHaveBeenCalledTimes(1);
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({
            id: 4,
            result: 'nvidia blackwell f32',
            bytes: 8192,
        });
    });

    it('reports scope: model when BeatThisWgsl.create or HtdemucsWgsl.create rejects', async () => {
        const gpu = createGpuHarness({ features: [] });
        beatThisCreateMock.mockRejectedValueOnce(new Error('invalid beat_this manifest'));
        htdemucsCreateMock.mockRejectedValueOnce(new Error('invalid htdemucs weights'));

        const fakeSelf = await loadWorker({ gpu: { requestAdapter: gpu.requestAdapter } });

        await send(fakeSelf, {
            id: 1,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({
            id: 1,
            error: 'invalid beat_this manifest',
            scope: 'model',
        });

        await send(fakeSelf, {
            id: 2,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({
            id: 2,
            error: 'invalid htdemucs weights',
            scope: 'model',
        });
    });

    it('clears cached models on device.lost and rejects subsequent run, separate, and percussive requests', async () => {
        const gpu = createGpuHarness({ features: ['shader-f16'] });
        const beatModel = { bytes: 512, run: vi.fn(), destroy: vi.fn() };
        const htdemucsModel = { bytes: 1024, run: vi.fn(), destroy: vi.fn() };
        beatThisCreateMock.mockResolvedValue(beatModel);
        htdemucsCreateMock.mockResolvedValue(htdemucsModel);

        const fakeSelf = await loadWorker({ gpu: { requestAdapter: gpu.requestAdapter } });

        await send(fakeSelf, {
            id: 1,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });
        await send(fakeSelf, {
            id: 2,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });

        gpu.triggerLost({ reason: 'unknown', message: 'gpu reset' });
        await flushMicrotasks();

        const expectedError = 'device lost (unknown): gpu reset';

        await send(fakeSelf, {
            id: 3,
            kind: 'run',
            model: 'beat_this',
            chunks: [new Float32Array(128)],
        });
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({ id: 3, error: expectedError });

        await send(fakeSelf, {
            id: 4,
            kind: 'separate',
            left: new Float32Array(8),
            right: new Float32Array(8),
        });
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({ id: 4, error: expectedError });

        await send(fakeSelf, {
            id: 5,
            kind: 'percussive',
            mel: new Float32Array(128),
            frames: 1,
        });
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({ id: 5, error: expectedError });

        expect(beatModel.run).not.toHaveBeenCalled();
        expect(htdemucsModel.run).not.toHaveBeenCalled();
        expect(runPercussiveEnergyMock).not.toHaveBeenCalled();
    });

    it('releases only the targeted model on unload while keeping the device, and destroys everything on dispose', async () => {
        const gpu = createGpuHarness({ features: [] });
        const beatModel = { bytes: 512, run: vi.fn(), destroy: vi.fn() };
        const htdemucsModel = { bytes: 1024, run: vi.fn(), destroy: vi.fn() };
        beatThisCreateMock.mockResolvedValue(beatModel);
        htdemucsCreateMock.mockResolvedValue(htdemucsModel);

        const fakeSelf = await loadWorker({ gpu: { requestAdapter: gpu.requestAdapter } });

        await send(fakeSelf, {
            id: 1,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });
        await send(fakeSelf, {
            id: 2,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });

        // Unload htdemucs only: destroys htdemucs, keeps beat_this and device alive.
        await send(fakeSelf, { id: 3, kind: 'unload', model: 'htdemucs' });
        expect(htdemucsModel.destroy).toHaveBeenCalledTimes(1);
        expect(beatModel.destroy).not.toHaveBeenCalled();
        expect(gpu.device.destroy).not.toHaveBeenCalled();
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({ id: 3, result: true });

        await send(fakeSelf, {
            id: 4,
            kind: 'separate',
            left: new Float32Array(4),
            right: new Float32Array(4),
        });
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({ id: 4, error: 'htdemucs not loaded' });

        // Unload beat_this: destroys beat_this, still keeps device alive.
        await send(fakeSelf, { id: 5, kind: 'unload', model: 'beat_this' });
        expect(beatModel.destroy).toHaveBeenCalledTimes(1);
        expect(gpu.device.destroy).not.toHaveBeenCalled();
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({ id: 5, result: true });

        // Reload both models to verify dispose destroys every loaded model plus the device.
        const beatModel2 = { bytes: 512, run: vi.fn(), destroy: vi.fn() };
        const htdemucsModel2 = { bytes: 1024, run: vi.fn(), destroy: vi.fn() };
        beatThisCreateMock.mockResolvedValueOnce(beatModel2);
        htdemucsCreateMock.mockResolvedValueOnce(htdemucsModel2);

        await send(fakeSelf, {
            id: 6,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });
        await send(fakeSelf, {
            id: 7,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });

        await send(fakeSelf, { id: 8, kind: 'dispose' });
        expect(beatModel2.destroy).toHaveBeenCalledTimes(1);
        expect(htdemucsModel2.destroy).toHaveBeenCalledTimes(1);
        expect(gpu.device.destroy).toHaveBeenCalledTimes(1);
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith({ id: 8, result: true });
    });

    it('transfers shared readback buffer for separate and both energy buffers for percussive', async () => {
        const gpu = createGpuHarness({ features: [] });
        const sharedBuffer = new ArrayBuffer(32);
        const stems = [
            { left: new Float32Array(sharedBuffer, 0, 2), right: new Float32Array(sharedBuffer, 8, 2) },
            { left: new Float32Array(sharedBuffer, 16, 2), right: new Float32Array(sharedBuffer, 24, 2) },
        ];
        const paced = { sliceMs: 2, slices: 3 };
        const htdemucsModel = {
            bytes: 4096,
            run: vi.fn(async () => ({ stems, paced })),
            destroy: vi.fn(),
        };
        htdemucsCreateMock.mockResolvedValue(htdemucsModel);

        const fakeSelf = await loadWorker({ gpu: { requestAdapter: gpu.requestAdapter }, platform: 'Linux x86_64' });

        // Standalone percussive opens the device on demand and transfers both buffers.
        const energy = {
            percussive: new Float32Array([0.4, 0.6]),
            total: new Float32Array([1.0, 1.2]),
        };
        runPercussiveEnergyMock.mockResolvedValueOnce(energy);
        const mel = new Float32Array(256);

        await send(fakeSelf, { id: 1, kind: 'percussive', mel, frames: 2 });
        expect(runPercussiveEnergyMock).toHaveBeenCalledWith(
            gpu.device,
            mel,
            2,
            expect.objectContaining({ inFlight: 4 }),
        );
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith(
            { id: 1, result: energy },
            { transfer: [energy.percussive.buffer, energy.total.buffer] },
        );

        await send(fakeSelf, {
            id: 2,
            kind: 'load',
            model: 'htdemucs',
            weights: dummyWeights,
            manifest: dummyHtdemucsManifest,
        });

        const left = new Float32Array([0.1, 0.2]);
        const right = new Float32Array([-0.1, -0.2]);
        await send(fakeSelf, { id: 3, kind: 'separate', left, right });

        expect(htdemucsModel.run).toHaveBeenCalledWith(
            left,
            right,
            expect.objectContaining({
                slice: 'paced',
                pacing: expect.objectContaining({ inFlight: 4 }),
            }),
        );
        expect(fakeSelf.postMessage).toHaveBeenLastCalledWith(
            { id: 3, result: { stems, paced } },
            { transfer: [sharedBuffer] },
        );
    });

    it('copies chunk beat/downbeat views, transfers all tracks, and keeps beat results when percussive energy fails', async () => {
        const gpu = createGpuHarness({ features: ['shader-f16'] });
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });

        // Both beat and downbeat are views over the same readback buffer, as in BeatThisWgsl.run.
        const readback1 = new ArrayBuffer(16);
        const beatView1 = new Float32Array(readback1, 0, 2);
        const downbeatView1 = new Float32Array(readback1, 8, 2);
        beatView1.set([0.9, 0.1]);
        downbeatView1.set([0.8, 0.05]);

        const readback2 = new ArrayBuffer(16);
        const beatView2 = new Float32Array(readback2, 0, 2);
        const downbeatView2 = new Float32Array(readback2, 8, 2);
        beatView2.set([0.2, 0.95]);
        downbeatView2.set([0.1, 0.85]);

        const paced1 = { sliceMs: 2, slices: 2 };
        const paced2 = { sliceMs: 2, slices: 2, costs: { totalMs: 5 } };

        const beatModel = {
            bytes: 1024,
            run: vi.fn()
                .mockResolvedValueOnce({ beat: beatView1, downbeat: downbeatView1, paced: paced1 })
                .mockResolvedValueOnce({ beat: beatView2, downbeat: downbeatView2, paced: paced2 })
                .mockResolvedValueOnce({ beat: beatView1, downbeat: downbeatView1, paced: paced1 }),
            destroy: vi.fn(),
        };
        beatThisCreateMock.mockResolvedValue(beatModel);

        const fakeSelf = await loadWorker({ gpu: { requestAdapter: gpu.requestAdapter }, platform: 'MacIntel' });

        await send(fakeSelf, {
            id: 1,
            kind: 'load',
            model: 'beat_this',
            weights: dummyWeights,
            manifest: dummyBeatManifest,
        });

        const energy = {
            percussive: new Float32Array([0.3, 0.7]),
            total: new Float32Array([1.0, 1.5]),
        };
        runPercussiveEnergyMock.mockResolvedValueOnce(energy);

        const chunk1 = new Float32Array(128);
        const chunk2 = new Float32Array(128);
        const mel = new Float32Array(256);
        await send(fakeSelf, {
            id: 2,
            kind: 'run',
            model: 'beat_this',
            chunks: [chunk1, chunk2],
            percussive: { mel, frames: 2 },
        });

        expect(beatModel.run).toHaveBeenNthCalledWith(
            1,
            chunk1,
            expect.objectContaining({
                slice: 'paced',
                pacing: expect.objectContaining({ inFlight: 1 }),
            }),
        );

        const [message, transferOptions] = fakeSelf.postMessage.mock.calls.at(-1) as [
            {
                id: number;
                result: {
                    beat: Float32Array[];
                    downbeat: Float32Array[];
                    percussive: typeof energy | undefined;
                    paced: unknown;
                };
            },
            { transfer: ArrayBuffer[] },
        ];

        expect(message.id).toBe(2);
        expect(message.result.paced).toBe(paced2);
        expect(message.result.percussive).toBe(energy);
        expect(Array.from(message.result.beat[0])).toEqual(Array.from(beatView1));
        expect(Array.from(message.result.downbeat[0])).toEqual(Array.from(downbeatView1));
        expect(Array.from(message.result.beat[1])).toEqual(Array.from(beatView2));
        expect(Array.from(message.result.downbeat[1])).toEqual(Array.from(downbeatView2));

        // Each beat/downbeat array must be a detached copy rather than sharing the readback buffer.
        expect(message.result.beat[0].buffer).not.toBe(readback1);
        expect(message.result.downbeat[0].buffer).not.toBe(readback1);
        expect(message.result.beat[0].buffer).not.toBe(message.result.downbeat[0].buffer);

        expect(transferOptions).toEqual({
            transfer: [
                message.result.beat[0].buffer,
                message.result.beat[1].buffer,
                message.result.downbeat[0].buffer,
                message.result.downbeat[1].buffer,
                energy.percussive.buffer,
                energy.total.buffer,
            ],
        });

        // Percussive failure must only warn and still return the main beat/downbeat results.
        runPercussiveEnergyMock.mockRejectedValueOnce(new Error('hpss pipeline failed'));
        await send(fakeSelf, {
            id: 3,
            kind: 'run',
            model: 'beat_this',
            chunks: [chunk1],
            percussive: { mel, frames: 2 },
        });

        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(String(warnSpy.mock.calls[0][0])).toContain('hpss pipeline failed');

        const [degradedMessage, degradedTransfer] = fakeSelf.postMessage.mock.calls.at(-1) as [
            {
                id: number;
                result: {
                    beat: Float32Array[];
                    downbeat: Float32Array[];
                    percussive: unknown;
                    paced: unknown;
                };
            },
            { transfer: ArrayBuffer[] },
        ];

        expect(degradedMessage.id).toBe(3);
        expect(degradedMessage.result.percussive).toBeUndefined();
        expect(Array.from(degradedMessage.result.beat[0])).toEqual(Array.from(beatView1));
        expect(Array.from(degradedMessage.result.downbeat[0])).toEqual(Array.from(downbeatView1));
        expect(degradedTransfer).toEqual({
            transfer: [
                degradedMessage.result.beat[0].buffer,
                degradedMessage.result.downbeat[0].buffer,
            ],
        });
    });
});
