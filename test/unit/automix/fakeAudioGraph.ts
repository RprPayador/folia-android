import { vi } from 'vitest';
import type { AutomixDeckChain } from '@/services/automix/crossfadeGraph';

// test/unit/automix/fakeAudioGraph.ts
// Just enough of Web Audio to record what the automix code asks the audio clock to do. Recording
// the automation events rather than the resulting samples is the point: the thing worth asserting
// is the shape of the schedule, which is what a real engine would then render.

export type GainEvent =
    | { type: 'cancel'; time: number }
    | { type: 'set'; time: number; value: number }
    | { type: 'ramp'; time: number; value: number }
    | { type: 'exp'; time: number; value: number }
    | { type: 'curve'; time: number; duration: number; curve: Float32Array };

export interface FakeGainNode {
    gain: AudioParam;
    events: GainEvent[];
}

export const createFakeGainNode = (): FakeGainNode => {
    const events: GainEvent[] = [];
    let value = 1;
    // The one engine rule this recorder has to enforce rather than record: no automation may land
    // inside a running setValueCurveAtTime. A real AudioParam throws, the whole schedule around it
    // is abandoned, and a double that quietly accepts it cannot see the difference between a blend
    // that works and one the engine will refuse. It let a real bug through, so it is modelled here.
    // Chrome's own bound: [start, start + duration) is closed at the start and open at the end.
    let curve: { start: number; end: number } | null = null;
    const guard = (what: string, time: number) => {
        if (curve && time >= curve.start && time < curve.end) {
            throw new Error(
                `${what}(${time}) overlaps setValueCurveAtTime(..., ${curve.start}, ${curve.end - curve.start})`,
            );
        }
    };

    const gain = {
        get value() { return value; },
        set value(next: number) { value = next; },
        cancelScheduledValues: (time: number) => {
            if (curve && curve.start >= time) curve = null;
            events.push({ type: 'cancel', time });
        },
        setValueAtTime: (next: number, time: number) => {
            guard('setValueAtTime', time);
            value = next;
            events.push({ type: 'set', time, value: next });
        },
        linearRampToValueAtTime: (next: number, time: number) => {
            guard('linearRampToValueAtTime', time);
            events.push({ type: 'ramp', time, value: next });
        },
        exponentialRampToValueAtTime: (next: number, time: number) => {
            guard('exponentialRampToValueAtTime', time);
            events.push({ type: 'exp', time, value: next });
        },
        setValueCurveAtTime: (next: Float32Array, time: number, duration: number) => {
            guard('setValueCurveAtTime', time);
            curve = { start: time, end: time + duration };
            events.push({ type: 'curve', time, duration, curve: next });
        },
    } as unknown as AudioParam;

    return { gain, events };
};

export const asGain = (node: FakeGainNode) => node as unknown as GainNode;

/** Where an automation sequence is headed, ignoring the cancels and holds along the way. */
export const finalTarget = (node: FakeGainNode): number | null => {
    for (let index = node.events.length - 1; index >= 0; index -= 1) {
        const event = node.events[index];
        if (event.type === 'set' || event.type === 'ramp' || event.type === 'exp') return event.value;
    }
    return null;
};

export const lastCurve = (node: FakeGainNode) => {
    for (let index = node.events.length - 1; index >= 0; index -= 1) {
        const event = node.events[index];
        if (event.type === 'curve') return event;
    }
    return null;
};

/**
 * A biquad's gain is an AudioParam too, so the same recorder describes the per-band shaping.
 *
 * `gain` rather than `frequency`, because that is the parameter the three tone filters automate: a
 * shelf pulled to -24dB removes a band as completely as a filter swept over it, and unlike a sweep
 * it returns to exactly unity rather than to "far enough out of the way".
 */
export const createFakeFilter = (type: BiquadFilterType = 'peaking') => {
    const gain = createFakeGainNode();
    return {
        node: {
            type,
            gain: gain.gain,
            frequency: { value: 1000 },
            Q: { value: 1 },
        } as unknown as BiquadFilterNode,
        events: gain.events,
        param: gain,
    };
};

export interface FakeDeckChain extends AutomixDeckChain {
    fadeNode: FakeGainNode;
    replayGainNode: FakeGainNode;
    trimNode: FakeGainNode;
    /** The three band gains, in the order the curve builder produces them. */
    toneParams: [FakeGainNode, FakeGainNode, FakeGainNode];
    throwParam: FakeGainNode;
}

/** Measurements a deck can be told to report, so a blend's shape can be driven from a test. */
export interface FakeAnalyserReadings {
    loudnessDb?: number | null;
    bpm?: number | null;
    /** Seconds from the blend starting to the next beat. */
    nextBeatIn?: number | null;
}

export const createFakeChain = (readings: FakeAnalyserReadings = {}): FakeDeckChain => {
    const fadeNode = createFakeGainNode();
    const replayGainNode = createFakeGainNode();
    const trimNode = createFakeGainNode();
    const low = createFakeFilter('lowshelf');
    const mid = createFakeFilter('peaking');
    const high = createFakeFilter('highshelf');
    const throwSend = createFakeGainNode();
    const bpm = readings.bpm ?? null;

    return {
        source: {} as MediaElementAudioSourceNode,
        // The shared mix point. Never reached by these tests - a stem gesture needs real buffers -
        // but the chain has to be shaped like the real one.
        output: {} as AudioNode,
        replayGain: replayGainNode as unknown as GainNode,
        trim: trimNode as unknown as GainNode,
        tone: { low: low.node, mid: mid.node, high: high.node },
        fade: fadeNode as unknown as GainNode,
        throw: {
            send: throwSend as unknown as GainNode,
            delay: { delayTime: createFakeGainNode().gain } as unknown as DelayNode,
            feedback: createFakeGainNode() as unknown as GainNode,
        },
        analyser: {
            tick: () => { },
            loudnessDb: () => readings.loudnessDb ?? null,
            levelHistory: () => null,
            tempo: () => (bpm === null
                ? null
                : { bpm, periodSec: 60 / bpm, confidence: 1, beatOffsetHops: 0 }),
            nextBeatIn: () => readings.nextBeatIn ?? null,
            reset: () => { },
        },
        balanceMeter: { tick: () => { }, heardSec: () => 0, plays: () => 0, wraps: () => 0, liveLoudness: () => null, play: () => null },
        fadeNode,
        replayGainNode,
        trimNode,
        toneParams: [low.param, mid.param, high.param],
        throwParam: throwSend,
    };
};

export const createFakeContext = (currentTime = 0) => ({ currentTime } as AudioContext);

export interface FakeAudioElement {
    duration: number;
    currentTime: number;
    playbackRate: number;
    paused: boolean;
    readyState: number;
    pause: ReturnType<typeof vi.fn>;
    addEventListener: ReturnType<typeof vi.fn>;
}

export const createFakeElement = (duration = 100, currentTime = 0): FakeAudioElement => ({
    duration,
    currentTime,
    playbackRate: 1,
    paused: false,
    // HAVE_METADATA: enough for a seek to land, which is what the entry point needs.
    readyState: 1,
    pause: vi.fn(),
    addEventListener: vi.fn(),
});

export const asElement = (element: FakeAudioElement) => element as unknown as HTMLAudioElement;

export interface FakeGraphNode {
    readonly label: string;
    readonly connections: FakeGraphNode[];
    readonly disconnectCalls: Array<FakeGraphNode | undefined>;
    throwOnDisconnect: boolean;
    connect: <T extends AudioNode>(destination: T) => T;
    disconnect: (destination?: AudioNode) => void;
}

export const createFakeGraphNode = (label = 'node'): FakeGraphNode => {
    const connections: FakeGraphNode[] = [];
    const disconnectCalls: Array<FakeGraphNode | undefined> = [];

    const node: FakeGraphNode = {
        label,
        connections,
        disconnectCalls,
        throwOnDisconnect: false,
        connect: <T extends AudioNode>(destination: T): T => {
            connections.push(destination as unknown as FakeGraphNode);
            return destination;
        },
        disconnect: (destination?: AudioNode) => {
            disconnectCalls.push(destination as unknown as FakeGraphNode | undefined);
            if (node.throwOnDisconnect) {
                throw new Error(`disconnect failed on ${label}`);
            }
            if (destination === undefined) {
                connections.length = 0;
                return;
            }
            const index = connections.indexOf(destination as unknown as FakeGraphNode);
            if (index >= 0) {
                connections.splice(index, 1);
            }
        },
    };
    return node;
};

export interface FakeAnalyserNode extends FakeGraphNode {
    fftSize: number;
    smoothingTimeConstant: number;
    readonly frequencyBinCount: number;
    getFloatTimeDomainData: (target: Float32Array) => void;
    getFloatFrequencyData: (target: Float32Array) => void;
    setTimeDomainData: (source: ArrayLike<number>) => void;
    setFrequencyData: (source: ArrayLike<number>) => void;
}

export const createFakeAnalyserNode = (label = 'analyser'): FakeAnalyserNode => {
    const base = createFakeGraphNode(label);
    let fftSize = 2048;
    let timeData = new Float32Array(fftSize);
    let freqData = new Float32Array(fftSize / 2).fill(-100);

    const analyser: FakeAnalyserNode = {
        ...base,
        get fftSize() {
            return fftSize;
        },
        set fftSize(next: number) {
            fftSize = next;
            timeData = new Float32Array(next);
            freqData = new Float32Array(next / 2).fill(-100);
        },
        smoothingTimeConstant: 0.8,
        get frequencyBinCount() {
            return fftSize / 2;
        },
        getFloatTimeDomainData: (target: Float32Array) => {
            target.fill(0);
            const len = Math.min(target.length, timeData.length);
            for (let i = 0; i < len; i += 1) target[i] = timeData[i];
        },
        getFloatFrequencyData: (target: Float32Array) => {
            target.fill(-100);
            const len = Math.min(target.length, freqData.length);
            for (let i = 0; i < len; i += 1) target[i] = freqData[i];
        },
        setTimeDomainData: (source: ArrayLike<number>) => {
            timeData = new Float32Array(fftSize);
            const len = Math.min(timeData.length, source.length);
            for (let i = 0; i < len; i += 1) timeData[i] = source[i];
        },
        setFrequencyData: (source: ArrayLike<number>) => {
            freqData = new Float32Array(fftSize / 2).fill(-100);
            const len = Math.min(freqData.length, source.length);
            for (let i = 0; i < len; i += 1) freqData[i] = source[i];
        },
    };
    return analyser;
};

export interface FakeBiquadNode extends FakeGraphNode {
    type: BiquadFilterType;
    frequency: { value: number };
    gain: { value: number };
    Q: { value: number };
}

export const createFakeBiquadNode = (label = 'biquad'): FakeBiquadNode => ({
    ...createFakeGraphNode(label),
    type: 'lowpass',
    frequency: { value: 350 },
    gain: { value: 0 },
    Q: { value: 1 },
});

export interface FakeGraphGainNode extends FakeGraphNode {
    gain: { value: number };
}

export const createFakeGraphGainNode = (label = 'gain'): FakeGraphGainNode => ({
    ...createFakeGraphNode(label),
    gain: { value: 1 },
});

export interface FakeWorkletMessage {
    message: unknown;
    transfer: Transferable[];
}

export interface FakeAudioWorkletNode extends FakeGraphNode {
    readonly context: AudioContext;
    readonly name: string;
    readonly options?: AudioWorkletNodeOptions;
    readonly postedMessages: FakeWorkletMessage[];
    port: {
        postMessage: (message: unknown, transfer?: Transferable[]) => void;
        onmessage: ((event: MessageEvent) => void) | null;
    };
    onprocessorerror: ((event: Event) => void) | null;
    dispatchMessage: (data: unknown) => void;
    triggerProcessorError: () => void;
}

export const createFakeAudioWorkletNode = (
    context: AudioContext,
    name: string,
    options?: AudioWorkletNodeOptions,
): FakeAudioWorkletNode => {
    const base = createFakeGraphNode(`worklet:${name}`);
    const postedMessages: FakeWorkletMessage[] = [];
    const port = {
        postMessage: (message: unknown, transfer: Transferable[] = []) => {
            postedMessages.push({ message, transfer });
        },
        onmessage: null as ((event: MessageEvent) => void) | null,
    };

    const node: FakeAudioWorkletNode = {
        ...base,
        context,
        name,
        options,
        postedMessages,
        port,
        onprocessorerror: null,
        dispatchMessage: (data: unknown) => {
            port.onmessage?.({ data } as MessageEvent);
        },
        triggerProcessorError: () => {
            node.onprocessorerror?.(new Event('processorerror'));
        },
    };
    return node;
};

export interface FakeAudioGraphContext {
    currentTime: number;
    sampleRate: number;
    analysers: FakeAnalyserNode[];
    biquads: FakeBiquadNode[];
    gains: FakeGraphGainNode[];
    audioWorklet: {
        addModule: ReturnType<typeof vi.fn>;
    };
    createAnalyser: () => AnalyserNode;
    createBiquadFilter: () => BiquadFilterNode;
    createGain: () => GainNode;
    asContext: () => AudioContext;
}

export const createFakeAudioGraphContext = (options: {
    sampleRate?: number;
    currentTime?: number;
    addModuleImpl?: () => Promise<void>;
} = {}): FakeAudioGraphContext => {
    const analysers: FakeAnalyserNode[] = [];
    const biquads: FakeBiquadNode[] = [];
    const gains: FakeGraphGainNode[] = [];
    const addModule = vi.fn(options.addModuleImpl ?? (() => Promise.resolve()));

    const ctx: FakeAudioGraphContext = {
        currentTime: options.currentTime ?? 0,
        sampleRate: options.sampleRate ?? 48000,
        analysers,
        biquads,
        gains,
        audioWorklet: { addModule },
        createAnalyser: () => {
            const node = createFakeAnalyserNode(`analyser-${analysers.length}`);
            analysers.push(node);
            return node as unknown as AnalyserNode;
        },
        createBiquadFilter: () => {
            const node = createFakeBiquadNode(`biquad-${biquads.length}`);
            biquads.push(node);
            return node as unknown as BiquadFilterNode;
        },
        createGain: () => {
            const node = createFakeGraphGainNode(`gain-${gains.length}`);
            gains.push(node);
            return node as unknown as GainNode;
        },
        asContext: () => ctx as unknown as AudioContext,
    };
    return ctx;
};

export interface FakeControllableMediaElement {
    currentSrc: string;
    currentTime: number;
    playbackRate: number;
    paused: boolean;
    ended: boolean;
    seeking: boolean;
    readyState: number;
    setSrcAttribute: (src: string | null) => void;
    getAttribute: (name: string) => string | null;
    addEventListener: (type: string, listener: EventListener) => void;
    removeEventListener: (type: string, listener: EventListener) => void;
    dispatch: (type: string) => void;
    listenerCount: (type?: string) => number;
    asMediaElement: () => HTMLMediaElement;
}

export const createFakeMediaElement = (options: {
    src?: string | null;
    currentSrc?: string;
    currentTime?: number;
    playbackRate?: number;
    paused?: boolean;
    ended?: boolean;
    seeking?: boolean;
    readyState?: number;
} = {}): FakeControllableMediaElement => {
    let srcAttr: string | null = options.src ?? null;
    const listeners = new Map<string, Set<EventListener>>();

    const element: FakeControllableMediaElement = {
        currentSrc: options.currentSrc ?? '',
        currentTime: options.currentTime ?? 0,
        playbackRate: options.playbackRate ?? 1,
        paused: options.paused ?? true,
        ended: options.ended ?? false,
        seeking: options.seeking ?? false,
        readyState: options.readyState ?? 4,
        setSrcAttribute: (next: string | null) => {
            srcAttr = next;
        },
        getAttribute: (name: string) => (name === 'src' ? srcAttr : null),
        addEventListener: (type: string, listener: EventListener) => {
            const set = listeners.get(type) ?? new Set<EventListener>();
            set.add(listener);
            listeners.set(type, set);
        },
        removeEventListener: (type: string, listener: EventListener) => {
            const set = listeners.get(type);
            if (!set) return;
            set.delete(listener);
            if (set.size === 0) listeners.delete(type);
        },
        dispatch: (type: string) => {
            const set = listeners.get(type);
            if (!set) return;
            const event = new Event(type);
            for (const listener of [...set]) {
                listener(event);
            }
        },
        listenerCount: (type?: string) => {
            if (type !== undefined) return listeners.get(type)?.size ?? 0;
            let total = 0;
            for (const set of listeners.values()) total += set.size;
            return total;
        },
        asMediaElement: () => element as unknown as HTMLMediaElement,
    };
    return element;
};

