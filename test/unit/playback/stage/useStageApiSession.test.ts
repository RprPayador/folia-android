import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState } from '@/types';
import type { StageLyricsClockUpdate, StageLyricsSession, StageStatus } from '@/types';

// test/unit/playback/stage/useStageApiSession.test.ts
// Unit tests for Electron Stage API IPC clock updates (onStageLyricsClockUpdated) and synthetic clock sync.

const env = vi.hoisted(() => ({
    states: [] as unknown[],
    stateIndex: 0,
    refs: [] as Array<{ current: unknown }>,
    refIndex: 0,
    effects: [] as Array<() => unknown>,
    clockListener: null as ((update: StageLyricsClockUpdate) => void) | null,
    unsubscribeClock: vi.fn(),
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

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/utils/lyrics/LyricParserFactory', () => ({
    LyricParserFactory: {
        parse: vi.fn(async () => ({
            lines: [{ fullText: 'hello', startTime: 0, endTime: 10, words: [{ text: 'hello', startTime: 0, endTime: 10 }] }],
        })),
    },
}));

vi.mock('@/platform/runtime', async importOriginal => ({
    ...await importOriginal<Record<string, unknown>>(),
    getElectronBridgeWithMethods: () => null,
    getElectronMethod: (name: string) => {
        if (name === 'onStageLyricsClockUpdated') {
            return (cb: (update: StageLyricsClockUpdate) => void) => {
                env.clockListener = cb;
                return env.unsubscribeClock;
            };
        }
        return undefined;
    },
}));

const { useStageApiSession } = await import('@/components/app/playback/stage/useStageApiSession');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');
const { currentTime } = await import('@/stores/motionSignals');

const RenderHook = () => {
    env.stateIndex = 0;
    env.refIndex = 0;
    env.effects.length = 0;
    return useStageApiSession({
        isElectronWindow: true,
        fallbackStageSource: null,
        shouldAutoPlayRef: { current: false },
        pendingResumeTimeRef: { current: null },
        stagePlaybackSnapshotRef: { current: null },
        setLyrics: vi.fn(),
        setIsLyricsLoading: vi.fn(),
        clearPlaybackSurface: vi.fn(),
    });
};
const renderHook = RenderHook;

const baseSession: StageLyricsSession = {
    title: 'External Track',
    artist: 'Artist',
    updatedAt: 1001,
    clock: { positionMs: 5_000, paused: true, sampledAtMs: Date.now() },
};

const baseStatus: StageStatus = {
    modeEnabled: true,
    source: 'stage-api',
    activeEntryKind: 'lyrics',
    lyricsSession: baseSession,
    mediaSession: null,
    serverUrl: null,
    wsUrl: null,
    token: null,
} as unknown as StageStatus;

describe('useStageApiSession onStageLyricsClockUpdated', () => {
    beforeEach(() => {
        env.states.length = 0;
        env.refs.length = 0;
        env.effects.length = 0;
        env.clockListener = null;
        env.unsubscribeClock.mockClear();
        currentTime.set(0);
        usePlaybackStore.setState({
            activePlaybackContext: 'stage',
            playerState: PlayerState.PAUSED,
            duration: 0,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('updates clock, currentTime, playerState, duration, and stageStatus when matching session is active', async () => {
        const initial = renderHook();
        initial.setStageStatus(baseStatus);
        await initial.loadStageLyricsIntoPlayback(baseSession);

        const active = renderHook();
        const clockEffect = env.effects.find(effect => String(effect).includes('onStageLyricsClockUpdated'));
        expect(clockEffect).toBeDefined();
        const cleanup = clockEffect!() as () => void;
        expect(env.clockListener).not.toBeNull();

        env.clockListener!({
            sessionUpdatedAt: 1001,
            durationMs: 180_000,
            clock: { positionMs: 42_500, paused: false, sampledAtMs: Date.now() },
        });

        expect(currentTime.get()).toBeCloseTo(42.5, 1);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        expect(usePlaybackStore.getState().duration).toBe(180);
        expect(active.stageLyricsClockRef.current.endTimeSec).toBe(180);

        const after = renderHook();
        expect(after.stageStatus?.lyricsSession?.durationMs).toBe(180_000);

        cleanup();
        expect(env.unsubscribeClock).toHaveBeenCalledTimes(1);
    });

    it('ignores playback clock writes when sessionUpdatedAt does not match the loaded session', async () => {
        const initial = renderHook();
        initial.setStageStatus(baseStatus);
        await initial.loadStageLyricsIntoPlayback(baseSession);

        renderHook();
        const clockEffect = env.effects.find(effect => String(effect).includes('onStageLyricsClockUpdated'));
        clockEffect!();

        currentTime.set(5);
        usePlaybackStore.setState({ playerState: PlayerState.PAUSED, duration: 0 });

        env.clockListener!({
            sessionUpdatedAt: 9999,
            durationMs: 200_000,
            clock: { positionMs: 90_000, paused: false, sampledAtMs: Date.now() },
        });

        expect(currentTime.get()).toBe(5);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(usePlaybackStore.getState().duration).toBe(0);
    });
});
