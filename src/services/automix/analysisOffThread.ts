import { melSpectrogram, type MelSpectrogram } from '../analysis/beatThis';
import { measureProgramLoudness } from './signalAnalysis';
import { analyseTrack, type TrackProfile } from './trackProfile';

// src/services/automix/analysisOffThread.ts
// The same two measurements, asked for on a worker when there is one.
//
// Every path ends in the identical function, so "no worker" and "worker failed" are not degraded
// answers - they are the same answer computed elsewhere. That is what makes the fallback safe to
// leave untested outside the unit suite: it runs in Node with no `Worker`, so every maths test
// already exercises the fallback, and the worker branch adds no maths of its own.
//
// One worker, kept for the session. Analysis is serialised upstream in `profileService` - one decode
// at a time, since a decode allocates tens of megabytes - so a pool has nothing to parallelise, and
// one worker per track would pay a module graph's startup for a job measured in seconds.

type AnalyseOptions = Parameters<typeof analyseTrack>[2];
export type TrackSessionAnalyseOptions = Omit<NonNullable<AnalyseOptions>, 'side'>;

export interface MelSpectrogramOffThreadOptions {
    /**
     * When true, transfers ownership of `mono.buffer` to the worker without copying (when `mono`
     * covers the full underlying `ArrayBuffer`). Partial slice views are copied before transferring
     * so shared backing buffers are never detached.
     */
    transfer?: boolean;
}

export interface TrackAnalysisSession {
    measureProgramLoudness: () => Promise<{ loudness: number; peak: number } | null>;
    melSpectrogram: () => Promise<MelSpectrogram>;
    analyseTrack: (options?: TrackSessionAnalyseOptions) => Promise<TrackProfile | null>;
    release: () => void;
}

interface ReturnedSessionBuffers {
    mid: Float32Array;
    side: Float32Array | null;
}

interface Reply {
    id: number;
    result?: unknown;
    error?: string;
    returned?: ReturnedSessionBuffers;
    returnedMono?: Float32Array;
}

let worker: Worker | null = null;
/** Set once the worker cannot be had or has failed; from then on everything runs in place. */
let offThreadDeclined = false;
let nextId = 0;
let nextSessionId = 0;
const pending = new Map<number, (reply: Reply) => void>();

/**
 * Prepares a `Float32Array` for zero-copy transfer. Full-buffer views transfer directly with
 * duplicate `ArrayBuffer` references deduplicated; partial slice views copy only the slice so an
 * external shared backing buffer is never detached.
 */
const prepareTransferableFloat32 = (
    view: Float32Array,
    transfer: ArrayBuffer[],
    seen: Set<ArrayBuffer>,
): Float32Array => {
    if (view.byteLength === 0) return view;
    if (view.buffer instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === view.buffer.byteLength) {
        if (!seen.has(view.buffer)) {
            seen.add(view.buffer);
            transfer.push(view.buffer);
        }
        return view;
    }
    const copy = new Float32Array(view);
    if (copy.buffer instanceof ArrayBuffer && !seen.has(copy.buffer)) {
        seen.add(copy.buffer);
        transfer.push(copy.buffer);
    }
    return copy;
};

const isDetachedView = (view: Float32Array | null, expectedLength: number): boolean =>
    expectedLength > 0 && (!view || view.byteLength === 0);

/**
 * Gives up on the worker for the rest of the session.
 *
 * All three ways here are permanent for the life of the page - no `Worker` constructor, a module the
 * bundler could not give the worker, a runtime error inside it - so retrying only pays the
 * construction cost again per track to reach the same place.
 */
const decline = (why: string) => {
    if (!offThreadDeclined) console.warn(`[Automix] analysing on the main thread instead: ${why}`);
    offThreadDeclined = true;
    worker?.terminate();
    worker = null;
    // Nobody is left to answer them; the caller's own fallback picks each one up.
    for (const settle of pending.values()) settle({ id: -1, error: why });
    pending.clear();
};

const ensureWorker = (): Worker | null => {
    if (offThreadDeclined) return null;
    if (worker) return worker;
    if (typeof Worker === 'undefined') {
        // Not a warning: this is the Node test environment and any browser old enough to matter.
        offThreadDeclined = true;
        return null;
    }
    try {
        worker = new Worker(new URL('../../workers/automixAnalysis.worker.ts', import.meta.url), {
            type: 'module',
        });
    } catch (error) {
        decline(String(error));
        return null;
    }
    worker.onmessage = (event: MessageEvent<Reply>) => {
        const settle = pending.get(event.data.id);
        if (!settle) return;
        pending.delete(event.data.id);
        settle(event.data);
    };
    // Fires for a module the worker could not load - a build problem, not a track one: it will
    // fail for the next track too.
    worker.onerror = (event) => decline(event.message || 'worker error');
    return worker;
};

const send = (message: Record<string, unknown>, transfer?: ArrayBuffer[]): Promise<Reply> | null => {
    const active = ensureWorker();
    if (!active) return null;
    const id = (nextId += 1);
    return new Promise<Reply>((resolve) => {
        pending.set(id, resolve);
        try {
            if (transfer && transfer.length > 0) {
                active.postMessage({ ...message, id }, transfer);
            } else {
                active.postMessage({ ...message, id });
            }
        } catch (error) {
            // A structured-clone failure, which would repeat for every track of the same shape.
            pending.delete(id);
            decline(String(error));
            resolve({ id, error: String(error) });
        }
    });
};

/**
 * Opens a single-track analysis session backed by the worker's session cache. `mid` and `side` are
 * transferred once with zero copy; subsequent loudness, mel spectrogram and track profile calls
 * reuse those buffers in the worker until `release()` drops them.
 */
export const openTrackAnalysisSession = (
    mid: Float32Array,
    side: Float32Array | null,
    sampleRate: number,
): TrackAnalysisSession => {
    const expectedMidLength = mid.length;
    const expectedSideLength = side?.length ?? 0;
    let localMid: Float32Array | null = mid;
    let localSide: Float32Array | null = side;
    let released = false;
    let sessionId: number | null = null;
    let loadPromise: Promise<Reply> | null = null;

    if (ensureWorker()) {
        sessionId = (nextSessionId += 1);
        const transfer: ArrayBuffer[] = [];
        const seen = new Set<ArrayBuffer>();
        const wireMid = prepareTransferableFloat32(mid, transfer, seen);
        const wireSide = side ? prepareTransferableFloat32(side, transfer, seen) : null;
        loadPromise = send(
            { kind: 'load', sessionId, mid: wireMid, side: wireSide, sampleRate },
            transfer,
        );
        if (!loadPromise) sessionId = null;
    }

    const recoverFromWorkerFailure = (reply: Reply | null, action: string): void => {
        sessionId = null;
        loadPromise = null;
        if (reply?.returned) {
            localMid = reply.returned.mid;
            localSide = reply.returned.side;
        }
        if (isDetachedView(localMid, expectedMidLength) || isDetachedView(localSide, expectedSideLength)) {
            throw new Error(`[Automix] worker failed during ${action} after taking PCM buffer ownership: ${reply?.error ?? 'worker unavailable'}`);
        }
    };

    const ensureSessionReady = async (action: string): Promise<number | null> => {
        if (released) throw new Error(`[Automix] cannot run ${action} on a released track analysis session`);
        if (sessionId === null) return null;
        if (loadPromise) {
            const loadReply = await loadPromise;
            loadPromise = null;
            if (loadReply.error) {
                recoverFromWorkerFailure(loadReply, 'load');
                return null;
            }
        }
        return sessionId;
    };

    const requireLocalBuffers = (action: string): { mid: Float32Array; side: Float32Array | null } => {
        if (released || !localMid || isDetachedView(localMid, expectedMidLength) || isDetachedView(localSide, expectedSideLength)) {
            throw new Error(`[Automix] PCM buffers unavailable for main-thread fallback during ${action}`);
        }
        return { mid: localMid, side: localSide };
    };

    return {
        measureProgramLoudness: async () => {
            const activeSessionId = await ensureSessionReady('loudness');
            if (activeSessionId !== null) {
                const reply = await send({ kind: 'loudness', sessionId: activeSessionId });
                if (reply && !reply.error) return reply.result as { loudness: number; peak: number } | null;
                recoverFromWorkerFailure(reply, 'loudness');
            }
            const buffers = requireLocalBuffers('loudness');
            return measureProgramLoudness(buffers.mid, buffers.side, sampleRate);
        },
        melSpectrogram: async () => {
            const activeSessionId = await ensureSessionReady('mel');
            if (activeSessionId !== null) {
                const reply = await send({ kind: 'mel', sessionId: activeSessionId });
                if (reply && !reply.error) return reply.result as MelSpectrogram;
                recoverFromWorkerFailure(reply, 'mel');
            }
            const buffers = requireLocalBuffers('mel');
            return melSpectrogram(buffers.mid);
        },
        analyseTrack: async (options = {}) => {
            const activeSessionId = await ensureSessionReady('profile');
            if (activeSessionId !== null) {
                const reply = await send({ kind: 'profile', sessionId: activeSessionId, options });
                if (reply && !reply.error) return reply.result as TrackProfile | null;
                recoverFromWorkerFailure(reply, 'profile');
            }
            const buffers = requireLocalBuffers('profile');
            return analyseTrack(buffers.mid, sampleRate, { ...options, side: buffers.side });
        },
        release: () => {
            if (released) return;
            released = true;
            const activeSessionId = sessionId;
            sessionId = null;
            loadPromise = null;
            localMid = null;
            localSide = null;
            if (activeSessionId !== null && worker && !offThreadDeclined) {
                const id = (nextId += 1);
                try {
                    worker.postMessage({ id, kind: 'release', sessionId: activeSessionId });
                } catch {
                    // Best-effort cleanup when the worker is already tearing down.
                }
            }
        },
    };
};

/** The spectrogram Beat This! is fed. Identical to `melSpectrogram`, computed elsewhere. */
export const melSpectrogramOffThread = async (
    mono: Float32Array,
    options: MelSpectrogramOffThreadOptions = {},
): Promise<MelSpectrogram> => {
    const expectedLength = mono.length;
    let reply: Reply | null;
    if (options.transfer && ensureWorker()) {
        const transfer: ArrayBuffer[] = [];
        const seen = new Set<ArrayBuffer>();
        const wireMono = prepareTransferableFloat32(mono, transfer, seen);
        reply = await send({ kind: 'mel', mono: wireMono, transfer: true }, transfer);
    } else {
        reply = await send({ kind: 'mel', mono });
    }
    if (reply && !reply.error) return reply.result as MelSpectrogram;
    const fallbackMono = reply?.returnedMono ?? mono;
    if (isDetachedView(fallbackMono, expectedLength)) {
        throw new Error(`[Automix] worker failed during mel after taking PCM buffer ownership: ${reply?.error ?? 'worker unavailable'}`);
    }
    return melSpectrogram(fallbackMono);
};

/** One track measured. Identical to `analyseTrack`, computed elsewhere. */
export const analyseTrackOffThread = async (
    mono: Float32Array,
    sampleRate: number,
    options: AnalyseOptions = {},
): Promise<TrackProfile | null> => {
    const reply = await send({ kind: 'profile', mono, sampleRate, options });
    if (reply && !reply.error) return reply.result as TrackProfile | null;
    return analyseTrack(mono, sampleRate, options);
};

/**
 * A whole track's BS.1770 loudness and peak. Identical to `measureProgramLoudness`, computed elsewhere:
 * on a four-minute track at the analysis rate it is about 350 ms, too long for the thread that paints.
 */
export const measureProgramLoudnessOffThread = async (
    mid: Float32Array,
    side: Float32Array | null,
    sampleRate: number,
): Promise<{ loudness: number; peak: number } | null> => {
    const reply = await send({ kind: 'loudness', mid, side, sampleRate });
    if (reply && !reply.error) return reply.result as { loudness: number; peak: number } | null;
    return measureProgramLoudness(mid, side, sampleRate);
};
