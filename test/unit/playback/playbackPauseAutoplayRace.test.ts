// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import type * as ReactI18next from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type SongResult, type UnifiedSong } from '@/types';
import { ANDROID_MEDIA_ACTION_EVENT, type AndroidMediaActionEvent } from '@/utils/androidRuntime';

// test/unit/playback/playbackPauseAutoplayRace.test.ts
// Deterministic state-machine tests verifying that pausing (UI, pausePlayback(), or Android BECOMING_NOISY)
// during any track-switch async loading window clears autoplay intent and never resurrects playback.

type Deferred<T = void> = {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
};

const deferred = <T = void>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const env = vi.hoisted(() => ({
    audioGates: new Map<string, Deferred<void>>(),
    coverGates: new Map<string, Deferred<string | null>>(),
    lyricsGates: new Map<string, Deferred<void>>(),
    localStorageValues: new Map<string, string>(),
}));

vi.hoisted(() => {
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => env.localStorageValues.get(key) ?? null,
            setItem: (key: string, value: string) => env.localStorageValues.set(key, value),
            removeItem: (key: string) => env.localStorageValues.delete(key),
            clear: () => env.localStorageValues.clear(),
        },
    });
});

vi.mock('react-i18next', async importOriginal => ({
    ...await importOriginal<typeof ReactI18next>(),
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/services/hostExtensionHooks', () => ({
    hasBeforePlayHook: () => false,
    runBeforePlayHook: async (song: unknown) => song,
    lyricsForNoLyrics: () => null,
    notifyPlaybackFailed: () => undefined,
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        canPlaySong: () => true,
        canPlayExternally: () => false,
        isExternalPlaybackPrepared: () => false,
        isSourceSwitchedOn: () => true,
        getProviderLabel: (id: string) => id,
    },
}));

vi.mock('@/services/onlineMusic/songAvailability', () => ({
    askPlayedSong: () => null,
    isSongUnavailable: () => false,
}));

vi.mock('@/services/onlineMusic/resourceCache', () => ({
    hasCachedSongAudio: async () => null,
    getCachedSongCoverUrl: async (song: { id: string | number }) => {
        const gate = env.coverGates.get(String(song.id));
        if (gate) return await gate.promise;
        return null;
    },
}));

vi.mock('@/services/prefetchService', () => ({
    getPrefetchedData: () => null,
    prefetchNearbySongs: vi.fn(),
    refreshPrefetchAfterQueueEdit: vi.fn(),
    clearPrefetchRuntime: vi.fn(),
}));

vi.mock('@/services/onlinePlayback', () => ({
    applyOnlineAudioSourceMetadata: (song: unknown) => song,
    loadOnlineSongAudioSource: async (song: { id: string | number }) => {
        const gate = env.audioGates.get(String(song.id));
        if (gate) await gate.promise;
        return { kind: 'ok', audioSrc: `https://cdn.example/${song.id}.mp3` };
    },
    loadOnlineSongLyrics: async (
        song: { id: string | number },
        _prefetched: unknown,
        _userId: unknown,
        callbacks: { onDone?: () => void },
    ) => {
        const gate = env.lyricsGates.get(String(song.id));
        if (gate) await gate.promise;
        callbacks.onDone?.();
    },
}));

vi.mock('@/utils/onlineLyricsState', () => ({
    loadOnlineLyricsState: async () => null,
}));

const { usePlaybackQueueController } = await import('@/components/app/playback/start/usePlaybackQueueController');
const { usePlaybackTransportController } = await import('@/components/app/playback/bridges/usePlaybackTransportController');
const { usePlaybackAudioBridge } = await import('@/components/app/playback/bridges/usePlaybackAudioBridge');
const { usePlaybackInteractionBridge } = await import('@/components/app/playback/bridges/usePlaybackInteractionBridge');
const { usePlaybackRuntimeRefs } = await import('@/components/app/playback/usePlaybackRuntimeRefs');
const { useAndroidNativeBridge } = await import('@/hooks/useAndroidNativeBridge');
const { selectDisplayPlayerState, usePlaybackStore } = await import('@/stores/usePlaybackStore');
const { useStatusMessageStore } = await import('@/stores/useStatusMessageStore');
const { playbackFade, registerPlaybackFadeGraph, consumeProgrammaticPause } = await import('@/services/playbackFade');
const {
    getLastExternalMediaConflictAtMs,
    recordAndroidAudioInterruption,
    resetAndroidAudioInterruptionStateForTests,
} = await import('@/services/androidAudioInterruption');
const { dropPlaysInFlight, makeSongCurrent } = await import('@/components/app/playback/currentSong');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeSong = (id: string, name: string): UnifiedSong => ({
    id,
    name,
    artists: [{ id: 1, name: 'Artist' }],
    album: { id: 1, name: 'Album' },
    durationMs: 200_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
});

const songA = makeSong('song-a', 'Track A');
const songB = makeSong('song-b', 'Track B');
const songC = makeSong('song-c', 'Track C');

const originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;
let root: Root | null = null;
let actionSeq = 1;

const installAndroidNativeShim = () => {
    const plugin = {
        updateMediaState: vi.fn(() => Promise.resolve()),
        clearMediaState: vi.fn(() => Promise.resolve()),
        moveTaskToBack: vi.fn(() => Promise.resolve()),
        getSafeAreaInsets: vi.fn(() => Promise.resolve({
            top: 0, right: 0, bottom: 0, left: 0, immersive: false, statusBarVisible: true, navigationBarVisible: true,
        })),
        setImmersiveMode: vi.fn(() => Promise.resolve({
            top: 0, right: 0, bottom: 0, left: 0, immersive: false, statusBarVisible: true, navigationBarVisible: true,
        })),
        getImmersiveMode: vi.fn(() => Promise.resolve({
            immersive: false, statusBarVisible: true, navigationBarVisible: true,
        })),
        setKeepScreenOn: vi.fn(() => Promise.resolve()),
        setSystemBarAppearance: vi.fn(() => Promise.resolve()),
        addListener: vi.fn(async () => ({ remove: vi.fn(() => Promise.resolve()) })),
    };
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: { FoliaAndroid: plugin },
    };
    return plugin;
};

const dispatchNativeAndroidMediaAction = (action: AndroidMediaActionEvent['action']) => {
    window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
        detail: { seq: actionSeq++, action } satisfies AndroidMediaActionEvent,
    }));
};

const flushMicrotasks = async (turns = 4) => {
    for (let i = 0; i < turns; i += 1) {
        await Promise.resolve();
    }
};

const mountPlaybackMachine = ({ androidNative = false }: { androidNative?: boolean } = {}) => {
    if (androidNative) {
        installAndroidNativeShim();
    }

    const playCalls: string[] = [];
    let attrSrc: string | null = null;
    let nextPlayResult: (() => Promise<void>) | null = null;

    const deck = {
        paused: true,
        ended: false,
        readyState: 3,
        networkState: 1,
        currentTime: 0,
        duration: 200,
        error: null as { code: number; message: string } | null,
        get currentSrc() {
            return attrSrc ?? '';
        },
        setAttrSrc(next: string | null) {
            attrSrc = next;
        },
        getAttribute(name: string) {
            return name === 'src' ? attrSrc : null;
        },
        setNextPlayResult(factory: (() => Promise<void>) | null) {
            nextPlayResult = factory;
        },
        play: vi.fn(() => {
            playCalls.push(attrSrc ?? '');
            if (nextPlayResult) {
                const factory = nextPlayResult;
                nextPlayResult = null;
                return factory();
            }
            deck.paused = false;
            return Promise.resolve();
        }),
        pause: vi.fn(() => {
            deck.paused = true;
        }),
        load: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    };

    const timeSignal = motionValue(0);
    let exposed!: {
        refs: ReturnType<typeof usePlaybackRuntimeRefs>;
        suppressAutoplayRef: { current: boolean };
        queue: ReturnType<typeof usePlaybackQueueController>;
        transport: ReturnType<typeof usePlaybackTransportController>;
        interaction: ReturnType<typeof usePlaybackInteractionBridge>;
        isLyricsLoading: boolean;
    };

    function Harness() {
        const refs = usePlaybackRuntimeRefs();
        const suppressAutoplayRef = React.useRef(false);
        const clearSuppressedAutoplay = React.useCallback(() => {
            suppressAutoplayRef.current = false;
        }, []);
        refs.audioRef.current = deck as unknown as HTMLAudioElement;

        const audioSrc = usePlaybackStore(state => state.audioSrc);
        const currentSong = usePlaybackStore(state => state.currentSong);
        const displayPlayerState = usePlaybackStore(selectDisplayPlayerState);
        // Mirror <audio src={audioSrc ?? undefined} /> binding in App.tsx synchronously on render.
        deck.setAttrSrc(audioSrc);

        const [isLyricsLoading, setIsLyricsLoading] = useState(false);

        const queue = usePlaybackQueueController({
            isNowPlayingStageActive: false,
            shouldNavigateToPlayerOnTrackChange: false,
            localSongs: [],
            localPlaylists: [],
            localLibraryCatalog: { ready: true, albums: [], artists: [] } as never,
            setLyrics: vi.fn(),
            setIsLyricsLoading,
            navigateToPlaybackView: vi.fn(),
            navigateToSearch: vi.fn(),
            persistLastPlaybackCache: vi.fn(async () => undefined),
            restoreCachedThemeForSong: vi.fn(async () => undefined),
            interruptStagePlaybackForMainTransition: vi.fn(),
            onPlayLocalSong: vi.fn(async () => undefined),
            onPlayNavidromeSong: vi.fn(async () => undefined),
            onAddLocalSongToQueue: vi.fn(),
            onAddNavidromeSongsToQueue: vi.fn(),
            searchDeps: { submitSearch: vi.fn(async () => false), loadMoreSearchResults: vi.fn(async () => undefined) },
            audioRef: refs.audioRef,
            blobUrlRef: refs.blobUrlRef,
            shouldAutoPlayRef: refs.shouldAutoPlay,
            autoPlaySourceRef: refs.autoPlaySourceRef,
            clearSuppressedAutoplay,
            mainPlaybackSnapshotRef: { current: null },
            playbackAutoSkipCountRef: refs.playbackAutoSkipCountRef,
            pendingResumeTimeRef: refs.pendingResumeTimeRef,
            currentOnlineAudioUrlFetchedAtRef: refs.currentOnlineAudioUrlFetchedAtRef,
            lastAudioRecoverySourceRef: refs.lastAudioRecoverySourceRef,
        });

        const audioBridge = usePlaybackAudioBridge({
            audioRef: refs.audioRef,
            localSongs: [],
            isLyricsLoading,
            shouldAutoPlayRef: refs.shouldAutoPlay,
            autoPlaySourceRef: refs.autoPlaySourceRef,
            audioContextRef: refs.audioContextRef,
            analyserRef: refs.analyserRef,
            gainNodeRef: refs.gainNodeRef,
            connectDecks: () => true,
            getActiveChain: () => null,
            suppressAutoplayRef,
            isAutoplayHeld: false,
            syncOutputGain: vi.fn(),
            getTargetPlaybackVolume: () => 1,
            getCoverUrl: () => null,
        });

        const transport = usePlaybackTransportController({
            stageActiveEntryKind: null,
            isNowPlayingStageActive: false,
            audioRef: refs.audioRef,
            audioContextRef: refs.audioContextRef,
            shouldAutoPlayRef: refs.shouldAutoPlay,
            stageLyricsClockRef: { current: { startTimeSec: 0, endTimeSec: 0, baseTimeSec: 0, startedAtMs: null } },
            setupAudioAnalyzer: audioBridge.setupAudioAnalyzer,
            syncOutputGain: vi.fn(),
            getTargetPlaybackVolume: () => 1,
            shouldRefreshCurrentOnlineAudioSource: () => false,
            recoverOnlinePlaybackSource: vi.fn(async () => ({ recovered: false as const })),
            getSyntheticStageLyricsTime: () => 0,
            syncStageLyricsClock: vi.fn(),
        });

        const interaction = usePlaybackInteractionBridge({
            stageActiveEntryKind: null,
            isNowPlayingStageActive: false,
            audioRef: refs.audioRef,
            stageLyricsClockRef: { current: { startTimeSec: 0, endTimeSec: 0, baseTimeSec: 0, startedAtMs: null } },
            cyclePlayerChromeVisibilityMode: vi.fn(),
            handleNextTrack: queue.handleNextTrack,
            handlePrevTrack: queue.handlePrevTrack,
            navigateBackFromPlayer: vi.fn(),
            pausePlayback: transport.pausePlayback,
            resumePlayback: transport.resumePlayback,
            syncStageLyricsClock: vi.fn(),
        });

        useAndroidNativeBridge({
            currentSong,
            cachedCoverUrl: null,
            playerState: displayPlayerState,
            duration: 200,
            currentTime: timeSignal,
            audioRef: refs.audioRef,
            unknownArtistLabel: 'Unknown',
            currentView: 'player',
            isDaylight: false,
            onNavigateHome: vi.fn(),
            onCloseOverlay: () => false,
            onPlay: () => transport.resumePlayback(),
            onPause: () => transport.pausePlayback(),
            onPrev: () => queue.handlePrevTrack(),
            onNext: () => queue.handleNextTrack(),
            onSeek: vi.fn(),
        });

        exposed = { refs, suppressAutoplayRef, queue, transport, interaction, isLyricsLoading };
        return null;
    }

    root = createRoot(document.createElement('div'));
    act(() => {
        root!.render(React.createElement(Harness));
    });

    return {
        deck,
        playCalls,
        get refs() { return exposed.refs; },
        get suppressAutoplayRef() { return exposed.suppressAutoplayRef; },
        get queue() { return exposed.queue; },
        get transport() { return exposed.transport; },
        get interaction() { return exposed.interaction; },
        get isLyricsLoading() { return exposed.isLyricsLoading; },
    };
};

const gateSong = (song: SongResult) => {
    const id = String(song.id);
    const audio = deferred<void>();
    const cover = deferred<string | null>();
    const lyrics = deferred<void>();
    env.audioGates.set(id, audio);
    env.coverGates.set(id, cover);
    env.lyricsGates.set(id, lyrics);
    return { audio, cover, lyrics };
};

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    env.audioGates.clear();
    env.coverGates.clear();
    env.lyricsGates.clear();
    env.localStorageValues.clear();
    dropPlaysInFlight();
    makeSongCurrent(null);
    usePlaybackStore.setState({
        activePlaybackContext: 'main',
        currentSong: null,
        audioSrc: null,
        lyrics: null,
        cachedCoverUrl: null,
        duration: 0,
        playerState: PlayerState.IDLE,
        isLoadingToPlay: false,
        playQueue: [],
        isFmMode: false,
        playbackRoute: 'web',
        replayGainMode: 'off',
    });
    useStatusMessageStore.setState({ message: null });
});

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    playbackFade.cancel();
    registerPlaybackFadeGraph(null);
    resetAndroidAudioInterruptionStateForTests();
    (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
    vi.restoreAllMocks();
});

describe('playback pause vs autoplay race state machine', () => {
    it('autoplays normally on track switch when no pause occurs', async () => {
        const machine = mountPlaybackMachine();
        const gatesA = gateSong(songA);

        let playPromise!: Promise<void>;
        act(() => {
            playPromise = machine.queue.playSong(songA, [songA, songB]);
        });

        await act(async () => {
            gatesA.audio.resolve();
            await flushMicrotasks();
            gatesA.cover.resolve('https://cover.example/a.jpg');
            await flushMicrotasks();
            gatesA.lyrics.resolve();
            await playPromise;
            await flushMicrotasks();
        });

        expect(machine.playCalls).toEqual(['https://cdn.example/song-a.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
        expect(machine.deck.paused).toBe(false);
    });

    it('stays paused when pausePlayback() is triggered during async audio URL fetch (Phase 1)', async () => {
        const machine = mountPlaybackMachine();

        // Start playing song A first.
        await act(async () => {
            await machine.queue.playSong(songA, [songA, songB]);
            await flushMicrotasks();
        });
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        expect(machine.playCalls).toEqual(['https://cdn.example/song-a.mp3']);

        // Switch to song B; pause while song B's audio URL fetch is still in flight.
        const gatesB = gateSong(songB);
        let switchPromise!: Promise<void>;
        act(() => {
            switchPromise = machine.queue.playSong(songB, [songA, songB]);
        });
        await act(async () => {
            await flushMicrotasks();
            machine.transport.pausePlayback();
            await flushMicrotasks();
        });
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        // Complete all async loading for song B.
        await act(async () => {
            gatesB.audio.resolve();
            await flushMicrotasks();
            gatesB.cover.resolve(null);
            await flushMicrotasks();
            gatesB.lyrics.resolve();
            await switchPromise;
            await flushMicrotasks();
        });

        expect(usePlaybackStore.getState().currentSong?.id).toBe('song-b');
        expect(usePlaybackStore.getState().audioSrc).toBe('https://cdn.example/song-b.mp3');
        expect(machine.playCalls).toEqual(['https://cdn.example/song-a.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(selectDisplayPlayerState(usePlaybackStore.getState())).toBe(PlayerState.PAUSED);
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
        expect(machine.deck.paused).toBe(true);
    });

    it('stays paused when pausePlayback() is triggered during async cover fetch (Phase 2)', async () => {
        const machine = mountPlaybackMachine();
        const gatesB = gateSong(songB);

        let switchPromise!: Promise<void>;
        act(() => {
            switchPromise = machine.queue.playSong(songB, [songA, songB]);
        });

        // Advance past audio URL fetch so shouldAutoPlayRef is armed and cover fetch is pending.
        await act(async () => {
            gatesB.audio.resolve();
            await flushMicrotasks();
        });
        expect(machine.refs.shouldAutoPlay.current).toBe(true);
        expect(usePlaybackStore.getState().isLoadingToPlay).toBe(true);
        expect(usePlaybackStore.getState().audioSrc).toBeNull();

        // Pause during the cover-fetch window.
        act(() => {
            machine.transport.pausePlayback();
        });
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(usePlaybackStore.getState().isLoadingToPlay).toBe(false);

        // Finish cover and lyrics loads: must NOT resurrect playback.
        await act(async () => {
            gatesB.cover.resolve('https://cover.example/b.jpg');
            await flushMicrotasks();
            gatesB.lyrics.resolve();
            await switchPromise;
            await flushMicrotasks();
        });

        expect(usePlaybackStore.getState().audioSrc).toBe('https://cdn.example/song-b.mp3');
        expect(machine.playCalls).toEqual([]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
    });

    it('stays paused when pausePlayback() is triggered during async lyrics loading (Phase 3)', async () => {
        const machine = mountPlaybackMachine();
        const gatesB = gateSong(songB);

        let switchPromise!: Promise<void>;
        act(() => {
            switchPromise = machine.queue.playSong(songB, [songA, songB]);
        });

        // Advance past audio + cover so audioSrc is set while lyrics are still loading:
        // foreground playback starts immediately without waiting for lyrics.
        await act(async () => {
            gatesB.audio.resolve();
            await flushMicrotasks();
            gatesB.cover.resolve(null);
            await flushMicrotasks();
        });
        expect(usePlaybackStore.getState().audioSrc).toBe('https://cdn.example/song-b.mp3');
        expect(machine.isLyricsLoading).toBe(true);
        expect(machine.playCalls).toEqual(['https://cdn.example/song-b.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        expect(machine.refs.shouldAutoPlay.current).toBe(false);

        // Pause while lyrics are still loading.
        act(() => {
            machine.transport.pausePlayback();
        });
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        // Lyrics finish loading: audio bridge must NOT resurrect playback.
        await act(async () => {
            gatesB.lyrics.resolve();
            await switchPromise;
            await flushMicrotasks();
        });

        expect(machine.isLyricsLoading).toBe(false);
        expect(machine.playCalls).toEqual(['https://cdn.example/song-b.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
    });

    it('stays paused when Android BECOMING_NOISY / native pause fires during any loading window', async () => {
        const machine = mountPlaybackMachine({ androidNative: true });
        await act(async () => {
            await flushMicrotasks();
        });

        // Test Phase 2 (cover loading) with native pause action (dispatched by MediaPlaybackService noisyReceiver).
        const gatesA = gateSong(songA);
        let playA!: Promise<void>;
        act(() => {
            playA = machine.queue.playSong(songA, [songA, songB]);
        });
        await act(async () => {
            gatesA.audio.resolve();
            await flushMicrotasks();
        });
        expect(selectDisplayPlayerState(usePlaybackStore.getState())).toBe(PlayerState.PLAYING);

        await act(async () => {
            dispatchNativeAndroidMediaAction('pause');
            await flushMicrotasks();
        });
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        await act(async () => {
            gatesA.cover.resolve(null);
            await flushMicrotasks();
            gatesA.lyrics.resolve();
            await playA;
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual([]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        // Test Phase 3 (lyrics loading) with native headset toggle action while audio is playing and lyrics are still loading.
        const gatesB = gateSong(songB);
        let playB!: Promise<void>;
        act(() => {
            playB = machine.queue.playSong(songB, [songA, songB]);
        });
        await act(async () => {
            gatesB.audio.resolve();
            await flushMicrotasks();
            gatesB.cover.resolve(null);
            await flushMicrotasks();
        });
        expect(selectDisplayPlayerState(usePlaybackStore.getState())).toBe(PlayerState.PLAYING);
        expect(machine.playCalls).toEqual(['https://cdn.example/song-b.mp3']);

        await act(async () => {
            dispatchNativeAndroidMediaAction('toggle');
            await flushMicrotasks();
        });
        expect(machine.refs.shouldAutoPlay.current).toBe(false);

        await act(async () => {
            gatesB.lyrics.resolve();
            await playB;
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual(['https://cdn.example/song-b.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
    });

    it('pauses instead of resuming when UI togglePlay() is clicked during isLoadingToPlay', async () => {
        const machine = mountPlaybackMachine();
        const gatesB = gateSong(songB);

        let playB!: Promise<void>;
        act(() => {
            playB = machine.queue.playSong(songB, [songA, songB]);
        });
        await act(async () => {
            gatesB.audio.resolve();
            await flushMicrotasks();
        });
        expect(usePlaybackStore.getState().isLoadingToPlay).toBe(true);
        expect(machine.deck.paused).toBe(true);

        // Clicking Pause in the UI while the song is loading-to-play must cancel autoplay.
        act(() => {
            machine.interaction.togglePlay();
        });
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        await act(async () => {
            gatesB.cover.resolve(null);
            await flushMicrotasks();
            gatesB.lyrics.resolve();
            await playB;
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual([]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
    });

    it('resumes cleanly when user explicitly plays after pausing during loading (post-load and mid-load)', async () => {
        const machine = mountPlaybackMachine();

        // Case 1: Pause during lyrics loading (after audio already started), wait until loaded, then explicitly resume.
        const gatesA = gateSong(songA);
        let playA!: Promise<void>;
        act(() => {
            playA = machine.queue.playSong(songA, [songA, songB]);
        });
        await act(async () => {
            gatesA.audio.resolve();
            await flushMicrotasks();
            gatesA.cover.resolve(null);
            await flushMicrotasks();
            machine.transport.pausePlayback();
            gatesA.lyrics.resolve();
            await playA;
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual(['https://cdn.example/song-a.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        await act(async () => {
            await machine.transport.resumePlayback();
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual([
            'https://cdn.example/song-a.mp3',
            'https://cdn.example/song-a.mp3',
        ]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        expect(machine.deck.paused).toBe(false);

        // Case 2: Pause during Phase 2 (cover fetch), then explicitly resume BEFORE cover finishes.
        const gatesB = gateSong(songB);
        let playB!: Promise<void>;
        act(() => {
            playB = machine.queue.playSong(songB, [songA, songB]);
        });
        await act(async () => {
            gatesB.audio.resolve();
            await flushMicrotasks();
            machine.transport.pausePlayback();
            await flushMicrotasks();
            await machine.transport.resumePlayback();
            await flushMicrotasks();
            gatesB.cover.resolve(null);
            await flushMicrotasks();
            gatesB.lyrics.resolve();
            await playB;
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual([
            'https://cdn.example/song-a.mp3',
            'https://cdn.example/song-a.mp3',
            'https://cdn.example/song-b.mp3',
        ]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
    });

    it('handles rapid consecutive track switches with mid-way pause and subsequent unpaused switch', async () => {
        const machine = mountPlaybackMachine();
        const gatesA = gateSong(songA);
        const gatesB = gateSong(songB);
        const gatesC = gateSong(songC);

        let pA!: Promise<void>;
        let pB!: Promise<void>;
        let pC!: Promise<void>;
        act(() => {
            pA = machine.queue.playSong(songA, [songA, songB, songC]);
            pB = machine.queue.playSong(songB, [songA, songB, songC]);
            pC = machine.queue.playSong(songC, [songA, songB, songC]);
        });

        // Pause while all three switches are in flight.
        await act(async () => {
            await flushMicrotasks();
            machine.transport.pausePlayback();
            await flushMicrotasks();
        });

        // Resolve out of order: A, then C, then B.
        await act(async () => {
            gatesA.audio.resolve();
            gatesA.cover.resolve(null);
            gatesA.lyrics.resolve();
            gatesC.audio.resolve();
            await flushMicrotasks();
            gatesC.cover.resolve(null);
            await flushMicrotasks();
            gatesC.lyrics.resolve();
            gatesB.audio.resolve();
            gatesB.cover.resolve(null);
            gatesB.lyrics.resolve();
            await Promise.all([pA, pB, pC]);
            await flushMicrotasks();
        });

        expect(usePlaybackStore.getState().currentSong?.id).toBe('song-c');
        expect(usePlaybackStore.getState().audioSrc).toBe('https://cdn.example/song-c.mp3');
        expect(machine.playCalls).toEqual([]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(machine.refs.shouldAutoPlay.current).toBe(false);

        // A subsequent track switch after that pause must still autoplay normally.
        env.audioGates.clear();
        env.coverGates.clear();
        env.lyricsGates.clear();
        await act(async () => {
            await machine.queue.playSong(songA, [songA, songB, songC]);
            await flushMicrotasks();
        });
        expect(usePlaybackStore.getState().currentSong?.id).toBe('song-a');
        expect(machine.playCalls).toEqual(['https://cdn.example/song-a.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
    });

    it('does not flip back to PLAYING if an explicit pause lands while autoplay audio.play() is in flight', async () => {
        const machine = mountPlaybackMachine();
        const pendingPlay = deferred<void>();
        machine.deck.setNextPlayResult(() => {
            // Simulate a deck whose play() promise is still pending when pause arrives (e.g. during fade-out).
            machine.deck.paused = false;
            return pendingPlay.promise;
        });

        await act(async () => {
            await machine.queue.playSong(songA, [songA, songB]);
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual(['https://cdn.example/song-a.mp3']);

        // Pause explicitly before the autoplay promise resolves, while deck.paused is still false.
        act(() => {
            machine.transport.pausePlayback();
            // Simulate fade-out keeping deck.paused = false momentarily until fade finishes.
            machine.deck.paused = false;
        });
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        await act(async () => {
            pendingPlay.resolve();
            await flushMicrotasks();
        });

        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(machine.refs.shouldAutoPlay.current).toBe(false);
    });

    it('clears stale suppressAutoplayRef on explicit playSong while preserving it for isAutomixAdvance', async () => {
        const machine = mountPlaybackMachine();

        // Simulate stale suppressAutoplayRef left from a cancelled automix blend.
        machine.suppressAutoplayRef.current = true;

        // Automix advance must respect suppressAutoplayRef and NOT clear it before the bridge consumes it.
        await act(async () => {
            await machine.queue.playSong(songA, [songA, songB], false, { isAutomixAdvance: true });
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual([]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        // Explicit user playSong clears stale suppressAutoplayRef and plays immediately.
        machine.suppressAutoplayRef.current = true;
        await act(async () => {
            await machine.queue.playSong(songB, [songA, songB]);
            await flushMicrotasks();
        });
        expect(machine.suppressAutoplayRef.current).toBe(false);
        expect(machine.playCalls).toEqual(['https://cdn.example/song-b.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
    });

    it('marks programmatic pause before setAudioSrc(null) when switching from a playing track so async onPause does not swallow autoplay', async () => {
        const machine = mountPlaybackMachine();

        // Start playing song A so deck.paused === false.
        await act(async () => {
            await machine.queue.playSong(songA, [songA, songB]);
            await flushMicrotasks();
        });
        expect(machine.deck.paused).toBe(false);

        // Switch to song B and pause at cover gate right after setAudioSrc(null).
        const gatesB = gateSong(songB);
        let switchPromise!: Promise<void>;
        act(() => {
            switchPromise = machine.queue.playSong(songB, [songA, songB]);
        });
        await act(async () => {
            gatesB.audio.resolve();
            await flushMicrotasks();
        });

        expect(usePlaybackStore.getState().audioSrc).toBeNull();
        expect(machine.refs.shouldAutoPlay.current).toBe(true);
        // The async DOM pause event from setAudioSrc(null) must be recognized as programmatic.
        expect(consumeProgrammaticPause(machine.deck as unknown as HTMLAudioElement)).toBe(true);

        // Finish loading song B: autoplay proceeds cleanly.
        await act(async () => {
            gatesB.cover.resolve(null);
            await flushMicrotasks();
            gatesB.lyrics.resolve();
            await switchPromise;
            await flushMicrotasks();
        });
        expect(machine.playCalls).toEqual([
            'https://cdn.example/song-a.mp3',
            'https://cdn.example/song-b.mp3',
        ]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
    });

    it('clears external_media_conflict and plays on explicit start or manual track step, while blocking automatic queue advance on Android', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const machine = mountPlaybackMachine({ androidNative: true });
        await act(async () => {
            await flushMicrotasks();
        });

        // 1. Explicit playlist click during external_media_conflict clears conflict and plays.
        recordAndroidAudioInterruption({
            seq: 1,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: Date.now(),
        });
        await act(async () => {
            await machine.queue.playSong(songA, [songA, songB, songC]);
            await flushMicrotasks();
        });
        expect(getLastExternalMediaConflictAtMs()).toBe(0);
        expect(machine.playCalls).toEqual(['https://cdn.example/song-a.mp3']);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);

        // 2. Manual next track during external_media_conflict clears conflict and plays.
        recordAndroidAudioInterruption({
            seq: 2,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: Date.now(),
        });
        await act(async () => {
            await machine.queue.handleNextTrack();
            await flushMicrotasks();
        });
        expect(getLastExternalMediaConflictAtMs()).toBe(0);
        expect(machine.playCalls).toEqual([
            'https://cdn.example/song-a.mp3',
            'https://cdn.example/song-b.mp3',
        ]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);

        // 3. Automatic end-of-track advance during external_media_conflict does NOT clear conflict and is blocked with console.warn.
        recordAndroidAudioInterruption({
            seq: 3,
            serviceGeneration: 1,
            active: false,
            phase: 'conflict',
            kind: 'external_media_conflict',
            timestampMs: Date.now(),
        });
        await act(async () => {
            await machine.queue.handleNextTrack({
                allowStopOnMissing: true,
                playedToEnd: true,
                shouldNavigateToPlayer: false,
            });
            await flushMicrotasks();
        });
        expect(getLastExternalMediaConflictAtMs()).toBeGreaterThan(0);
        expect(machine.playCalls).toEqual([
            'https://cdn.example/song-a.mp3',
            'https://cdn.example/song-b.mp3',
        ]);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('[PlaybackAudioBridge]'),
            expect.objectContaining({
                autoPlaySource: 'auto',
                reason: expect.stringContaining('external_media_conflict'),
            }),
        );
    });
});
