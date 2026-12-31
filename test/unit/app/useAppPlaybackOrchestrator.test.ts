// @vitest-environment jsdom
import { act, createElement, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { PlayerState, type LocalSong, type LyricData, type SongResult } from '@/types';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { usePlayingSongLocatorStore } from '@/stores/usePlayingSongLocatorStore';
import { currentTime } from '@/stores/motionSignals';
import type { TransportIntentMark } from '@/services/playbackFade';
import type { TransitionDisplay } from '@/services/automix/useAutomixDecks';

// test/unit/app/useAppPlaybackOrchestrator.test.ts
// 验证播放与双 Deck 编排 Hook 的播放定位器注册、本地音轨文件读取器注册、
// Automix 展示元素与时长同步以及播放失败回退切歌协调。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    registerLocalTrackFileReader: vi.fn<(reader: ((song: SongResult) => Promise<ArrayBuffer | null>) | null) => void>(),
    getLocalSongArrayBuffer: vi.fn<(song: LocalSong) => Promise<ArrayBuffer | null>>(),
    handleNavidromeMediaFailure: vi.fn<(...args: unknown[]) => Promise<void>>(),
    handleOnlineMediaFailure: vi.fn<(...args: unknown[]) => Promise<void>>(),
    lastOnActiveDeckFatalError: null as ((element: HTMLAudioElement, failedSrc: string, hlsError?: unknown) => void) | null,
    handleTranscodeFallback: vi.fn<(el: HTMLAudioElement) => boolean>(),
    skipAfterPlaybackFailure: vi.fn(),
    handleNextTrack: vi.fn<(...args: unknown[]) => Promise<void>>(),
    handlePrevTrack: vi.fn(),
    playSong: vi.fn<(...args: unknown[]) => Promise<void>>(),
    handleTailEnded: vi.fn(),
    isActiveDeck: vi.fn<(el: HTMLAudioElement) => boolean>(),
    getDisplayElement: vi.fn<() => HTMLAudioElement | null>(),
    deckSrc: vi.fn<(deck: 'A' | 'B') => string | undefined>(),
    getDeckElement: vi.fn<(deck: 'A' | 'B') => HTMLAudioElement | null>(),
    registerDeckA: vi.fn(),
    registerDeckB: vi.fn(),
    localSongs: [] as LocalSong[],
    isHifiRoute: vi.fn<() => boolean>(),
    captureTransportIntentMark: vi.fn<() => TransportIntentMark>(),
    consumeProgrammaticPause: vi.fn<(el: HTMLAudioElement) => boolean>(),
    getLastExplicitPauseIntentAt: vi.fn<() => number>(),
    wasExplicitlyPausedSince: vi.fn<(mark: TransportIntentMark) => boolean>(),
    cancelPendingPause: vi.fn<() => boolean>(),
    isFadingOut: vi.fn<() => boolean>(),
    flushFade: vi.fn(),
    clearTransientInterruptionResume: vi.fn(),
    isExternalTransientInterruptionActive: vi.fn<() => boolean>(),
    markTransientInterruptionPause: vi.fn(),
    noteNonUserAudioPause: vi.fn<(nowMs: number) => void>(),
    hasLoopedToStart: vi.fn<(previousTime: number, nextTime: number, duration: number) => boolean>(),
    isUncacheableLocalAudioSource: vi.fn<(song: SongResult, src: string) => boolean>(),
    cacheSongAssets: vi.fn<() => Promise<void>>(),
    adoptActiveDeckSource: vi.fn<(src: string) => void>(),
    isTransitionAudible: vi.fn<() => boolean>(),
    cancelBlendKeepingTail: vi.fn<() => boolean>(),
    transitionDisplay: null as TransitionDisplay | null,
    tailSrc: null as string | null,
    suppressAutoplayRef: { current: false },
    lastPauseDuringTransition: null as (() => boolean) | null,
}));

vi.mock('@/services/analysis/trackAudio', () => ({
    registerLocalTrackFileReader: mocks.registerLocalTrackFileReader,
}));
vi.mock('@/services/localMusicService', () => ({
    getLocalSongArrayBuffer: mocks.getLocalSongArrayBuffer,
}));
vi.mock('@/components/app/playback/handleNavidromeMediaFailure', () => ({
    handleNavidromeMediaFailure: mocks.handleNavidromeMediaFailure,
}));
vi.mock('@/components/app/playback/handleOnlineMediaFailure', () => ({
    handleOnlineMediaFailure: mocks.handleOnlineMediaFailure,
}));
vi.mock('@/hooks/useTranscodeFallback', () => ({
    useTranscodeFallback: () => mocks.handleTranscodeFallback,
}));
vi.mock('@/services/hifi/hifiPlayback', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        isHifiRoute: mocks.isHifiRoute,
    };
});
vi.mock('@/services/playbackFade', () => ({
    captureTransportIntentMark: mocks.captureTransportIntentMark,
    consumeProgrammaticPause: mocks.consumeProgrammaticPause,
    getLastExplicitPauseIntentAt: mocks.getLastExplicitPauseIntentAt,
    wasExplicitlyPausedSince: mocks.wasExplicitlyPausedSince,
    playbackFade: {
        cancelPendingPause: mocks.cancelPendingPause,
        isFadingOut: mocks.isFadingOut,
        flush: mocks.flushFade,
    },
}));
vi.mock('@/services/androidAudioInterruption', () => ({
    clearTransientInterruptionResume: mocks.clearTransientInterruptionResume,
    isExternalTransientInterruptionActive: mocks.isExternalTransientInterruptionActive,
    markTransientInterruptionPause: mocks.markTransientInterruptionPause,
    noteNonUserAudioPause: mocks.noteNonUserAudioPause,
}));
vi.mock('@/services/playedTrackCache', () => ({
    hasLoopedToStart: mocks.hasLoopedToStart,
    isUncacheableLocalAudioSource: mocks.isUncacheableLocalAudioSource,
}));
vi.mock('@/services/automix/useAutomixDecks', () => ({
    useAutomixDecks: () => ({
        activeDeck: 'A' as const,
        deckSrc: mocks.deckSrc,
        getDeckElement: mocks.getDeckElement,
        registerDeckA: mocks.registerDeckA,
        registerDeckB: mocks.registerDeckB,
        isActiveDeck: mocks.isActiveDeck,
        getDisplayElement: mocks.getDisplayElement,
        handleTailEnded: mocks.handleTailEnded,
        handleActiveDeckPlaying: vi.fn(),
        checkTransitionPoint: vi.fn(),
        isTransitionAudible: mocks.isTransitionAudible,
        abortTransition: vi.fn(),
        transitionDisplay: mocks.transitionDisplay,
        tailSrc: mocks.tailSrc,
        cancelBlendKeepingTail: mocks.cancelBlendKeepingTail,
        connectDecks: vi.fn(),
        getActiveChain: vi.fn(() => null),
        suppressAutoplayRef: mocks.suppressAutoplayRef,
        autoplayHeld: false,
        getRecoveryTarget: vi.fn(() => null),
        replaceRecoverySource: vi.fn(),
        clearFailedWarmSource: vi.fn(),
    }),
}));
vi.mock('@/components/app/playback/useStagePlaybackController', () => ({
    useStagePlaybackController: () => ({
        stageStatus: null,
        setStageStatus: vi.fn(),
        stageSource: 'none' as const,
        stageActiveEntryKind: null,
        stageLyricsSession: null,
        nowPlayingConnectionStatus: 'disconnected' as const,
        nowPlayingTrack: null,
        nowPlayingLyricPayload: null,
        nowPlayingProgressMs: 0,
        nowPlayingProgressQuality: 'unavailable' as const,
        nowPlayingPaused: false,
        nowPlayingDebugInfo: {},
        isNowPlayingStageActive: false,
        isPlayerCapStageActive: false,
        getPlayerCapDisplayTime: vi.fn(() => 0),
        playerCapConnectionStatus: 'disconnected' as const,
        playerCapPlayers: [],
        mainPlaybackSnapshotRef: { current: null },
        stageLyricsClockRef: { current: { startTimeSec: 0, baseTimeSec: 0, updatedAtMs: 0, durationSec: 0, isPlaying: false } },
        syncStageLyricsClock: vi.fn(),
        getSyntheticStageLyricsTime: vi.fn(() => 0),
        syncNowPlayingClock: vi.fn(),
        getNowPlayingDisplayTime: vi.fn(() => 0),
        loadStageSessionIntoPlayback: vi.fn(),
        restoreStagePlaybackHandoff: vi.fn(),
        clearPersistedStagePlaybackCache: vi.fn(),
        openStagePlayer: vi.fn(),
        leaveStagePlayback: vi.fn(),
        interruptStagePlaybackForMainTransition: vi.fn(),
        clearStagePlaybackSession: vi.fn(),
    }),
}));
vi.mock('@/components/app/playback/start/useLibraryPlaybackController', () => ({
    useLibraryPlaybackController: () => ({
        localSongs: mocks.localSongs,
        localPlaylists: [],
        isLyricMatchOpen: false,
        openLyricMatch: vi.fn(),
        closeLyricMatch: vi.fn(),
        loadLocalSongs: vi.fn(),
        loadFoliaPlaylists: vi.fn(),
        onRefreshLocalSongs: vi.fn(),
        isFoliaSongLiked: vi.fn(() => false),
        saveCurrentQueueAsPlaylist: vi.fn(),
        addPickedSongsToOnlinePlaylist: vi.fn(),
        createOnlinePlaylistWithSongs: vi.fn(),
        addPickedSongsToNavidromePlaylist: vi.fn(),
        createNavidromePlaylistWithSongs: vi.fn(),
        loadCurrentSongLyricPreview: vi.fn(),
        handleLocalQueueAdd: vi.fn(),
        onPlayLocalSong: vi.fn(),
        onPlayNavidromeSong: vi.fn(),
        handleUpdateLocalLyrics: vi.fn(),
        handleChangeLyricsSource: vi.fn(),
        handleImportOnlineLyrics: vi.fn(),
        handleChangeOnlineLyricsSource: vi.fn(),
        handleLyricMatchComplete: vi.fn(),
        handleLyricMatchPureMusicMarkChanged: vi.fn(),
        handleToggleCurrentSongPureMusicMark: vi.fn(),
        handleNaviLyricMatchComplete: vi.fn(),
        handleOnlineLyricMatchComplete: vi.fn(),
        handleClearOnlineLyricsState: vi.fn(),
        handleAutoMatchBestLyricForCurrentSong: vi.fn(),
        handleLike: vi.fn(),
        handleToggleLocalFavorite: vi.fn(),
        handleToggleCloudLike: vi.fn(),
    }),
}));
vi.mock('@/components/app/playback/restore/useSessionRestoreController', () => ({
    useSessionRestoreController: vi.fn(),
}));
vi.mock('@/components/app/playback/start/usePlaybackQueueController', () => ({
    usePlaybackQueueController: () => ({
        pendingUnavailableReplacement: null,
        setPendingUnavailableReplacement: vi.fn(),
        clearPendingUnavailableSkip: vi.fn(),
        addOnlineSongToQueue: vi.fn(),
        addOnlineSongsToQueue: vi.fn(),
        playSong: mocks.playSong,
        playOnlineQueueFromStart: vi.fn(),
        playOnlineQueueShuffled: vi.fn(),
        handleQueueAddAndPlay: vi.fn(),
        handleSearchOverlaySubmit: vi.fn(),
        handleSearchLoadMore: vi.fn(),
        handleSearchResultPlay: vi.fn(),
        handleSearchResultAddToQueue: vi.fn(),
        handleUnavailableReplacementConfirm: vi.fn(),
        handleNextTrack: mocks.handleNextTrack,
        handlePrevTrack: mocks.handlePrevTrack,
        skipAfterPlaybackFailure: mocks.skipAfterPlaybackFailure,
        handleStageExternalPlayRequest: vi.fn(),
        shuffleQueue: vi.fn(),
        clearQueue: vi.fn(),
    }),
}));
vi.mock('@/components/app/playback/bridges/usePlaybackUiEffects', () => ({
    usePlaybackUiEffects: vi.fn(),
}));
vi.mock('@/components/app/playback/bridges/useHlsPlaybackDecks', () => ({
    useHlsPlaybackDecks: (options: {
        onActiveDeckFatalError?: (element: HTMLAudioElement, failedSrc: string, hlsError?: unknown) => void;
    }) => {
        mocks.lastOnActiveDeckFatalError = options.onActiveDeckFatalError ?? null;
        return { hlsReadyRevision: 0 };
    },
}));
vi.mock('@/components/app/playback/bridges/usePlaybackAudioBridge', () => ({
    usePlaybackAudioBridge: () => ({
        setupAudioAnalyzer: vi.fn(),
        cacheSongAssets: mocks.cacheSongAssets,
        cacheSongAssetsFor: vi.fn(() => Promise.resolve()),
        adoptActiveDeckSource: mocks.adoptActiveDeckSource,
    }),
}));
vi.mock('@/components/app/playback/bridges/usePlaybackTransportController', () => ({
    usePlaybackTransportController: (options: { pauseDuringTransition?: () => boolean }) => {
        mocks.lastPauseDuringTransition = options.pauseDuringTransition ?? null;
        return {
            resumePlayback: vi.fn(() => Promise.resolve()),
            pausePlayback: vi.fn(),
        };
    },
}));
vi.mock('@/components/app/playback/bridges/useExternalPlaybackBridge', () => ({
    useExternalPlaybackBridge: vi.fn(),
}));
vi.mock('@/components/app/playback/bridges/usePlaybackReporter', () => ({
    usePlaybackReporter: vi.fn(),
}));
vi.mock('@/components/app/playback/bridges/usePlaybackVisualizerBridge', () => ({
    usePlaybackVisualizerBridge: vi.fn(),
}));
vi.mock('@/components/app/playback/bridges/usePlaybackInteractionBridge', () => ({
    usePlaybackInteractionBridge: () => ({
        togglePlay: vi.fn(),
        toggleLoop: vi.fn(),
        handleChangeReplayGainMode: vi.fn(),
        handleContainerClick: vi.fn(),
        handleFmTrash: vi.fn(() => Promise.resolve()),
    }),
}));
vi.mock('@/components/app/playback/bridges/useLyricReadHead', () => ({
    useLyricReadHead: () => 0,
}));
vi.mock('@/components/app/home/explore/useRecentPlaysRecorder', () => ({
    useRecentPlaysRecorder: vi.fn(),
}));
vi.mock('@/hooks/useNavidromeScrobbleReporter', () => ({
    useNavidromeScrobbleReporter: vi.fn(),
}));
vi.mock('@/hooks/useMediaSessionBridge', () => ({
    useMediaSessionBridge: vi.fn(),
}));
vi.mock('@/hooks/usePersonalFmModeController', () => ({
    usePersonalFmModeController: () => ({
        personalFmSelection: null,
        personalFmSelectionLabel: '',
        isPersonalFmModeSupported: false,
        setPersonalFmSelection: vi.fn(),
    }),
}));
vi.mock('@/hooks/useSleepTimer', () => ({
    useSleepTimer: vi.fn(),
}));
vi.mock('@/hooks/useAudioOutputDevice', () => ({
    useAudioOutputDevice: () => ({
        handleAudioOutputDeviceChange: vi.fn(),
    }),
}));
vi.mock('@/hooks/useLocalLibraryCatalog', () => ({
    useLocalLibraryCatalog: () => ({ entities: [], assignments: [] }),
}));
vi.mock('@/services/stemMixer/useStemMixer', () => ({
    useStemMixer: vi.fn(),
}));
vi.mock('@/components/hifi/useWebEngineYield', () => ({
    PLAYBACK_DECK_ATTRIBUTE: 'data-playback-deck',
    useWebEngineYield: vi.fn(),
}));
vi.mock('@/components/hifi/useHifiAutomixGate', () => ({
    useHifiAutomixGate: () => false,
}));
vi.mock('@/components/app/playback/externalPlaybackGate', () => ({
    useExternalAutomixGate: () => false,
}));

import { useAppPlaybackOrchestrator } from '@/components/app/playback/useAppPlaybackOrchestrator';

describe('useAppPlaybackOrchestrator', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: ReturnType<typeof useAppPlaybackOrchestrator> | null;
    const t = ((key: string) => key) as unknown as TFunction;
    const navigateToHome = vi.fn();
    const navigateToCollection = vi.fn();
    const pushCollection = vi.fn();
    const publishStagePlayerPlaybackUpdate = vi.fn(() => Promise.resolve());
    const audioAnalysisActiveRef: RefObject<boolean> = { current: true };

    const Probe = () => {
        latest = useAppPlaybackOrchestrator({
            t,
            isDev: false,
            isElectronWindow: false,
            currentView: 'player',
            navigateToHome,
            navigateToPlayer: vi.fn(),
            navigateToPlaybackView: vi.fn(),
            navigateToSearch: vi.fn(),
            navigateToCollection,
            pushCollection,
            navigateBackFromPlayer: vi.fn(),
            getCoverUrl: () => null,
            coverUrl: null,
            restoreCachedThemeForSong: vi.fn(() => Promise.resolve('none' as const)),
            canRestoreSession: true,
            cyclePlayerChromeVisibilityMode: vi.fn(),
            publishStagePlayerPlaybackUpdate,
            audioAnalysisActiveRef,
        });
        return createElement('div', { 'data-testid': 'deck-host' }, latest.audioElement);
    };

    beforeEach(() => {
        latest = null;
        mocks.localSongs = [];
        mocks.registerLocalTrackFileReader.mockReset();
        mocks.getLocalSongArrayBuffer.mockReset().mockResolvedValue(new ArrayBuffer(8));
        mocks.handleNavidromeMediaFailure.mockReset().mockResolvedValue(undefined);
        mocks.handleOnlineMediaFailure.mockReset().mockResolvedValue(undefined);
        mocks.lastOnActiveDeckFatalError = null;
        mocks.handleTranscodeFallback.mockReset().mockReturnValue(false);
        mocks.skipAfterPlaybackFailure.mockReset();
        mocks.handleNextTrack.mockReset().mockResolvedValue(undefined);
        mocks.handleTailEnded.mockReset();
        mocks.isActiveDeck.mockReset().mockReturnValue(true);
        mocks.getDisplayElement.mockReset().mockReturnValue(null);
        mocks.deckSrc.mockReset().mockReturnValue(undefined);
        mocks.getDeckElement.mockReset().mockReturnValue(null);
        mocks.registerDeckA.mockReset();
        mocks.registerDeckB.mockReset();
        mocks.isHifiRoute.mockReset().mockReturnValue(false);
        mocks.captureTransportIntentMark.mockReset().mockReturnValue({ explicitPauseSeq: 1 } as unknown as TransportIntentMark);
        mocks.consumeProgrammaticPause.mockReset().mockReturnValue(false);
        mocks.getLastExplicitPauseIntentAt.mockReset().mockReturnValue(0);
        mocks.wasExplicitlyPausedSince.mockReset().mockReturnValue(false);
        mocks.cancelPendingPause.mockReset().mockReturnValue(false);
        mocks.isFadingOut.mockReset().mockReturnValue(false);
        mocks.flushFade.mockReset();
        mocks.clearTransientInterruptionResume.mockReset();
        mocks.isExternalTransientInterruptionActive.mockReset().mockReturnValue(false);
        mocks.markTransientInterruptionPause.mockReset();
        mocks.noteNonUserAudioPause.mockReset();
        mocks.hasLoopedToStart.mockReset().mockReturnValue(false);
        mocks.isUncacheableLocalAudioSource.mockReset().mockReturnValue(false);
        mocks.cacheSongAssets.mockReset().mockResolvedValue(undefined);
        mocks.adoptActiveDeckSource.mockReset();
        mocks.isTransitionAudible.mockReset().mockReturnValue(false);
        mocks.cancelBlendKeepingTail.mockReset().mockReturnValue(false);
        mocks.transitionDisplay = null;
        mocks.tailSrc = null;
        mocks.suppressAutoplayRef = { current: false };
        mocks.lastPauseDuringTransition = null;
        navigateToHome.mockReset();
        navigateToCollection.mockReset();
        pushCollection.mockReset();
        publishStagePlayerPlaybackUpdate.mockReset().mockResolvedValue(undefined);

        currentTime.set(0);
        useAudioSettingsStore.setState({ loopMode: 'all' });
        usePlaybackStore.setState({
            currentSong: null,
            audioSrc: null,
            lyrics: null,
            cachedCoverUrl: null,
            duration: 0,
            playerState: PlayerState.IDLE,
            playQueue: [],
            transitionDisplay: null,
            playbackRoute: 'web',
            isFmMode: false,
        });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        vi.useRealTimers();
        act(() => {
            root.unmount();
        });
        container.remove();
        usePlayingSongLocatorStore.getState().setNavigator(null);
        useAudioSettingsStore.setState({ loopMode: 'all' });
        usePlaybackStore.setState({
            currentSong: null,
            audioSrc: null,
            lyrics: null,
            cachedCoverUrl: null,
            duration: 0,
            playerState: PlayerState.IDLE,
            playQueue: [],
            transitionDisplay: null,
            playbackRoute: 'web',
            isFmMode: false,
        });
        vi.restoreAllMocks();
    });

    it('registers playing song locator and local track file reader on mount and clears both on unmount', async () => {
        const localSong = { id: 'local-1', name: 'Local Track' } as unknown as LocalSong;
        mocks.localSongs = [localSong];

        act(() => {
            root.render(createElement(Probe));
        });

        expect(usePlayingSongLocatorStore.getState().navigator).not.toBeNull();
        expect(mocks.registerLocalTrackFileReader).toHaveBeenCalledWith(expect.any(Function));

        const reader = mocks.registerLocalTrackFileReader.mock.calls[0][0];
        expect(reader).toBeTypeOf('function');
        const onlineResult = await reader?.({ id: 'online-1', name: 'Online' } as unknown as SongResult);
        expect(onlineResult).toBeNull();

        const localPlaybackSong = {
            id: 'local:local-1',
            name: 'Local Track',
            isLocal: true,
            localRef: { songId: 'local-1' },
        } as unknown as SongResult;
        const localBytes = await reader?.(localPlaybackSong);
        expect(localBytes).toBeInstanceOf(ArrayBuffer);
        expect(mocks.getLocalSongArrayBuffer).toHaveBeenCalledWith(localSong);

        act(() => {
            root.unmount();
        });

        expect(usePlayingSongLocatorStore.getState().navigator).toBeNull();
        expect(mocks.registerLocalTrackFileReader).toHaveBeenLastCalledWith(null);
    });

    it('renders both audio decks and routes online vs non-online playback errors to appropriate fallbacks', () => {
        const onlineSong = {
            id: 'netease:100',
            name: 'Online Track',
            source: 'netease',
        } as unknown as SongResult;
        mocks.deckSrc.mockImplementation(deck => (deck === 'A' ? 'https://cdn.example/song.mp3' : undefined));
        usePlaybackStore.setState({
            currentSong: onlineSong,
            audioSrc: 'https://cdn.example/song.mp3',
            playerState: PlayerState.PLAYING,
        });

        act(() => {
            root.render(createElement(Probe));
        });

        const deckA = container.querySelector('audio[data-playback-deck="A"]') as HTMLAudioElement | null;
        const deckB = container.querySelector('audio[data-playback-deck="B"]') as HTMLAudioElement | null;
        expect(deckA).not.toBeNull();
        expect(deckB).not.toBeNull();

        // Online song error -> handleOnlineMediaFailure
        act(() => {
            deckA?.dispatchEvent(new Event('error'));
        });
        expect(mocks.handleOnlineMediaFailure).toHaveBeenCalledTimes(1);
        expect(mocks.skipAfterPlaybackFailure).not.toHaveBeenCalled();

        // Navidrome song error -> handleNavidromeMediaFailure (both <audio> error and HLS fatal error)
        mocks.handleOnlineMediaFailure.mockClear();
        const naviSong = {
            id: 'navidrome:42',
            name: 'Navi Track',
            isNavidrome: true,
        } as unknown as SongResult;
        act(() => {
            usePlaybackStore.setState({ currentSong: naviSong });
        });
        act(() => {
            deckA?.dispatchEvent(new Event('error'));
        });
        expect(mocks.handleOnlineMediaFailure).not.toHaveBeenCalled();
        expect(mocks.handleNavidromeMediaFailure).toHaveBeenCalledTimes(1);
        expect(mocks.skipAfterPlaybackFailure).not.toHaveBeenCalled();

        mocks.handleNavidromeMediaFailure.mockClear();
        act(() => {
            mocks.lastOnActiveDeckFatalError?.(
                deckA!,
                'https://navidrome.example/rest/stream?id=42',
                { type: 'networkError', details: 'fragLoadError', fatal: true, resumeTimeSec: 48 },
            );
        });
        expect(mocks.handleNavidromeMediaFailure).toHaveBeenCalledTimes(1);
        expect(mocks.skipAfterPlaybackFailure).not.toHaveBeenCalled();

        // Local song error -> keeps existing skipAfterPlaybackFailure fallback
        mocks.handleNavidromeMediaFailure.mockClear();
        const localSong = {
            id: 'local:9',
            name: 'Local Track',
            isLocal: true,
            localRef: { songId: '9' },
        } as unknown as SongResult;
        act(() => {
            usePlaybackStore.setState({ currentSong: localSong });
        });
        act(() => {
            deckA?.dispatchEvent(new Event('error'));
        });
        expect(mocks.handleOnlineMediaFailure).not.toHaveBeenCalled();
        expect(mocks.handleNavidromeMediaFailure).not.toHaveBeenCalled();
        expect(mocks.skipAfterPlaybackFailure).toHaveBeenCalledTimes(1);

        // Tail (inactive) deck error -> automix.handleTailEnded
        mocks.skipAfterPlaybackFailure.mockClear();
        mocks.isActiveDeck.mockReturnValue(false);
        act(() => {
            deckB?.dispatchEvent(new Event('error'));
        });
        expect(mocks.handleTailEnded).toHaveBeenCalledTimes(1);
        expect(mocks.skipAfterPlaybackFailure).not.toHaveBeenCalled();
    });

    it('syncs warmed active deck duration and Automix display element currentTime', () => {
        const fakeAudio = document.createElement('audio');
        Object.defineProperty(fakeAudio, 'currentSrc', { value: 'https://cdn.example/warmed.mp3', configurable: true });
        Object.defineProperty(fakeAudio, 'duration', { value: 215.5, configurable: true });
        Object.defineProperty(fakeAudio, 'currentTime', { value: 42.25, configurable: true });
        mocks.getDisplayElement.mockReturnValue(fakeAudio);

        act(() => {
            root.render(createElement(Probe));
        });

        expect(latest).not.toBeNull();
        if (latest) {
            latest.runtimeRefs.audioRef.current = fakeAudio;
        }

        act(() => {
            usePlaybackStore.setState({
                audioSrc: 'https://cdn.example/warmed.mp3',
                transitionDisplay: {
                    song: { id: 's1', name: 'S1' } as unknown as SongResult,
                    lyrics: null,
                    coverUrl: null,
                    duration: 215.5,
                },
            });
        });

        expect(usePlaybackStore.getState().duration).toBeCloseTo(215.5, 4);
        expect(currentTime.get()).toBeCloseTo(42.25, 4);
    });

    describe('onPause attribution and guards', () => {
        const renderDeckA = () => {
            usePlaybackStore.setState({ playerState: PlayerState.PLAYING });
            act(() => {
                root.render(createElement(Probe));
            });
            const deckA = container.querySelector('audio[data-playback-deck="A"]') as HTMLAudioElement | null;
            if (!deckA) throw new Error('expected deck A audio element');
            return deckA;
        };

        it('returns early on programmatic pause, HiFi route, inactive deck, audio error, or ended state', () => {
            const deckA = renderDeckA();

            // Programmatic pause
            mocks.consumeProgrammaticPause.mockReturnValueOnce(true);
            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
            expect(mocks.clearTransientInterruptionResume).not.toHaveBeenCalled();
            expect(mocks.noteNonUserAudioPause).not.toHaveBeenCalled();

            // HiFi route
            mocks.isHifiRoute.mockReturnValueOnce(true);
            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);

            // Inactive deck
            mocks.isActiveDeck.mockReturnValueOnce(false);
            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);

            // Audio element error
            Object.defineProperty(deckA, 'error', { value: { code: 3 }, configurable: true });
            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
            Object.defineProperty(deckA, 'error', { value: null, configurable: true });

            // Audio element ended
            Object.defineProperty(deckA, 'ended', { value: true, configurable: true });
            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
            expect(mocks.noteNonUserAudioPause).not.toHaveBeenCalled();
        });

        it('attributes explicit pause via playing intent mark and 1500ms window using fake timers', () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-06-01T00:00:10.000Z'));
            const deckA = renderDeckA();

            // No playing intent mark yet: explicit pause within 1,500ms window
            const nowMs = Date.now();
            mocks.getLastExplicitPauseIntentAt.mockReturnValue(nowMs - 1_500);
            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(mocks.clearTransientInterruptionResume).toHaveBeenCalledTimes(1);
            expect(mocks.markTransientInterruptionPause).not.toHaveBeenCalled();
            expect(mocks.noteNonUserAudioPause).not.toHaveBeenCalled();
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

            // With playing intent mark from onPlay and wasExplicitlyPausedSince === true
            mocks.clearTransientInterruptionResume.mockClear();
            const mark = { explicitPauseSeq: 7 } as unknown as TransportIntentMark;
            mocks.captureTransportIntentMark.mockReturnValue(mark);
            mocks.wasExplicitlyPausedSince.mockReturnValue(true);
            act(() => {
                deckA.dispatchEvent(new Event('play'));
            });
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);

            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(mocks.wasExplicitlyPausedSince).toHaveBeenCalledWith(mark);
            expect(mocks.clearTransientInterruptionResume).toHaveBeenCalledTimes(1);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        });

        it('routes non-explicit pause beyond 1500ms to transient interruption or non-user pause', () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-06-01T00:00:20.000Z'));
            const deckA = renderDeckA();

            // Beyond 1,500ms window with active external transient interruption
            mocks.getLastExplicitPauseIntentAt.mockReturnValue(Date.now() - 1_501);
            mocks.isExternalTransientInterruptionActive.mockReturnValue(true);
            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(mocks.markTransientInterruptionPause).toHaveBeenCalledTimes(1);
            expect(mocks.noteNonUserAudioPause).not.toHaveBeenCalled();
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

            // Beyond 1,500ms window without transient interruption -> noteNonUserAudioPause(nowMs)
            mocks.markTransientInterruptionPause.mockClear();
            mocks.isExternalTransientInterruptionActive.mockReturnValue(false);
            act(() => {
                usePlaybackStore.setState({ playerState: PlayerState.PLAYING });
            });
            const expectedNow = Date.now() + 500;
            vi.setSystemTime(expectedNow);

            act(() => {
                deckA.dispatchEvent(new Event('pause'));
            });
            expect(mocks.noteNonUserAudioPause).toHaveBeenCalledWith(expectedNow);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        });
    });

    describe('local tail MEDIA_ERR_DECODE fallback', () => {
        const localSong = {
            id: 'local:tail-1',
            name: 'Local Tail Track',
            isLocal: true,
            localRef: { songId: 'tail-1' },
        } as unknown as SongResult;

        const setupLocalDeck = (options: {
            duration: number;
            currentTimeSec: number;
            loopMode?: 'all' | 'one';
            playImpl?: () => Promise<void>;
        }) => {
            useAudioSettingsStore.setState({ loopMode: options.loopMode ?? 'all' });
            usePlaybackStore.setState({
                currentSong: localSong,
                audioSrc: 'blob:local-tail-1',
                duration: options.duration,
                playerState: PlayerState.PLAYING,
            });
            act(() => {
                root.render(createElement(Probe));
            });
            const deckA = container.querySelector('audio[data-playback-deck="A"]') as HTMLAudioElement | null;
            if (!deckA) throw new Error('expected deck A audio element');
            Object.defineProperty(deckA, 'error', { value: { code: 3 }, configurable: true });
            Object.defineProperty(deckA, 'duration', { value: options.duration, configurable: true });
            let currentTimeVal = options.currentTimeSec;
            Object.defineProperty(deckA, 'currentTime', {
                get: () => currentTimeVal,
                set: (v: number) => { currentTimeVal = v; },
                configurable: true,
            });
            const loadSpy = vi.spyOn(deckA, 'load').mockImplementation(() => undefined);
            const playSpy = vi.spyOn(deckA, 'play').mockImplementation(options.playImpl ?? (() => Promise.resolve()));
            return { deckA, loadSpy, playSpy };
        };

        it('advances to next track when local tail decode error is within 3s tolerance and not looping one', () => {
            const { deckA } = setupLocalDeck({ duration: 180, currentTimeSec: 177.5, loopMode: 'all' });

            act(() => {
                deckA.dispatchEvent(new Event('error'));
            });

            expect(currentTime.get()).toBe(180);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.IDLE);
            expect(mocks.handleNextTrack).toHaveBeenCalledWith({
                allowStopOnMissing: true,
                playedToEnd: true,
                shouldNavigateToPlayer: false,
            });
            expect(mocks.handleTranscodeFallback).not.toHaveBeenCalled();
            expect(mocks.skipAfterPlaybackFailure).not.toHaveBeenCalled();
        });

        it('replays from 0 in loop-one mode and falls back to PAUSED if play() rejects', async () => {
            const { deckA, loadSpy, playSpy } = setupLocalDeck({
                duration: 180,
                currentTimeSec: 178,
                loopMode: 'one',
                playImpl: () => Promise.reject(new Error('autoplay blocked')),
            });

            await act(async () => {
                deckA.dispatchEvent(new Event('error'));
                await Promise.resolve();
            });

            expect(deckA.currentTime).toBe(0);
            expect(loadSpy).toHaveBeenCalledTimes(1);
            expect(playSpy).toHaveBeenCalledTimes(1);
            expect(mocks.handleNextTrack).not.toHaveBeenCalled();
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        });

        it('falls through to transcode fallback and skipAfterPlaybackFailure when error exceeds 3s tolerance', () => {
            const { deckA } = setupLocalDeck({ duration: 180, currentTimeSec: 176.5, loopMode: 'all' });

            act(() => {
                deckA.dispatchEvent(new Event('error'));
            });

            expect(mocks.handleNextTrack).not.toHaveBeenCalled();
            expect(mocks.handleTranscodeFallback).toHaveBeenCalledWith(deckA);
            expect(mocks.skipAfterPlaybackFailure).toHaveBeenCalledTimes(1);
        });
    });

    describe('onTimeUpdate loop caching and onEnded gating', () => {
        const onlineSong = {
            id: 'netease:200',
            name: 'Cacheable Track',
            source: 'netease',
        } as unknown as SongResult;

        it('caches on single-loop wrap, skips stage or uncacheable local sources, and resets loop position when loop disables', () => {
            useAudioSettingsStore.setState({ loopMode: 'one' });
            usePlaybackStore.setState({
                currentSong: onlineSong,
                audioSrc: 'https://cdn.example/cacheable.mp3',
                playerState: PlayerState.PLAYING,
            });

            act(() => {
                root.render(createElement(Probe));
            });
            const deckA = container.querySelector('audio[data-playback-deck="A"]') as HTMLAudioElement | null;
            if (!deckA) throw new Error('expected deck A audio element');

            Object.defineProperty(deckA, 'currentSrc', { value: 'https://cdn.example/cacheable.mp3', configurable: true });
            Object.defineProperty(deckA, 'duration', { value: 120, configurable: true });
            Object.defineProperty(deckA, 'paused', { value: false, configurable: true });
            let tSec = 119;
            Object.defineProperty(deckA, 'currentTime', {
                get: () => tSec,
                set: (v: number) => { tSec = v; },
                configurable: true,
            });

            // First tick records previous position
            act(() => {
                deckA.dispatchEvent(new Event('timeupdate'));
            });
            expect(mocks.cacheSongAssets).not.toHaveBeenCalled();

            // Wrap around -> hasLoopedToStart returns true -> cacheSongAssets called
            tSec = 0.2;
            mocks.hasLoopedToStart.mockReturnValue(true);
            act(() => {
                deckA.dispatchEvent(new Event('timeupdate'));
            });
            expect(mocks.hasLoopedToStart).toHaveBeenCalledWith(119, 0.2, 120);
            expect(mocks.cacheSongAssets).toHaveBeenCalledTimes(1);

            // Stage song skips caching
            mocks.cacheSongAssets.mockClear();
            const stageSong = {
                id: 'stage:1',
                name: 'Stage Track',
                isStage: true,
            } as unknown as SongResult;
            act(() => {
                usePlaybackStore.setState({ currentSong: stageSong });
            });
            act(() => {
                deckA.dispatchEvent(new Event('timeupdate'));
            });
            expect(mocks.cacheSongAssets).not.toHaveBeenCalled();

            // Uncacheable local source skips caching
            mocks.isUncacheableLocalAudioSource.mockReturnValue(true);
            act(() => {
                usePlaybackStore.setState({ currentSong: onlineSong });
            });
            act(() => {
                deckA.dispatchEvent(new Event('timeupdate'));
            });
            expect(mocks.cacheSongAssets).not.toHaveBeenCalled();
            mocks.isUncacheableLocalAudioSource.mockReturnValue(false);

            // Disabling loop clears loopPositionRef so re-enabling does not treat stale position as a wrap
            act(() => {
                useAudioSettingsStore.setState({ loopMode: 'all' });
            });
            act(() => {
                deckA.dispatchEvent(new Event('timeupdate'));
            });
            act(() => {
                useAudioSettingsStore.setState({ loopMode: 'one' });
            });
            mocks.hasLoopedToStart.mockClear();
            act(() => {
                deckA.dispatchEvent(new Event('timeupdate'));
            });
            expect(mocks.hasLoopedToStart).not.toHaveBeenCalled();
            expect(mocks.cacheSongAssets).not.toHaveBeenCalled();
        });

        it('handles onEnded for inactive tail deck, fading-out flush, loop-one suppression, and normal next-track advance', () => {
            useAudioSettingsStore.setState({ loopMode: 'all' });
            usePlaybackStore.setState({
                currentSong: onlineSong,
                audioSrc: 'https://cdn.example/end.mp3',
                playerState: PlayerState.PLAYING,
            });
            act(() => {
                root.render(createElement(Probe));
            });
            const deckA = container.querySelector('audio[data-playback-deck="A"]') as HTMLAudioElement | null;
            const deckB = container.querySelector('audio[data-playback-deck="B"]') as HTMLAudioElement | null;
            if (!deckA || !deckB) throw new Error('expected both audio decks');

            // Inactive deck -> handleTailEnded
            mocks.isActiveDeck.mockReturnValueOnce(false);
            act(() => {
                deckB.dispatchEvent(new Event('ended'));
            });
            expect(mocks.handleTailEnded).toHaveBeenCalledTimes(1);
            expect(mocks.cacheSongAssets).not.toHaveBeenCalled();
            expect(mocks.handleNextTrack).not.toHaveBeenCalled();

            // Active deck while fading out -> caches, flushes fade, returns early
            mocks.isFadingOut.mockReturnValueOnce(true);
            act(() => {
                deckA.dispatchEvent(new Event('ended'));
            });
            expect(mocks.cacheSongAssets).toHaveBeenCalledTimes(1);
            expect(mocks.flushFade).toHaveBeenCalledTimes(1);
            expect(mocks.handleNextTrack).not.toHaveBeenCalled();

            // Active deck in loop-one mode -> caches, does not advance track
            mocks.cacheSongAssets.mockClear();
            act(() => {
                useAudioSettingsStore.setState({ loopMode: 'one' });
            });
            act(() => {
                deckA.dispatchEvent(new Event('ended'));
            });
            expect(mocks.cacheSongAssets).toHaveBeenCalledTimes(1);
            expect(mocks.handleNextTrack).not.toHaveBeenCalled();

            // Active deck in normal mode -> caches and advances track
            mocks.cacheSongAssets.mockClear();
            act(() => {
                useAudioSettingsStore.setState({ loopMode: 'all' });
            });
            act(() => {
                deckA.dispatchEvent(new Event('ended'));
            });
            expect(mocks.cacheSongAssets).toHaveBeenCalledTimes(1);
            expect(mocks.handleNextTrack).toHaveBeenCalledWith({
                allowStopOnMissing: true,
                playedToEnd: true,
                shouldNavigateToPlayer: false,
            });
        });
    });

    describe('cancelBlendToDisplayedTrack and seekMainAudio handoff', () => {
        it('cancels audible Automix blend on seekMainAudio, restores frozen metadata, and updates tail deck position', () => {
            const frozenLyrics: LyricData = {
                lines: [{ startTime: 0, endTime: 10, fullText: 'Frozen Line', words: [] }],
            };
            const exitingSong = {
                id: 'netease:tail',
                name: 'Exiting Track',
                source: 'netease',
            } as unknown as SongResult;
            const tailAudio = document.createElement('audio');
            let tailTime = 12;
            Object.defineProperty(tailAudio, 'currentTime', {
                get: () => tailTime,
                set: (v: number) => { tailTime = v; },
                configurable: true,
            });
            Object.defineProperty(tailAudio, 'currentSrc', { value: 'https://cdn.example/tail.mp3', configurable: true });

            mocks.isTransitionAudible.mockReturnValue(true);
            mocks.getDisplayElement.mockReturnValue(tailAudio);
            mocks.tailSrc = 'https://cdn.example/tail.mp3';
            mocks.transitionDisplay = {
                song: exitingSong,
                lyrics: frozenLyrics,
                coverUrl: 'https://cdn.example/tail-cover.jpg',
                duration: 245,
            };
            mocks.cancelPendingPause.mockReturnValue(true);
            mocks.cancelBlendKeepingTail.mockReturnValue(false);

            usePlaybackStore.setState({
                currentSong: { id: 'netease:next', name: 'Next Track' } as unknown as SongResult,
                audioSrc: 'https://cdn.example/next.mp3',
                duration: 180,
                lyrics: null,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
            });

            act(() => {
                root.render(createElement(Probe));
            });

            act(() => {
                latest?.seekMainAudio(64.5);
            });

            expect(mocks.cancelPendingPause).toHaveBeenCalledTimes(1);
            expect(mocks.adoptActiveDeckSource).toHaveBeenCalledWith('https://cdn.example/tail.mp3');
            expect(mocks.cancelBlendKeepingTail).toHaveBeenCalledTimes(1);
            expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
            expect(usePlaybackStore.getState().audioSrc).toBe('https://cdn.example/tail.mp3');
            expect(usePlaybackStore.getState().duration).toBe(245);
            expect(usePlaybackStore.getState().lyrics).toMatchObject({
                lines: [expect.objectContaining({ startTime: 0, endTime: 10, fullText: 'Frozen Line' })],
            });
            expect(usePlaybackStore.getState().cachedCoverUrl).toBe('https://cdn.example/tail-cover.jpg');
            expect(tailAudio.currentTime).toBe(64.5);
            expect(currentTime.get()).toBe(64.5);
            expect(publishStagePlayerPlaybackUpdate).not.toHaveBeenCalled();
        });

        it('suppresses autoplay and pauses tail deck when pauseDuringTransition fires while blend is armed', () => {
            const exitingSong = {
                id: 'netease:armed-tail',
                name: 'Armed Tail Track',
                source: 'netease',
            } as unknown as SongResult;
            const tailAudio = document.createElement('audio');
            const pauseSpy = vi.spyOn(tailAudio, 'pause').mockImplementation(() => undefined);

            mocks.isTransitionAudible.mockReturnValue(true);
            mocks.getDisplayElement.mockReturnValue(tailAudio);
            mocks.tailSrc = 'https://cdn.example/armed-tail.mp3';
            mocks.transitionDisplay = {
                song: exitingSong,
                lyrics: null,
                coverUrl: null,
                duration: 210,
            };
            mocks.cancelBlendKeepingTail.mockReturnValue(true);

            act(() => {
                root.render(createElement(Probe));
            });

            expect(mocks.lastPauseDuringTransition).toBeTypeOf('function');
            let handled = false;
            act(() => {
                handled = mocks.lastPauseDuringTransition?.() ?? false;
            });

            expect(handled).toBe(true);
            expect(mocks.suppressAutoplayRef.current).toBe(true);
            expect(pauseSpy).toHaveBeenCalledTimes(1);
        });

        it('seeks audioRef directly and publishes stage playback update when not in transition', () => {
            const mainAudio = document.createElement('audio');
            let mainTime = 5;
            Object.defineProperty(mainAudio, 'readyState', { value: HTMLMediaElement.HAVE_METADATA, configurable: true });
            Object.defineProperty(mainAudio, 'currentTime', {
                get: () => mainTime,
                set: (v: number) => { mainTime = v; },
                configurable: true,
            });

            act(() => {
                root.render(createElement(Probe));
            });
            if (latest) {
                latest.runtimeRefs.audioRef.current = mainAudio;
                latest.runtimeRefs.pendingResumeTimeRef.current = 18;
            }

            act(() => {
                latest?.seekMainAudio(33.25);
            });

            expect(mainAudio.currentTime).toBe(33.25);
            expect(currentTime.get()).toBe(33.25);
            expect(latest?.runtimeRefs.pendingResumeTimeRef.current).toBeNull();
            expect(publishStagePlayerPlaybackUpdate).toHaveBeenCalledTimes(1);
        });

        it('stages pre-metadata seek into pendingResumeTimeRef and clamps it cleanly on loadedmetadata', () => {
            act(() => {
                root.render(createElement(Probe));
            });

            const deckA = container.querySelector('audio[data-playback-deck="A"]') as HTMLAudioElement | null;
            expect(deckA).not.toBeNull();
            let deckTime = 0;
            let deckReadyState = 0;
            let deckDuration = Number.NaN;
            Object.defineProperty(deckA!, 'readyState', {
                get: () => deckReadyState,
                configurable: true,
            });
            Object.defineProperty(deckA!, 'duration', {
                get: () => deckDuration,
                configurable: true,
            });
            Object.defineProperty(deckA!, 'currentTime', {
                get: () => deckTime,
                set: (v: number) => { deckTime = v; },
                configurable: true,
            });
            if (latest) {
                latest.runtimeRefs.audioRef.current = deckA;
                latest.runtimeRefs.pendingResumeTimeRef.current = 15;
            }

            act(() => {
                latest?.seekMainAudio(180);
            });

            expect(deckTime).toBe(0);
            expect(currentTime.get()).toBe(180);
            expect(latest?.runtimeRefs.pendingResumeTimeRef.current).toBe(180);
            expect(publishStagePlayerPlaybackUpdate).toHaveBeenCalledTimes(1);

            deckReadyState = HTMLMediaElement.HAVE_METADATA;
            deckDuration = 120;
            act(() => {
                deckA!.dispatchEvent(new Event('loadedmetadata'));
            });

            expect(deckTime).toBe(119.75);
            expect(currentTime.get()).toBe(119.75);
            expect(latest?.runtimeRefs.pendingResumeTimeRef.current).toBeNull();
            expect(usePlaybackStore.getState().duration).toBe(120);
            expect(publishStagePlayerPlaybackUpdate).toHaveBeenCalledTimes(2);
        });
    });
});
