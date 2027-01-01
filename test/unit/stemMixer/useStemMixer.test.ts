// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomixDeckChain } from '@/services/automix/crossfadeGraph';
import type { StemMixerPlayer } from '@/services/stemMixer/stemMixerPlayer';
import type { StemMixerSink } from '@/services/stemMixer/stemMixerTask';
import type { SongResult } from '@/types';
import { useAutomixSettingsStore } from '@/stores/useAutomixSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { DEFAULT_STEM_MIXER_GAINS, useStemMixerStore, type StemMixerBlock } from '@/stores/useStemMixerStore';

// test/unit/stemMixer/useStemMixer.test.ts
// 真实挂载 useStemMixer 的确定性行为单测：覆盖阻塞状态机、超长曲目降级、增益直通订阅、pairRef 防串音与同曲换址、
// AudioContext 轮询、滑窗保留与跨窗重启、4 次失败重试与 seeked 恢复，以及卸载/切歌清理契约。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STEM_RATE = 44100;
const AHEAD = 30 * STEM_RATE;
const BEHIND = 15 * STEM_RATE;
const KEEP_AHEAD = AHEAD + 10 * STEM_RATE;
const URGENT_AHEAD = 6 * STEM_RATE;
const JUMP_AHEAD = 10 * STEM_RATE;
const CONTEXT_POLL_MS = 500;
const TICK_MS = 500;
const RETRY_DELAY_MS = 3000;
const MAX_SECONDS = 20 * 60;

type RunTaskRecord = {
    key: string;
    from: number;
    sink: StemMixerSink;
    readBytes: () => Promise<ArrayBuffer>;
    resolve: (value: number | 'tooLong' | null) => void;
};

const mockClaimStemTrack = vi.fn<(claimant: string, key: string | null) => void>();
const mockReleaseTrackStems = vi.fn<(key: string, kind: string) => void>();
const runRecords: RunTaskRecord[] = [];
const mockRunTrackStems = vi.fn((
    key: string,
    readBytes: () => Promise<ArrayBuffer>,
    taskDescriptor: { from: number; sink: StemMixerSink },
) => new Promise<number | 'tooLong' | null>((resolve) => {
    runRecords.push({
        key,
        from: taskDescriptor.from,
        sink: taskDescriptor.sink,
        readBytes,
        resolve,
    });
}));

const mockReadTrackBytes = vi.fn(async () => ({ bytes: new ArrayBuffer(16) }));
const mockGetPlaybackAnalysisTarget = vi.fn((song: SongResult) => ({
    key: `analysis:${song.id}`,
    representation: 'original' as const,
}));
const mockStemMixerBlock = vi.fn<(args: { automix: boolean; hifi: boolean; external: boolean }) => StemMixerBlock | null>(
    ({ automix, hifi, external }) => (automix ? 'automix' : hifi ? 'hifi' : external ? 'external' : null),
);
const mockCreateStemMixerPlayer = vi.fn<(context: AudioContext) => Promise<StemMixerPlayer | null>>();

vi.mock('@/services/analysis/trackStemRun', () => ({
    claimStemTrack: (claimant: string, key: string | null) => mockClaimStemTrack(claimant, key),
    releaseTrackStems: (key: string, kind: string) => mockReleaseTrackStems(key, kind),
    runTrackStems: (
        key: string,
        readBytes: () => Promise<ArrayBuffer>,
        taskDescriptor: { from: number; sink: StemMixerSink },
    ) => mockRunTrackStems(key, readBytes, taskDescriptor),
}));

vi.mock('@/services/beatFx/beatFxSource', () => ({
    readTrackBytes: (...args: unknown[]) => mockReadTrackBytes(...(args as [])),
}));

vi.mock('@/services/playbackRecovery/representationRegistry', () => ({
    getPlaybackAnalysisTarget: (song: SongResult) => mockGetPlaybackAnalysisTarget(song),
}));

vi.mock('@/services/stemMixer/stemMixerAvailability', () => ({
    stemMixerBlock: (args: { automix: boolean; hifi: boolean; external: boolean }) => mockStemMixerBlock(args),
}));

vi.mock('@/services/stemMixer/stemMixerPlayer', () => ({
    createStemMixerPlayer: (context: AudioContext) => mockCreateStemMixerPlayer(context),
}));

vi.mock('@/services/stemMixer/stemMixerTask', () => ({
    STEM_MIXER_MAX_SECONDS: 20 * 60,
    STEM_MIXER_TASK: 'stem mixer',
    stemMixerTask: (from: number, sink: StemMixerSink) => ({ from, sink }),
}));

const { useStemMixer } = await import('@/services/stemMixer/useStemMixer');

interface FakePlayerController {
    player: StemMixerPlayer;
    setPlayhead: (sample: number | null) => void;
    setAttached: (attached: boolean) => void;
    setFollowing: (following: boolean) => void;
    setCovered: (ranges: ReadonlyArray<readonly [number, number]>) => void;
    setAddChunkResult: (ok: boolean) => void;
    load: ReturnType<typeof vi.fn>;
    retarget: ReturnType<typeof vi.fn>;
    addChunk: ReturnType<typeof vi.fn>;
    keep: ReturnType<typeof vi.fn>;
    setGains: ReturnType<typeof vi.fn>;
    follow: ReturnType<typeof vi.fn>;
    unload: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
}

const createFakePlayer = (): FakePlayerController => {
    let loaded: string | null = null;
    let playheadValue: number | null = 0;
    let attachedValue = true;
    let followingValue = true;
    let coveredRanges: ReadonlyArray<readonly [number, number]> = [];
    let addChunkResult = true;

    const load = vi.fn((key: string) => {
        loaded = key;
    });
    const retarget = vi.fn();
    const addChunk = vi.fn((from: number, to: number) => {
        if (!addChunkResult) return false;
        if (coveredRanges.length === 0) {
            coveredRanges = [[from, to]];
        } else {
            const last = coveredRanges[coveredRanges.length - 1];
            if (last[1] >= from) {
                coveredRanges = [...coveredRanges.slice(0, -1), [last[0], Math.max(last[1], to)]];
            } else {
                coveredRanges = [...coveredRanges, [from, to]];
            }
        }
        return true;
    });
    const keep = vi.fn((from: number, to: number) => {
        coveredRanges = coveredRanges
            .filter(([a, b]) => b > from && a < to);
    });
    const setGains = vi.fn();
    const follow = vi.fn();
    const unload = vi.fn(() => {
        loaded = null;
        coveredRanges = [];
    });
    const dispose = vi.fn(() => {
        loaded = null;
        coveredRanges = [];
    });

    const player: StemMixerPlayer = {
        load,
        retarget,
        loadedKey: () => loaded,
        addChunk,
        attached: () => attachedValue,
        keep,
        covered: () => coveredRanges,
        setGains,
        follow,
        playhead: () => playheadValue,
        following: () => followingValue,
        unload,
        dispose,
    };

    return {
        player,
        setPlayhead: (sample) => { playheadValue = sample; },
        setAttached: (attached) => { attachedValue = attached; },
        setFollowing: (following) => { followingValue = following; },
        setCovered: (ranges) => { coveredRanges = ranges; },
        setAddChunkResult: (ok) => { addChunkResult = ok; },
        load,
        retarget,
        addChunk,
        keep,
        setGains,
        follow,
        unload,
        dispose,
    };
};

const makeSong = (id: string, durationMs = 180_000): SongResult => ({
    id,
    name: `Track ${id}`,
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album' },
    durationMs,
});

const createFakeAudio = (paused = false): HTMLAudioElement => {
    const audio = document.createElement('audio');
    let isPaused = paused;
    Object.defineProperty(audio, 'paused', {
        configurable: true,
        get: () => isPaused,
        set: (value: boolean) => { isPaused = value; },
    });
    document.body.appendChild(audio);
    return audio;
};

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
};

type HarnessProps = {
    audioRef: React.RefObject<HTMLAudioElement | null>;
    audioContextRef: React.RefObject<AudioContext | null>;
    getActiveChain: () => AutomixDeckChain | null;
    hifiBlocked?: boolean;
    externalBlocked?: boolean;
    onRender?: () => void;
};

const StemMixerHarness: React.FC<HarnessProps> = ({
    audioRef,
    audioContextRef,
    getActiveChain,
    hifiBlocked = false,
    externalBlocked = false,
    onRender,
}) => {
    onRender?.();
    useStemMixer({
        audioRef,
        audioContextRef,
        getActiveChain,
        hifiBlocked,
        externalBlocked,
    });
    return null;
};

describe('useStemMixer', () => {
    let container: HTMLDivElement;
    let root: Root;
    let audio: HTMLAudioElement;
    let audioRef: React.MutableRefObject<HTMLAudioElement | null>;
    let audioContextRef: React.MutableRefObject<AudioContext | null>;
    let fakePlayerCtrl: FakePlayerController;
    const fakeChain = { tag: 'deck-a' } as unknown as AutomixDeckChain;
    const fakeContext = { tag: 'audio-context' } as unknown as AudioContext;

    const initialPlayback = usePlaybackStore.getState();
    const initialAutomix = useAutomixSettingsStore.getState();
    const initialStemMixer = useStemMixerStore.getState();

    const mount = (overrides: Partial<HarnessProps> = {}) => {
        act(() => {
            root.render(React.createElement(StemMixerHarness, {
                audioRef,
                audioContextRef,
                getActiveChain: () => fakeChain,
                ...overrides,
            }));
        });
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        runRecords.length = 0;

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        audio = createFakeAudio(false);
        audioRef = { current: audio };
        audioContextRef = { current: fakeContext };

        fakePlayerCtrl = createFakePlayer();
        mockCreateStemMixerPlayer.mockResolvedValue(fakePlayerCtrl.player);

        usePlaybackStore.setState({
            currentSong: null,
            audioSrc: null,
        });
        useAutomixSettingsStore.setState({
            automixEnabled: false,
        });
        useStemMixerStore.setState({
            stemMixerEnabled: false,
            stemMixerGains: [...DEFAULT_STEM_MIXER_GAINS],
            stemMixerStatus: { phase: 'off' },
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        audio.remove();
        usePlaybackStore.setState({
            currentSong: initialPlayback.currentSong,
            audioSrc: initialPlayback.audioSrc,
        });
        useAutomixSettingsStore.setState({
            automixEnabled: initialAutomix.automixEnabled,
        });
        useStemMixerStore.setState({
            stemMixerEnabled: initialStemMixer.stemMixerEnabled,
            stemMixerGains: initialStemMixer.stemMixerGains,
            stemMixerStatus: initialStemMixer.stemMixerStatus,
        });
        vi.useRealTimers();
    });

    it('reports off and blocked statuses for disabled, automix, hifi, and external routes', async () => {
        usePlaybackStore.setState({
            currentSong: makeSong('s1'),
            audioSrc: 'https://cdn.example/s1.mp3',
        });

        mount();
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'off' });
        expect(mockClaimStemTrack).toHaveBeenCalledWith('stemMixer', null);

        act(() => {
            useStemMixerStore.setState({ stemMixerEnabled: true });
            useAutomixSettingsStore.setState({ automixEnabled: true });
        });
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'blocked', block: 'automix' });

        act(() => {
            useAutomixSettingsStore.setState({ automixEnabled: false });
        });
        mount({ hifiBlocked: true });
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'blocked', block: 'hifi' });

        mount({ hifiBlocked: false, externalBlocked: true });
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'blocked', block: 'external' });
        expect(mockRunTrackStems).not.toHaveBeenCalled();
    });

    it('degrades to tooLong when track duration exceeds cap or when runTrackStems returns tooLong', async () => {
        useStemMixerStore.setState({ stemMixerEnabled: true });
        usePlaybackStore.setState({
            currentSong: makeSong('long-1', (MAX_SECONDS + 1) * 1000),
            audioSrc: 'https://cdn.example/long-1.mp3',
        });

        mount();
        await flushMicrotasks();
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'tooLong' });
        expect(mockClaimStemTrack).toHaveBeenCalledWith('stemMixer', null);
        expect(mockRunTrackStems).not.toHaveBeenCalled();

        // Switch to normal duration song, then return 'tooLong' from runTrackStems
        act(() => {
            usePlaybackStore.setState({
                currentSong: makeSong('s2', 120_000),
                audioSrc: 'https://cdn.example/s2.mp3',
            });
        });
        await flushMicrotasks();
        expect(runRecords).toHaveLength(1);

        runRecords[0].resolve('tooLong');
        await flushMicrotasks();

        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'tooLong' });
        expect(mockClaimStemTrack).toHaveBeenLastCalledWith('stemMixer', null);
        expect(fakePlayerCtrl.unload).toHaveBeenCalled();
    });

    it('forwards stemMixerGains updates directly to player.setGains without re-rendering host', async () => {
        let renderCount = 0;
        useStemMixerStore.setState({ stemMixerEnabled: true });
        usePlaybackStore.setState({
            currentSong: makeSong('s-gain'),
            audioSrc: 'https://cdn.example/s-gain.mp3',
        });

        mount({ onRender: () => { renderCount += 1; } });
        await flushMicrotasks();

        const rendersAfterMount = renderCount;
        fakePlayerCtrl.setGains.mockClear();

        act(() => {
            useStemMixerStore.getState().handleSetStemMixerGain('vocals', 0);
        });
        await flushMicrotasks();

        expect(fakePlayerCtrl.setGains).toHaveBeenCalledWith([1, 1, 1, 0]);
        expect(renderCount).toBe(rendersAfterMount);
    });

    it('prevents cross-song crosstalk via pairRef and retargets same-song URL refreshes without unloading', async () => {
        const songA = makeSong('song-a');
        const songB = makeSong('song-b');
        useStemMixerStore.setState({ stemMixerEnabled: true });
        usePlaybackStore.setState({
            currentSong: songA,
            audioSrc: 'https://cdn.example/a-v1.mp3',
        });

        mount();
        await flushMicrotasks();
        expect(runRecords).toHaveLength(1);

        // Simulate track loaded and first chunk added
        runRecords[0].sink.onTrack({ key: 'analysis:song-a', left: new Float32Array(STEM_RATE * 60), right: new Float32Array(STEM_RATE * 60) });
        expect(fakePlayerCtrl.load).toHaveBeenCalledWith('analysis:song-a', 'https://cdn.example/a-v1.mp3');

        // Same song refreshes stream URL: calls retarget and does not restart separation
        fakePlayerCtrl.unload.mockClear();
        act(() => {
            usePlaybackStore.setState({ audioSrc: 'https://cdn.example/a-v2.mp3' });
        });
        await flushMicrotasks();
        expect(fakePlayerCtrl.retarget).toHaveBeenCalledWith('https://cdn.example/a-v2.mp3');
        expect(fakePlayerCtrl.unload).not.toHaveBeenCalled();
        expect(runRecords).toHaveLength(1);

        // Song changes to song-b while audioSrc still holds song-a's URL:
        // pairRef.current still belongs to song-a, so srcNow() is null -> stays waiting and does not start task.
        act(() => {
            usePlaybackStore.setState({ currentSong: songB });
        });
        await flushMicrotasks();
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'waiting' });
        expect(runRecords).toHaveLength(1);

        // Once song-b's audioSrc arrives, pairRef updates and task starts on next tick
        act(() => {
            usePlaybackStore.setState({ audioSrc: 'https://cdn.example/b-v1.mp3' });
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(TICK_MS);
        });
        expect(runRecords).toHaveLength(2);
        expect(runRecords[1].key).toBe('analysis:song-b');
    });

    it('polls for AudioContext, handles player creation failure, and manages sliding-window restarts', async () => {
        audioContextRef.current = null;
        useStemMixerStore.setState({ stemMixerEnabled: true });
        usePlaybackStore.setState({
            currentSong: makeSong('s-window', 120_000),
            audioSrc: 'https://cdn.example/s-window.mp3',
        });

        mount();
        expect(mockCreateStemMixerPlayer).not.toHaveBeenCalled();

        // Advance one poll interval while context is still null
        await act(async () => {
            await vi.advanceTimersByTimeAsync(CONTEXT_POLL_MS);
        });
        expect(mockCreateStemMixerPlayer).not.toHaveBeenCalled();

        // Provide AudioContext -> next poll creates player and starts task
        audioContextRef.current = fakeContext;
        await act(async () => {
            await vi.advanceTimersByTimeAsync(CONTEXT_POLL_MS);
        });
        await flushMicrotasks();

        expect(mockCreateStemMixerPlayer).toHaveBeenCalledWith(fakeContext);
        expect(runRecords).toHaveLength(1);
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'separating' });

        // Feed track and chunk [0, 10s)
        const totalSamples = 120 * STEM_RATE;
        runRecords[0].sink.onTrack({ key: 'analysis:s-window', left: new Float32Array(totalSamples), right: new Float32Array(totalSamples) });
        expect(runRecords[0].sink.urgent(2 * STEM_RATE)).toBe(true);
        expect(runRecords[0].sink.urgent(URGENT_AHEAD + 1)).toBe(false);
        expect(runRecords[0].sink.held(AHEAD + 1)).toBe(true);
        expect(runRecords[0].sink.held(AHEAD)).toBe(false);

        const accepted = runRecords[0].sink.onChunk(0, 10 * STEM_RATE, []);
        expect(accepted).toBe(true);
        await flushMicrotasks();
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'ready' });

        // Not following while playing -> notFollowing status
        fakePlayerCtrl.setFollowing(false);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(TICK_MS);
        });
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'notFollowing' });
        fakePlayerCtrl.setFollowing(true);

        // Normal playhead advance within covered range: calls keep(head - BEHIND, head + KEEP_AHEAD) and stays joined
        const head5s = 5 * STEM_RATE;
        fakePlayerCtrl.setPlayhead(head5s);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(TICK_MS);
        });
        expect(fakePlayerCtrl.keep).toHaveBeenCalledWith(head5s - BEHIND, head5s + KEEP_AHEAD);
        expect(runRecords).toHaveLength(1);
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'ready' });

        // Jump forward past task.reached + JUMP_AHEAD -> releases and restarts task at new playhead
        const jumpForwardHead = 10 * STEM_RATE + JUMP_AHEAD + STEM_RATE;
        fakePlayerCtrl.setPlayhead(jumpForwardHead);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(TICK_MS);
        });
        expect(mockReleaseTrackStems).toHaveBeenCalledWith('analysis:s-window', 'stem mixer');
        expect(runRecords).toHaveLength(2);
        expect(runRecords[1].from).toBe(jumpForwardHead);

        // Jump backward outside BEHIND (where covered chunks were dropped) -> releases and restarts task
        fakePlayerCtrl.setCovered([]);
        const jumpBackHead = 2 * STEM_RATE;
        fakePlayerCtrl.setPlayhead(jumpBackHead);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(TICK_MS);
        });
        expect(runRecords).toHaveLength(3);
        expect(runRecords[2].from).toBe(jumpBackHead);
    });

    it('sets failed status when createStemMixerPlayer resolves null', async () => {
        mockCreateStemMixerPlayer.mockResolvedValueOnce(null);
        useStemMixerStore.setState({ stemMixerEnabled: true });
        usePlaybackStore.setState({
            currentSong: makeSong('s-null-player'),
            audioSrc: 'https://cdn.example/s-null-player.mp3',
        });

        mount();
        await flushMicrotasks();

        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'failed' });
        expect(runRecords).toHaveLength(0);
    });

    it('retries up to 4 times at 3000ms intervals, resets count on chunk, and recovers immediately on seeked', async () => {
        useStemMixerStore.setState({ stemMixerEnabled: true });
        usePlaybackStore.setState({
            currentSong: makeSong('s-retry', 60_000),
            audioSrc: 'https://cdn.example/s-retry.mp3',
        });

        mount();
        await flushMicrotasks();
        expect(runRecords).toHaveLength(1);

        // Fail 3 times: each schedules a 3000ms retry and keeps status 'waiting'
        for (let attempt = 0; attempt < 3; attempt += 1) {
            runRecords[attempt].resolve(null);
            await flushMicrotasks();
            expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'waiting' });

            await act(async () => {
                await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
            });
            expect(runRecords).toHaveLength(attempt + 2);
        }

        // 4th failure exhausts RETRY_ATTEMPTS=4 -> status becomes 'failed', no more timer retries
        runRecords[3].resolve(null);
        await flushMicrotasks();
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'failed' });

        await act(async () => {
            await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2);
        });
        expect(runRecords).toHaveLength(4);

        // Dispatching 'seeked' clears failed and immediately starts a fresh attempt
        act(() => {
            audio.dispatchEvent(new Event('seeked'));
        });
        expect(runRecords).toHaveLength(5);

        // Receiving a chunk resets failures counter back to 0
        runRecords[4].sink.onTrack({ key: 'analysis:s-retry', left: new Float32Array(60 * STEM_RATE), right: new Float32Array(60 * STEM_RATE) });
        runRecords[4].sink.onChunk(0, 5 * STEM_RATE, []);
        await flushMicrotasks();
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'ready' });

        // Subsequent failure after chunk resets retry budget (schedules retry rather than failing immediately)
        fakePlayerCtrl.setCovered([]);
        runRecords[4].resolve(5 * STEM_RATE);
        await flushMicrotasks();
        expect(useStemMixerStore.getState().stemMixerStatus).toEqual({ phase: 'waiting' });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        });
        expect(runRecords).toHaveLength(6);
    });

    it('cleans up timers, seeked listener, stem claims, and disposes player on disable and unmount', async () => {
        const removeListenerSpy = vi.spyOn(audio, 'removeEventListener');
        useStemMixerStore.setState({ stemMixerEnabled: true });
        usePlaybackStore.setState({
            currentSong: makeSong('s-clean'),
            audioSrc: 'https://cdn.example/s-clean.mp3',
        });

        mount();
        await flushMicrotasks();
        expect(runRecords).toHaveLength(1);

        // Schedule a pending retry timer before disabling
        runRecords[0].resolve(null);
        await flushMicrotasks();

        act(() => {
            useStemMixerStore.setState({ stemMixerEnabled: false });
        });
        await flushMicrotasks();

        expect(removeListenerSpy).toHaveBeenCalledWith('seeked', expect.any(Function));
        expect(mockReleaseTrackStems).toHaveBeenCalledWith('analysis:s-clean', 'stem mixer');
        expect(mockClaimStemTrack).toHaveBeenLastCalledWith('stemMixer', null);
        expect(fakePlayerCtrl.unload).toHaveBeenCalled();

        // Advancing timers after disable must not trigger new tasks
        await act(async () => {
            await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 3);
        });
        expect(runRecords).toHaveLength(1);

        // Unmounting disposes player
        act(() => {
            root.unmount();
        });
        await flushMicrotasks();
        expect(fakePlayerCtrl.dispose).toHaveBeenCalled();
    });
});
