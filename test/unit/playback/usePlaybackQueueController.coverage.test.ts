import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerState, type LocalSong, type StagePlayerQueueRequest, type UnifiedSong } from '@/types';
import type { NavidromeSong } from '@/types/navidrome';

// Direct unit test coverage for the 11 previously uncovered usePlaybackQueueController exports and Stage IPC bridge.

let effectCleanups: Array<() => void> = [];

vi.mock('react', () => ({
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    useRef: (current: unknown) => ({ current }),
    useState: (value: unknown) => [value, vi.fn()],
    useEffect: (effect: () => void | (() => void)) => {
        const cleanup = effect();
        if (typeof cleanup === 'function') {
            effectCleanups.push(cleanup);
        }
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

const getSongDetailMock = vi.fn();
const loadOnlineSongAudioMock = vi.fn();
const loadOnlineSongLyricsMock = vi.fn();
const invalidateAndRefetchMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);
const refreshPrefetchAfterQueueEditMock = vi.fn();
const prefetchNearbySongsMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);
const isSongUnavailableMock = vi.fn<(song: UnifiedSong) => boolean>(() => false);
const setLocalSearchCollectionsReaderMock = vi.fn();

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        canPlaySong: () => true,
        canPlayExternally: () => false,
        getProviderLabel: (id: string) => id,
        getSongDetail: (...args: unknown[]) => getSongDetailMock(...args),
        hasSetup: () => false,
    },
}));

vi.mock('@/services/onlineMusic/songAvailability', () => ({
    askPlayedSong: () => null,
    isSongUnavailable: (song: UnifiedSong) => isSongUnavailableMock(song),
}));

vi.mock('@/services/prefetchService', () => ({
    getPrefetchedData: () => null,
    prefetchNearbySongs: (...args: unknown[]) => prefetchNearbySongsMock(...args),
    invalidateAndRefetch: (...args: unknown[]) => invalidateAndRefetchMock(...args),
    refreshPrefetchAfterQueueEdit: (...args: unknown[]) => refreshPrefetchAfterQueueEditMock(...args),
}));

vi.mock('@/services/onlineMusic/resourceCache', () => ({
    getCachedSongCoverUrl: async () => null,
    hasCachedSongAudio: async () => false,
}));

vi.mock('@/services/onlinePlayback', () => ({
    applyOnlineAudioSourceMetadata: (song: UnifiedSong) => song,
    loadOnlineSongLyrics: (...args: unknown[]) => loadOnlineSongLyricsMock(...args),
}));

vi.mock('@/components/app/playback/source/songAudioSource', () => ({
    loadOnlineSongAudio: (...args: unknown[]) => loadOnlineSongAudioMock(...args),
}));

vi.mock('@/utils/onlineLyricsState', () => ({
    loadOnlineLyricsState: async () => null,
}));

vi.mock('@/stores/useSearchNavigationStore', async importOriginal => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        setLocalSearchCollectionsReader: (...args: unknown[]) => setLocalSearchCollectionsReaderMock(...args),
    };
});

const { usePlaybackQueueController } = await import('@/components/app/playback/start/usePlaybackQueueController');
const { usePlaybackStore } = await import('@/stores/usePlaybackStore');
const { useAudioSettingsStore } = await import('@/stores/useAudioSettingsStore');
const { useStatusMessageStore } = await import('@/stores/useStatusMessageStore');
const { useSearchNavigationStore } = await import('@/stores/useSearchNavigationStore');
const { makeSongCurrent } = await import('@/components/app/playback/currentSong');

const onlineSong = (id: string, unavailable = false): UnifiedSong => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: `ar-${id}`, name: `Artist ${id}` }],
    album: { id: `al-${id}`, name: `Album ${id}` },
    durationMs: 200_000,
    sourceRef: { kind: 'online', providerId: 'bodian', mediaId: id },
    ...(unavailable ? { availability: { state: 'unavailable' as const, reason: 'taken-down' as const } } : {}),
});

const idsOf = (queue: readonly { id: unknown }[]) => queue.map(item => item.id);

type MountedStageMocks = {
    completeStageExternalPlayRequest: ReturnType<typeof vi.fn>;
    completeStagePlayerQueueRequest: ReturnType<typeof vi.fn>;
    triggerQueueRequest: (request: StagePlayerQueueRequest) => void;
};

let stageQueueListener: ((request: StagePlayerQueueRequest) => void) | null = null;
let stageMocks: MountedStageMocks;

const setTimeoutMock = vi.fn(() => 101);
const setIntervalMock = vi.fn(() => 202);
const clearTimeoutMock = vi.fn();
const clearIntervalMock = vi.fn();

beforeEach(() => {
    effectCleanups = [];
    stageQueueListener = null;
    vi.clearAllMocks();
    isSongUnavailableMock.mockImplementation((song: UnifiedSong) => (
        (song as UnifiedSong & { availability?: { state: string } }).availability?.state === 'unavailable'
    ));
    loadOnlineSongAudioMock.mockImplementation(async (song: UnifiedSong) => ({
        kind: 'ok',
        audioSrc: `https://audio.example/${String(song.id)}.mp3`,
        fetchedAt: 1000,
    }));
    loadOnlineSongLyricsMock.mockImplementation(async (_song: unknown, _prefetched: unknown, _userId: unknown, callbacks: { onDone?: () => void }) => {
        callbacks.onDone?.();
    });

    const completeStageExternalPlayRequest = vi.fn(async () => true);
    const completeStagePlayerQueueRequest = vi.fn(async () => true);
    stageMocks = {
        completeStageExternalPlayRequest,
        completeStagePlayerQueueRequest,
        triggerQueueRequest: (request: StagePlayerQueueRequest) => {
            stageQueueListener?.(request);
        },
    };

    vi.stubGlobal('window', {
        setTimeout: setTimeoutMock,
        setInterval: setIntervalMock,
        clearTimeout: clearTimeoutMock,
        clearInterval: clearIntervalMock,
        history: { state: null },
        electron: {
            completeStageExternalPlayRequest,
            completeStagePlayerQueueRequest,
            onStagePlayerQueueRequest: (listener: (request: StagePlayerQueueRequest) => void) => {
                stageQueueListener = listener;
                return () => {
                    stageQueueListener = null;
                };
            },
        },
    });

    useAudioSettingsStore.setState({
        queueAddBehavior: 'append',
        shuffleRoundNoRepeat: false,
        loopMode: 'all',
    });
    usePlaybackStore.setState({
        activePlaybackContext: 'main',
        currentSong: null,
        playQueue: [],
        isFmMode: false,
        playerState: PlayerState.IDLE,
    });
    useStatusMessageStore.setState({ message: null });
    useSearchNavigationStore.setState({
        searchQuery: '',
        submittedQuery: '',
        searchSourceTab: 'netease',
        searchReturnView: 'home',
    });
});

afterEach(() => {
    for (const cleanup of effectCleanups) {
        cleanup();
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function useMountedController(overrides: Partial<Parameters<typeof usePlaybackQueueController>[0]> = {}) {
    const persistLastPlaybackCache = vi.fn(async () => undefined);
    const navigateToPlaybackView = vi.fn();
    const navigateToSearch = vi.fn();
    const onAddLocalSongToQueue = vi.fn();
    const onAddNavidromeSongsToQueue = vi.fn();
    const submitSearch = vi.fn(async () => true);
    const loadMoreSearchResults = vi.fn(async () => undefined);
    const controller = usePlaybackQueueController({
        isNowPlayingStageActive: false,
        shouldNavigateToPlayerOnTrackChange: true,
        localSongs: [],
        localPlaylists: [],
        localLibraryCatalog: { entities: [], assignments: [] },
        setLyrics: vi.fn(),
        setIsLyricsLoading: vi.fn(),
        navigateToPlaybackView,
        navigateToSearch,
        persistLastPlaybackCache,
        restoreCachedThemeForSong: vi.fn(async () => undefined),
        interruptStagePlaybackForMainTransition: vi.fn(),
        onPlayLocalSong: vi.fn(async () => undefined),
        onPlayNavidromeSong: vi.fn(async () => undefined),
        onAddLocalSongToQueue,
        onAddNavidromeSongsToQueue,
        searchDeps: {
            submitSearch,
            loadMoreSearchResults,
        },
        audioRef: { current: null },
        blobUrlRef: { current: null },
        shouldAutoPlayRef: { current: true },
        mainPlaybackSnapshotRef: { current: null },
        playbackAutoSkipCountRef: { current: 0 },
        pendingResumeTimeRef: { current: null },
        currentOnlineAudioUrlFetchedAtRef: { current: null },
        lastAudioRecoverySourceRef: { current: null },
        ...overrides,
    });
    return {
        controller,
        persistLastPlaybackCache,
        navigateToPlaybackView,
        navigateToSearch,
        onAddLocalSongToQueue,
        onAddNavidromeSongsToQueue,
        submitSearch,
        loadMoreSearchResults,
    };
}

describe('usePlaybackQueueController uncovered exports', () => {
    it('clearPendingUnavailableSkip clears active countdown timeout and interval', () => {
        const [a, b] = [onlineSong('a'), onlineSong('b')];
        makeSongCurrent(a);
        usePlaybackStore.setState({ playQueue: [a, b], playerState: PlayerState.PLAYING });
        const { controller } = useMountedController();

        controller.skipAfterPlaybackFailure();
        expect(setTimeoutMock).toHaveBeenCalledTimes(1);
        expect(setIntervalMock).toHaveBeenCalledTimes(1);

        controller.clearPendingUnavailableSkip();
        expect(clearTimeoutMock).toHaveBeenCalledWith(101);
        expect(clearIntervalMock).toHaveBeenCalledWith(202);
    });

    it('addOnlineSongsToQueue filters unavailable tracks, respects suppressToast, and returns affectedCount', () => {
        const [now, ok1, bad, ok2] = [onlineSong('now'), onlineSong('ok1'), onlineSong('bad', true), onlineSong('ok2')];
        usePlaybackStore.setState({ currentSong: now, playQueue: [now] });
        const { controller, persistLastPlaybackCache } = useMountedController();

        const addedCount = controller.addOnlineSongsToQueue([ok1, bad, ok2], { suppressToast: true });
        expect(addedCount).toBe(2);
        expect(idsOf(usePlaybackStore.getState().playQueue)).toEqual(['now', 'ok1', 'ok2']);
        expect(useStatusMessageStore.getState().message).toBeNull();
        expect(persistLastPlaybackCache).toHaveBeenCalledTimes(1);

        const nextCount = controller.addOnlineSongsToQueue([onlineSong('ok3')]);
        expect(nextCount).toBe(1);
        expect(useStatusMessageStore.getState().message?.text).toBe('status.added_to_play_queue');
    });

    it('playOnlineQueueFromStart plays first playable song or shows error when none are playable', async () => {
        const [bad, good] = [onlineSong('bad', true), onlineSong('good')];
        const { controller } = useMountedController();

        controller.playOnlineQueueFromStart([bad]);
        expect(useStatusMessageStore.getState().message).toMatchObject({ type: 'error', text: 'status.noPlayableSongs' });

        controller.playOnlineQueueFromStart([bad, good]);
        await vi.waitFor(() => {
            expect(usePlaybackStore.getState().currentSong?.id).toBe('good');
        });
        expect(idsOf(usePlaybackStore.getState().playQueue)).toEqual(['bad', 'good']);
    });

    it('playOnlineQueueShuffled shuffles tracks and starts playback in both standard and round modes', async () => {
        const songs = [onlineSong('s1'), onlineSong('s2'), onlineSong('s3')];
        const { controller } = useMountedController();

        controller.playOnlineQueueShuffled(songs);
        await vi.waitFor(() => {
            expect(usePlaybackStore.getState().playQueue).toHaveLength(3);
        });
        expect(new Set(idsOf(usePlaybackStore.getState().playQueue))).toEqual(new Set(['s1', 's2', 's3']));

        useAudioSettingsStore.setState({ shuffleRoundNoRepeat: true });
        controller.playOnlineQueueShuffled(songs);
        await vi.waitFor(() => {
            expect(usePlaybackStore.getState().currentSong).not.toBeNull();
        });
        expect(new Set(idsOf(usePlaybackStore.getState().playQueue))).toEqual(new Set(['s1', 's2', 's3']));
    });

    it('handleQueueAddAndPlay inserts according to queueAddBehavior and plays the song', async () => {
        const [a, b, c] = [onlineSong('a'), onlineSong('b'), onlineSong('c')];
        useAudioSettingsStore.setState({ queueAddBehavior: 'next' });
        usePlaybackStore.setState({ currentSong: a, playQueue: [a, b] });
        const { controller } = useMountedController();

        controller.handleQueueAddAndPlay(c);
        await vi.waitFor(() => {
            expect(usePlaybackStore.getState().currentSong?.id).toBe('c');
        });
        expect(idsOf(usePlaybackStore.getState().playQueue)).toEqual(['a', 'c', 'b']);
    });

    it('handleSearchOverlaySubmit and handleSearchLoadMore coordinate searchDeps and navigation', async () => {
        const { controller, submitSearch, loadMoreSearchResults, navigateToSearch } = useMountedController();

        await controller.handleSearchOverlaySubmit();
        expect(submitSearch).not.toHaveBeenCalled();

        useSearchNavigationStore.setState({
            searchQuery: '  hello world  ',
            searchSourceTab: 'qq',
            searchReturnView: 'player',
        });
        (window.history as { state: unknown }).state = { search: true };

        await controller.handleSearchOverlaySubmit();
        expect(submitSearch).toHaveBeenCalledWith(expect.objectContaining({
            query: 'hello world',
            sourceTab: 'qq',
            returnView: 'player',
        }));
        expect(navigateToSearch).toHaveBeenCalledWith({
            query: 'hello world',
            sourceTab: 'qq',
            replace: true,
            returnView: 'player',
        });

        await controller.handleSearchLoadMore();
        expect(loadMoreSearchResults).toHaveBeenCalledTimes(1);
    });

    it('handleSearchResultPlay and handleSearchResultAddToQueue route available, local, Navidrome, and online tracks', async () => {
        const localSongRecord = {
            id: 'local-1',
            title: 'Local Track',
            artist: 'Local Artist',
            album: 'Local Album',
            duration: 180,
            filePath: '/music/local.mp3',
            addedAt: 1,
        } as unknown as LocalSong;
        const localUnified: UnifiedSong = {
            id: 'local:local-1',
            name: 'Local Track',
            artists: [],
            album: { id: '', name: '' },
            durationMs: 180_000,
            isLocal: true,
            sourceRef: { kind: 'local', mediaId: 'local-1' },
            localRef: { songId: 'local-1' },
        };
        const navidromeCarrier: NavidromeSong = {
            id: 'nav-1',
            name: 'Nav Track',
            artists: [],
            album: { id: '', name: '' },
            isNavidrome: true,
            navidromeData: { id: 'nav-1', title: 'Nav Track' },
        } as unknown as NavidromeSong;
        const navidromeUnified: UnifiedSong = {
            id: 'navidrome:nav-1',
            name: 'Nav Track',
            artists: [],
            album: { id: '', name: '' },
            durationMs: 210_000,
            isNavidrome: true,
            sourceRef: { kind: 'navidrome', mediaId: 'nav-1' },
            navidromeData: navidromeCarrier,
        } as unknown as UnifiedSong;
        const unavailableTrack = onlineSong('gone', true);
        const playableTrack = onlineSong('ok-search');

        const { controller, onAddLocalSongToQueue, onAddNavidromeSongsToQueue } = useMountedController({
            localSongs: [localSongRecord],
        });

        controller.handleSearchResultPlay(unavailableTrack);
        expect(usePlaybackStore.getState().currentSong).toBeNull();

        controller.handleSearchResultPlay(playableTrack);
        await vi.waitFor(() => {
            expect(usePlaybackStore.getState().currentSong?.id).toBe('ok-search');
        });

        controller.handleSearchResultAddToQueue(localUnified);
        expect(onAddLocalSongToQueue).toHaveBeenCalledWith(localSongRecord);

        controller.handleSearchResultAddToQueue(navidromeUnified);
        expect(onAddNavidromeSongsToQueue).toHaveBeenCalledWith([navidromeCarrier]);

        controller.handleSearchResultAddToQueue(onlineSong('queued-search'));
        expect(idsOf(usePlaybackStore.getState().playQueue)).toContain('queued-search');
    });

    it('shuffleQueue keeps current song pinned first and respects stage/FM guards', () => {
        const [a, b, c] = [onlineSong('a'), onlineSong('b'), onlineSong('c')];
        usePlaybackStore.setState({ currentSong: a, playQueue: [a, b, c], isFmMode: false });

        const { controller } = useMountedController();
        controller.shuffleQueue();
        const shuffled = usePlaybackStore.getState().playQueue;
        expect(shuffled[0].id).toBe('a');
        expect(new Set(idsOf(shuffled))).toEqual(new Set(['a', 'b', 'c']));
        expect(invalidateAndRefetchMock).toHaveBeenCalledTimes(1);
        expect(useStatusMessageStore.getState().message?.text).toBe('status.queueShuffled');

        invalidateAndRefetchMock.mockClear();
        usePlaybackStore.setState({ isFmMode: true });
        const fmController = useMountedController().controller;
        fmController.shuffleQueue();
        expect(invalidateAndRefetchMock).not.toHaveBeenCalled();
    });

    it('clearQueue empties playQueue, persists cache, and no-ops when stage active or empty', () => {
        const [a, b] = [onlineSong('a'), onlineSong('b')];
        usePlaybackStore.setState({ currentSong: a, playQueue: [a, b] });

        const stageMounted = useMountedController({ isNowPlayingStageActive: true });
        stageMounted.controller.clearQueue();
        expect(usePlaybackStore.getState().playQueue).toHaveLength(2);

        const mainMounted = useMountedController();
        mainMounted.controller.clearQueue();
        expect(usePlaybackStore.getState().playQueue).toEqual([]);
        expect(mainMounted.persistLastPlaybackCache).toHaveBeenCalledWith(a, []);
        expect(useStatusMessageStore.getState().message?.text).toBe('status.queueCleared');
    });

    it('handles Stage external play and queue IPC requests with typed diffs and snapshots', async () => {
        const [a, b, c] = [onlineSong('a'), onlineSong('b'), onlineSong('c')];
        usePlaybackStore.setState({ currentSong: a, playQueue: [a, b], activePlaybackContext: 'main' });
        getSongDetailMock.mockResolvedValue(c);

        const { controller } = useMountedController();
        await controller.handleStageExternalPlayRequest({
            requestId: 'ext-1',
            providerId: 'bodian',
            songId: 'c',
            appendToQueue: true,
        });
        expect(stageMocks.completeStageExternalPlayRequest).toHaveBeenCalledWith(expect.objectContaining({
            requestId: 'ext-1',
            ok: true,
            result: expect.objectContaining({
                changed: true,
                affectedCount: 1,
                diff: expect.objectContaining({
                    ops: [expect.objectContaining({ op: 'insert', index: 2 })],
                }),
            }),
        }));

        usePlaybackStore.setState({ currentSong: a, playQueue: [a, b, c], activePlaybackContext: 'main' });
        useMountedController();
        stageMocks.triggerQueueRequest({ requestId: 'q-move', action: 'move', fromIndex: 2, toIndex: 1 });
        await vi.waitFor(() => {
            expect(stageMocks.completeStagePlayerQueueRequest).toHaveBeenCalledWith(expect.objectContaining({
                requestId: 'q-move',
                ok: true,
                result: expect.objectContaining({
                    diff: { ops: [{ op: 'move', from: 2, to: 1 }] },
                }),
            }));
        });
        expect(idsOf(usePlaybackStore.getState().playQueue)).toEqual(['a', 'c', 'b']);
        expect(refreshPrefetchAfterQueueEditMock).toHaveBeenCalledTimes(1);

        stageMocks.completeStagePlayerQueueRequest.mockClear();
        useMountedController();
        stageMocks.triggerQueueRequest({ requestId: 'q-clear', action: 'clear' });
        await vi.waitFor(() => {
            expect(stageMocks.completeStagePlayerQueueRequest).toHaveBeenCalledWith(expect.objectContaining({
                requestId: 'q-clear',
                ok: true,
                result: expect.objectContaining({
                    diff: { ops: [], requiresReload: true },
                }),
            }));
        });
        expect(idsOf(usePlaybackStore.getState().playQueue)).toEqual(['a']);
    });

    it('persists shuffled queue in default shuffle mode (shuffleRoundNoRepeat=false) with currentSong pinned first', () => {
        const [a, b, c, d] = [onlineSong('a'), onlineSong('b'), onlineSong('c'), onlineSong('d')];
        useAudioSettingsStore.setState({ shuffleRoundNoRepeat: false });
        usePlaybackStore.setState({
            activePlaybackContext: 'main',
            currentSong: a,
            playQueue: [a, b, c, d],
            isFmMode: false,
        });
        vi.spyOn(Math, 'random').mockReturnValue(0);

        const { controller, persistLastPlaybackCache } = useMountedController();
        controller.shuffleQueue();

        const nextQueue = usePlaybackStore.getState().playQueue;
        expect(nextQueue[0]).toEqual(a);
        expect(idsOf(nextQueue).slice().sort()).toEqual(['a', 'b', 'c', 'd']);
        expect(persistLastPlaybackCache).toHaveBeenCalledTimes(1);
        expect(persistLastPlaybackCache).toHaveBeenCalledWith(a, nextQueue);
        expect(invalidateAndRefetchMock).toHaveBeenCalledWith(a, nextQueue, expect.anything(), undefined);
    });

    it('persists shuffled queue safely when currentSong is null in default shuffle mode', () => {
        const [a, b, c] = [onlineSong('a'), onlineSong('b'), onlineSong('c')];
        useAudioSettingsStore.setState({ shuffleRoundNoRepeat: false });
        usePlaybackStore.setState({
            activePlaybackContext: 'main',
            currentSong: null,
            playQueue: [a, b, c],
            isFmMode: false,
        });
        vi.spyOn(Math, 'random').mockReturnValue(0);

        const { controller, persistLastPlaybackCache } = useMountedController();
        controller.shuffleQueue();

        const nextQueue = usePlaybackStore.getState().playQueue;
        expect(idsOf(nextQueue).slice().sort()).toEqual(['a', 'b', 'c']);
        expect(persistLastPlaybackCache).toHaveBeenCalledTimes(1);
        expect(persistLastPlaybackCache).toHaveBeenCalledWith(null, nextQueue);
    });
});
