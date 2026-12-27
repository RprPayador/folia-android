// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomixDeckChain } from '@/services/automix/crossfadeGraph';
import {
    createFakeAudioGraphContext,
    createFakeAudioWorkletNode,
    createFakeGraphNode,
    createFakeMediaElement,
    type FakeAudioWorkletNode,
    type FakeGraphNode,
} from '../automix/fakeAudioGraph';

// test/unit/stemMixer/stemMixerPlayer.test.ts
// Verifies AudioWorklet module loading, graph splicing, processorerror fail-safe bypass,
// URL normalization, playbackRate gating, 60ms drift realignment, seq/gen guards, chunk merging, and cleanup.

vi.mock('@/services/stemMixer/stemMixer.worklet.ts?worker&url', () => ({
    default: 'mock://stemMixer.worklet.js',
}));

const { createStemMixerPlayer } = await import('@/services/stemMixer/stemMixerPlayer');

interface GraphChainFixture {
    source: FakeGraphNode;
    replayGain: FakeGraphNode;
    chain: AutomixDeckChain;
}

const createGraphChain = (prefix: string): GraphChainFixture => {
    const source = createFakeGraphNode(`${prefix}-source`);
    const replayGain = createFakeGraphNode(`${prefix}-replayGain`);
    source.connect(replayGain as unknown as AudioNode);
    const chain = {
        source: source as unknown as MediaElementAudioSourceNode,
        replayGain: replayGain as unknown as GainNode,
    } as unknown as AutomixDeckChain;
    return { source, replayGain, chain };
};

const makeChunkData = (length = 16): Int16Array[] =>
    Array.from({ length: 8 }, () => new Int16Array(length));

describe('createStemMixerPlayer', () => {
    let originalAudioWorkletNode: PropertyDescriptor | undefined;
    let createdWorklets: FakeAudioWorkletNode[];

    beforeEach(() => {
        vi.useFakeTimers();
        createdWorklets = [];
        originalAudioWorkletNode = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
        const StubAudioWorkletNode = function StubAudioWorkletNode(
            context: AudioContext,
            name: string,
            options?: AudioWorkletNodeOptions,
        ) {
            const node = createFakeAudioWorkletNode(context, name, options);
            createdWorklets.push(node);
            return node;
        };
        Object.defineProperty(globalThis, 'AudioWorkletNode', {
            value: StubAudioWorkletNode,
            configurable: true,
            writable: true,
        });
    });

    afterEach(() => {
        if (originalAudioWorkletNode) {
            Object.defineProperty(globalThis, 'AudioWorkletNode', originalAudioWorkletNode);
        } else {
            Object.defineProperty(globalThis, 'AudioWorkletNode', {
                value: undefined,
                configurable: true,
                writable: true,
            });
        }
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('returns null and logs a warning when audioWorklet.addModule fails', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const ctx = createFakeAudioGraphContext({
            addModuleImpl: () => Promise.reject(new Error('module load failed')),
        });

        const player = await createStemMixerPlayer(ctx.asContext());
        expect(player).toBeNull();
        expect(ctx.audioWorklet.addModule).toHaveBeenCalledWith('mock://stemMixer.worklet.js');
        expect(warnSpy).toHaveBeenCalledWith('[StemMixer] worklet could not load', expect.any(Error));
    });

    it('splices source -> worklet -> replayGain once per chain and falls back to direct connection on processorerror', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const ctx = createFakeAudioGraphContext();
        const player = await createStemMixerPlayer(ctx.asContext());
        expect(player).not.toBeNull();
        if (!player) return;

        const deckA = createGraphChain('A');
        const elementA = createFakeMediaElement({
            src: 'https://example.com/song.mp3',
            paused: false,
            readyState: 4,
        });

        player.follow(deckA.chain, elementA.asMediaElement());
        expect(createdWorklets).toHaveLength(1);
        const worklet = createdWorklets[0];

        // Graph spliced: source -> worklet -> replayGain, old direct source -> replayGain removed.
        expect(deckA.source.connections).toEqual([worklet]);
        expect(worklet.connections).toEqual([deckA.replayGain]);
        expect(deckA.source.disconnectCalls).toEqual([deckA.replayGain]);
        expect(player.attached()).toBe(true);

        // Following the same chain again reuses the existing worklet node.
        player.follow(null, null);
        player.follow(deckA.chain, elementA.asMediaElement());
        expect(createdWorklets).toHaveLength(1);

        // Load and add a chunk before fault.
        player.load('song-1', 'https://example.com/song.mp3');
        expect(player.following()).toBe(true);
        expect(player.addChunk(0, 44100, makeChunkData())).toBe(true);

        // Trigger processorerror -> direct bypass restored, node disconnected, future addChunk rejected.
        worklet.triggerProcessorError();
        expect(warnSpy).toHaveBeenCalledWith('[StemMixer] worklet failed; the deck plays the element directly again');
        expect(deckA.source.connections).toContain(deckA.replayGain);
        expect(worklet.connections).toEqual([]);
        expect(player.attached()).toBe(false);
        expect(player.following()).toBe(false);
        expect(player.addChunk(44100, 88200, makeChunkData())).toBe(false);

        // Re-attaching the same chain creates a fresh worklet node because the failed one was evicted.
        player.follow(null, null);
        player.follow(deckA.chain, elementA.asMediaElement());
        expect(createdWorklets).toHaveLength(2);
        expect(player.attached()).toBe(true);

        player.dispose();
    });

    it('matches normalized URLs across load/retarget/follow and passes through when playbackRate !== 1', async () => {
        const ctx = createFakeAudioGraphContext({ sampleRate: 44100, currentTime: 10 });
        const player = await createStemMixerPlayer(ctx.asContext());
        expect(player).not.toBeNull();
        if (!player) return;

        const deckA = createGraphChain('A');
        const resolvedUrl = new URL('/audio/track.flac', window.location.href).href;
        const element = createFakeMediaElement({
            src: '/audio/track.flac',
            currentSrc: resolvedUrl,
            currentTime: 2,
            paused: false,
            readyState: 4,
        });

        player.follow(deckA.chain, element.asMediaElement());
        const worklet = createdWorklets[0];

        // Relative URL passed to load() normalizes to match element's currentSrc/src.
        player.load('song-1', '/audio/track.flac');
        expect(player.loadedKey()).toBe('song-1');
        expect(player.following()).toBe(true);
        expect(player.playhead()).toBe(88200);
        expect(worklet.postedMessages.some(entry => (entry.message as { type?: string }).type === 'play')).toBe(true);

        // Non-1.0 playbackRate stops sounding and switches to passthrough.
        worklet.postedMessages.length = 0;
        element.playbackRate = 1.25;
        element.dispatch('ratechange');
        expect(player.following()).toBe(false);
        expect(worklet.postedMessages).toContainEqual({ message: { type: 'stop' }, transfer: [] });

        // Returning playbackRate to 1.0 resumes sounding.
        worklet.postedMessages.length = 0;
        element.playbackRate = 1;
        element.dispatch('ratechange');
        expect(player.following()).toBe(true);
        expect(worklet.postedMessages.some(entry => (entry.message as { type?: string }).type === 'play')).toBe(true);

        // Retarget updates URL without dropping existing chunks; mismatches stop sounding until element updates.
        expect(player.addChunk(0, 44100, makeChunkData())).toBe(true);
        worklet.postedMessages.length = 0;
        player.retarget('https://cdn.example.com/refreshed.flac');
        expect(player.following()).toBe(false);
        expect(player.covered()).toEqual([[0, 44100]]);
        expect(worklet.postedMessages).toContainEqual({ message: { type: 'stop' }, transfer: [] });

        element.setSrcAttribute(null);
        element.currentSrc = 'https://cdn.example.com/refreshed.flac';
        element.dispatch('canplay');
        expect(player.following()).toBe(true);
        expect(worklet.postedMessages.some(entry => (entry.message as { type?: string }).type === 'play')).toBe(true);

        player.dispose();
    });

    it('realigns on 500ms check only when drift exceeds 60ms and ignores stale seq reports', async () => {
        const ctx = createFakeAudioGraphContext({ sampleRate: 44100, currentTime: 10 });
        const player = await createStemMixerPlayer(ctx.asContext());
        expect(player).not.toBeNull();
        if (!player) return;

        const deckA = createGraphChain('A');
        const element = createFakeMediaElement({
            src: 'https://example.com/drift.mp3',
            currentTime: 5,
            paused: false,
            readyState: 4,
        });

        player.follow(deckA.chain, element.asMediaElement());
        player.load('song-drift', 'https://example.com/drift.mp3');
        const worklet = createdWorklets[0];

        const playMessages = () => worklet.postedMessages
            .map(entry => entry.message as { type: string; seq?: number; position?: number })
            .filter(msg => msg.type === 'play');

        expect(playMessages()).toHaveLength(1);
        const firstSeq = playMessages()[0].seq ?? 0;
        expect(firstSeq).toBe(1);

        // Report within DRIFT_SEC (0.06s): ours = 5.0 + (10.5 - 10.0) = 5.5, element = 5.54 -> diff 0.04 <= 0.06.
        worklet.dispatchMessage({ type: 'position', position: 5 * 44100, time: 10, seq: firstSeq });
        ctx.currentTime = 10.5;
        element.currentTime = 5.54;
        vi.advanceTimersByTime(500);
        expect(playMessages()).toHaveLength(1);

        // Report with drift > 0.06s: ours = 5.5, element = 5.65 -> diff 0.15 > 0.06 -> realigns with seq = 2.
        element.currentTime = 5.65;
        vi.advanceTimersByTime(500);
        expect(playMessages()).toHaveLength(2);
        const secondSeq = playMessages()[1].seq ?? 0;
        expect(secondSeq).toBe(2);

        // Seek triggers stop + new play with seq = 3.
        element.seeking = true;
        element.dispatch('seeking');
        element.seeking = false;
        element.currentTime = 20;
        element.dispatch('seeked');
        expect(playMessages()).toHaveLength(3);
        const thirdSeq = playMessages()[2].seq ?? 0;
        expect(thirdSeq).toBe(3);

        // Late report carrying old seq (2) with huge drift must be ignored.
        worklet.dispatchMessage({ type: 'position', position: 5 * 44100, time: 10.5, seq: secondSeq });
        ctx.currentTime = 11.5;
        element.currentTime = 21;
        vi.advanceTimersByTime(500);
        expect(playMessages()).toHaveLength(3);

        player.dispose();
    });

    it('increments gen across load and deck switches, merges/prunes chunks, and cleans up on unload/dispose', async () => {
        const ctx = createFakeAudioGraphContext({ sampleRate: 44100, currentTime: 0 });
        const player = await createStemMixerPlayer(ctx.asContext());
        expect(player).not.toBeNull();
        if (!player) return;

        const deckA = createGraphChain('A');
        const deckB = createGraphChain('B');
        const elementA = createFakeMediaElement({ src: 'https://example.com/a.mp3', paused: false });
        const elementB = createFakeMediaElement({ src: 'https://example.com/b.mp3', paused: false });

        player.follow(deckA.chain, elementA.asMediaElement());
        expect(elementA.listenerCount()).toBe(12);
        const workletA = createdWorklets[0];

        player.load('song-a', 'https://example.com/a.mp3');
        expect(player.addChunk(200, 300, makeChunkData())).toBe(true);
        expect(player.addChunk(0, 100, makeChunkData())).toBe(true);
        expect(player.addChunk(100, 200, makeChunkData())).toBe(true);
        expect(player.addChunk(400, 500, makeChunkData())).toBe(true);
        // Contiguous/overlapping spans merge into sorted ranges.
        expect(player.covered()).toEqual([[0, 300], [400, 500]]);

        const chunkMsgsA = workletA.postedMessages
            .map(entry => entry.message as { type: string; gen?: number })
            .filter(msg => msg.type === 'chunk');
        const genSongA = chunkMsgsA[0].gen ?? -1;
        expect(genSongA).toBeGreaterThan(0);
        expect(chunkMsgsA.every(msg => msg.gen === genSongA)).toBe(true);

        // keep() with full span is a no-op (no keep message posted).
        workletA.postedMessages.length = 0;
        player.keep(0, 600);
        expect(workletA.postedMessages).toEqual([]);

        // keep() pruning drops non-intersecting spans and posts keep message.
        player.keep(150, 350);
        expect(player.covered()).toEqual([[100, 300]]);
        expect(workletA.postedMessages).toContainEqual({
            message: { type: 'keep', from: 150, to: 350 },
            transfer: [],
        });

        // Loading a new song bumps gen and clears covered ranges.
        player.load('song-b', 'https://example.com/b.mp3');
        expect(player.covered()).toEqual([]);
        expect(player.addChunk(0, 100, makeChunkData())).toBe(true);
        const chunkMsgB = workletA.postedMessages
            .map(entry => entry.message as { type: string; gen?: number })
            .filter(msg => msg.type === 'chunk')
            .at(-1);
        expect(chunkMsgB?.gen).toBe(genSongA + 1);

        // Switching deck removes listeners from elementA, bumps gen on old & new worklets, and forwards gains.
        player.setGains([0.5, 0.25, 1, 0.75]);
        player.follow(deckB.chain, elementB.asMediaElement());
        expect(elementA.listenerCount()).toBe(0);
        expect(elementB.listenerCount()).toBe(12);
        const workletB = createdWorklets[1];
        expect(workletB.postedMessages).toContainEqual({
            message: { type: 'gains', gains: [0.5, 0.25, 1, 0.75] },
            transfer: [],
        });

        expect(player.addChunk(0, 50, makeChunkData())).toBe(true);
        const chunkOnDeckB = workletB.postedMessages
            .map(entry => entry.message as { type: string; gen?: number })
            .filter(msg => msg.type === 'chunk')
            .at(-1);
        expect((chunkOnDeckB?.gen ?? 0)).toBeGreaterThan(chunkMsgB?.gen ?? 0);

        // unload clears loadedKey and ranges; dispose clears timers and event listeners.
        player.unload();
        expect(player.loadedKey()).toBeNull();
        expect(player.covered()).toEqual([]);

        player.dispose();
        expect(elementB.listenerCount()).toBe(0);
        expect(player.attached()).toBe(false);
        expect(player.playhead()).toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });
});
