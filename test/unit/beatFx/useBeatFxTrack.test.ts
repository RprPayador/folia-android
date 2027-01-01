// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BeatFxTrackBeats } from '@/services/beatFx/beatFxSource';
import type { SongResult } from '@/types';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';

// test/unit/beatFx/useBeatFxTrack.test.ts
// 真实挂载 useBeatFxTrack 的确定性行为单测：覆盖 staticMode 与 pageTransparent 门控、
// setStemDrumsWanted 与 htdemucs_gpu 模型订阅、强度与部件同步、重转码 key 跟随与异步 accented 升级、
// 4 次 3000ms 重试上限、cached/on 模式热切换，以及卸载/切歌时的 GPU 分轨释放。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RETRY_DELAY_MS = 3000;

interface MockBeatEffect {
    id: string;
    parts?: Array<{ key: string }>;
}

let wantsBeatsValue = true;
let wantsDrumsValue = false;
let wantsStemsValue = false;
let beatStrengthValue = 0.8;
let liveEffectsList: MockBeatEffect[] = [];
let smartBeatMayAnalyseValue = true;
let anyDrumEffectOnValue = true;
let drumModelPresent = true;
let heardKey: string | null = null;
const settledKeys = new Set<string>();
const modelListeners = new Set<() => void>();
let lastPageTransparentSeen: boolean | undefined;

const mockVisualizerWantsBeats = vi.fn((arg: { pageTransparent?: boolean }) => {
    lastPageTransparentSeen = arg.pageTransparent;
    return wantsBeatsValue && !arg.pageTransparent;
});
const mockVisualizerWantsDrumHits = vi.fn((arg: { pageTransparent?: boolean }) => {
    lastPageTransparentSeen = arg.pageTransparent;
    return wantsDrumsValue && !arg.pageTransparent;
});
const mockVisualizerWantsStems = vi.fn((arg: { pageTransparent?: boolean }) => {
    lastPageTransparentSeen = arg.pageTransparent;
    return wantsStemsValue && !arg.pageTransparent;
});
const mockLiveBeatEffectStrength = vi.fn(() => beatStrengthValue);
const mockLiveBeatEffects = vi.fn(() => liveEffectsList);

const mockSmartBeatMayAnalyse = vi.fn(() => smartBeatMayAnalyseValue);
const mockAnyDrumBeatEffectOn = vi.fn(() => anyDrumEffectOnValue);
const mockResolveBeatEffectSetting = vi.fn((_smartBeat: unknown, id: string) => ({
    enabled: true,
    strength: id === 'pulse' ? 0.75 : 0.5,
    parts: { glow: 0.4, ring: 0.9 },
}));
const mockResolveBeatEffectPartStrength = vi.fn((setting: { parts?: Record<string, number> }, key: string) => (
    setting.parts?.[key] ?? 0
));
const mockBeatEffectPartId = vi.fn((effectId: string, partKey: string) => `${effectId}:${partKey}`);

const mockBeginBeatFxTrack = vi.fn((key: string | null) => {
    heardKey = key;
});
const mockGetBeatFxHeard = vi.fn(() => ({ key: heardKey, timeSec: 0 }));
const mockSetBeatFxEvents = vi.fn();
const mockSetBeatFxIntensities = vi.fn();
const mockSetBeatFxLiveEffects = vi.fn();
const mockStopBeatFx = vi.fn(() => {
    heardKey = null;
});

const mockLoadBeatFxTrackBeats = vi.fn<(song: SongResult, opts: { storedOnly: boolean }) => { key: string; beats: Promise<BeatFxTrackBeats> }>();
const mockLoadBeatFxTrackDrums = vi.fn<(song: SongResult, opts: { storedOnly: boolean; vocals: boolean }) => { key: string; drums: Promise<'ok' | 'retry' | 'none'> }>();
const mockGetPlaybackAnalysisKey = vi.fn((song: SongResult) => `id:${song.id}`);
const mockGetPlaybackAnalysisTarget = vi.fn((song: SongResult) => ({ key: `target:${song.id}`, representation: 'original' as const }));
const mockClaimStemTrack = vi.fn<(claimant: string, key: string | null) => void>();
const mockSetStemDrumsWanted = vi.fn<(predicate: (key: string) => boolean) => void>();

vi.mock('@/components/visualizer/beatClockTargets', () => ({
    liveBeatEffects: () => mockLiveBeatEffects(),
    liveBeatEffectStrength: () => mockLiveBeatEffectStrength(),
    visualizerWantsBeats: (arg: { pageTransparent?: boolean }) => mockVisualizerWantsBeats(arg),
    visualizerWantsDrumHits: (arg: { pageTransparent?: boolean }) => mockVisualizerWantsDrumHits(arg),
    visualizerWantsStems: (arg: { pageTransparent?: boolean }) => mockVisualizerWantsStems(arg),
}));

vi.mock('@/services/beatFx/beatEffects', () => ({
    anyDrumBeatEffectOn: () => mockAnyDrumBeatEffectOn(),
    beatEffectPartId: (effectId: string, partKey: string) => mockBeatEffectPartId(effectId, partKey),
    resolveBeatEffectPartStrength: (setting: { parts?: Record<string, number> }, key: string) => mockResolveBeatEffectPartStrength(setting, key),
    resolveBeatEffectSetting: (smartBeat: unknown, id: string) => mockResolveBeatEffectSetting(smartBeat, id),
    smartBeatMayAnalyse: () => mockSmartBeatMayAnalyse(),
}));

vi.mock('@/services/beatFx/beatFxLive', () => ({
    beginBeatFxTrack: (key: string | null) => mockBeginBeatFxTrack(key),
    getBeatFxHeard: () => mockGetBeatFxHeard(),
    setBeatFxEvents: (...args: unknown[]) => mockSetBeatFxEvents(...args),
    setBeatFxIntensities: (...args: unknown[]) => mockSetBeatFxIntensities(...args),
    setBeatFxLiveEffects: (...args: unknown[]) => mockSetBeatFxLiveEffects(...args),
    stopBeatFx: () => mockStopBeatFx(),
}));

vi.mock('@/services/beatFx/beatFxSource', () => ({
    loadBeatFxTrackBeats: (song: SongResult, opts: { storedOnly: boolean }) => mockLoadBeatFxTrackBeats(song, opts),
    loadBeatFxTrackDrums: (song: SongResult, opts: { storedOnly: boolean; vocals: boolean }) => mockLoadBeatFxTrackDrums(song, opts),
}));

vi.mock('@/services/playbackRecovery/representationRegistry', () => ({
    getPlaybackAnalysisKey: (song: SongResult) => mockGetPlaybackAnalysisKey(song),
    getPlaybackAnalysisTarget: (song: SongResult) => mockGetPlaybackAnalysisTarget(song),
}));

let modelSnapshot = { htdemucs_gpu: true, beat_this: true };
const setDrumModelPresent = (present: boolean) => {
    drumModelPresent = present;
    modelSnapshot = { htdemucs_gpu: drumModelPresent, beat_this: true };
    for (const listener of modelListeners) {
        listener();
    }
};

vi.mock('@/services/analysis/modelAvailability', () => ({
    modelsPresent: () => modelSnapshot,
    subscribeModelAvailability: (listener: () => void) => {
        modelListeners.add(listener);
        return () => {
            modelListeners.delete(listener);
        };
    },
}));

vi.mock('@/services/analysis/drumHits', () => ({
    drumHitsSettled: (key: string) => settledKeys.has(key),
}));

vi.mock('@/services/analysis/trackStemRun', () => ({
    claimStemTrack: (claimant: string, key: string | null) => mockClaimStemTrack(claimant, key),
}));

vi.mock('@/services/analysis/stemRange', () => ({
    setStemDrumsWanted: (predicate: (key: string) => boolean) => mockSetStemDrumsWanted(predicate),
}));

const { useBeatFxTrack } = await import('@/hooks/useBeatFxTrack');

const makeSong = (id: string): SongResult => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album' },
    durationMs: 180_000,
});

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
};

describe('useBeatFxTrack', () => {
    let container: HTMLDivElement;
    let root: Root;
    let lastWanted = false;

    const initialPlayback = usePlaybackStore.getState();
    const initialTheme = useThemeSettingsStore.getState();
    const initialChrome = usePlayerChromeSettingsStore.getState();
    const initialVisualizer = useVisualizerSettingsStore.getState();

    const Harness: React.FC<{ nonce?: number }> = () => {
        lastWanted = useBeatFxTrack();
        return null;
    };

    const mount = (nonce = 0) => {
        act(() => {
            root.render(React.createElement(Harness, { nonce }));
        });
    };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();

        wantsBeatsValue = true;
        wantsDrumsValue = false;
        wantsStemsValue = false;
        beatStrengthValue = 0.8;
        liveEffectsList = [];
        smartBeatMayAnalyseValue = true;
        anyDrumEffectOnValue = true;
        drumModelPresent = true;
        modelSnapshot = { htdemucs_gpu: true, beat_this: true };
        heardKey = null;
        settledKeys.clear();
        modelListeners.clear();
        lastPageTransparentSeen = undefined;
        lastWanted = false;

        mockLoadBeatFxTrackBeats.mockImplementation((song) => ({
            key: `target:${song.id}`,
            beats: Promise.resolve({
                events: [{ t: 1, kind: 'beat', impact: 1 }],
                source: 'beat_this',
                trackScale: 1,
            }),
        }));
        mockLoadBeatFxTrackDrums.mockImplementation((song) => ({
            key: `target:${song.id}`,
            drums: Promise.resolve('ok'),
        }));

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        usePlaybackStore.setState({ currentSong: null, transitionDisplay: null });
        useThemeSettingsStore.setState({ staticMode: false });
        usePlayerChromeSettingsStore.setState({
            transparentPlayerBackground: false,
            enablePlayerPageNativeBlur: false,
        });
        useVisualizerSettingsStore.setState({
            smartBeat: { ...initialVisualizer.smartBeat },
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        usePlaybackStore.setState({
            currentSong: initialPlayback.currentSong,
            transitionDisplay: initialPlayback.transitionDisplay,
        });
        useThemeSettingsStore.setState({ staticMode: initialTheme.staticMode });
        usePlayerChromeSettingsStore.setState({
            transparentPlayerBackground: initialChrome.transparentPlayerBackground,
            enablePlayerPageNativeBlur: initialChrome.enablePlayerPageNativeBlur,
        });
        useVisualizerSettingsStore.setState({ smartBeat: initialVisualizer.smartBeat });
        vi.useRealTimers();
    });

    it('gates wanted state by staticMode and pageTransparent, stops when inactive, and handles drums-only mode', async () => {
        const song = makeSong('s1');
        usePlaybackStore.setState({ currentSong: song });

        // Active with beatsWanted=true
        mount(1);
        await flushMicrotasks();
        expect(lastWanted).toBe(true);
        expect(lastPageTransparentSeen).toBe(false);
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledTimes(1);

        // Enable staticMode -> wanted becomes false, stopBeatFx called, live effects cleared to {}
        act(() => {
            useThemeSettingsStore.setState({ staticMode: true });
        });
        expect(lastWanted).toBe(false);
        expect(mockStopBeatFx).toHaveBeenCalled();
        expect(mockSetBeatFxLiveEffects).toHaveBeenLastCalledWith({});

        // Turn off staticMode, turn on enablePlayerPageNativeBlur -> pageTransparent=true -> wanted=false
        act(() => {
            useThemeSettingsStore.setState({ staticMode: false });
            usePlayerChromeSettingsStore.setState({ enablePlayerPageNativeBlur: true });
        });
        expect(lastPageTransparentSeen).toBe(true);
        expect(lastWanted).toBe(false);

        // Turn off native blur, switch to drums-only (beatsWanted=false, drumsWanted=true)
        mockLoadBeatFxTrackBeats.mockClear();
        mockBeginBeatFxTrack.mockClear();
        wantsBeatsValue = false;
        wantsDrumsValue = true;
        act(() => {
            usePlayerChromeSettingsStore.setState({ enablePlayerPageNativeBlur: false });
        });
        mount(2);
        await flushMicrotasks();

        expect(lastWanted).toBe(true);
        expect(mockBeginBeatFxTrack).toHaveBeenCalledWith('target:s1');
        expect(mockLoadBeatFxTrackBeats).not.toHaveBeenCalled();
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledWith(song, { storedOnly: false, vocals: false });

        // When wanted is true but no song is loaded -> beginBeatFxTrack(null)
        mockBeginBeatFxTrack.mockClear();
        act(() => {
            usePlaybackStore.setState({ currentSong: null });
        });
        expect(mockBeginBeatFxTrack).toHaveBeenCalledWith(null);
    });

    it('updates setStemDrumsWanted callback dynamically when smartBeat or htdemucs_gpu availability changes', () => {
        settledKeys.add('settled-track');
        mount(1);

        expect(mockSetStemDrumsWanted).toHaveBeenCalledTimes(1);
        let predicate = mockSetStemDrumsWanted.mock.calls[0][0];
        expect(predicate('settled-track')).toBe(false);
        expect(predicate('pending-track')).toBe(true);

        // Model becomes unavailable via external store notification
        act(() => {
            setDrumModelPresent(false);
        });
        expect(mockSetStemDrumsWanted).toHaveBeenCalledTimes(2);
        predicate = mockSetStemDrumsWanted.mock.calls[1][0];
        expect(predicate('pending-track')).toBe(false);

        // Model returns
        act(() => {
            setDrumModelPresent(true);
        });
        expect(mockSetStemDrumsWanted).toHaveBeenCalledTimes(3);
        predicate = mockSetStemDrumsWanted.mock.calls[2][0];
        expect(predicate('pending-track')).toBe(true);

        // smartBeat disables drum analysis
        anyDrumEffectOnValue = false;
        act(() => {
            useVisualizerSettingsStore.setState({
                smartBeat: { ...useVisualizerSettingsStore.getState().smartBeat },
            });
        });
        expect(mockSetStemDrumsWanted).toHaveBeenCalledTimes(4);
        predicate = mockSetStemDrumsWanted.mock.calls[3][0];
        expect(predicate('pending-track')).toBe(false);
    });

    it('syncs beat intensities and live effect + part strengths, clearing to empty object in staticMode', () => {
        beatStrengthValue = 0.65;
        liveEffectsList = [
            { id: 'pulse', parts: [{ key: 'glow' }, { key: 'ring' }] },
            { id: 'wave' },
        ];

        mount(1);
        expect(mockSetBeatFxIntensities).toHaveBeenCalledWith(0.65, 0.65);
        expect(mockSetBeatFxLiveEffects).toHaveBeenCalledWith({
            pulse: 0.75,
            'pulse:glow': 0.4,
            'pulse:ring': 0.9,
            wave: 0.5,
        });

        act(() => {
            useThemeSettingsStore.setState({ staticMode: true });
        });
        expect(mockSetBeatFxLiveEffects).toHaveBeenLastCalledWith({});
    });

    it('follows transcode key drift on beat/drum retries, upgrades accented beats, and ignores late writes after unmount', async () => {
        const song = makeSong('drift-1');
        usePlaybackStore.setState({ currentSong: song });

        let resolveAccented!: (value: BeatFxTrackBeats | null) => void;
        const accentedPromise = new Promise<BeatFxTrackBeats | null>((resolve) => {
            resolveAccented = resolve;
        });

        let beatAttempt = 0;
        mockLoadBeatFxTrackBeats.mockImplementation(() => {
            beatAttempt += 1;
            if (beatAttempt === 1) {
                return {
                    key: 'target:drift-1:v1',
                    beats: Promise.resolve({
                        events: [],
                        source: 'none',
                        retry: true,
                        note: 'resolving',
                        trackScale: 1,
                    }),
                };
            }
            return {
                key: 'target:drift-1:transcoded',
                beats: Promise.resolve({
                    events: [{ t: 2, kind: 'beat', impact: 1 }],
                    source: 'beat_this',
                    trackScale: 0.9,
                    accented: accentedPromise,
                }),
            };
        });

        mount(1);
        await flushMicrotasks();
        expect(mockBeginBeatFxTrack).toHaveBeenCalledWith('target:drift-1:v1');

        // Advance retry timer: key drifts to transcoded key and clock follows it
        await act(async () => {
            await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        });
        await flushMicrotasks();
        expect(mockBeginBeatFxTrack).toHaveBeenCalledWith('target:drift-1:transcoded');
        expect(mockSetBeatFxEvents).toHaveBeenLastCalledWith(
            'target:drift-1:transcoded',
            [{ t: 2, kind: 'beat', impact: 1 }],
            'beat_this',
            undefined,
            0.9,
        );

        // Async accented beats resolve -> second write to setBeatFxEvents
        resolveAccented({
            events: [{ t: 2, kind: 'downbeat', impact: 1 }],
            source: 'beat_this',
            note: 'accented',
            trackScale: 0.8,
        });
        await flushMicrotasks();
        expect(mockSetBeatFxEvents).toHaveBeenLastCalledWith(
            'target:drift-1:transcoded',
            [{ t: 2, kind: 'downbeat', impact: 1 }],
            'beat_this',
            'accented',
            0.8,
        );

        // Now verify unmount blocks late accented resolution
        let resolveLateAccented!: (value: BeatFxTrackBeats | null) => void;
        mockLoadBeatFxTrackBeats.mockReturnValueOnce({
            key: 'target:drift-2',
            beats: Promise.resolve({
                events: [{ t: 1, kind: 'beat', impact: 1 }],
                source: 'beat_this',
                trackScale: 1,
                accented: new Promise<BeatFxTrackBeats | null>((resolve) => {
                    resolveLateAccented = resolve;
                }),
            }),
        });
        act(() => {
            usePlaybackStore.setState({ currentSong: makeSong('drift-2') });
        });
        await flushMicrotasks();
        const writesBeforeUnmount = mockSetBeatFxEvents.mock.calls.length;

        act(() => {
            root.unmount();
        });
        resolveLateAccented({
            events: [{ t: 1, kind: 'downbeat', impact: 1 }],
            source: 'beat_this',
            trackScale: 0.7,
        });
        await flushMicrotasks();
        expect(mockSetBeatFxEvents).toHaveBeenCalledTimes(writesBeforeUnmount);
    });

    it('follows transcode key drift in drums-only mode and handles beat lookup rejection', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const song = makeSong('drum-drift');
        usePlaybackStore.setState({ currentSong: song });
        wantsBeatsValue = false;
        wantsDrumsValue = true;

        let drumCall = 0;
        mockLoadBeatFxTrackDrums.mockImplementation(() => {
            drumCall += 1;
            if (drumCall === 1) {
                return { key: 'target:drum-drift', drums: Promise.resolve('retry') };
            }
            return { key: 'target:drum-drift:transcoded', drums: Promise.resolve('ok') };
        });

        mount(1);
        await flushMicrotasks();
        expect(mockBeginBeatFxTrack).toHaveBeenCalledWith('target:drum-drift');

        await act(async () => {
            await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
        });
        await flushMicrotasks();
        expect(mockBeginBeatFxTrack).toHaveBeenCalledWith('target:drum-drift:transcoded');

        // Verify beat lookup rejection logs warning and sets empty 'none' events
        wantsBeatsValue = true;
        wantsDrumsValue = false;
        mockLoadBeatFxTrackBeats.mockReturnValueOnce({
            key: 'target:err-track',
            beats: Promise.reject(new Error('decode failed')),
        });
        act(() => {
            usePlaybackStore.setState({ currentSong: makeSong('err-track') });
        });
        mount(2);
        await flushMicrotasks();

        expect(mockSetBeatFxEvents).toHaveBeenLastCalledWith('target:err-track', [], 'none', 'Error: decode failed');
        expect(warnSpy).toHaveBeenCalledWith('[BeatFx] beat lookup failed', expect.any(Error));
        warnSpy.mockRestore();
    });

    it('caps retries at 4 attempts for both beats and drums, and hot-switches between cached and on modes', async () => {
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        const song = makeSong('retry-song');
        usePlaybackStore.setState({ currentSong: song });
        wantsBeatsValue = true;
        wantsDrumsValue = true;
        wantsStemsValue = true;

        mockLoadBeatFxTrackBeats.mockImplementation(() => ({
            key: 'target:retry-song',
            beats: Promise.resolve({
                events: [],
                source: 'none',
                retry: true,
                note: 'not-ready',
                trackScale: 1,
            }),
        }));
        mockLoadBeatFxTrackDrums.mockImplementation(() => ({
            key: 'target:retry-song',
            drums: Promise.resolve('retry'),
        }));

        mount(1);
        await flushMicrotasks();
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledTimes(1);
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledTimes(1);

        // Advance through 4 retries (attempts 1..4) -> total 5 calls each
        for (let i = 0; i < 4; i += 1) {
            await act(async () => {
                await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
            });
            await flushMicrotasks();
        }
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledTimes(5);
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledTimes(5);

        // Advancing further must not schedule a 6th attempt
        await act(async () => {
            await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 3);
        });
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledTimes(5);
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledTimes(5);

        // Hot-switch to cached (storedOnly: true): cancels in-flight & releases beatFx stem claim, reloads with storedOnly=true
        mockLoadBeatFxTrackBeats.mockClear();
        mockLoadBeatFxTrackDrums.mockClear();
        mockClaimStemTrack.mockClear();
        smartBeatMayAnalyseValue = false;
        act(() => {
            useVisualizerSettingsStore.setState({
                smartBeat: { ...useVisualizerSettingsStore.getState().smartBeat },
            });
        });
        await flushMicrotasks();
        expect(mockClaimStemTrack).toHaveBeenCalledWith('beatFx', null);
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledWith(song, { storedOnly: true });
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledWith(song, { storedOnly: true, vocals: true });

        // Hot-switch back to on (storedOnly: false): immediately reloads with storedOnly=false
        mockLoadBeatFxTrackBeats.mockClear();
        mockLoadBeatFxTrackDrums.mockClear();
        smartBeatMayAnalyseValue = true;
        act(() => {
            useVisualizerSettingsStore.setState({
                smartBeat: { ...useVisualizerSettingsStore.getState().smartBeat },
            });
        });
        await flushMicrotasks();
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledWith(song, { storedOnly: false });
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledWith(song, { storedOnly: false, vocals: true });

        infoSpy.mockRestore();
    });

    it('cancels pending retry timers and releases claimStemTrack on unmount and track change', async () => {
        const song = makeSong('cleanup-song');
        usePlaybackStore.setState({ currentSong: song });
        wantsBeatsValue = true;
        wantsDrumsValue = true;

        mockLoadBeatFxTrackBeats.mockImplementation(() => ({
            key: 'target:cleanup-song',
            beats: Promise.resolve({ events: [], source: 'none', retry: true, trackScale: 1 }),
        }));
        mockLoadBeatFxTrackDrums.mockImplementation(() => ({
            key: 'target:cleanup-song',
            drums: Promise.resolve('retry'),
        }));

        mount(1);
        await flushMicrotasks();
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledTimes(1);
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledTimes(1);

        // Unmount before retry timer fires
        act(() => {
            root.unmount();
        });
        expect(mockClaimStemTrack).toHaveBeenCalledWith('beatFx', null);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 3);
        });
        expect(mockLoadBeatFxTrackBeats).toHaveBeenCalledTimes(1);
        expect(mockLoadBeatFxTrackDrums).toHaveBeenCalledTimes(1);
    });
});
