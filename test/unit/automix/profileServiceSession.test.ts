import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { MelSpectrogram } from '@/services/analysis/beatThis';
import type { TrackProfile } from '@/services/automix/trackProfile';

// test/unit/automix/profileServiceSession.test.ts
// End-to-end verification that profileService routes loudness, beat-grid mel, and track profiling
// through a single zero-copy Worker session: PCM buffers transfer once on load, programListeners
// fires before beat-grid/profile completion, disk-cached beat grids skip worker mel, and release
// runs in finally on both success and failure.

const {
    stored,
    saveToCache,
    analyseBeatGridMock,
    canRunBeatThisMock,
    melSpectrogramMock,
    measureProgramLoudnessMock,
    analyseTrackMock,
} = vi.hoisted(() => ({
    stored: new Map<string, unknown>(),
    saveToCache: vi.fn(async (key: string, value: unknown) => {
        stored.set(key, value);
    }),
    analyseBeatGridMock: vi.fn(),
    canRunBeatThisMock: vi.fn(() => true),
    melSpectrogramMock: vi.fn(),
    measureProgramLoudnessMock: vi.fn(),
    analyseTrackMock: vi.fn(),
}));

vi.mock('@/services/db', () => ({
    getFromCache: vi.fn(async (key: string) => stored.get(key) ?? null),
    saveToCache: (key: string, value: unknown) => saveToCache(key, value),
}));
vi.mock('@/services/audioCache', () => ({
    saveAudioBlob: vi.fn(),
    notifyAudioCached: vi.fn(),
    onAudioCached: () => () => { },
}));
vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getCachedSongAudioBlob: vi.fn(async () => new Blob([new Uint8Array(64 * 1024)])),
    hasCachedSongAudio: vi.fn(async () => true),
    saveSongAudioLevel: vi.fn(),
}));
vi.mock('@/services/onlineMusic/omni', () => ({
    omni: { levelOfAudioSource: () => 'high', isPreviewAudioSource: () => false },
}));
vi.mock('@/services/onlineMusic/providerRegistry', () => ({
    keepsOwnSongAudio: () => false,
    hasProviderKeptSongAudio: vi.fn(async () => false),
    keepProviderSongAudio: vi.fn(async () => true),
}));
vi.mock('@/services/analysis/beatThis', () => ({
    analyseBeatGrid: (...args: unknown[]) => analyseBeatGridMock(...args),
    canRunBeatThis: () => canRunBeatThisMock(),
    melSpectrogram: (...args: unknown[]) => melSpectrogramMock(...args),
}));
vi.mock('@/services/automix/signalAnalysis', () => ({
    measureProgramLoudness: (...args: unknown[]) => measureProgramLoudnessMock(...args),
}));
vi.mock('@/services/automix/trackProfile', async () => ({
    ...await vi.importActual<object>('@/services/automix/trackProfile'),
    analyseTrack: (...args: unknown[]) => analyseTrackMock(...args),
}));

interface RecordedMessage {
    message: Record<string, unknown>;
    transfer?: ArrayBuffer[];
}

const songOf = (id: string) => ({
    id,
    name: `Song ${id}`,
    artists: [],
    album: { id: '', name: '' },
    durationMs: 200_000,
    sourceRef: { kind: 'online', providerId: 'kugou', mediaId: id },
}) as unknown as SongResult;

const makeFakeProfile = (version: number): TrackProfile => ({
    version,
    duration: 200,
    loudness: -14,
    peak: 0.9,
    bpm: 120,
    outroBpm: 120,
    downbeatOffset: 0.5,
    headDownbeatOffset: 0.5,
    leadIn: 2,
    leadOut: 190,
    bodyOut: 5,
    sectionStart: 10,
    sections: [10, 60],
    vocalStart: 8,
    startsHot: false,
    endsHot: false,
    partial: false,
    gridless: false,
}) as unknown as TrackProfile;

class HeaderReader {
    preload = '';
    duration = NaN;
    onloadedmetadata: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_url: string) {
        queueMicrotask(() => {
            this.duration = 200;
            this.onloadedmetadata?.();
        });
    }
    removeAttribute() { }
    load() { }
}

const makeAudioBuffer = () => {
    const left = new Float32Array([0.2, 0.4, 0.6, 0.8]);
    const right = new Float32Array([0.1, 0.3, 0.5, 0.7]);
    return {
        sampleRate: 22050,
        numberOfChannels: 2,
        length: left.length,
        duration: 200,
        getChannelData: (ch: number) => (ch === 0 ? left : right),
    } as unknown as AudioBuffer;
};

class OfflineContext {
    async decodeAudioData(): Promise<AudioBuffer> {
        return makeAudioBuffer();
    }
}

describe('profileService single-track worker session', () => {
    let recorded: RecordedMessage[];
    let workerOnMessage: ((event: MessageEvent<unknown>) => Promise<void> | void) | null;
    let dispatchToClient: ((event: MessageEvent<unknown>) => void) | null;

    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        stored.clear();
        recorded = [];
        workerOnMessage = null;
        dispatchToClient = null;

        // Wire the real automixAnalysis.worker.ts message handler to a FakeWorker that performs
        // genuine structuredClone(..., { transfer }) so ArrayBuffers truly detach across the bridge.
        const fakeSelf = {
            onmessage: null as ((event: MessageEvent<unknown>) => Promise<void> | void) | null,
            postMessage: (data: unknown, options?: { transfer?: ArrayBuffer[] }) => {
                const payload = options?.transfer?.length
                    ? structuredClone(data, { transfer: options.transfer })
                    : structuredClone(data);
                queueMicrotask(() => {
                    dispatchToClient?.({ data: payload } as MessageEvent<unknown>);
                });
            },
        };
        vi.stubGlobal('self', fakeSelf);
        await import('@/workers/automixAnalysis.worker');
        workerOnMessage = fakeSelf.onmessage;

        class BridgedWorker {
            onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
            onerror: ((event: { message?: string }) => void) | null = null;
            constructor() {
                dispatchToClient = (event) => {
                    this.onmessage?.(event);
                };
            }
            postMessage(message: Record<string, unknown>, transfer?: ArrayBuffer[]) {
                recorded.push({ message: { ...message }, transfer: transfer ? [...transfer] : undefined });
                const delivered = transfer?.length
                    ? structuredClone(message, { transfer })
                    : structuredClone(message);
                queueMicrotask(() => {
                    void workerOnMessage?.({ data: delivered } as MessageEvent<unknown>);
                });
            }
            terminate() { }
        }

        vi.stubGlobal('Worker', BridgedWorker);
        vi.stubGlobal('window', { OfflineAudioContext: OfflineContext });
        vi.stubGlobal('Audio', HeaderReader);
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:track');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => { });
        vi.spyOn(console, 'log').mockImplementation(() => { });
        vi.spyOn(console, 'warn').mockImplementation(() => { });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('transfers PCM once, notifies programListeners before beat grid, and releases session', async () => {
        const { TRACK_PROFILE_VERSION } = await import('@/services/automix/trackProfile');
        const { ensureTrackProfile, onProgramMeasured, setAnalysisScope } = await import('@/services/automix/profileService');

        const events: string[] = [];
        measureProgramLoudnessMock.mockImplementation(() => {
            events.push('loudness');
            return { loudness: -13.5, peak: 0.88 };
        });
        melSpectrogramMock.mockImplementation(async (): Promise<MelSpectrogram> => {
            events.push('mel');
            return { data: new Float32Array([1, 2, 3, 4]), frames: 2 };
        });
        analyseBeatGridMock.mockImplementation(async () => {
            events.push('beatGrid');
            return { beats: [0.5, 1.0], downbeats: [0.5] };
        });
        analyseTrackMock.mockImplementation(async () => {
            events.push('profile');
            return makeFakeProfile(TRACK_PROFILE_VERSION);
        });

        const unsubscribe = onProgramMeasured(() => {
            events.push('programListener');
        });
        try {
            const song = songOf('session-1');
            setAnalysisScope([song]);
            await ensureTrackProfile({ song, wantGrid: true, audioUrl: 'https://example.com/1.mp3', enableMediaCache: true });
        } finally {
            unsubscribe();
        }

        // Order check: programListener fires right after loudness, before mel/beatGrid/profile.
        expect(events).toEqual(['loudness', 'programListener', 'mel', 'beatGrid', 'profile']);

        // Worker messages: load (with 2 transferred buffers) -> loudness -> mel -> profile -> release.
        expect(recorded.map(entry => entry.message.kind)).toEqual(['load', 'loudness', 'mel', 'profile', 'release']);
        expect(recorded[0].transfer).toHaveLength(2);
        expect(recorded[1].transfer).toBeUndefined();
        expect(recorded[2].transfer).toBeUndefined();
        expect(recorded[3].transfer).toBeUndefined();
        expect(recorded[1].message.mid).toBeUndefined();
        expect(recorded[2].message.mono).toBeUndefined();
        expect(recorded[3].message.mono).toBeUndefined();
    });

    it('skips worker mel when getTrackBeatGrid hits disk cache and releases session on error', async () => {
        const { TRACK_PROFILE_VERSION } = await import('@/services/automix/trackProfile');
        const { ensureTrackProfile, setAnalysisScope } = await import('@/services/automix/profileService');
        const { storeBeatGrid } = await import('@/services/analysis/beatGrid');

        measureProgramLoudnessMock.mockReturnValue({ loudness: -14, peak: 0.9 });
        analyseTrackMock.mockResolvedValue(makeFakeProfile(TRACK_PROFILE_VERSION));

        const cachedSong = songOf('cached-grid');
        await storeBeatGrid('online:kugou:cached-grid', { beats: [0.5, 1], downbeats: [0.5] });
        setAnalysisScope([cachedSong]);
        await ensureTrackProfile({ song: cachedSong, wantGrid: true, audioUrl: 'https://example.com/2.mp3', enableMediaCache: true });

        expect(recorded.map(entry => entry.message.kind)).toEqual(['load', 'loudness', 'profile', 'release']);
        expect(melSpectrogramMock).not.toHaveBeenCalled();

        // Error during beat-grid inference still triggers release in finally.
        recorded.length = 0;
        melSpectrogramMock.mockResolvedValue({ data: new Float32Array([1, 2]), frames: 1 });
        analyseBeatGridMock.mockRejectedValueOnce(new Error('gpu inference failed'));
        const failingSong = songOf('failing-grid');
        setAnalysisScope([failingSong]);
        await ensureTrackProfile({ song: failingSong, wantGrid: true, audioUrl: 'https://example.com/3.mp3', enableMediaCache: true });

        expect(recorded.map(entry => entry.message.kind)).toEqual(['load', 'loudness', 'mel', 'release']);
    });
});
