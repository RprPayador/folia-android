import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LyricData } from '@/types';

// test/unit/playback/stage/useNowPlayingStageSource.test.ts
// Unit tests for Now Playing precise progress polling, stale request discarding, and drift threshold calibration.

const env = vi.hoisted(() => ({
    states: [] as unknown[],
    stateIndex: 0,
    refs: [] as Array<{ current: unknown }>,
    refIndex: 0,
    effects: [] as Array<() => unknown>,
}));

vi.mock('react', () => ({
    useCallback: <T extends (...args: never[]) => unknown>(callback: T) => callback,
    useMemo: <T,>(factory: () => T) => factory(),
    useRef: <T,>(initial: T) => {
        const idx = env.refIndex++;
        if (!(idx in env.refs)) {
            env.refs[idx] = { current: initial };
        }
        return env.refs[idx] as { current: T };
    },
    useState: <T,>(initial: T | (() => T)) => {
        const idx = env.stateIndex++;
        if (!(idx in env.states)) {
            env.states[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
        }
        const setter = (next: T | ((prev: T) => T)) => {
            env.states[idx] = typeof next === 'function'
                ? (next as (prev: T) => T)(env.states[idx] as T)
                : next;
        };
        return [env.states[idx] as T, setter] as const;
    },
    useEffect: (effect: () => unknown) => {
        env.effects.push(effect);
    },
}));

vi.mock('zustand', async importOriginal => {
    const { createStore } = await import('zustand/vanilla');
    const build = (initializer: never) => {
        const api = createStore(initializer);
        return Object.assign((selector?: (state: unknown) => unknown) => (selector ? selector(api.getState()) : api.getState()), api);
    };
    return { ...await importOriginal<Record<string, unknown>>(), create: (initializer?: never) => (initializer ? build(initializer) : build) };
});

vi.mock('@/utils/lyrics/LyricParserFactory', () => ({
    LyricParserFactory: { parse: vi.fn(async () => null) },
}));

vi.mock('@/services/nowPlayingProvider', () => ({
    NowPlayingProvider: vi.fn(function MockProvider() {
        return { start: vi.fn(), stop: vi.fn() };
    }),
}));

const { useNowPlayingStageSource } = await import('@/components/app/playback/stage/useNowPlayingStageSource');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');
const { currentTime } = await import('@/stores/motionSignals');

const sampleLyrics: LyricData = {
    lines: [
        { fullText: 'line 1', startTime: 0, endTime: 5, words: [{ text: 'line 1', startTime: 0, endTime: 5 }] },
        { fullText: 'line 2', startTime: 10, endTime: 15, words: [{ text: 'line 2', startTime: 10, endTime: 15 }] },
    ],
};

const RenderHook = (options: { isDev?: boolean; stageSource?: 'now-playing' | null } = {}) => {
    env.stateIndex = 0;
    env.refIndex = 0;
    env.effects.length = 0;
    return useNowPlayingStageSource({
        isDev: options.isDev ?? true,
        stageSource: options.stageSource ?? 'now-playing',
        shouldAutoPlayRef: { current: false },
        pendingResumeTimeRef: { current: null },
        setLyrics: vi.fn(),
        setIsLyricsLoading: vi.fn(),
    });
};
const renderHook = RenderHook;

describe('useNowPlayingStageSource', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        env.states.length = 0;
        env.refs.length = 0;
        env.effects.length = 0;
        currentTime.set(0);
        usePlaybackStore.setState({
            activePlaybackContext: 'stage',
            lyrics: sampleLyrics,
            currentLineIndex: -1,
        });
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    describe('applyNowPlayingPreciseAnchor', () => {
        it('skips correction when onlyIfDrifted is true and drift is within threshold', () => {
            const first = renderHook({ isDev: true });
            first.syncNowPlayingClock(10, 120, true);

            const applied = first.applyNowPlayingPreciseAnchor(10_200, true, {
                rttMs: 20,
                onlyIfDrifted: true,
                source: 'poll',
            });

            expect(applied).toBe(false);
            const after = renderHook({ isDev: true });
            expect(after.getNowPlayingDisplayTime()).toBeCloseTo(10, 2);
            expect(after.nowPlayingDebugInfo).toMatchObject({
                lastQuerySource: 'poll',
                lastQueryStatus: 'skipped',
                lastResponseProgressMs: 10_200,
                lastError: null,
            });
        });

        it('applies correction when drift exceeds threshold and syncs display surface when active', () => {
            const first = renderHook({ isDev: true });
            first.syncNowPlayingClock(10, 120, true);

            const applied = first.applyNowPlayingPreciseAnchor(11_200, true, {
                rttMs: 40,
                onlyIfDrifted: true,
                source: 'poll',
            });

            expect(applied).toBe(true);
            const after = renderHook({ isDev: true });
            expect(after.getNowPlayingDisplayTime()).toBeCloseTo(11.2, 2);
            expect(currentTime.get()).toBeCloseTo(11.2, 2);
            expect(usePlaybackStore.getState().currentLineIndex).toBe(1);
            expect(after.nowPlayingDebugInfo).toMatchObject({
                lastQuerySource: 'poll',
                lastQueryStatus: 'applied',
                lastResponseProgressMs: 11_200,
                lastError: null,
            });
        });

        it('does not publish debug info updates when isDev is false', () => {
            const hook = renderHook({ isDev: false });
            hook.syncNowPlayingClock(2, 120, true);

            const applied = hook.applyNowPlayingPreciseAnchor(12_000, true, {
                onlyIfDrifted: false,
                source: 'resume-boundary',
            });

            expect(applied).toBe(true);
            const after = renderHook({ isDev: false });
            expect(after.nowPlayingDebugInfo.lastQueryStatus).toBe('idle');
            expect(after.getNowPlayingDisplayTime()).toBeCloseTo(12, 2);
        });
    });

    describe('queryNowPlayingPreciseProgress', () => {
        it('polls precise progress endpoint and applies RTT-compensated anchor', async () => {
            let nowMs = 1_000;
            vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
            globalThis.fetch = vi.fn(async () => {
                nowMs = 1_100; // 100 ms RTT -> +50 ms half-RTT compensation when playing
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ progress: 12_000 }),
                } as Response;
            }) as unknown as typeof fetch;

            const hook = renderHook({ isDev: true });
            const applied = await hook.queryNowPlayingPreciseProgress(false, { source: 'resume-boundary' });

            expect(applied).toBe(true);
            expect(globalThis.fetch).toHaveBeenCalledTimes(1);
            const after = renderHook({ isDev: true });
            expect(after.getNowPlayingDisplayTime(1_100)).toBeCloseTo(12.05, 2);
            expect(after.nowPlayingDebugInfo).toMatchObject({
                lastQuerySource: 'resume-boundary',
                lastQueryStatus: 'applied',
                lastResponseProgressMs: 12_000,
                lastResponseRttMs: 100,
                lastError: null,
            });
        });

        it('discards stale in-flight query responses superseded by a newer request', async () => {
            let resolveFirst: ((response: Response) => void) | null = null;
            let resolveSecond: ((response: Response) => void) | null = null;
            let callCount = 0;

            globalThis.fetch = vi.fn(() => new Promise<Response>((resolve) => {
                callCount += 1;
                if (callCount === 1) {
                    resolveFirst = resolve;
                } else {
                    resolveSecond = resolve;
                }
            })) as unknown as typeof fetch;

            const hook = renderHook({ isDev: true });
            const firstPromise = hook.queryNowPlayingPreciseProgress(true, { source: 'poll' });
            const secondPromise = hook.queryNowPlayingPreciseProgress(true, { source: 'pause-boundary' });

            resolveSecond!({
                ok: true,
                status: 200,
                json: async () => ({ progress: 25_000 }),
            } as Response);
            expect(await secondPromise).toBe(true);

            resolveFirst!({
                ok: true,
                status: 200,
                json: async () => ({ progress: 5_000 }),
            } as Response);
            expect(await firstPromise).toBe(false);

            const after = renderHook({ isDev: true });
            expect(after.getNowPlayingDisplayTime()).toBeCloseTo(25, 2);
        });

        it('records failed status and returns false on HTTP or payload errors', async () => {
            globalThis.fetch = vi.fn(async () => ({
                ok: false,
                status: 503,
                json: async () => ({}),
            } as Response)) as unknown as typeof fetch;

            const hook = renderHook({ isDev: true });
            const applied = await hook.queryNowPlayingPreciseProgress(true, { source: 'poll' });

            expect(applied).toBe(false);
            const after = renderHook({ isDev: true });
            expect(after.nowPlayingDebugInfo).toMatchObject({
                lastQuerySource: 'poll',
                lastQueryStatus: 'failed',
                lastError: 'HTTP 503',
            });
        });
    });
});
