import { useState, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import VisualizerHost from './components/visualizer/VisualizerHost';
import CommandPalette from './components/command-palette/CommandPalette';
import AddToPlaylistHost from './components/app/AddToPlaylistHost';
import { SongNotePinHost } from './components/song-notes/SongNoteProgress';
import { useScratchpadPlayback, useScratchpadQueuePort } from './components/app/scratchpad/useScratchpadPlayback';
import AppShell from './components/app/AppShell';
import Home from './components/app/Home';
import ThemeQuickEditorHost from './components/panelTab/ThemeQuickEditor';
import AppDialogs from './components/app/dialogs/AppDialogs';
import { useProviderSignOut } from './components/app/dialogs/useProviderSignOut';
import LoginHost from './components/login/LoginHost';
import { useSettingsDialogModel } from './components/app/dialogs/useSettingsDialogModel';
import AppOverlays from './components/app/overlays/AppOverlays';
import SurfacePlaybackHost from './components/app/playback/surface/SurfacePlaybackHost';
import {
    createEmptyLyricApiStatus,
    createEmptyObsBrowserSourceStatus,
    resolveInitialWindowPlaybackHandoffStatus,
    shouldMountDesktopElectronHost,
    type DesktopObsBridgeState,
} from './components/app/desktop/desktopHostGate';
import { useAppLifecycleOrchestrator } from './components/app/bootstrap/useAppLifecycleOrchestrator';
import { useAppPlaybackOrchestrator } from './components/app/playback/useAppPlaybackOrchestrator';
import { useAppSurfaceOrchestrator } from './components/app/presentation/useAppSurfaceOrchestrator';
import { useAppCommandPaletteOrchestrator } from './components/app/command-palette-context/useAppCommandPaletteOrchestrator';
import { wallExitCompleted, WALL_LAYER } from './components/app/lattice/wallLayer';
import ReleaseNotesDialog from './components/modal/ReleaseNotesDialog';
import { LocalFolderAccessPrompt } from './components/local-folder-access/LocalFolderAccessPrompt';
import { useAppDialogsModel } from './components/app/dialogs/useAppDialogsModel';
import { useHomeModel } from './components/app/home/useHomeModel';
import { createOnlineGridViewCollection } from './components/app/home/gridViewCollectionAdapters';
import WallToolsDockHost from './components/wall/WallToolsDock';
import { AutoLyricSegmentationHost } from './components/app/playback/AutoLyricSegmentationHost';
import { createCoverUrlResolver } from './components/app/playback/createCoverUrlResolver';
import { useAppOverlaysModel } from './components/app/overlays/useAppOverlaysModel';
import { TrackEndCountdownHost } from './components/app/overlays/now-playing-toast/TrackEndCountdownHost';
import { useCollectionNavigationStore } from './stores/useCollectionNavigationStore';
import { usePlayerPanelModel } from './components/app/player-panel/usePlayerPanelModel';
import { PlayerState, type LocalSong, type SongResult } from './types';
import type { OmniCollection } from './types/onlineMusic';
import { omni } from './services/onlineMusic/omni';
import { registerExternalAudioSongs } from './services/externalAudioRegistry';
import { canShuffleQueue } from './utils/playbackNeighbors';
import { useAppNavigation } from './hooks/useAppNavigation';
import { useLibraryAccountController } from './library/app/useLibraryAccountController';
import { createLibraryAccountSwitchCleanupPort } from './library/app/createLibraryAccountPort';
import { selectAccountSyncPending, useLibraryAccountProviders, useLibraryAccountSelector } from './library/core/account/useLibraryAccount';
import { syncAccountData } from './components/login/syncAccountData';
import { resolveActiveProviderSummary } from './library/core/account/accountRules';
import type { WindowPlaybackHandoffRestoreStatus } from './components/app/playback/restore/useElectronWindowPlaybackHandoff';
import AndroidNativeBridgeHost from './components/android/AndroidNativeBridgeHost';
import { useStableCallbacks } from './hooks/useStableCallbacks';
import {
    isAndroidRuntime as detectAndroidRuntime,
    isElectronRuntime,
    supportsPonder,
    supportsScratchpad,
} from './platform/runtime';
import { useDisplaySleepStore } from './stores/useDisplaySleepStore';
import { useAndroidUiStore } from './components/android/androidUiStore';
import { closeLoginWindow, useLoginWindowStore } from './components/login/loginWindowStore';
import { usePlayerChromeAutoHide } from './hooks/usePlayerChromeAutoHide';
import type { ObsBrowserSourceStatus } from './types/obsBrowserSource';
import type { LyricApiStatus } from './types/lyricApi';
import { useSongThemeAutoGeneration } from './hooks/useSongThemeAutoGeneration';
import { useThemeController } from './hooks/useThemeController';
import { useOnlineSongMetadataHydration } from './hooks/useOnlineSongMetadataHydration';
import { useSearchNavigationStore } from './stores/useSearchNavigationStore';
import { useOnlineProviderAccountStore } from './stores/useOnlineProviderAccountStore';
import { isLocalPlaybackSong } from './utils/appPlaybackGuards';
import { DAYLIGHT_THEME, DEFAULT_THEME } from './services/baseThemes';
import type { PlayerChromeVisibilityMode } from './types/remoteControl';
import { setStatusMessage as setStatusMsg } from './stores/useStatusMessageStore';
import { selectPlayerChromeSettingsSnapshot, usePlayerChromeSettingsStore } from './stores/usePlayerChromeSettingsStore';
import { selectThemeSettingsSnapshot, useThemeSettingsStore } from './stores/useThemeSettingsStore';
import { useAudioSettingsStore } from './stores/useAudioSettingsStore';
import { useSettingsModalStore } from './stores/useSettingsModalStore';
import { currentTime, lyricCurrentTime } from './stores/motionSignals';
import { useAppChromeStore } from './stores/useAppChromeStore';
import { usePlaybackStore } from './stores/usePlaybackStore';
import { visualizerBackdropStyle } from './components/app/presentation/playerVisualizerBackdrop';
import { countRender } from './dev/renderCount';
import StageSessionEmptyState from './components/app/stage/StageSessionEmptyState';
import { useThemeQuickEditorContext } from './hooks/useThemeQuickEditorContext';
import { PlayerBottomBarLayoutContext } from './components/floating-player/PlayerBottomBarLayoutContext';
import { isModsBridgeAvailable } from './mods/ipc';
import { shouldMountFoliumMainWindowHost } from './mods/runtime/foliumHostGate';
import { FoliumStageLayerSlot } from './mods/folium/registries/stageLayers';

const DesktopElectronHost = lazy(() => import('./components/app/desktop/DesktopElectronHost'));
const FoliumMainWindowHost = lazy(() => import('./mods/runtime/FoliumMainWindowHost'));
const PonderHost = lazy(() => import('./components/ponder/PonderHost'));
const ScratchpadHost = lazy(() => import('./components/app/scratchpad/ScratchpadHost'));
const PlayerPanel = lazy(() => import('./components/app/PlayerPanel'));
const UserGuideModal = lazy(() => import('./components/modal/UserGuideModal').then(m => ({ default: m.UserGuideModal })));
const PlaybackEntryViewPrompt = lazy(() => import('./components/modal/playback-entry-view/PlaybackEntryViewPrompt').then(m => ({ default: m.PlaybackEntryViewPrompt })));
// Lazy so animejs (~38KB gz) stays out of the bootstrap chunk: this overlay only ever draws when the
// animation switch is on AND the mode is automix, both off by default, so it is mounted only then.
const AutomixTransitionAnimation = lazy(() => import('./components/app/overlays/AutomixTransitionAnimation'));
const loadLattice = () => import('./components/app/lattice/Lattice');
const Lattice = lazy(loadLattice);
const AndroidPlayerOverlay = lazy(() => import('./components/android/AndroidPlayerOverlay'));

export default function App() {
    countRender('App');
    const { t } = useTranslation();
    const isDev = import.meta.env.DEV;
    const isAndroidRuntime = detectAndroidRuntime();
    const isElectronWindow = isElectronRuntime();
    const mountDesktopElectronHost = shouldMountDesktopElectronHost(isAndroidRuntime, isElectronWindow);
    const mountFoliumMainWindowHost = shouldMountFoliumMainWindowHost(isAndroidRuntime, isModsBridgeAvailable());

    const { currentSong, setCurrentSong, cachedCoverUrl } = usePlaybackStore(useShallow(state => ({
        currentSong: state.currentSong,
        setCurrentSong: state.setCurrentSong,
        cachedCoverUrl: state.cachedCoverUrl,
    })));
    useOnlineSongMetadataHydration(currentSong, setCurrentSong);

    const lifecycle = useAppLifecycleOrchestrator({ t });

    const { isDaylight, setDaylightPreference } = useThemeSettingsStore(useShallow(selectThemeSettingsSnapshot));
    const preventDisplaySleepDuringPlayback = useDisplaySleepStore(state => state.preventDisplaySleepDuringPlayback);
    const handleSetLoopMode = useAudioSettingsStore(state => state.handleSetLoopMode);
    const { autoHidePlayerChrome, handleToggleAutoHidePlayerChrome } = usePlayerChromeSettingsStore(useShallow(selectPlayerChromeSettingsSnapshot));
    const { isMainWindowClickThroughEnabled, isPlayerChromeHidden, setIsPlayerChromeHidden } = useAppChromeStore(useShallow(state => ({
        isMainWindowClickThroughEnabled: state.isMainWindowClickThroughEnabled,
        isPlayerChromeHidden: state.isPlayerChromeHidden,
        setIsPlayerChromeHidden: state.setIsPlayerChromeHidden,
    })));

    const getCoverUrl = useMemo(() => createCoverUrlResolver(cachedCoverUrl, currentSong), [cachedCoverUrl, currentSong]);
    const coverUrl = getCoverUrl();

    const themeController = useThemeController({
        defaultTheme: DEFAULT_THEME,
        daylightTheme: DAYLIGHT_THEME,
        isDaylight,
        setDaylightPreference,
        coverUrl,
        t,
    });
    const { theme, aiTheme, customTheme, bgMode, isGeneratingTheme, restoreCachedThemeForSong, generateAITheme } = themeController;

    useThemeQuickEditorContext({ aiTheme, customTheme, bgMode, coverUrl, restoreCachedThemeForSong });

    const navigation = useAppNavigation();
    const {
        currentView,
        navigateToPlayer,
        navigateToHome,
        navigateToLattice,
        navigateBackFromLattice,
        navigateBackFromPlayer,
        navigateToSearch,
        navigateToCollection,
    } = navigation;

    const showPlayerChromeVisibilityModeStatus = useCallback((mode: PlayerChromeVisibilityMode) => {
        setStatusMsg({
            type: 'info',
            text: t(`status.playerChrome${mode === 'always-hidden' ? 'AlwaysHidden' : mode === 'always-visible' ? 'AlwaysVisible' : 'AutoHide'}`),
            nonce: Date.now(),
        });
    }, [t]);

    const { playerChromeVisibilityMode, cyclePlayerChromeVisibilityMode, setPlayerChromeVisibilityModeTo } = usePlayerChromeAutoHide({
        autoHidePlayerChrome,
        initialPlayerChromeHidden: isPlayerChromeHidden,
        suppressPointerReveal: isMainWindowClickThroughEnabled,
        setIsPlayerChromeHidden,
        setAutoHidePlayerChromePreference: handleToggleAutoHidePlayerChrome,
        onModeChange: showPlayerChromeVisibilityModeStatus,
    });

    const [windowPlaybackHandoffRestoreStatus, setWindowPlaybackHandoffRestoreStatus] = useState<WindowPlaybackHandoffRestoreStatus>(() => (
        resolveInitialWindowPlaybackHandoffStatus(mountDesktopElectronHost)
    ));
    const publishStagePlayerPlaybackUpdateRef = useRef<() => Promise<void>>(() => Promise.resolve());
    const publishStagePlayerPlaybackUpdate = useCallback(() => publishStagePlayerPlaybackUpdateRef.current(), []);
    const audioAnalysisActiveRef = useRef(true);
    const queueScrollRef = useRef<HTMLDivElement>(null);

    const playback = useAppPlaybackOrchestrator({
        t,
        isDev,
        isElectronWindow,
        currentView,
        navigateToHome,
        navigateToPlayer,
        navigateToPlaybackView: navigation.navigateToPlaybackView,
        navigateToSearch,
        navigateToCollection,
        pushCollection: navigation.pushCollection,
        navigateBackFromPlayer,
        getCoverUrl,
        coverUrl,
        restoreCachedThemeForSong,
        canRestoreSession: windowPlaybackHandoffRestoreStatus === 'none',
        cyclePlayerChromeVisibilityMode,
        publishStagePlayerPlaybackUpdate,
        audioAnalysisActiveRef,
    });

    const { confirmLogout, signOut, dialog: signOutDialog } = useProviderSignOut();
    const [providerSwitchCleanup] = useState(() => createLibraryAccountSwitchCleanupPort(() => ({
        audioRef: playback.runtimeRefs.audioRef,
        automixRef: playback.automixRef,
        shouldAutoPlay: playback.runtimeRefs.shouldAutoPlay,
        setLyrics: playback.setLyricsStable,
        setIsLyricsLoading: playback.setIsLyricsLoading,
    })));
    const accountController = useLibraryAccountController({
        logout: signOut,
        confirmLogout,
        switchCleanup: providerSwitchCleanup,
    });
    const { providers: onlineProviders, activeProviderId } = useLibraryAccountProviders(accountController);
    const activeProvider = useMemo(
        () => resolveActiveProviderSummary(onlineProviders, activeProviderId),
        [activeProviderId, onlineProviders],
    );
    // 保留 App 对整张账户表的订阅（底栏与命令面板的收藏心形经 getState 读各平台 likedSongIds）。
    useOnlineProviderAccountStore(state => state.accounts);
    const isProviderSyncing = useLibraryAccountSelector(accountController, selectAccountSyncPending);
    const handleActiveProviderSyncData = useCallback(() => {
        void syncAccountData(accountController, activeProviderId, t);
    }, [accountController, activeProviderId, t]);
    const refreshActiveProviderPlaylists = useCallback(
        () => omni.refreshProviderPlaylists(activeProviderId),
        [activeProviderId],
    );

    const isSearchOpen = useSearchNavigationStore(state => state.isSearchOpen);
    const surface = useAppSurfaceOrchestrator({
        t,
        currentView,
        isSettingsModalOpen: lifecycle.isSettingsModalOpen,
        isSearchOpen,
        isAndroidRuntime,
        isElectronWindow,
        mountDesktopElectronHost,
        preloadLattice: loadLattice,
        navigateDirectHome: navigation.navigateDirectHome,
        navigateToLattice,
        navigateToPlayer,
        navigateToCollection,
        theme,
        bgMode,
        aiTheme,
        customTheme,
        playerChromeVisibilityMode,
        currentSong: playback.currentSong,
        displaySong: playback.displaySong,
        lyrics: playback.lyrics,
        audioSrc: playback.audioSrc,
        coverUrl,
        duration: playback.duration,
        playerState: playback.playerState,
        playQueue: playback.playQueue,
        playbackRoute: playback.playbackRoute,
        activePlaybackContext: playback.activePlaybackContext,
        isNowPlayingControlDisabled: playback.isNowPlayingControlDisabled,
        isNowPlayingControlDisabledRef: playback.isNowPlayingControlDisabledRef,
        audioRef: playback.runtimeRefs.audioRef,
        transportCommandRefs: playback.transportCommandRefs,
        localLibraryCatalog: playback.localLibraryCatalog,
        audioAnalysisActiveRef,
        stageController: playback.stageController,
    });

    const appCallbacks = useStableCallbacks({
        androidPlayExternalAudio: async (song: LocalSong, queue?: LocalSong[]) => {
            const externalQueue = queue && queue.length > 0 ? queue : [song];
            registerExternalAudioSongs(externalQueue);
            await playback.libraryPlayback.onPlayLocalSong(song, externalQueue, { shouldNavigateToPlayer: true });
        },
        androidPlaySong: (song: SongResult) => playback.queueController.playSong(song),
        androidCloseOverlay: () => {
            if (useLoginWindowStore.getState().isOpen) { closeLoginWindow(); return true; }
            if (useSettingsModalStore.getState().settingsModalState.isOpen) { useSettingsModalStore.getState().closeSettings(); return true; }
            if (currentView === 'home' && useCollectionNavigationStore.getState().snapshot?.stack.length) { navigation.backCollection(); return true; }
            if (useSearchNavigationStore.getState().isSearchOpen) { navigation.closeSearchView(); return true; }
            return useAndroidUiStore.getState().closeTopOverlay(currentView);
        },
        androidPlay: () => playback.transportCommandRefs.mediaSessionPlayRef.current(),
        androidPause: (options?: { immediate?: boolean }) => playback.transportCommandRefs.mediaSessionPauseRef.current(options),
        androidPrev: () => playback.transportCommandRefs.mediaSessionPrevRef.current(),
        androidNext: () => playback.transportCommandRefs.mediaSessionNextRef.current(),
        androidSeek: (timeSec: number) => {
            const displayEl = playback.automix.getDisplayElement() ?? playback.runtimeRefs.audioRef.current;
            const rawDuration = displayEl && Number.isFinite(displayEl.duration) && displayEl.duration > 0 ? displayEl.duration : playback.displayDuration;
            playback.seekMainAudioRef.current(Number.isFinite(rawDuration) && rawDuration > 0 ? Math.min(Math.max(0, timeSec), rawDuration) : Math.max(0, timeSec));
        },
        homePlaySong: (...args: Parameters<typeof playback.queueController.playSong>) => {
            void playback.queueController.playSong(...args);
        },
        homeAddLocalSongToQueue: (...args: Parameters<typeof playback.libraryPlayback.handleLocalQueueAdd>) => {
            void playback.libraryPlayback.handleLocalQueueAdd(...args);
        },
        panelAlbumSelect: (...args: Parameters<typeof surface.handlePlayerPanelAlbumSelect>) => {
            void surface.handlePlayerPanelAlbumSelect(...args);
        },
        panelArtistSelect: (...args: Parameters<typeof surface.handlePlayerPanelArtistSelect>) => {
            void surface.handlePlayerPanelArtistSelect(...args);
        },
        handleLike: () => {
            void playback.libraryPlayback.handleLike();
        },
        toggleTransparentModeWithHandoff: (...args: Parameters<typeof surface.toggleTransparentModeWithHandoff>) => {
            void surface.toggleTransparentModeWithHandoff(...args);
        },
        updateLocalLyrics: (...args: Parameters<typeof playback.libraryPlayback.handleUpdateLocalLyrics>) => {
            void playback.libraryPlayback.handleUpdateLocalLyrics(...args);
        },
        changeLyricsSource: (...args: Parameters<typeof playback.libraryPlayback.handleChangeLyricsSource>) => {
            void playback.libraryPlayback.handleChangeLyricsSource(...args);
        },
        importOnlineLyrics: (...args: Parameters<typeof playback.libraryPlayback.handleImportOnlineLyrics>) => {
            void playback.libraryPlayback.handleImportOnlineLyrics(...args);
        },
        changeOnlineLyricsSource: (...args: Parameters<typeof playback.libraryPlayback.handleChangeOnlineLyricsSource>) => {
            void playback.libraryPlayback.handleChangeOnlineLyricsSource(...args);
        },
        clearOnlineLyricsState: () => {
            void playback.libraryPlayback.handleClearOnlineLyricsState();
        },
        handleFmTrash: () => {
            void playback.interactionBridge.handleFmTrash();
        },
        handleNextTrack: () => {
            void playback.queueController.handleNextTrack();
        },
        panelPlaySong: (song: SongResult, queue?: SongResult[]) => {
            void playback.queueController.playSong(song, queue);
        },
        searchOverlaySubmit: (...args: Parameters<typeof playback.queueController.handleSearchOverlaySubmit>) => {
            void playback.queueController.handleSearchOverlaySubmit(...args);
        },
        searchResultArtistOpen: (...args: Parameters<typeof surface.handleSearchResultArtistOpen>) => {
            void surface.handleSearchResultArtistOpen(...args);
        },
        searchResultAlbumOpen: (...args: Parameters<typeof surface.handleSearchResultAlbumOpen>) => {
            void surface.handleSearchResultAlbumOpen(...args);
        },
        toggleLocalLike: () => {
            void playback.libraryPlayback.handleToggleLocalFavorite();
        },
        latticePlaySong: (song: SongResult, queue: SongResult[], asFm: boolean) => {
            void playback.queueController.playSong(song, queue, asFm, { shouldNavigateToPlayer: false });
        },
        latticeOpenCollection: (collection: OmniCollection) => {
            surface.openHomeCollection(createOnlineGridViewCollection(collection, activeProviderId));
        },
    });

    const palette = useAppCommandPaletteOrchestrator({
        currentView,
        isSettingsModalOpen: lifecycle.isSettingsModalOpen,
        isLyricMatchOpen: playback.libraryPlayback.isLyricMatchOpen,
        hasPendingUnavailableReplacement: Boolean(playback.queueController.pendingUnavailableReplacement),
        isElectronWindow,
        mountFoliumMainWindowHost,
        theme,
        isDaylight,
        transparentPlayerBackground: surface.transparentPlayerBackground,
        activeProviderId,
        audioQuality: playback.audioQuality,
        localSongs: playback.libraryPlayback.localSongs,
        localLibraryCatalog: playback.localLibraryCatalog,
        currentSong: playback.currentSong,
        displaySong: playback.displaySong,
        lyrics: playback.lyrics,
        playQueue: playback.playQueue,
        isLyricsLoading: playback.isLyricsLoading,
        isNowPlayingControlDisabled: playback.isNowPlayingControlDisabled,
        isFoliaSongLiked: playback.libraryPlayback.isFoliaSongLiked,
        starredNavidromeSongIds: lifecycle.starredNavidromeSongIds,
        isPersonalFmModeSupported: playback.isPersonalFmModeSupported,
        setPersonalFmSelection: playback.setPersonalFmSelection,
        isGeneratingTheme,
        themeGenerationSource: themeController.themeGenerationSource,
        handleToggleDaylight: themeController.handleToggleDaylight,
        generateAITheme,
        handleThemeGenerationSourceChange: themeController.handleThemeGenerationSourceChange,
        handleSaveLyricFilterPattern: playback.handleSaveLyricFilterPattern,
        toggleTransparentModeWithHandoff: surface.toggleTransparentModeWithHandoff,
        lyricSegmentationActions: playback.lyricSegmentationActions,
        navigateToHome,
        navigateToPlayer,
        navigateToLattice,
        navigateToSearch,
        navigateBackFromPlayer,
        navigateBackFromLattice,
        backCollection: navigation.backCollection,
        closeSearchView: navigation.closeSearchView,
        handlePreviewVolume: playback.handlePreviewVolume,
        resumePlayback: playback.resumePlayback,
        pausePlayback: playback.pausePlayback,
        togglePlay: playback.interactionBridge.togglePlay,
        toggleLoop: playback.interactionBridge.toggleLoop,
        seekMainAudio: playback.seekMainAudio,
        handleMonetLyricLineSeek: playback.handleMonetLyricLineSeek,
        handleNextTrack: playback.queueController.handleNextTrack,
        handlePrevTrack: playback.queueController.handlePrevTrack,
        playSong: playback.queueController.playSong,
        addOnlineSongToQueue: playback.queueController.addOnlineSongToQueue,
        shuffleQueue: playback.queueController.shuffleQueue,
        clearQueue: playback.queueController.clearQueue,
        applyQueueBatchOperation: playback.queueMutations.applyQueueBatchOperation,
        removeQueueSong: playback.queueMutations.removeQueueSong,
        moveQueueSongToNext: playback.queueMutations.moveQueueSongToNext,
        moveQueueSongToEnd: playback.queueMutations.moveQueueSongToEnd,
        moveQueueSong: playback.queueMutations.moveQueueSong,
        saveCurrentQueueAsPlaylist: playback.libraryPlayback.saveCurrentQueueAsPlaylist,
        persistLastPlaybackCache: playback.persistLastPlaybackCache,
        handleChangeReplayGainMode: playback.interactionBridge.handleChangeReplayGainMode,
        handleAutoMatchBestLyricForCurrentSong: playback.libraryPlayback.handleAutoMatchBestLyricForCurrentSong,
        handleToggleCurrentSongPureMusicMark: playback.libraryPlayback.handleToggleCurrentSongPureMusicMark,
        handleLike: playback.libraryPlayback.handleLike,
    });

    const [obsBridgeState, setObsBridgeState] = useState<DesktopObsBridgeState>(() => ({ status: createEmptyObsBrowserSourceStatus(), isRendering: false }));
    const refreshObsBrowserSourceStatusRef = useRef<() => Promise<ObsBrowserSourceStatus>>(() => Promise.resolve(createEmptyObsBrowserSourceStatus()));
    const refreshObsBrowserSourceStatus = useCallback(() => refreshObsBrowserSourceStatusRef.current(), []);
    const [lyricApiStatus, setLyricApiStatus] = useState<LyricApiStatus>(() => createEmptyLyricApiStatus());
    const setLyricApiEnabledRef = useRef<(enabled: boolean) => Promise<LyricApiStatus>>(() => Promise.resolve(createEmptyLyricApiStatus()));
    const setLyricApiEnabled = useCallback((enabled: boolean) => setLyricApiEnabledRef.current(enabled), []);

    const themeParkSeedTheme = useMemo(() => themeController.getThemeParkSeedTheme(), [themeController]);
    useSongThemeAutoGeneration({
        enabled: themeController.songThemeAutoSwitchEnabled && themeController.songThemeAutoGenerateEnabled,
        isLyricsLoading: playback.isLyricsLoading,
        themeGenerationSource: themeController.themeGenerationSource,
        generateAITheme,
    });

    const homeModel = useHomeModel({
        account: accountController,
        activeProvider,
        playSong: appCallbacks.homePlaySong,
        navigateToPlayer,
        navigateToLattice,
        togglePlayback: playback.interactionBridge.togglePlay,
        enterPlaybackView: navigation.navigateFromPlayerCapsule,
        refreshOnlineProviderPlaylists: refreshActiveProviderPlaylists,
        focusedPlaylistIndex: navigation.focusedPlaylistIndex,
        setFocusedPlaylistIndex: navigation.setFocusedPlaylistIndex,
        navigateToSearch,
        localSongs: playback.libraryPlayback.localSongs,
        localLibraryCatalog: playback.localLibraryCatalog,
        localPlaylists: playback.libraryPlayback.localPlaylists,
        onRefreshLocalPlaylists: playback.libraryPlayback.loadFoliaPlaylists,
        onRefreshLocalSongs: playback.libraryPlayback.onRefreshLocalSongs,
        onAddLocalSongToQueue: appCallbacks.homeAddLocalSongToQueue,
        localMusicState: navigation.localMusicState,
        setLocalMusicState: navigation.setLocalMusicState,
        onAddNavidromeSongsToQueue: playback.queueMutations.addNavidromeSongsToQueue,
        navidromeFocusedAlbumIndex: navigation.navidromeFocusedAlbumIndex,
        setNavidromeFocusedAlbumIndex: navigation.setNavidromeFocusedAlbumIndex,
        stageSource: playback.stageController.stageSource,
        openStagePlayer: playback.stageController.openStagePlayer,
        theme,
        playAll: playback.queueController.playOnlineQueueFromStart,
        shufflePlayAll: playback.queueController.playOnlineQueueShuffled,
        addAllToQueue: playback.queueController.addOnlineSongsToQueue,
        addSongToQueue: playback.queueController.addOnlineSongToQueue,
        onStatusMessage: setStatusMsg,
        onOpenCollection: surface.openHomeCollection,
        onPushCollection: navigation.pushCollection,
        onPopCollectionTo: navigation.popCollectionTo,
        onBackCollection: navigation.backCollection,
    });

    const scratchpadPlayback = useScratchpadPlayback(homeModel.surfaceProps, playback.queueController.handleQueueAddAndPlay, playback.seekMainAudio);
    const scratchpadQueue = useScratchpadQueuePort(playback.queueController.playSong, playback.queueMutations.setQueueOrder, playback.queueController.shuffleQueue);

    const playerPanelModel = usePlayerPanelModel({
        navigateToHome,
        navigateToLattice,
        handleDirectHomeFromPanel: surface.handleDirectHomeFromPanel,
        currentSong: surface.playerDisplayCurrentSong,
        handleAlbumSelect: appCallbacks.panelAlbumSelect,
        handleArtistSelect: appCallbacks.panelArtistSelect,
        effectiveLoopMode: playback.effectiveLoopMode,
        toggleLoop: playback.interactionBridge.toggleLoop,
        handleLike: appCallbacks.handleLike,
        generateAITheme: palette.generateCurrentSongTheme,
        isGeneratingTheme,
        canGenerateAITheme: palette.canGenerateAITheme,
        theme,
        setTheme: themeController.setTheme,
        handleBgModeChange: themeController.handleBgModeChange,
        hasCustomTheme: themeController.hasCustomTheme,
        themeSourceModel: themeController.themeSourceModel,
        handleResetTheme: themeController.handleResetTheme,
        toggleTransparentModeWithHandoff: appCallbacks.toggleTransparentModeWithHandoff,
        handleManualMatchOnline: playback.libraryPlayback.openLyricMatch,
        handleUpdateLocalLyrics: appCallbacks.updateLocalLyrics,
        handleChangeLyricsSource: appCallbacks.changeLyricsSource,
        handleImportOnlineLyrics: appCallbacks.importOnlineLyrics,
        handleChangeOnlineLyricsSource: appCallbacks.changeOnlineLyricsSource,
        handleMatchOnlineLyrics: playback.libraryPlayback.openLyricMatch,
        handleClearOnlineLyricsState: appCallbacks.clearOnlineLyricsState,
        handleLyricTimelineOffsetChange: playback.handleLyricTimelineOffsetChange,
        handleChangeReplayGainMode: playback.interactionBridge.handleChangeReplayGainMode,
        fmModeLabel: playback.personalFmSelectionLabel,
        handleOpenFmModePicker: palette.handleOpenFmModePicker,
        handleFmTrash: appCallbacks.handleFmTrash,
        handleNextTrack: appCallbacks.handleNextTrack,
        handlePrevTrack: playback.queueController.handlePrevTrack,
        togglePlay: playback.interactionBridge.togglePlay,
        handlePreviewVolume: playback.handlePreviewVolume,
        isNowPlayingControlDisabled: playback.isNowPlayingControlDisabled,
        openCommandPalette: palette.commandPalette.open,
        isCommandPaletteOpen: palette.commandPalette.isOpen,
        playQueue: surface.playerDisplayQueue,
        playSong: appCallbacks.panelPlaySong,
        queueScrollRef,
        shuffleQueue: playback.queueController.shuffleQueue,
        removeQueueSong: playback.queueMutations.removeQueueSong,
        moveQueueSongToEnd: playback.queueMutations.moveQueueSongToEnd,
        moveQueueSongToNext: playback.queueMutations.moveQueueSongToNext,
        saveCurrentQueueAsPlaylist: playback.libraryPlayback.saveCurrentQueueAsPlaylist,
        accountController,
        handleSyncData: handleActiveProviderSyncData,
        isSyncing: isProviderSyncing,
        handleToggleDaylight: palette.toggleDaylightMode,
        isFoliaSongLiked: playback.libraryPlayback.isFoliaSongLiked,
        shouldHidePlayerRightPanelButton: surface.shouldHidePlayerRightPanelButton,
        localSongs: playback.libraryPlayback.localSongs,
        localLibraryCatalog: playback.localLibraryCatalog,
        navigateToCollection,
    });

    const appOverlaysModel = useAppOverlaysModel({
        theme,
        closeSearchView: navigation.closeSearchView,
        handleSearchOverlaySubmit: appCallbacks.searchOverlaySubmit,
        handleSearchLoadMore: playback.queueController.handleSearchLoadMore,
        handleSearchResultPlay: playback.queueController.handleSearchResultPlay,
        handleSearchResultAddToQueue: playback.queueController.handleSearchResultAddToQueue,
        handleSearchResultArtistOpen: appCallbacks.searchResultArtistOpen,
        handleSearchResultAlbumOpen: appCallbacks.searchResultAlbumOpen,
        handleSearchResultCollectionOpen: surface.handleSearchResultCollectionOpen,
        resolveSearchResultDisplay: surface.resolveSearchResultDisplay,
        hasLocalSongs: playback.libraryPlayback.localSongs.length > 0,
        devDebugOverlayDeps: surface.devDebugOverlayDeps,
        effectiveLoopMode: playback.effectiveLoopMode,
        canToggleCurrentPlayback: surface.canToggleCurrentPlayback,
        isNowPlayingControlDisabled: playback.isNowPlayingControlDisabled,
        stageActiveEntryKind: playback.stageController.stageActiveEntryKind,
        syncStageLyricsClock: playback.stageController.syncStageLyricsClock,
        stageLyricsClockRef: playback.stageController.stageLyricsClockRef,
        togglePlay: playback.interactionBridge.togglePlay,
        toggleLoop: playback.interactionBridge.toggleLoop,
        navigateToPlayer,
        navigateFromPlayerCapsule: navigation.navigateFromPlayerCapsule,
        shouldHidePlayerProgressBar: surface.shouldHidePlayerProgressBar,
        onSeekMainAudio: playback.seekMainAudio,
        onStagePlayerSeek: publishStagePlayerPlaybackUpdate,
        isNowPlayingStageActive: playback.stageController.isNowPlayingStageActive,
        handlePrevTrack: playback.queueController.handlePrevTrack,
        handleNextTrack: appCallbacks.handleNextTrack,
        shuffleQueue: playback.queueController.shuffleQueue,
        handleLike: appCallbacks.handleLike,
        isDisplaySongLiked: palette.isDisplaySongLiked,
        invokeCommandById: palette.commandPalette.invokeCommandById,
        canInvokeCommandById: palette.commandPalette.canInvokeCommandById,
        stageNextUp: playback.stageNextUp,
        stageIsNextUp: playback.stageIsNextUp,
        stageTrackPillOnScreen: surface.stageTrackPillOnScreen,
        openSongCardPanel: surface.openSongCardPanel,
    });

    const settingsDialog = useSettingsDialogModel({
        themeController,
        themeParkInitialTheme: themeParkSeedTheme,
        onToggleNavidrome: lifecycle.handleToggleNavidromeEnabled,
        loadLyricFilterPreview: playback.libraryPlayback.loadCurrentSongLyricPreview,
        onSaveLyricFilterPattern: playback.handleSaveLyricFilterPattern,
        stageStatus: playback.stageController.stageStatus,
        stageSource: playback.stageController.stageSource,
        setStageStatus: playback.stageController.setStageStatus,
        leaveStagePlayback: playback.stageController.leaveStagePlayback,
        clearStagePlaybackSession: playback.stageController.clearStagePlaybackSession,
        clearPersistedStagePlaybackCache: playback.stageController.clearPersistedStagePlaybackCache,
        loadStageSessionIntoPlayback: playback.stageController.loadStageSessionIntoPlayback,
        nowPlayingConnectionStatus: playback.stageController.nowPlayingConnectionStatus,
        playerCapConnectionStatus: playback.stageController.playerCapConnectionStatus,
        playerCapPlayers: playback.stageController.playerCapPlayers,
        obsBrowserSourceStatus: obsBridgeState.status,
        refreshObsBrowserSourceStatus,
        lyricApiStatus,
        setLyricApiEnabled,
        onAudioOutputDeviceChange: playback.handleAudioOutputDeviceChange,
        onReplayGainModeChange: playback.interactionBridge.handleChangeReplayGainMode,
        onToggleTransparentPlayerBackground: surface.toggleTransparentModeWithHandoff,
    });

    const appDialogsModel = useAppDialogsModel({
        isLyricMatchOpen: playback.libraryPlayback.isLyricMatchOpen,
        localSongs: playback.libraryPlayback.localSongs,
        closeLyricMatch: playback.libraryPlayback.closeLyricMatch,
        handleLyricMatchComplete: playback.libraryPlayback.handleLyricMatchComplete,
        handleLyricMatchPureMusicMarkChanged: playback.libraryPlayback.handleLyricMatchPureMusicMarkChanged,
        handleNaviLyricMatchComplete: playback.libraryPlayback.handleNaviLyricMatchComplete,
        handleOnlineLyricMatchComplete: playback.libraryPlayback.handleOnlineLyricMatchComplete,
        pendingUnavailableReplacement: playback.queueController.pendingUnavailableReplacement,
        setPendingUnavailableReplacement: playback.queueController.setPendingUnavailableReplacement,
        handleUnavailableReplacementConfirm: playback.queueController.handleUnavailableReplacementConfirm,
        settingsDialog,
    });

    const latticeControls = useMemo(() => ({
        playback: palette.commandPaletteContext.playback,
        loopMode: playback.effectiveLoopMode,
        invokeCommandById: palette.commandPalette.invokeCommandById,
        canInvokeCommandById: palette.commandPalette.canInvokeCommandById,
        fmDislike: appCallbacks.handleFmTrash,
        isStageActive: playback.stageController.isNowPlayingStageActive,
        disabled: playback.isNowPlayingControlDisabled,
    }), [
        palette.commandPaletteContext.playback,
        playback.effectiveLoopMode,
        palette.commandPalette.invokeCommandById,
        palette.commandPalette.canInvokeCommandById,
        appCallbacks.handleFmTrash,
        playback.stageController.isNowPlayingStageActive,
        playback.isNowPlayingControlDisabled,
    ]);

    const { wallHandoff } = surface;

    return (
        <AppShell
            {...surface.appShellProps}
            audioElement={playback.audioElement}
        >
            {/* Android Capacitor container: syncs Foreground MediaPlaybackService, lockscreen controls, safe areas, and back presses. */}
            <AndroidNativeBridgeHost
                currentSong={playback.displaySong}
                cachedCoverUrl={playback.displayCoverUrl ?? playback.cachedCoverUrl}
                playerState={playback.displayPlayerState}
                duration={playback.displayDuration}
                currentTime={currentTime}
                audioRef={playback.runtimeRefs.audioRef}
                getDisplayAudioElement={playback.automix.getDisplayElement}
                activeDeck={playback.automix.activeDeck}
                isShowingTail={playback.isShowingTail}
                isInitialViewResolved={navigation.isInitialViewResolved}
                unknownArtistLabel={t('player.unknownArtist')}
                currentView={currentView}
                isDaylight={isDaylight}
                backgroundColor={surface.appStyle['--bg-color']}
                onNavigateHome={navigateToHome}
                onNavigateToPlayer={navigateToPlayer}
                onNavigateBackFromLattice={navigateBackFromLattice}
                onPlayExternalAudio={appCallbacks.androidPlayExternalAudio}
                onPlaySong={appCallbacks.androidPlaySong}
                onCloseOverlay={appCallbacks.androidCloseOverlay}
                onPlay={appCallbacks.androidPlay}
                onPause={appCallbacks.androidPause}
                onPrev={appCallbacks.androidPrev}
                onNext={appCallbacks.androidNext}
                onSeek={appCallbacks.androidSeek}
                loopMode={playback.effectiveLoopMode}
                isFmMode={playback.isFmMode}
                canShuffleQueue={canShuffleQueue(playback.playQueue.length, playback.isFmMode, playback.stageController.isNowPlayingStageActive)}
                onSetLoopMode={handleSetLoopMode}
                onShuffleQueue={playback.queueController.shuffleQueue}
            />
            {/* 首页层、Lattice 与两面墙共用的右下角工具按钮（WallToolsDock：交接时按钮节点不重建）。 */}
            <WallToolsDockHost host={palette.wallToolsHost}>
                {/* Home Mount Point */}
                <div
                    className="absolute inset-0 z-10"
                    data-wall-handoff-layer="home"
                    aria-hidden={!surface.shouldShowHomeSurface || undefined}
                    inert={!surface.shouldShowHomeSurface || undefined}
                    style={{
                        pointerEvents: surface.shouldShowHomeSurface && !wallHandoff.active ? 'auto' : 'none',
                        visibility: surface.isHomeSurfaceRevealed ? 'visible' : 'hidden',
                        transition: surface.isHomeSurfaceRevealed
                            ? 'visibility 0s linear 0s'
                            : 'visibility 0s linear 0.25s',
                        display: surface.isHomeFullyHidden && !wallHandoff.keepsHome ? 'none' : 'block',
                    }}
                >
                    <motion.div
                        className="absolute inset-0"
                        initial={false}
                        animate={{ opacity: surface.isHomeSurfaceRevealed ? 1 : 0 }}
                        transition={{ duration: wallHandoff.active || !surface.visualizerAroundWall.hasWallLeft ? 0 : 0.25, ease: 'easeInOut' }}
                    >
                        {currentView === 'home' || currentView === 'player' || wallHandoff.keepsHome || surface.holdsHomeForFlight ? (
                            <Home
                                model={homeModel}
                                isHomeFullyHidden={surface.isHomeFullyHidden && !wallHandoff.keepsHome}
                                isInteractive={surface.shouldShowHomeSurface}
                            />
                        ) : null}
                    </motion.div>
                </div>

                <AnimatePresence
                    initial={false}
                    onExitComplete={wallExitCompleted}
                >
                    {(currentView === 'lattice' || wallHandoff.keepsLattice) && (
                        <motion.div
                            key="lattice"
                            className={`absolute inset-0 z-10 ${wallHandoff.active ? 'pointer-events-none' : 'pointer-events-auto'}`}
                            data-wall-handoff-layer="lattice"
                            aria-hidden={currentView !== 'lattice' || undefined}
                            inert={currentView !== 'lattice' || undefined}
                            initial={wallHandoff.latticeOpacity && wallHandoff.latticeOpacity.initial !== false
                                ? { opacity: wallHandoff.latticeOpacity.initial }
                                : false}
                            animate={{ opacity: wallHandoff.latticeOpacity?.animate ?? 1 }}
                            variants={WALL_LAYER}
                            custom={surface.reduceLatticeMotion}
                            exit={wallHandoff.active ? { opacity: 0 } : 'gone'}
                            transition={{
                                duration: wallHandoff.latticeOpacity
                                    ? wallHandoff.fadeSeconds
                                    : wallHandoff.active || surface.reduceLatticeMotion ? 0 : 0.62,
                                ease: wallHandoff.latticeOpacity ? 'easeInOut' : 'easeIn',
                            }}
                        >
                            <Suspense fallback={wallHandoff.active ? null : <div className="absolute inset-0 bg-[#070707]" />}>
                                <Lattice
                                    controls={latticeControls}
                                    lyrics={palette.commandPaletteContext.shared.lyrics}
                                    lyricTheme={surface.visualizerTheme}
                                    lyricSubtitleTheme={surface.visualizerSubtitleTheme}
                                    hideTranslationSubtitle={surface.shouldHidePlayerTranslationSubtitle}
                                    currentSong={playback.displaySong}
                                    playerState={playback.displayPlayerState}
                                    currentTime={currentTime}
                                    lyricCurrentTime={lyricCurrentTime}
                                    playbackDuration={playback.displayDuration}
                                    canTogglePlayback={surface.canToggleCurrentPlayback}
                                    queue={playback.playQueue}
                                    isDaylight={isDaylight}
                                    onBack={navigateBackFromLattice}
                                    onGoHome={navigateToHome}
                                    onOpenPlayer={navigateToPlayer}
                                    onPlaySong={appCallbacks.latticePlaySong}
                                    onTogglePlayback={playback.interactionBridge.togglePlay}
                                    onSeek={playback.seekMainAudio}
                                    exploreProviderId={activeProviderId}
                                    exploreAccountId={String(homeModel.surfaceProps.user?.id ?? '')}
                                    onOpenCollection={appCallbacks.latticeOpenCollection}
                                />
                            </Suspense>
                        </motion.div>
                    )}
                </AnimatePresence>
            </WallToolsDockHost>

            {/* Folium `playback.surface`: a source's own picture under the player page, kept for the window's life. */}
            <SurfacePlaybackHost visible={currentView === 'player'} />

            {/* --- VISUALIZER (Background Layer & Main Click Target) --- */}
            <div
                role={currentView === 'player' ? 'main' : undefined}
                id={currentView === 'player' ? 'main-content' : undefined}
                tabIndex={currentView === 'player' ? -1 : undefined}
                className={`absolute inset-0 z-0${(surface.shouldHidePlayerCursor || surface.idleCursorHidden) ? ' cursor-auto-hidden' : ''}${surface.visualizerAroundWall.fadesIn ? ' visualizer-comes-up' : ''}`}
                data-testid="player-visual-surface"
                data-library-backdrop-blur={surface.blursVisualizerBackdrop || undefined}
                style={visualizerBackdropStyle(surface.blursVisualizerBackdrop)}
                onClick={playback.interactionBridge.handleContainerClick}
            >
                {currentView === 'player' && (
                    <h1 className="sr-only">{t('a11y.playerViewHeading', { defaultValue: 'Now Playing' })}</h1>
                )}
                <PlayerBottomBarLayoutContext.Provider value={currentView === 'player'}>
                    {surface.shouldMountVisualizer && (
                        <VisualizerHost
                            theme={surface.visualizerTheme}
                            subtitleTheme={surface.visualizerSubtitleTheme}
                            seed={surface.visualizerGeometrySeed}
                            isObsBrowserSourceRendering={obsBridgeState.isRendering}
                            shouldPauseVisualizerBackground={surface.shouldPauseVisualizerBackground}
                            hideTranslationSubtitle={surface.shouldHidePlayerTranslationSubtitle}
                            isPlayerPageTransparent={surface.isPlayerPageTransparent}
                            onLyricLineSeek={playback.handleMonetLyricLineSeek}
                            onBack={navigateBackFromPlayer}
                            songThemePair={themeController.songThemePair}
                            animateStyleSwitch
                        />
                    )}
                </PlayerBottomBarLayoutContext.Provider>
            </div>

            <StageSessionEmptyState
                stageSource={playback.stageController.stageSource}
                stageActiveEntryKind={playback.stageController.stageActiveEntryKind}
                nowPlayingConnectionStatus={playback.stageController.nowPlayingConnectionStatus}
                playerCapConnectionStatus={playback.stageController.playerCapConnectionStatus}
            />

            <AppOverlays model={appOverlaysModel} />

            {/* Folium `app.overlay` stage layers: above the whole app, inert unless a layer opts in. */}
            <FoliumStageLayerSlot
                slot="app.overlay"
                theme={theme}
                isDaylight={isDaylight}
                paused={playback.displayPlayerState !== PlayerState.PLAYING || lifecycle.backgroundLyricHeld}
                className="fixed inset-0 pointer-events-none z-[1000]"
            />

            {playback.transitionAnimation && playback.transitionMode === 'automix' && (
                <Suspense fallback={null}>
                    <AutomixTransitionAnimation theme={theme} isDaylight={isDaylight} />
                </Suspense>
            )}

            {/* Folium 模组宿主桥接（快照推送、动画强度与宿主动作），仅在非 Android 且存在模组桥接时挂载。 */}
            {mountFoliumMainWindowHost && palette.foliumHostActions && (
                <Suspense fallback={null}>
                    <FoliumMainWindowHost
                        theme={theme}
                        isDaylight={isDaylight}
                        setTheme={themeController.setTheme}
                        actions={palette.foliumHostActions}
                    />
                </Suspense>
            )}

            {/* 桌面端 Electron / OBS / HiFi 宿主桥接与旧版模型提示，仅在桌面 Electron 运行时按需懒加载。 */}
            {mountDesktopElectronHost && (
                <Suspense fallback={null}>
                    <DesktopElectronHost
                        isElectronWindow={isElectronWindow}
                        isDaylight={isDaylight}
                        automixEnabled={playback.automixEnabled}
                        transitionMode={playback.transitionMode}
                        preventDisplaySleepDuringPlayback={preventDisplaySleepDuringPlayback}
                        isPlaying={playback.playerState === PlayerState.PLAYING}
                        wallpaperMode={surface.wallpaperMode}
                        audioRef={playback.runtimeRefs.audioRef}
                        getDisplayAudioElement={playback.automix.getDisplayElement}
                        mainPlaybackSnapshotRef={playback.stageController.mainPlaybackSnapshotRef}
                        stageStatus={playback.stageController.stageStatus}
                        stageSource={playback.stageController.stageSource}
                        stageLyricsClockRef={playback.stageController.stageLyricsClockRef}
                        nowPlayingTrack={playback.stageController.nowPlayingTrack}
                        nowPlayingLyricPayload={playback.stageController.nowPlayingLyricPayload}
                        nowPlayingPaused={playback.stageController.nowPlayingPaused}
                        nowPlayingProgressMs={playback.stageController.nowPlayingProgressMs}
                        nowPlayingProgressQuality={playback.stageController.nowPlayingProgressQuality}
                        getNowPlayingDisplayTime={playback.stageController.getNowPlayingDisplayTime}
                        restoreStagePlaybackHandoff={playback.stageController.restoreStagePlaybackHandoff}
                        setLyrics={playback.setLyrics}
                        setIsLyricsLoading={playback.setIsLyricsLoading}
                        blobUrlRef={playback.runtimeRefs.blobUrlRef}
                        shouldAutoPlayRef={playback.runtimeRefs.shouldAutoPlay}
                        pendingResumeTimeRef={playback.runtimeRefs.pendingResumeTimeRef}
                        lastAudioRecoverySourceRef={playback.runtimeRefs.lastAudioRecoverySourceRef}
                        currentOnlineAudioUrlFetchedAtRef={playback.runtimeRefs.currentOnlineAudioUrlFetchedAtRef}
                        applyTransparentPlayerBackground={surface.handleToggleTransparentPlayerBackground}
                        restoreCachedThemeForSong={restoreCachedThemeForSong}
                        persistLastPlaybackCache={playback.persistLastPlaybackCache}
                        navigateToPlayer={navigateToPlayer}
                        pausePlayback={playback.pausePlayback}
                        resumePlayback={playback.resumePlayback}
                        handleNextTrack={playback.queueController.handleNextTrack}
                        playSong={playback.queueController.playSong}
                        isLyricsLoading={playback.isLyricsLoading}
                        effectiveLoopMode={playback.effectiveLoopMode}
                        isFmMode={playback.isFmMode}
                        mediaSessionOptions={playback.mediaSessionOptions}
                        playerChromeVisibilityMode={playerChromeVisibilityMode}
                        onRemotePlayerChromeVisibilityModeCycle={cyclePlayerChromeVisibilityMode}
                        onRemotePlayerChromeVisibilityModeSet={setPlayerChromeVisibilityModeTo}
                        isNowPlayingControlDisabledRef={playback.isNowPlayingControlDisabledRef}
                        isNowPlayingStageActive={playback.stageController.isNowPlayingStageActive}
                        mediaSessionPlayRef={playback.transportCommandRefs.mediaSessionPlayRef}
                        mediaSessionPauseRef={playback.transportCommandRefs.mediaSessionPauseRef}
                        mediaSessionPrevRef={playback.transportCommandRefs.mediaSessionPrevRef}
                        mediaSessionNextRef={playback.transportCommandRefs.mediaSessionNextRef}
                        getSyntheticStageLyricsTime={playback.stageController.getSyntheticStageLyricsTime}
                        syncStageLyricsClock={playback.stageController.syncStageLyricsClock}
                        taskbarHasTrackRef={playback.transportCommandRefs.taskbarHasTrackRef}
                        taskbarPlayerStateRef={playback.transportCommandRefs.taskbarPlayerStateRef}
                        effectiveLyricTimelineOffsetMs={playback.effectiveLyricTimelineOffsetMs}
                        onExternalPlayRequest={playback.queueController.handleStageExternalPlayRequest}
                        onRemoteCycleLoopMode={playback.cycleLoopModeFromRemote}
                        onRemoteTransitionSeek={playback.seekDuringTransition}
                        isTrackTransitionAudible={playback.automix.isTransitionAudible}
                        isLiked={palette.isDisplaySongLiked}
                        onLike={appCallbacks.handleLike}
                        remoteQueueActions={palette.wallToolsHost}
                        playQueue={playback.playQueue}
                        displayCoverUrl={playback.displayCoverUrl}
                        visualizerTheme={surface.visualizerTheme}
                        visualizerSubtitleTheme={surface.visualizerSubtitleTheme}
                        shouldHidePlayerTranslationSubtitle={surface.shouldHidePlayerTranslationSubtitle}
                        visualizerGeometrySeed={surface.visualizerGeometrySeed}
                        lyrics={playback.lyrics}
                        audioSrc={playback.audioSrc}
                        onWindowPlaybackHandoffRestoreStatusChange={setWindowPlaybackHandoffRestoreStatus}
                        toggleTransparentModeWithHandoffRef={surface.toggleTransparentModeWithHandoffRef}
                        publishStagePlayerPlaybackUpdateRef={publishStagePlayerPlaybackUpdateRef}
                        onObsBridgeStateChange={setObsBridgeState}
                        refreshObsBrowserSourceStatusRef={refreshObsBrowserSourceStatusRef}
                        onLyricApiStatusChange={setLyricApiStatus}
                        setLyricApiEnabledRef={setLyricApiEnabledRef}
                    />
                </Suspense>
            )}

            {/* 思索教程。常驻的只有悬停探测和提示胶囊；教程层自己走 React.lazy，animejs 不进 bootstrap chunk。 */}
            {supportsPonder() && (
                <Suspense fallback={null}>
                    <PonderHost theme={theme} isDaylight={isDaylight} />
                </Suspense>
            )}

            {!isAndroidRuntime && currentView === 'player' && !(playback.libraryPlayback.isLyricMatchOpen && isLocalPlaybackSong(playback.currentSong)) && (
                <Suspense fallback={null}>
                    <PlayerPanel model={playerPanelModel} />
                </Suspense>
            )}

            <AnimatePresence>
                {isAndroidRuntime && currentView === 'player' && (
                    <motion.div
                        key="android-player-overlay-shell"
                        data-testid="android-player-transition-shell"
                        className="pointer-events-none fixed inset-0 z-[75]"
                        initial={surface.reduceTransitionOverlay ? { opacity: 1, y: 0 } : { opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={surface.reduceTransitionOverlay ? { opacity: 0 } : { opacity: 0, y: 18 }}
                        transition={{
                            duration: surface.reduceTransitionOverlay ? 0 : 0.24,
                            ease: [0.22, 1, 0.36, 1],
                        }}
                    >
                        <Suspense fallback={null}>
                            <AndroidPlayerOverlay
                                currentSong={playerPanelModel.panelProps.playback.currentSong}
                                coverUrl={playerPanelModel.panelProps.playback.coverUrl}
                                playerState={playerPanelModel.panelProps.playback.playerState}
                                currentTime={currentTime}
                                duration={playback.displayDuration}
                                loopMode={playerPanelModel.panelProps.playback.loopMode}
                                isLiked={playerPanelModel.panelProps.playback.isLiked}
                                isLocalLiked={playback.libraryPlayback.isFoliaSongLiked(playerPanelModel.panelProps.playback.currentSong)}
                                visualizerMode={playerPanelModel.panelProps.playback.visualizerMode}
                                audioQuality={playerPanelModel.panelProps.account.audioQuality}
                                playQueue={playerPanelModel.panelProps.queue.playQueue}
                                onBack={playerPanelModel.panelProps.playback.onNavigateHome}
                                onTogglePlay={playerPanelModel.panelProps.playback.onTogglePlay}
                                onPrevTrack={playerPanelModel.panelProps.playback.onPrevTrack}
                                onNextTrack={playerPanelModel.panelProps.playback.onNextTrack}
                                onSeek={playback.seekMainAudio}
                                onToggleLoop={playerPanelModel.panelProps.playback.onToggleLoop}
                                onToggleLike={playerPanelModel.panelProps.playback.onLike}
                                onToggleLocalLike={appCallbacks.toggleLocalLike}
                                onToggleCloudLike={playback.libraryPlayback.handleToggleCloudLike}
                                onVisualizerModeChange={playerPanelModel.panelProps.playback.onVisualizerModeChange}
                                onAudioQualityChange={playerPanelModel.panelProps.account.onAudioQualityChange}
                                onPlaySong={playerPanelModel.panelProps.queue.onPlaySong}
                                onOpenLattice={surface.handleOpenLattice}
                                onOpenSettings={playerPanelModel.panelProps.playback.onOpenSettings}
                                isDaylight={isDaylight}
                                bgMode={bgMode}
                                hasAiTheme={Boolean(aiTheme)}
                                hasCustomTheme={themeController.hasCustomTheme}
                                isGeneratingTheme={isGeneratingTheme}
                                onSelectThemeMode={themeController.handleBgModeChange}
                                onGenerateTheme={palette.generateCurrentSongTheme}
                                onOpenThemePark={surface.handleOpenThemePark}
                                onOpenAiSettings={surface.handleOpenAiSettings}
                            />
                        </Suspense>
                    </motion.div>
                )}
            </AnimatePresence>

            <ThemeQuickEditorHost onSaveAiTheme={themeController.saveEditedAiDualTheme} onSaveCustomTheme={themeController.saveCustomDualTheme} />

            <AddToPlaylistHost
                isDaylight={isDaylight}
                onAddSongsToOnlinePlaylist={playback.libraryPlayback.addPickedSongsToOnlinePlaylist}
                onCreateOnlinePlaylistWithSongs={playback.libraryPlayback.createOnlinePlaylistWithSongs}
                onAddSongsToNavidromePlaylist={playback.libraryPlayback.addPickedSongsToNavidromePlaylist}
                onCreateNavidromePlaylistWithSongs={playback.libraryPlayback.createNavidromePlaylistWithSongs}
                isFoliaSongLiked={playback.libraryPlayback.isFoliaSongLiked}
            />

            {/* 速记簿：左缘的把手与滑出的抽屉，非模态，三个视图里都在；播放页隐藏 UI 时把手跟着藏起来。 */}
            {supportsScratchpad() && (
                <Suspense fallback={null}>
                    <ScratchpadHost
                        isDaylight={isDaylight}
                        playback={scratchpadPlayback}
                        queue={scratchpadQueue}
                        isHandleHidden={currentView === 'player' && surface.isPlayerChromeHidden}
                    />
                </Suspense>
            )}

            {/* 胶囊槽位「记下这个时刻」弹出的小框：全局一份，钉在点下的那个按钮上方。 */}
            <SongNotePinHost />

            <CommandPalette {...palette.commandPaletteProps} />

            <AppDialogs model={appDialogsModel} />
            {/* 登录窗口挂在最外层：每个资料库界面（网格、Bravais、文本）都用 openLoginWindow 打开同一个窗口。 */}
            <LoginHost account={accountController} />
            {signOutDialog}
            {!isAndroidRuntime && lifecycle.startupExperience.isReleaseNotesOpen && (
                <ReleaseNotesDialog
                    isOpen
                    isDaylight={isDaylight}
                    onClose={lifecycle.startupExperience.closeReleaseNotes}
                />
            )}
            {!isAndroidRuntime && (
                <Suspense fallback={null}>
                    <UserGuideModal theme={theme} />
                </Suspense>
            )}
            {!isAndroidRuntime && (
                <Suspense fallback={null}>
                    <PlaybackEntryViewPrompt theme={theme} />
                </Suspense>
            )}
            <LocalFolderAccessPrompt theme={theme} />
            {/* With 自动 AI 分词 on, segments a song that has no saved split by itself (issue #960). */}
            <AutoLyricSegmentationHost
                visualizerMode={surface.visualizerMode}
                isLyricsLoading={playback.isLyricsLoading}
                save={playback.lyricSegmentationActions.save}
            />
            <TrackEndCountdownHost
                enabled={surface.stageTrackPillOnScreen && playback.nextUpTrack !== null}
                duration={playback.displayDuration}
            />
        </AppShell>
    );
}
