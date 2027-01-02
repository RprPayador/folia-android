import { melSpectrogram } from '../services/analysis/beatThis';
import { measureProgramLoudness } from '../services/automix/signalAnalysis';
import { analyseTrack } from '../services/automix/trackProfile';

// src/workers/automixAnalysis.worker.ts
// Automix's two FFT passes, off the thread that paints.
//
// Both are pure functions over a Float32Array, which is the only reason this file can be three
// imports long: nothing about a spectrogram or a track profile touches the DOM, the audio graph
// or the Electron bridge. The one step between them that DOES - handing the spectrogram to the
// model in the main process - stays in `profileService`, so this worker never learns that a model
// exists and the browser build reaches exactly the same code.
//
// Measured on a four-minute track: the mel pass is 1.6s and the profile pass 3.3s, and before this
// both of them ran on the main thread in eight-millisecond slices. That never dropped a frame -
// see YIELD_BUDGET_MS - but it did hold roughly two thirds of the thread for five seconds every
// time a track was analysed for the first time, which is a lyric animation running at a third of
// its budget while the listener is looking at it.

type AnalyseOptions = Parameters<typeof analyseTrack>[2];
type SessionAnalyseOptions = Omit<NonNullable<AnalyseOptions>, 'side'>;

type Request =
    | { id: number; kind: 'load'; sessionId: number; mid: Float32Array; side: Float32Array | null; sampleRate: number }
    | { id: number; kind: 'release'; sessionId: number }
    | { id: number; kind: 'mel'; sessionId: number }
    | { id: number; kind: 'loudness'; sessionId: number }
    | { id: number; kind: 'profile'; sessionId: number; options?: SessionAnalyseOptions }
    | { id: number; kind: 'mel'; mono: Float32Array; transfer?: boolean }
    | { id: number; kind: 'loudness'; mid: Float32Array; side: Float32Array | null; sampleRate: number }
    | {
        id: number;
        kind: 'profile';
        mono: Float32Array;
        sampleRate: number;
        options: AnalyseOptions;
    };

interface TrackSession {
    mid: Float32Array;
    side: Float32Array | null;
    sampleRate: number;
}

/** At most one track's PCM buffers (~42 MB at 22.05 kHz stereo) are held in the worker at a time. */
const MAX_SESSIONS = 1;
const sessions = new Map<number, TrackSession>();

const collectTransferableBuffers = (views: Array<Float32Array | null | undefined>): ArrayBuffer[] => {
    const transfer: ArrayBuffer[] = [];
    const seen = new Set<ArrayBuffer>();
    for (const view of views) {
        if (!view || view.byteLength === 0) continue;
        if (!(view.buffer instanceof ArrayBuffer)) continue;
        if (view.byteOffset !== 0 || view.byteLength !== view.buffer.byteLength) continue;
        if (seen.has(view.buffer)) continue;
        seen.add(view.buffer);
        transfer.push(view.buffer);
    }
    return transfer;
};

const postWithTransfer = (payload: Record<string, unknown>, transfer: ArrayBuffer[]) => {
    if (transfer.length > 0) {
        self.postMessage(payload, { transfer });
    } else {
        self.postMessage(payload);
    }
};

const requireSession = (sessionId: number): TrackSession => {
    const session = sessions.get(sessionId);
    if (!session) throw new Error(`Unknown analysis session ${sessionId}`);
    return session;
};

self.onmessage = async (event: MessageEvent<Request>) => {
    const request = event.data;
    try {
        if (request.kind === 'load') {
            while (sessions.size >= MAX_SESSIONS) {
                const oldest = sessions.keys().next().value;
                if (oldest === undefined) break;
                sessions.delete(oldest);
            }
            sessions.set(request.sessionId, {
                mid: request.mid,
                side: request.side,
                sampleRate: request.sampleRate,
            });
            self.postMessage({ id: request.id, result: true });
            return;
        }
        if (request.kind === 'release') {
            sessions.delete(request.sessionId);
            self.postMessage({ id: request.id, result: true });
            return;
        }
        if (request.kind === 'mel') {
            const mono = 'sessionId' in request ? requireSession(request.sessionId).mid : request.mono;
            const mel = await melSpectrogram(mono);
            // Transferred rather than copied: six megabytes for a four-minute track, and this side
            // has no further use for it.
            self.postMessage({ id: request.id, result: mel }, { transfer: [mel.data.buffer] });
            return;
        }
        if (request.kind === 'loudness') {
            if ('sessionId' in request) {
                const session = requireSession(request.sessionId);
                self.postMessage({
                    id: request.id,
                    result: measureProgramLoudness(session.mid, session.side, session.sampleRate),
                });
                return;
            }
            self.postMessage({ id: request.id, result: measureProgramLoudness(request.mid, request.side, request.sampleRate) });
            return;
        }
        if ('sessionId' in request) {
            const session = requireSession(request.sessionId);
            const profile = await analyseTrack(session.mid, session.sampleRate, {
                ...request.options,
                side: session.side,
            });
            self.postMessage({ id: request.id, result: profile });
            return;
        }
        const profile = await analyseTrack(request.mono, request.sampleRate, request.options);
        self.postMessage({ id: request.id, result: profile });
    } catch (error) {
        // Answered rather than thrown. The client's fallback is the same function on the main
        // thread, so a failure here costs the move off-thread and nothing else.
        // When the worker already took ownership of transferred PCM buffers, hand them back in the
        // error reply so the main thread never falls back onto detached zero-byte views.
        if (request.kind === 'load') {
            const transfer = collectTransferableBuffers([request.mid, request.side]);
            postWithTransfer(
                { id: request.id, error: String(error), returned: { mid: request.mid, side: request.side } },
                transfer,
            );
            return;
        }
        if ('sessionId' in request && request.kind !== 'release') {
            const session = sessions.get(request.sessionId);
            if (session) {
                sessions.delete(request.sessionId);
                const transfer = collectTransferableBuffers([session.mid, session.side]);
                postWithTransfer(
                    { id: request.id, error: String(error), returned: { mid: session.mid, side: session.side } },
                    transfer,
                );
                return;
            }
        }
        if (request.kind === 'mel' && !('sessionId' in request) && request.transfer) {
            const transfer = collectTransferableBuffers([request.mono]);
            postWithTransfer(
                { id: request.id, error: String(error), returnedMono: request.mono },
                transfer,
            );
            return;
        }
        self.postMessage({ id: request.id, error: String(error) });
    }
};
