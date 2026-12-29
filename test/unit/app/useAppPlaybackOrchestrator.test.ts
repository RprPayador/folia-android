// @vitest-environment jsdom
import { act, createElement, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { PlayerState, type LocalSong, type SongResult } from '@/types';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { usePlayingSongLocatorStore } from '@/stores/usePlayingSongLocatorStore';
import { currentTime } from '@/stores/motionSignals';

// test/unit/app/useAppPlaybackOrchestrator.test.ts
// 验证播放与双 Deck 编排 Hook 的播放定位器注册、本地音轨文件读取器注册、
// Automix 展示元素与时长同步以及播放失败回退切歌协调。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    registerLocalTrackFileReader: vi.fn<(reader: ((song: SongResult) => Promise<ArrayBuffer | null>) | null) => void>(),
    getLocalSongArrayBuffer: vi.fn<(song: LocalSong) => Promise<ArrayBuffer | null>>(),
    handleOnlineMediaFailure: vi.fn<(...args: unknown[]) => Promise<void>>(),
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
}));

vi.mock('@/services/analysis/trackAudio', () => ({
    registerLocalTrackFileReader: mocks.registerLocalTrackFileReader,
}));
vi.mock('@/services/localMusicService', () => ({
    getLocalSongArrayBuffer: mocks.getLocalSongArrayBuffer,
}));
vi.mock('@/components/app/playback/handleOnlineMediaFailure', () => ({
    handleOnlineMediaFailure: mocks.handleOnlineMediaFailure,
}));
vi.mock('@/hooks/useTranscodeFallback', () => ({
    useTranscodeFallback: () => mocks.handleTranscodeFallback,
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
        isTransitionAudible: vi.fn(() => false),
        abortTransition: vi.fn(),
        transitionDisplay: null,
        tailSrc: null,
        cancelBlendKeepingTail: vi.fn(() => false),
        connectDecks: vi.fn(),
        getActiveChain: vi.fn(() => null),
        suppressAutoplayRef: { current: false },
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
    useHlsPlaybackDecks: () => ({ hlsReadyRevision: 0 }),
}));
vi.mock('@/components/app/playback/bridges/usePlaybackAudioBridge', () => ({
    usePlaybackAudioBridge: () => ({
        setupAudioAnalyzer: vi.fn(),
        cacheSongAssets: vi.fn(() => Promise.resolve()),
        cacheSongAssetsFor: vi.fn(() => Promise.resolve()),
        adoptActiveDeckSource: vi.fn(),
    }),
}));
vi.mock('@/components/app/playback/bridges/usePlaybackTransportController', () => ({
    usePlaybackTransportController: () => ({
        resumePlayback: vi.fn(() => Promise.resolve()),
        pausePlayback: vi.fn(),
    }),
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
            publishStagePlayerPlaybackUpdate: vi.fn(() => Promise.resolve()),
            audioAnalysisActiveRef,
        });
        return createElement('div', { 'data-testid': 'deck-host' }, latest.audioElement);
    };

    beforeEach(() => {
        latest = null;
        mocks.localSongs = [];
        mocks.registerLocalTrackFileReader.mockReset();
        mocks.getLocalSongArrayBuffer.mockReset().mockResolvedValue(new ArrayBuffer(8));
        mocks.handleOnlineMediaFailure.mockReset().mockResolvedValue(undefined);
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
        navigateToHome.mockReset();
        navigateToCollection.mockReset();
        pushCollection.mockReset();

        currentTime.set(0);
        usePlaybackStore.setState({
            currentSong: null,
            audioSrc: null,
            duration: 0,
            playerState: PlayerState.IDLE,
            playQueue: [],
            transitionDisplay: null,
            playbackRoute: 'web',
        });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        usePlayingSongLocatorStore.getState().setNavigator(null);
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

        // Non-online (Navidrome) song error -> skipAfterPlaybackFailure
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
});
