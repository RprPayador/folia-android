import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeckAnalyser } from '@/services/automix/deckAnalyser';
import * as signalAnalysis from '@/services/automix/signalAnalysis';
import { createFakeAudioGraphContext, createFakeGraphNode } from './fakeAudioGraph';

// test/unit/automix/deckAnalyser.test.ts
// Verifies K-weighting topology, loudness peak decay, continuity gap detection,
// tempo caching / nextBeatIn phase math, reset, and idempotent dispose().

const constantSignal = (amplitude: number, size = 1024): Float32Array =>
    new Float32Array(size).fill(amplitude);

describe('createDeckAnalyser', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('wires input -> shelf -> rumble -> analyser -> silent -> sink with K-weighting parameters', () => {
        const ctx = createFakeAudioGraphContext({ sampleRate: 48000 });
        const input = createFakeGraphNode('input');
        const sink = createFakeGraphNode('sink');

        createDeckAnalyser(ctx.asContext(), input as unknown as AudioNode, sink as unknown as AudioNode);

        expect(ctx.analysers).toHaveLength(1);
        expect(ctx.biquads).toHaveLength(2);
        expect(ctx.gains).toHaveLength(1);

        const [shelf, rumble] = ctx.biquads;
        const [analyser] = ctx.analysers;
        const [silent] = ctx.gains;

        expect(analyser.fftSize).toBe(1024);
        expect(analyser.smoothingTimeConstant).toBe(0);

        expect(shelf.type).toBe('highshelf');
        expect(shelf.frequency.value).toBeCloseTo(1681.974, 3);
        expect(shelf.gain.value).toBe(4);

        expect(rumble.type).toBe('highpass');
        expect(rumble.frequency.value).toBeCloseTo(38.135, 3);
        expect(rumble.Q.value).toBeCloseTo(0.5003, 4);

        expect(silent.gain.value).toBe(0);

        expect(input.connections).toEqual([shelf]);
        expect(shelf.connections).toEqual([rumble]);
        expect(rumble.connections).toEqual([analyser]);
        expect(analyser.connections).toEqual([silent]);
        expect(silent.connections).toEqual([sink]);
    });

    it('gates loudnessDb behind 16 frames and decays peak at 12 dB/s when signal drops', () => {
        const ctx = createFakeAudioGraphContext();
        const input = createFakeGraphNode('input');
        const sink = createFakeGraphNode('sink');
        const deck = createDeckAnalyser(ctx.asContext(), input as unknown as AudioNode, sink as unknown as AudioNode);
        const [analyser] = ctx.analysers;

        // Constant amplitude 0.5 -> -6.0206 dBFS.
        analyser.setTimeDomainData(constantSignal(0.5));
        for (let frame = 0; frame < 15; frame += 1) {
            deck.tick(frame * 0.025);
            expect(deck.loudnessDb()).toBeNull();
        }

        // 16th frame crosses MIN_FRAMES_FOR_LEVEL.
        deck.tick(15 * 0.025);
        const initialPeak = deck.loudnessDb();
        expect(initialPeak).not.toBeNull();
        expect(initialPeak ?? -999).toBeCloseTo(20 * Math.log10(0.5), 4);

        // Drop to digital silence for 0.25s -> decays by 12 * 0.25 = 3 dB.
        analyser.setTimeDomainData(constantSignal(0));
        deck.tick(15 * 0.025 + 0.25);
        expect(deck.loudnessDb() ?? -999).toBeCloseTo((initialPeak ?? 0) - 3, 4);

        // Another 0.25s -> decays by another 3 dB.
        deck.tick(15 * 0.025 + 0.5);
        expect(deck.loudnessDb() ?? -999).toBeCloseTo((initialPeak ?? 0) - 6, 4);
    });

    it('returns levelHistory once > 16 continuous frames exist and returns null after a > 0.5s gap', () => {
        const ctx = createFakeAudioGraphContext();
        const input = createFakeGraphNode('input');
        const sink = createFakeGraphNode('sink');
        const deck = createDeckAnalyser(ctx.asContext(), input as unknown as AudioNode, sink as unknown as AudioNode);
        const [analyser] = ctx.analysers;

        analyser.setTimeDomainData(constantSignal(0.25));
        for (let frame = 0; frame < 16; frame += 1) {
            deck.tick(frame * 0.025);
        }
        // Exactly 16 frames: loudnessDb is ready, levelHistory requires strictly > 16.
        expect(deck.loudnessDb()).not.toBeNull();
        expect(deck.levelHistory()).toBeNull();

        // 17th frame makes levelHistory available.
        deck.tick(16 * 0.025);
        const history = deck.levelHistory();
        expect(history).not.toBeNull();
        expect(history?.db).toHaveLength(17);
        expect(history?.hopSec ?? 0).toBeCloseTo(0.025, 6);

        // A gap of exactly 0.5s is NOT > CONTINUITY_GAP_SEC (0.5).
        deck.tick(16 * 0.025 + 0.5);
        expect(deck.levelHistory()).not.toBeNull();

        // A gap > 0.5s marks the series discontinuous.
        deck.tick(16 * 0.025 + 0.5 + 0.501);
        expect(deck.levelHistory()).toBeNull();
    });

    it('caches tempo within 0.5s, refreshes afterwards, and gates nextBeatIn on confidence', () => {
        const ctx = createFakeAudioGraphContext();
        const input = createFakeGraphNode('input');
        const sink = createFakeGraphNode('sink');
        const deck = createDeckAnalyser(ctx.asContext(), input as unknown as AudioNode, sink as unknown as AudioNode);
        const [analyser] = ctx.analysers;

        const estimateSpy = vi.spyOn(signalAnalysis, 'estimateTempo');
        estimateSpy
            .mockReturnValueOnce({
                bpm: 120,
                periodSec: 0.5,
                confidence: signalAnalysis.MIN_TEMPO_CONFIDENCE - 0.05,
                beatOffsetHops: 2,
            })
            .mockReturnValueOnce({
                bpm: 120,
                periodSec: 0.5,
                confidence: signalAnalysis.MIN_TEMPO_CONFIDENCE + 0.25,
                beatOffsetHops: 4,
            });

        // Two ticks at t = 1.0 and t = 1.025 -> hopSec = 0.025, lastTickTime = 1.025.
        analyser.setFrequencyData(new Float32Array(512).fill(-60));
        deck.tick(1.0);
        analyser.setFrequencyData(new Float32Array(512).fill(-40));
        deck.tick(1.025);

        // First tempo call computes and caches. Low confidence -> nextBeatIn returns null.
        expect(deck.tempo()?.bpm).toBe(120);
        expect(deck.nextBeatIn(1.025)).toBeNull();
        expect(estimateSpy).toHaveBeenCalledTimes(1);

        // Within 0.5s of cachedAt (1.025), tempo() returns cached value without re-estimating.
        deck.tick(1.4);
        expect(deck.tempo()?.confidence).toBeCloseTo(signalAnalysis.MIN_TEMPO_CONFIDENCE - 0.05, 5);
        expect(estimateSpy).toHaveBeenCalledTimes(1);

        // At t = 1.525 (lastTickTime - cachedAt === 0.5 >= TEMPO_REFRESH_SEC), tempo refreshes.
        deck.tick(1.525);
        const refreshed = deck.tempo();
        expect(refreshed?.confidence).toBeGreaterThan(signalAnalysis.MIN_TEMPO_CONFIDENCE);
        expect(estimateSpy).toHaveBeenCalledTimes(2);

        // Verify nextBeatIn calculation:
        // frames = 4 (t = 1.0, 1.025, 1.4, 1.525) => hopSec = (1.525 - 1.0) / 3 = 0.175
        // lastBeatAt = 1.525 - 4 * 0.175 = 0.825
        // At contextTime = 1.525: since = 0.7, 0.7 % 0.5 = 0.2 => nextBeatIn = 0.3
        expect(deck.nextBeatIn(1.525) ?? -1).toBeCloseTo(0.3, 6);
        // Querying before lastBeatAt still wraps into (0, period].
        expect(deck.nextBeatIn(0.625) ?? -1).toBeCloseTo(0.2, 6);
    });

    it('clears frames, levels, continuity flag, peak, and tempo cache on reset()', () => {
        const ctx = createFakeAudioGraphContext();
        const input = createFakeGraphNode('input');
        const sink = createFakeGraphNode('sink');
        const deck = createDeckAnalyser(ctx.asContext(), input as unknown as AudioNode, sink as unknown as AudioNode);
        const [analyser] = ctx.analysers;

        const estimateSpy = vi.spyOn(signalAnalysis, 'estimateTempo').mockReturnValue({
            bpm: 128,
            periodSec: 60 / 128,
            confidence: 0.8,
            beatOffsetHops: 0,
        });

        analyser.setTimeDomainData(constantSignal(0.5));
        for (let frame = 0; frame < 17; frame += 1) {
            deck.tick(frame * 0.025);
        }
        // Trigger a continuity gap.
        deck.tick(2.0);
        expect(deck.levelHistory()).toBeNull();
        expect(deck.tempo()?.bpm).toBe(128);
        expect(estimateSpy).toHaveBeenCalledTimes(1);

        deck.reset();
        expect(deck.loudnessDb()).toBeNull();
        expect(deck.levelHistory()).toBeNull();

        // After reset, cachedAt is -Infinity so tempo() re-evaluates, and continuity is restored.
        for (let frame = 0; frame < 17; frame += 1) {
            deck.tick(10 + frame * 0.025);
        }
        expect(deck.levelHistory()?.db).toHaveLength(17);
        deck.tempo();
        expect(estimateSpy).toHaveBeenCalledTimes(2);
    });

    it('disconnects nodes in order, swallows disconnect errors, is idempotent, and short-circuits tick() after dispose()', () => {
        const ctx = createFakeAudioGraphContext();
        const input = createFakeGraphNode('input');
        const sink = createFakeGraphNode('sink');
        const deck = createDeckAnalyser(ctx.asContext(), input as unknown as AudioNode, sink as unknown as AudioNode);
        const [shelf, rumble] = ctx.biquads;
        const [analyser] = ctx.analysers;
        const [silent] = ctx.gains;

        // Track disconnect invocation order across all nodes.
        const order: string[] = [];
        const wrapDisconnect = (node: typeof input, name: string, shouldThrow = false) => {
            const orig = node.disconnect;
            node.disconnect = (dest?: AudioNode) => {
                order.push(dest ? `${name}->${(dest as unknown as { label?: string }).label ?? '?'}` : name);
                if (shouldThrow) throw new Error('already disconnected');
                orig(dest);
            };
        };

        wrapDisconnect(input, 'input', true);
        wrapDisconnect(shelf, 'shelf', true);
        wrapDisconnect(rumble, 'rumble');
        wrapDisconnect(analyser, 'analyser');
        wrapDisconnect(silent, 'silent');

        expect(() => deck.dispose?.()).not.toThrow();
        expect(order).toEqual(['input->biquad-0', 'shelf', 'rumble', 'analyser', 'silent']);

        // Repeated dispose() is a no-op.
        deck.dispose?.();
        expect(order).toEqual(['input->biquad-0', 'shelf', 'rumble', 'analyser', 'silent']);

        // tick() after dispose() does not read from analyser or update frames.
        const timeSpy = vi.spyOn(analyser, 'getFloatTimeDomainData');
        const freqSpy = vi.spyOn(analyser, 'getFloatFrequencyData');
        for (let frame = 0; frame < 20; frame += 1) {
            deck.tick(frame * 0.025);
        }
        expect(timeSpy).not.toHaveBeenCalled();
        expect(freqSpy).not.toHaveBeenCalled();
        expect(deck.loudnessDb()).toBeNull();
    });
});
