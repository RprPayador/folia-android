// @vitest-environment jsdom
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as FramerMotion from 'framer-motion';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { PlayerState } from '@/types';
import type { AppView } from '@/stores/useAppViewStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';

// test/unit/app/App.test.ts
// 验证瘦身后的 src/App.tsx 默认导出签名、顶层编排 Hook 组合契约以及核心外壳/独立宿主层挂载结构。

const mocks = vi.hoisted(() => ({
    currentView: 'home' as AppView,
    lifecycleOrchestrator: vi.fn(),
    playbackOrchestrator: vi.fn(),
    surfaceOrchestrator: vi.fn(),
    commandPaletteHost: vi.fn(),
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({ t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key }),
}));

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal<typeof FramerMotion>();
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-testid': 'mock-animate-presence' }, children),
        motion: {
            ...actual.motion,
            div: ({ children, className, ...rest }: Record<string, unknown> & { children?: ReactNode; className?: string }) => (
                createElement('div', {
                    className,
                    'data-wall-handoff-layer': rest['data-wall-handoff-layer'],
                    'data-testid': rest['data-testid'],
                }, children)
            ),
        },
    };
});

vi.mock('@/components/app/bootstrap/useAppLifecycleOrchestrator', () => ({
    useAppLifecycleOrchestrator: (...args: unknown[]) => mocks.lifecycleOrchestrator(...args),
}));

vi.mock('@/components/app/playback/useAppPlaybackOrchestrator', () => ({
    useAppPlaybackOrchestrator: (...args: unknown[]) => mocks.playbackOrchestrator(...args),
}));

vi.mock('@/components/app/presentation/useAppSurfaceOrchestrator', () => ({
    useAppSurfaceOrchestrator: (...args: unknown[]) => mocks.surfaceOrchestrator(...args),
}));

vi.mock('@/components/app/CommandPaletteHost', () => ({
    default: (props: unknown) => {
        mocks.commandPaletteHost(props);
        return createElement('div', { 'data-testid': 'mock-command-palette-host' });
    },
}));

vi.mock('@/hooks/useThemeController', () => ({
    useThemeController: () => ({
        theme: DEFAULT_THEME,
        songThemePair: null,
        setTheme: vi.fn(),
        aiTheme: null,
        customTheme: null,
        hasCustomTheme: false,
        themeSourceModel: 'default',
        songThemeAutoSwitchEnabled: false,
        songThemeAutoGenerateEnabled: false,
        themeGenerationSource: 'cover',
        bgMode: 'default',
        isGeneratingTheme: false,
        handleToggleDaylight: vi.fn(),
        handleBgModeChange: vi.fn(),
        handleResetTheme: vi.fn(),
        restoreCachedThemeForSong: vi.fn(() => Promise.resolve('none' as const)),
        generateAITheme: vi.fn(() => Promise.resolve({ status: 'generated' as const, applied: true })),
        getThemeParkSeedTheme: vi.fn(() => DEFAULT_THEME),
        saveCustomDualTheme: vi.fn(),
        saveEditedAiDualTheme: vi.fn(),
        handleThemeGenerationSourceChange: vi.fn(),
    }),
}));

vi.mock('@/hooks/useAppNavigation', () => ({
    useAppNavigation: () => ({
        currentView: mocks.currentView,
        focusedPlaylistIndex: 0,
        setFocusedPlaylistIndex: vi.fn(),
        navidromeFocusedAlbumIndex: 0,
        setNavidromeFocusedAlbumIndex: vi.fn(),
        localMusicState: { tab: 'songs' },
        setLocalMusicState: vi.fn(),
        navigateToPlayer: vi.fn(),
        navigateToPlaybackView: vi.fn(),
        navigateFromPlayerCapsule: vi.fn(),
        navigateToHome: vi.fn(),
        navigateToLattice: vi.fn(),
        navigateBackFromLattice: vi.fn(),
        navigateBackFromPlayer: vi.fn(),
        navigateDirectHome: vi.fn(),
        navigateToSearch: vi.fn(),
        closeSearchView: vi.fn(),
        navigateToCollection: vi.fn(),
        pushCollection: vi.fn(),
        popCollectionTo: vi.fn(),
        backCollection: vi.fn(),
    }),
}));

vi.mock('@/hooks/useOnlineSongMetadataHydration', () => ({ useOnlineSongMetadataHydration: vi.fn() }));
vi.mock('@/hooks/useThemeQuickEditorContext', () => ({ useThemeQuickEditorContext: vi.fn() }));
vi.mock('@/hooks/usePlayerChromeAutoHide', () => ({
    usePlayerChromeAutoHide: () => ({
        playerChromeVisibilityMode: 'auto-hide',
        cyclePlayerChromeVisibilityMode: vi.fn(),
        setPlayerChromeVisibilityModeTo: vi.fn(),
    }),
}));
vi.mock('@/hooks/useAndroidNativeBridge', () => ({ useAndroidNativeBridge: vi.fn() }));
vi.mock('@/hooks/useSongThemeAutoGeneration', () => ({ useSongThemeAutoGeneration: vi.fn() }));
vi.mock('@/components/app/dialogs/useProviderSignOut', () => ({
    useProviderSignOut: () => ({ confirmLogout: vi.fn(), signOut: vi.fn(), dialog: null }),
}));
vi.mock('@/library/app/useLibraryAccountController', () => ({
    useLibraryAccountController: () => ({ subscribe: vi.fn(() => vi.fn()), getState: vi.fn(() => ({})) }),
}));
vi.mock('@/library/core/account/useLibraryAccount', () => ({
    selectAccountSyncPending: () => false,
    useLibraryAccountProviders: () => ({ providers: [], activeProviderId: 'netease' }),
    useLibraryAccountSelector: () => false,
}));
vi.mock('@/components/app/home/useHomeModel', () => ({
    useHomeModel: () => ({ surfaceProps: { user: null } }),
}));
vi.mock('@/components/app/scratchpad/useScratchpadPlayback', () => ({
    useScratchpadPlayback: () => ({}),
    useScratchpadQueuePort: () => ({}),
}));
vi.mock('@/components/app/player-panel/usePlayerPanelModel', () => ({
    usePlayerPanelModel: () => ({ panelProps: { playback: {}, account: {}, queue: {} } }),
}));
vi.mock('@/components/app/overlays/useAppOverlaysModel', () => ({
    useAppOverlaysModel: () => ({}),
}));
vi.mock('@/components/app/dialogs/useSettingsDialogModel', () => ({
    useSettingsDialogModel: () => ({}),
}));
vi.mock('@/components/app/dialogs/useAppDialogsModel', () => ({
    useAppDialogsModel: () => ({}),
}));

vi.mock('@/components/app/AppShell', () => ({
    default: ({ children, audioElement }: { children?: ReactNode; audioElement?: ReactNode }) => (
        createElement('div', { 'data-testid': 'mock-app-shell' }, audioElement, children)
    ),
}));
vi.mock('@/components/wall/WallToolsDock', () => ({
    default: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-testid': 'mock-wall-tools-dock' }, children),
}));
vi.mock('@/components/app/Home', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-home' }),
}));
vi.mock('@/components/visualizer/VisualizerHost', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-visualizer-host' }),
}));
vi.mock('@/components/app/playback/surface/SurfacePlaybackHost', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-surface-playback-host' }),
}));
vi.mock('@/components/app/stage/StageSessionEmptyState', () => ({
    default: () => null,
}));
vi.mock('@/components/app/overlays/AppOverlays', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-app-overlays' }),
}));
vi.mock('@/mods/folium/registries/stageLayers', () => ({
    FoliumStageLayerSlot: () => null,
}));
vi.mock('@/components/panelTab/ThemeQuickEditor', () => ({
    default: () => null,
}));
vi.mock('@/components/app/AddToPlaylistHost', () => ({
    default: () => null,
}));
vi.mock('@/components/song-notes/SongNoteProgress', () => ({
    SongNotePinHost: () => null,
}));
vi.mock('@/components/app/dialogs/AppDialogs', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-app-dialogs' }),
}));
vi.mock('@/components/login/LoginHost', () => ({
    default: () => null,
}));
vi.mock('@/components/local-folder-access/LocalFolderAccessPrompt', () => ({
    LocalFolderAccessPrompt: () => createElement('div', { 'data-testid': 'mock-local-folder-prompt' }),
}));
vi.mock('@/components/app/playback/AutoLyricSegmentationHost', () => ({
    AutoLyricSegmentationHost: () => null,
}));
vi.mock('@/components/app/overlays/now-playing-toast/TrackEndCountdownHost', () => ({
    TrackEndCountdownHost: () => null,
}));

import App from '@/App';

describe('App entry orchestration', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        mocks.currentView = 'home';
        useSearchNavigationStore.setState({ isSearchOpen: false });
        mocks.lifecycleOrchestrator.mockReset().mockReturnValue({
            isSettingsModalOpen: false,
            starredNavidromeSongIds: new Set<string>(),
            backgroundLyricHeld: false,
            startupExperience: { isReleaseNotesOpen: false, closeReleaseNotes: vi.fn() },
            handleToggleNavidromeEnabled: vi.fn(),
        });
        mocks.playbackOrchestrator.mockReset().mockReturnValue({
            runtimeRefs: {
                audioRef: { current: null },
                blobUrlRef: { current: null },
                shouldAutoPlay: { current: false },
                pendingResumeTimeRef: { current: null },
                lastAudioRecoverySourceRef: { current: null },
                currentOnlineAudioUrlFetchedAtRef: { current: 0 },
            },
            automixRef: { current: null },
            automix: {
                getDisplayElement: () => null,
                activeDeck: 'A',
                isTransitionAudible: () => false,
            },
            isLyricsLoading: false,
            setIsLyricsLoading: vi.fn(),
            isNowPlayingControlDisabled: false,
            isNowPlayingControlDisabledRef: { current: false },
            setLyrics: vi.fn(),
            setLyricsStable: vi.fn(),
            handleLyricTimelineOffsetChange: vi.fn(),
            effectiveLyricTimelineOffsetMs: 0,
            effectiveLoopMode: 'all',
            persistLastPlaybackCache: vi.fn(() => Promise.resolve()),
            handleAudioOutputDeviceChange: vi.fn(),
            handlePreviewVolume: vi.fn(),
            stageController: {
                stageActiveEntryKind: null,
                stageSource: null,
                stageStatus: 'idle',
                setStageStatus: vi.fn(),
                nowPlayingConnectionStatus: 'connected',
                playerCapConnectionStatus: 'idle',
                playerCapPlayers: [],
                isNowPlayingStageActive: false,
                nowPlayingPaused: false,
                nowPlayingProgressMs: 0,
                nowPlayingProgressQuality: 'coarse',
                nowPlayingTrack: null,
                nowPlayingLyricPayload: null,
                nowPlayingDebugInfo: {},
                stageLyricsClockRef: { current: null },
                mainPlaybackSnapshotRef: { current: null },
                getNowPlayingDisplayTime: vi.fn(() => 0),
                restoreStagePlaybackHandoff: vi.fn(),
                getSyntheticStageLyricsTime: vi.fn(() => 0),
                syncStageLyricsClock: vi.fn(),
                leaveStagePlayback: vi.fn(),
                clearStagePlaybackSession: vi.fn(),
                clearPersistedStagePlaybackCache: vi.fn(),
                loadStageSessionIntoPlayback: vi.fn(),
                openStagePlayer: vi.fn(),
            },
            libraryPlayback: {
                localSongs: [],
                localPlaylists: [],
                isLyricMatchOpen: false,
                openLyricMatch: vi.fn(),
                closeLyricMatch: vi.fn(),
                loadFoliaPlaylists: vi.fn(),
                onRefreshLocalSongs: vi.fn(),
                onPlayLocalSong: vi.fn(() => Promise.resolve()),
                handleLocalQueueAdd: vi.fn(() => Promise.resolve()),
                loadCurrentSongLyricPreview: vi.fn(() => Promise.resolve(null)),
                saveCurrentQueueAsPlaylist: vi.fn(() => Promise.resolve()),
                isFoliaSongLiked: vi.fn(() => false),
                handleLike: vi.fn(() => Promise.resolve()),
                handleToggleLocalFavorite: vi.fn(() => Promise.resolve()),
                handleToggleCloudLike: vi.fn(),
                handleAutoMatchBestLyricForCurrentSong: vi.fn(() => Promise.resolve(true)),
                handleToggleCurrentSongPureMusicMark: vi.fn(() => Promise.resolve(true)),
                handleUpdateLocalLyrics: vi.fn(() => Promise.resolve()),
                handleChangeLyricsSource: vi.fn(() => Promise.resolve()),
                handleImportOnlineLyrics: vi.fn(() => Promise.resolve()),
                handleChangeOnlineLyricsSource: vi.fn(() => Promise.resolve()),
                handleClearOnlineLyricsState: vi.fn(() => Promise.resolve()),
                handleLyricMatchComplete: vi.fn(),
                handleLyricMatchPureMusicMarkChanged: vi.fn(),
                handleNaviLyricMatchComplete: vi.fn(),
                handleOnlineLyricMatchComplete: vi.fn(),
                addPickedSongsToOnlinePlaylist: vi.fn(),
                createOnlinePlaylistWithSongs: vi.fn(),
                addPickedSongsToNavidromePlaylist: vi.fn(),
                createNavidromePlaylistWithSongs: vi.fn(),
            },
            localLibraryCatalog: { entities: [], assignments: [] },
            queueMutations: {
                addNavidromeSongsToQueue: vi.fn(),
                applyQueueBatchOperation: vi.fn(() => true),
                removeQueueSong: vi.fn(),
                moveQueueSongToNext: vi.fn(),
                moveQueueSongToEnd: vi.fn(),
                moveQueueSong: vi.fn(),
                setQueueOrder: vi.fn(),
            },
            queueController: {
                playSong: vi.fn(() => Promise.resolve()),
                handleNextTrack: vi.fn(() => Promise.resolve()),
                handlePrevTrack: vi.fn(),
                shuffleQueue: vi.fn(),
                clearQueue: vi.fn(),
                addOnlineSongToQueue: vi.fn(),
                addOnlineSongsToQueue: vi.fn(),
                playOnlineQueueFromStart: vi.fn(),
                playOnlineQueueShuffled: vi.fn(),
                handleQueueAddAndPlay: vi.fn(),
                handleSearchOverlaySubmit: vi.fn(() => Promise.resolve()),
                handleSearchLoadMore: vi.fn(),
                handleSearchResultPlay: vi.fn(),
                handleSearchResultAddToQueue: vi.fn(),
                pendingUnavailableReplacement: null,
                setPendingUnavailableReplacement: vi.fn(),
                handleUnavailableReplacementConfirm: vi.fn(),
                handleStageExternalPlayRequest: vi.fn(),
            },
            displaySong: null,
            displayCoverUrl: null,
            displayDuration: 0,
            isShowingTail: false,
            displayPlayerState: PlayerState.IDLE,
            nextUpTrack: null,
            stageNextUp: null,
            stageIsNextUp: false,
            resumePlayback: vi.fn(() => Promise.resolve()),
            pausePlayback: vi.fn(),
            transportCommandRefs: {
                mediaSessionPlayRef: { current: vi.fn() },
                mediaSessionPauseRef: { current: vi.fn() },
                mediaSessionPrevRef: { current: vi.fn() },
                mediaSessionNextRef: { current: vi.fn() },
                taskbarHasTrackRef: { current: false },
                taskbarPlayerStateRef: { current: PlayerState.IDLE },
            },
            mediaSessionOptions: {},
            cycleLoopModeFromRemote: vi.fn(),
            interactionBridge: {
                togglePlay: vi.fn(),
                toggleLoop: vi.fn(),
                handleChangeReplayGainMode: vi.fn(),
                handleFmTrash: vi.fn(() => Promise.resolve()),
                handleContainerClick: vi.fn(),
            },
            personalFmSelectionLabel: '',
            isPersonalFmModeSupported: false,
            setPersonalFmSelection: vi.fn(() => Promise.resolve()),
            lyricSegmentationActions: { save: vi.fn(() => Promise.resolve()), reset: vi.fn(() => Promise.resolve()) },
            handleSaveLyricFilterPattern: vi.fn(() => Promise.resolve()),
            seekDuringTransition: vi.fn(() => false),
            seekMainAudio: vi.fn(),
            seekMainAudioRef: { current: vi.fn() },
            handleMonetLyricLineSeek: vi.fn(),
            audioElement: createElement(
                'div',
                { 'data-testid': 'mock-audio-decks' },
                createElement('audio', { 'data-playback-deck': 'A' }),
                createElement('audio', { 'data-playback-deck': 'B' }),
            ),
            automixEnabled: false,
            transitionMode: 'none',
            transitionAnimation: false,
            audioQuality: 'lossless',
            lyrics: null,
            audioSrc: null,
            currentSong: null,
            duration: 0,
            playerState: PlayerState.IDLE,
            playQueue: [],
            activePlaybackContext: 'main',
            isFmMode: false,
            playbackRoute: 'web',
            cachedCoverUrl: null,
        });
        mocks.surfaceOrchestrator.mockReset().mockImplementation(() => ({
            appStyle: { '--bg-color': '#070707' },
            appShellProps: {},
            isDaylight: false,
            wallpaperMode: 'none',
            transparentPlayerBackground: false,
            handleToggleTransparentPlayerBackground: vi.fn(),
            toggleTransparentModeWithHandoffRef: { current: null },
            toggleTransparentModeWithHandoff: vi.fn(() => Promise.resolve()),
            handleToggleMainWindowClickThrough: vi.fn(),
            isHomeFullyHidden: mocks.currentView === 'player',
            isPlayerChromeHidden: false,
            visualizerMode: 'lyric',
            visualizerTheme: DEFAULT_THEME,
            visualizerSubtitleTheme: DEFAULT_THEME,
            visualizerGeometrySeed: 1,
            visualizerAroundWall: { hasWallLeft: false, fadesIn: false },
            reduceLatticeMotion: false,
            reduceTransitionOverlay: false,
            isPlayerPageTransparent: false,
            isPlayerView: mocks.currentView === 'player',
            shouldPauseVisualizerBackground: false,
            shouldHidePlayerProgressBar: false,
            shouldHidePlayerTranslationSubtitle: false,
            shouldHidePlayerRightPanelButton: false,
            canToggleCurrentPlayback: true,
            shouldHidePlayerCursor: false,
            idleCursorHidden: false,
            stageTrackPillOnScreen: false,
            wallHandoff: { active: false, keepsHome: false, keepsLattice: false, latticeOpacity: null, fadeSeconds: 0.25 },
            shouldShowHomeSurface: mocks.currentView === 'home',
            isHomeSurfaceRevealed: mocks.currentView === 'home',
            holdsHomeForFlight: false,
            shouldMountVisualizer: true,
            blursVisualizerBackdrop: false,
            handleDirectHomeFromPanel: vi.fn(),
            openHomeCollection: vi.fn(),
            openSongCardPanel: vi.fn(),
            handleOpenLattice: vi.fn(),
            handleOpenThemePark: vi.fn(),
            handleOpenAiSettings: vi.fn(),
            handleSearchResultArtistOpen: vi.fn(() => Promise.resolve()),
            handleSearchResultAlbumOpen: vi.fn(() => Promise.resolve()),
            handleSearchResultCollectionOpen: vi.fn(),
            handlePlayerPanelAlbumSelect: vi.fn(() => Promise.resolve()),
            handlePlayerPanelArtistSelect: vi.fn(() => Promise.resolve()),
            playerDisplayCurrentSong: null,
            playerDisplayQueue: [],
            resolveSearchResultDisplay: vi.fn((track: unknown) => track),
            devDebugOverlayDeps: {},
        }));
        mocks.commandPaletteHost.mockReset();

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it('preserves default export function signature, composes top-level orchestrators, and mounts CommandPaletteHost', () => {
        expect(typeof App).toBe('function');

        act(() => {
            root.render(createElement(App));
        });

        expect(mocks.lifecycleOrchestrator).toHaveBeenCalledTimes(1);
        expect(mocks.playbackOrchestrator).toHaveBeenCalledTimes(1);
        expect(mocks.surfaceOrchestrator).toHaveBeenCalledTimes(1);
        expect(mocks.commandPaletteHost).toHaveBeenCalledTimes(1);

        expect(container.querySelector('[data-testid="mock-app-shell"]')).not.toBeNull();
        expect(container.querySelector('audio[data-playback-deck="A"]')).not.toBeNull();
        expect(container.querySelector('audio[data-playback-deck="B"]')).not.toBeNull();
        expect(container.querySelector('[data-wall-handoff-layer="home"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mock-home"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="player-visual-surface"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mock-visualizer-host"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mock-app-overlays"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mock-app-dialogs"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mock-command-palette-host"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="mock-local-folder-prompt"]')).not.toBeNull();
    });

    it('applies player main landmark and hides home handoff layer when currentView is player', () => {
        mocks.currentView = 'player';

        act(() => {
            root.render(createElement(App));
        });

        const visualSurface = container.querySelector('[data-testid="player-visual-surface"]');
        expect(visualSurface?.getAttribute('role')).toBe('main');
        expect(visualSurface?.getAttribute('id')).toBe('main-content');
        expect(visualSurface?.querySelector('h1.sr-only')?.textContent).toBe('Now Playing');

        const homeLayer = container.querySelector('[data-wall-handoff-layer="home"]');
        expect(homeLayer?.getAttribute('aria-hidden')).toBe('true');
    });

    it('forwards isSearchOpen to useAppSurfaceOrchestrator and applies inert and aria-hidden to Home when isolated', () => {
        useSearchNavigationStore.setState({ isSearchOpen: true });
        const baseReturn = mocks.surfaceOrchestrator.getMockImplementation();
        mocks.surfaceOrchestrator.mockImplementation((options: { isSearchOpen?: boolean }) => ({
            ...(baseReturn ? (baseReturn() as Record<string, unknown>) : {}),
            shouldShowHomeSurface: !options.isSearchOpen,
            isHomeSurfaceRevealed: true,
        }));

        act(() => {
            root.render(createElement(App));
        });

        expect(mocks.surfaceOrchestrator).toHaveBeenCalledWith(
            expect.objectContaining({ currentView: 'home', isSearchOpen: true }),
        );
        const homeLayer = container.querySelector<HTMLElement>('[data-wall-handoff-layer="home"]');
        expect(homeLayer?.getAttribute('aria-hidden')).toBe('true');
        expect(homeLayer?.hasAttribute('inert')).toBe(true);
    });

    it('does not re-render root App when visualizer tunings or unconsumed theme/player-chrome fields change', () => {
        act(() => {
            root.render(createElement(App));
        });
        expect(mocks.lifecycleOrchestrator).toHaveBeenCalledTimes(1);

        act(() => {
            const vis = useVisualizerSettingsStore.getState();
            vis.handleSetVisualizerOpacity(0.6);
            vis.handleSetBackgroundOpacity(0.5);
            vis.handleSetClassicTuning({ ...vis.classicTuning, breathingFloatMultiplier: vis.classicTuning.breathingFloatMultiplier + 0.25 });

            const theme = useThemeSettingsStore.getState();
            theme.handleToggleCoverColorBg(!theme.useCoverColorBg);
            theme.handleToggleStaticMode(!theme.staticMode);

            const chrome = usePlayerChromeSettingsStore.getState();
            chrome.handleToggleHidePlayerProgressBar(!chrome.hidePlayerProgressBar);
            chrome.handleSetPlayerBottomBarOffset(chrome.playerBottomBarOffset + 6);
        });
        expect(mocks.lifecycleOrchestrator).toHaveBeenCalledTimes(1);

        act(() => {
            const theme = useThemeSettingsStore.getState();
            theme.setDaylightPreference(!theme.isDaylight);
        });
        expect(mocks.lifecycleOrchestrator).toHaveBeenCalledTimes(2);
    });
});
