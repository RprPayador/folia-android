import { useCallback, useEffect, useMemo, useRef, type CSSProperties, type RefObject } from 'react';
import type { TFunction } from 'i18next';
import { useShallow } from 'zustand/react/shallow';
import type {
    Album,
    Artist,
    DualTheme,
    LyricData,
    PlaybackContext,
    PlayerState,
    SongResult,
    Theme,
    UnifiedSong,
} from '../../../types';
import type { MediaId } from '../../../types/onlineMusic';
import type { PlayerChromeVisibilityMode } from '../../../types/remoteControl';
import type { AppView } from '../../../stores/useAppViewStore';
import { useAppViewStore } from '../../../stores/useAppViewStore';
import { useAppChromeStore } from '../../../stores/useAppChromeStore';
import { useDesktopSettingsStore } from '../../../stores/useDesktopSettingsStore';
import { usePlayerChromeSettingsStore } from '../../../stores/usePlayerChromeSettingsStore';
import { useStageSettingsStore } from '../../../stores/useStageSettingsStore';
import { useThemeSettingsStore } from '../../../stores/useThemeSettingsStore';
import { useTypographySettingsStore } from '../../../stores/useTypographySettingsStore';
import { useVisualizerSettingsStore } from '../../../stores/useVisualizerSettingsStore';
import { openSettings } from '../../../stores/useSettingsModalStore';
import { setStatusMessage as setStatusMsg } from '../../../stores/useStatusMessageStore';
import { selectLibraryOccludesPlayer, selectLibraryPlayerBackdrop, useLibraryPlayerOcclusionStore } from '../../../stores/useLibraryPlayerOcclusionStore';
import { useWallHandoffStore } from '../../../stores/useWallHandoffStore';
import { isLibrarySearchCollection, type SearchCollectionResult } from '../../../stores/useSearchNavigationStore';
import { useAndroidUiStore } from '../../android/androidUiStore';
import { useHifiTrackStore } from '../../../services/hifi/hifiPlayback';
import { omni } from '../../../services/onlineMusic/omni';
import { resolveSongCatalogRef } from '../../../services/onlineMusic/catalogRefs';
import { applyLocalLibraryEntityDisplay } from '../../../services/playbackAdapters';
import { BASE_DUAL_THEME, DAYLIGHT_THEME, DEFAULT_THEME } from '../../../services/baseThemes';
import { FALLBACK_AI_DUAL_THEME } from '../../../services/themeSanitizer';
import { getElectronBridge } from '../../../platform/runtime';
import { isWallLibrarySuite, useActiveLibrarySuiteId } from '../../../library/app/librarySuiteChoice';
import { resolveClassicHomeSurfaceActive } from '../../../library/app/classicHomeSurfaceActive';
import { useMorphKeepsHost } from '../../collectionFlight';
import { useVisualizerAroundWall } from '../lattice/wallLayer';
import { createPanelNavigation } from '../navigation/createPanelNavigation';
import type { GridViewCollectionDescriptor } from '../home/gridViewCollectionAdapters';
import {
    createSearchAlbumCollection,
    createSearchArtistCollection,
    createSearchResultCollection,
} from '../search/searchCollectionAdapters';
import { shouldShowNowPlayingToast } from '../overlays/now-playing-toast/nowPlayingToastVisibility';
import {
    runTransportButtonAction,
    type TransportButtonAction,
    type useTransportCommandRefs,
} from '../playback/bridges/useTransportCommandRefs';
import type { useAppNavigation } from '../../../hooks/useAppNavigation';
import type { useStagePlaybackController } from '../playback/useStagePlaybackController';
import type { useLocalLibraryCatalog } from '../../../hooks/useLocalLibraryCatalog';
import { useIdleCursorHide } from '../../../hooks/useIdleCursorHide';
import { useLibraryOcclusionSettled } from '../../../hooks/useLibraryOcclusionSettled';
import { usePlayerBottomBarOffset } from '../../../hooks/usePlayerBottomBarOffset';
import { usePlayerBottomBarPositioningEntry } from '../../../hooks/usePlayerBottomBarPositioningEntry';
import { useRandomVisualizerMode } from '../../../hooks/useRandomVisualizerMode';
import { useReducedMotionFor } from '../../../hooks/useReducedMotionFor';
import { buildLocalLibraryIndex } from '../../../utils/localLibraryIndex';
import { buildAppStyle } from './buildAppStyle';
import { buildHomeSurfacePresentation } from './buildHomeSurfacePresentation';
import { buildPlayerViewFlags } from './buildPlayerViewFlags';
import { buildVisualizerTheme } from './buildVisualizerTheme';
import { resolveVisualizerBackdropBlur } from './playerVisualizerBackdrop';
import { shouldMountPlayerVisualizer } from './playerVisualizerMount';
import { useWallHandoffDirector } from './wallHandoffDirector';
import { resolveWallHandoffPresentation } from './wallHandoffPresentation';

// src/components/app/presentation/useAppSurfaceOrchestrator.ts
// 视图层与跨端壳层编排 Hook：封装 Home/Lattice/Player/Wall 的显隐与交接、播放器面板离开视图自动收起、
// 桌面透明窗口回退、主窗口穿透切换回调、AppShell 属性装配及展示期目录/导航适配。

const DEV_DEBUG_SHORTCUT_LABEL = 'Alt+Shift+D';

export interface AppShellViewProps {
    appStyle: CSSProperties;
    isElectronWindow: boolean;
    hideFullscreenButton: boolean;
    usesCustomWindowChrome: boolean;
    useCustomWindowRadius: boolean;
    showTransparentWindowBorder: boolean;
    isPlayerView: boolean;
    isTitlebarRevealed: boolean;
    alwaysShowMainWindowTitlebar: boolean;
    isMainWindowClickThroughEnabled: boolean;
    showMainWindowClickThroughToggle: boolean;
    isDaylight: boolean;
    theme: Theme;
    onToggleMainWindowClickThrough: () => void;
    onClickThroughTransportAction: (action: TransportButtonAction) => void;
}

export interface UseAppSurfaceOrchestratorOptions {
    t: TFunction;
    currentView: AppView;
    isSettingsModalOpen: boolean;
    isSearchOpen?: boolean;
    isAndroidRuntime: boolean;
    isElectronWindow: boolean;
    mountDesktopElectronHost: boolean;
    preloadLattice: () => Promise<unknown>;
    navigateDirectHome: () => void;
    navigateToLattice: () => void;
    navigateToPlayer: () => void;
    navigateToCollection: ReturnType<typeof useAppNavigation>['navigateToCollection'];
    theme: Theme;
    bgMode: 'default' | 'ai' | 'custom';
    aiTheme: DualTheme | null;
    customTheme: DualTheme | null;
    playerChromeVisibilityMode: PlayerChromeVisibilityMode;
    currentSong: SongResult | null;
    displaySong: SongResult | null;
    lyrics: LyricData | null;
    audioSrc: string | null;
    coverUrl: string | null;
    duration: number;
    playerState: PlayerState;
    playQueue: SongResult[];
    playbackRoute: 'web' | 'hifi' | 'external';
    activePlaybackContext: PlaybackContext;
    isNowPlayingControlDisabled: boolean;
    isNowPlayingControlDisabledRef: RefObject<boolean>;
    audioRef: RefObject<HTMLAudioElement | null>;
    transportCommandRefs: ReturnType<typeof useTransportCommandRefs>;
    localLibraryCatalog: ReturnType<typeof useLocalLibraryCatalog>;
    audioAnalysisActiveRef: RefObject<boolean>;
    stageController: Pick<
        ReturnType<typeof useStagePlaybackController>,
        | 'stageActiveEntryKind'
        | 'stageSource'
        | 'nowPlayingConnectionStatus'
        | 'isNowPlayingStageActive'
        | 'nowPlayingPaused'
        | 'nowPlayingProgressMs'
        | 'nowPlayingProgressQuality'
        | 'nowPlayingTrack'
        | 'nowPlayingLyricPayload'
        | 'nowPlayingDebugInfo'
    >;
}

export const useAppSurfaceOrchestrator = ({
    t,
    currentView,
    isSettingsModalOpen,
    isSearchOpen = false,
    isAndroidRuntime,
    isElectronWindow,
    mountDesktopElectronHost,
    preloadLattice,
    navigateDirectHome,
    navigateToLattice,
    navigateToPlayer,
    navigateToCollection,
    theme,
    bgMode,
    aiTheme,
    customTheme,
    playerChromeVisibilityMode,
    currentSong,
    displaySong,
    lyrics,
    audioSrc,
    coverUrl,
    duration,
    playerState,
    playQueue,
    playbackRoute,
    activePlaybackContext,
    isNowPlayingControlDisabled,
    isNowPlayingControlDisabledRef,
    audioRef,
    transportCommandRefs,
    localLibraryCatalog,
    audioAnalysisActiveRef,
    stageController,
}: UseAppSurfaceOrchestratorOptions) => {
    const { stageActiveEntryKind } = stageController;
    const {
        isPanelOpen,
        setIsPanelOpen,
        setPanelTab,
        isHomeFullyHidden,
        setIsHomeFullyHidden,
    } = useAppViewStore(useShallow(state => ({
        isPanelOpen: state.isPanelOpen,
        setIsPanelOpen: state.setIsPanelOpen,
        setPanelTab: state.setPanelTab,
        isHomeFullyHidden: state.isHomeFullyHidden,
        setIsHomeFullyHidden: state.setIsHomeFullyHidden,
    })));
    const {
        isTitlebarRevealed,
        showTransparentWindowBorder,
        isMainWindowClickThroughEnabled,
        isClickThroughToggleHotspotActive,
        setIsClickThroughToggleHotspotActive,
        setIsPlayerPanelGuideHotspotActive,
        isPlayerChromeHidden,
    } = useAppChromeStore(useShallow(state => ({
        isTitlebarRevealed: state.isTitlebarRevealed,
        showTransparentWindowBorder: state.showTransparentWindowBorder,
        isMainWindowClickThroughEnabled: state.isMainWindowClickThroughEnabled,
        isClickThroughToggleHotspotActive: state.isClickThroughToggleHotspotActive,
        setIsClickThroughToggleHotspotActive: state.setIsClickThroughToggleHotspotActive,
        setIsPlayerPanelGuideHotspotActive: state.setIsPlayerPanelGuideHotspotActive,
        isPlayerChromeHidden: state.isPlayerChromeHidden,
    })));
    const wallpaperMode = useDesktopSettingsStore(state => state.wallpaperMode);
    const { stageTrackPillMode, stageTrackPillOnHome } = useStageSettingsStore(useShallow(state => ({
        stageTrackPillMode: state.stageTrackPillMode,
        stageTrackPillOnHome: state.stageTrackPillOnHome,
    })));
    const { disableHomeDynamicBackground, isDaylight } = useThemeSettingsStore(useShallow(state => ({
        disableHomeDynamicBackground: state.disableHomeDynamicBackground,
        isDaylight: state.isDaylight,
    })));
    const {
        hidePlayerProgressBar,
        playerBottomBarOffset,
        hidePlayerRightPanelButton,
        transparentPlayerBackground,
        enablePlayerPageNativeBlur,
        autoHideCursorWithPlayerChrome,
        hideCursorWhenIdle,
        alwaysShowMainWindowTitlebar,
        hideFullscreenButton,
    } = usePlayerChromeSettingsStore(useShallow(state => ({
        hidePlayerProgressBar: state.hidePlayerProgressBar,
        playerBottomBarOffset: state.playerBottomBarOffset,
        hidePlayerRightPanelButton: state.hidePlayerRightPanelButton,
        transparentPlayerBackground: state.transparentPlayerBackground,
        enablePlayerPageNativeBlur: state.enablePlayerPageNativeBlur,
        autoHideCursorWithPlayerChrome: state.autoHideCursorWithPlayerChrome,
        hideCursorWhenIdle: state.hideCursorWhenIdle,
        alwaysShowMainWindowTitlebar: state.alwaysShowMainWindowTitlebar,
        hideFullscreenButton: state.hideFullscreenButton,
    })));
    const handleToggleTransparentPlayerBackground = usePlayerChromeSettingsStore(
        state => state.handleToggleTransparentPlayerBackground,
    );
    const {
        hidePlayerTranslationSubtitle,
        lyricsFontStyle,
        lyricsFontWeight,
        lyricsFontFallbackFamilies,
        subtitleFontInheritsLyrics,
        subtitleFontStyle,
        subtitleFontWeight,
        subtitleFontFamily,
        subtitleFontFallbackFamilies,
        lyricsCustomFontFamily,
    } = useTypographySettingsStore(useShallow(state => ({
        hidePlayerTranslationSubtitle: state.hidePlayerTranslationSubtitle,
        lyricsFontStyle: state.lyricsFontStyle,
        lyricsFontWeight: state.lyricsFontWeight,
        lyricsFontFallbackFamilies: state.lyricsFontFallbackFamilies,
        subtitleFontInheritsLyrics: state.subtitleFontInheritsLyrics,
        subtitleFontStyle: state.subtitleFontStyle,
        subtitleFontWeight: state.subtitleFontWeight,
        subtitleFontFamily: state.subtitleFontFamily,
        subtitleFontFallbackFamilies: state.subtitleFontFallbackFamilies,
        lyricsCustomFontFamily: state.lyricsCustomFont?.family ?? null,
    })));
    const {
        visualizerMode,
        randomVisualizerModePerSong,
        randomVisualizerModes,
    } = useVisualizerSettingsStore(useShallow(state => ({
        visualizerMode: state.visualizerMode,
        randomVisualizerModePerSong: state.randomVisualizerModePerSong,
        randomVisualizerModes: state.randomVisualizerModes,
    })));
    const handleSetVisualizerMode = useVisualizerSettingsStore(state => state.handleSetVisualizerMode);

    const reduceLatticeMotion = useReducedMotionFor('lattice');
    const reduceTransitionOverlay = useReducedMotionFor('transitionOverlay');
    const visualizerAroundWall = useVisualizerAroundWall();

    usePlayerBottomBarOffset(playerBottomBarOffset);
    usePlayerBottomBarPositioningEntry(navigateToPlayer);

    useRandomVisualizerMode({
        currentSong,
        enabled: randomVisualizerModePerSong,
        modes: randomVisualizerModes,
        visualizerMode,
        setVisualizerMode: handleSetVisualizerMode,
    });

    // Auto-close the player panel when leaving the player view
    useEffect(() => {
        if (currentView !== 'player' && isPanelOpen) {
            setIsPanelOpen(false);
        }
    }, [currentView, isPanelOpen, setIsPanelOpen]);

    useEffect(() => {
        if (isPanelOpen) {
            setIsPlayerPanelGuideHotspotActive(previous => previous ? false : previous);
        }
    }, [isPanelOpen, setIsPlayerPanelGuideHotspotActive]);

    // Desktop transparent window handoff fallback when DesktopElectronHost is not mounted.
    const toggleTransparentModeWithHandoffRef = useRef<(enabled: boolean) => Promise<void>>((enabled: boolean) => {
        handleToggleTransparentPlayerBackground(enabled);
        return Promise.resolve();
    });
    useEffect(() => {
        if (!mountDesktopElectronHost) {
            toggleTransparentModeWithHandoffRef.current = (enabled: boolean) => {
                handleToggleTransparentPlayerBackground(enabled);
                return Promise.resolve();
            };
        }
    }, [handleToggleTransparentPlayerBackground, mountDesktopElectronHost]);
    const toggleTransparentModeWithHandoff = useCallback(
        (enabled: boolean) => toggleTransparentModeWithHandoffRef.current(enabled),
        [],
    );

    const { handleDirectHomeFromPanel } = useMemo(
        () => createPanelNavigation(navigateDirectHome),
        [navigateDirectHome],
    );
    const openHomeCollection = useCallback(
        (collection: GridViewCollectionDescriptor) => navigateToCollection(collection, 'home'),
        [navigateToCollection],
    );
    const openSongCardPanel = useCallback(() => {
        setPanelTab('cover');
        setIsPanelOpen(true);
    }, [setIsPanelOpen, setPanelTab]);

    const handleOpenLattice = useCallback(() => navigateToLattice(), [navigateToLattice]);
    const handleOpenThemePark = useCallback(() => openSettings('options', 'themePark'), []);
    const handleOpenAiSettings = useCallback(() => openSettings('options', 'ai', null, 'electronSettings'), []);

    const isPlayerPageTransparent = transparentPlayerBackground || enablePlayerPageNativeBlur;
    const appStyle = useMemo(() => buildAppStyle({
        bgMode,
        isDaylight,
        theme,
        daylightTheme: DAYLIGHT_THEME,
        defaultTheme: DEFAULT_THEME,
        transparentBackground: isPlayerPageTransparent,
    }), [bgMode, isDaylight, isPlayerPageTransparent, theme]);

    const usesCustomWindowChrome = isElectronWindow && !wallpaperMode;
    const { visualizerTheme, visualizerSubtitleTheme, visualizerGeometrySeed } = useMemo(() => buildVisualizerTheme({
        appStyle,
        theme,
        lyricsFontStyle,
        lyricsFontWeight,
        lyricsCustomFontFamily,
        lyricsFontFallbackFamilies,
        subtitleFontInheritsLyrics,
        subtitleFontStyle,
        subtitleFontWeight,
        subtitleFontFamily,
        subtitleFontFallbackFamilies,
        currentSongId: displaySong?.id,
        visualizerMode,
    }), [
        appStyle,
        displaySong?.id,
        lyricsCustomFontFamily,
        lyricsFontFallbackFamilies,
        lyricsFontStyle,
        lyricsFontWeight,
        subtitleFontFallbackFamilies,
        subtitleFontFamily,
        subtitleFontInheritsLyrics,
        subtitleFontStyle,
        subtitleFontWeight,
        theme,
        visualizerMode,
    ]);

    const hasHifiTrack = useHifiTrackStore(state => state.current !== null);
    const {
        isPlayerView,
        shouldPauseVisualizerBackground,
        shouldHidePlayerProgressBar,
        shouldHidePlayerTranslationSubtitle,
        shouldHidePlayerRightPanelButton,
        canToggleCurrentPlayback,
    } = useMemo(() => buildPlayerViewFlags({
        currentView,
        disableHomeDynamicBackground,
        hidePlayerProgressBar,
        hidePlayerTranslationSubtitle,
        hidePlayerRightPanelButton,
        isNowPlayingControlDisabled,
        activePlaybackContext,
        stageActiveEntryKind,
        audioSrc,
        duration,
        playbackRoute,
        hasHifiTrack,
        hasExternalSong: Boolean(currentSong && omni.canPlayExternally(currentSong)),
    }), [
        activePlaybackContext,
        audioSrc,
        currentSong,
        currentView,
        disableHomeDynamicBackground,
        duration,
        hasHifiTrack,
        hidePlayerProgressBar,
        hidePlayerRightPanelButton,
        hidePlayerTranslationSubtitle,
        isNowPlayingControlDisabled,
        playbackRoute,
        stageActiveEntryKind,
    ]);

    const shouldHidePlayerCursor = isPlayerView
        && autoHideCursorWithPlayerChrome
        && playerChromeVisibilityMode === 'auto-hide'
        && !isMainWindowClickThroughEnabled
        && isPlayerChromeHidden;
    const idleCursorHidden = useIdleCursorHide(isPlayerView && hideCursorWhenIdle && !isMainWindowClickThroughEnabled);

    const activeLibrarySuiteId = useActiveLibrarySuiteId();
    const stageTrackPillOnScreen = shouldShowNowPlayingToast({
        mode: stageTrackPillMode,
        view: currentView,
        showOnHome: stageTrackPillOnHome,
        homeIsWall: isWallLibrarySuite(activeLibrarySuiteId),
    });

    // Wall handoff & Home / Lattice / Visualizer visibility
    useWallHandoffDirector();
    const wallHandoffSession = useWallHandoffStore(state => state.session);
    const wallHandoff = resolveWallHandoffPresentation(wallHandoffSession);
    const hasHomeWallPeer = useWallHandoffStore(state => state.homePeer !== null);
    useEffect(() => {
        if (!hasHomeWallPeer) return undefined;
        const timer = setTimeout(() => { void preloadLattice(); }, 1500);
        return () => clearTimeout(timer);
    }, [hasHomeWallPeer, preloadLattice]);

    const { shouldKeepHomeMounted, shouldShowHomeSurface, shouldRevealHomeSurface } = buildHomeSurfacePresentation({
        currentView,
        isSettingsModalOpen,
        isPanelOpen,
        isSearchOpen,
        keepsHomeForHandoff: wallHandoff.keepsHome,
    });
    const holdsHomeForFlight = useMorphKeepsHost(currentView === 'lattice');
    const isHomeSurfaceRevealed = shouldRevealHomeSurface || holdsHomeForFlight;
    useEffect(() => {
        if (shouldKeepHomeMounted || holdsHomeForFlight) {
            setIsHomeFullyHidden(false);
            return undefined;
        }
        const timer = setTimeout(() => setIsHomeFullyHidden(true), 350);
        return () => clearTimeout(timer);
    }, [holdsHomeForFlight, setIsHomeFullyHidden, shouldKeepHomeMounted]);

    const libraryOccludesPlayer = useLibraryPlayerOcclusionStore(selectLibraryOccludesPlayer);
    const hasLibraryOcclusionSettled = useLibraryOcclusionSettled(shouldRevealHomeSurface && libraryOccludesPlayer);
    const androidUseClassicGrid = useAndroidUiStore(state => state.useClassicGrid);
    const androidHomeOccludesPlayer = !resolveClassicHomeSurfaceActive(isAndroidRuntime, androidUseClassicGrid) && currentView === 'home';
    const shouldMountVisualizer = !androidHomeOccludesPlayer && shouldMountPlayerVisualizer({
        currentView,
        hasLatticeExited: wallHandoff.active ? visualizerAroundWall.hasWallLeft : visualizerAroundWall.isUp,
        shouldRevealHomeSurface,
        libraryOccludesPlayer: libraryOccludesPlayer || androidHomeOccludesPlayer,
        hasLibraryOcclusionSettled: hasLibraryOcclusionSettled || androidHomeOccludesPlayer,
        handoffKeepsVisualizer: wallHandoff.keepsVisualizer,
    });
    audioAnalysisActiveRef.current = !isAndroidRuntime || shouldMountVisualizer;

    const libraryBackdropBlur = useLibraryPlayerOcclusionStore(state => selectLibraryPlayerBackdrop(state).blur);
    const blursVisualizerBackdrop = resolveVisualizerBackdropBlur({ shouldRevealHomeSurface, backdropBlur: libraryBackdropBlur });

    const handleToggleMainWindowClickThrough = useCallback(() => {
        const nextEnabled = !isMainWindowClickThroughEnabled;
        if (!nextEnabled) {
            setIsClickThroughToggleHotspotActive(false);
        }
        const electron = getElectronBridge();
        if (electron) {
            void electron.setMainWindowClickThroughEnabled(nextEnabled);
            if (!nextEnabled) {
                void electron.setMainWindowClickThroughUnlockHover(false);
            }
        }
    }, [isMainWindowClickThroughEnabled, setIsClickThroughToggleHotspotActive]);

    const handleClickThroughTransportAction = useCallback((action: TransportButtonAction) => {
        runTransportButtonAction({ ...transportCommandRefs, isNowPlayingControlDisabledRef, audioRef }, action);
    }, [audioRef, isNowPlayingControlDisabledRef, transportCommandRefs]);

    const appShellProps: AppShellViewProps = useMemo(() => ({
        appStyle,
        isElectronWindow,
        hideFullscreenButton,
        usesCustomWindowChrome,
        useCustomWindowRadius: isElectronWindow && transparentPlayerBackground && !wallpaperMode,
        showTransparentWindowBorder,
        isPlayerView,
        isTitlebarRevealed,
        alwaysShowMainWindowTitlebar,
        isMainWindowClickThroughEnabled,
        showMainWindowClickThroughToggle: isMainWindowClickThroughEnabled ? isClickThroughToggleHotspotActive : isTitlebarRevealed,
        isDaylight,
        theme,
        onToggleMainWindowClickThrough: handleToggleMainWindowClickThrough,
        onClickThroughTransportAction: handleClickThroughTransportAction,
    }), [
        alwaysShowMainWindowTitlebar,
        appStyle,
        handleClickThroughTransportAction,
        handleToggleMainWindowClickThrough,
        hideFullscreenButton,
        isClickThroughToggleHotspotActive,
        isDaylight,
        isElectronWindow,
        isMainWindowClickThroughEnabled,
        isPlayerView,
        isTitlebarRevealed,
        showTransparentWindowBorder,
        theme,
        transparentPlayerBackground,
        usesCustomWindowChrome,
        wallpaperMode,
    ]);

    const handleSearchResultArtistOpen = useCallback(async (
        track: UnifiedSong,
        artistName: string,
        artistId?: MediaId,
        entityId?: string,
    ) => {
        try {
            const collection = await createSearchArtistCollection(track, artistName, artistId, entityId);
            if (collection) {
                navigateToCollection(collection, 'search');
                return;
            }
        } catch (error) {
            console.warn('[CatalogNavigation] Failed to resolve artist:', error);
        }
        setStatusMsg({ type: 'error', text: t('search.catalogUnavailable') });
    }, [navigateToCollection, t]);

    const handleSearchResultAlbumOpen = useCallback(async (
        track: UnifiedSong,
        albumName: string,
        albumId?: MediaId,
        entityId?: string,
    ) => {
        try {
            const collection = await createSearchAlbumCollection(track, albumName, albumId, entityId);
            if (collection) {
                navigateToCollection(collection, 'search');
                return;
            }
        } catch (error) {
            console.warn('[CatalogNavigation] Failed to resolve album:', error);
        }
        setStatusMsg({ type: 'error', text: t('search.catalogUnavailable') });
    }, [navigateToCollection, t]);

    const handleSearchResultCollectionOpen = useCallback((collection: SearchCollectionResult) => {
        navigateToCollection(
            isLibrarySearchCollection(collection) ? collection : createSearchResultCollection(collection),
            'search',
        );
    }, [navigateToCollection]);

    const handlePlayerPanelAlbumSelect = useCallback(async (song: SongResult, album: Album) => {
        try {
            const ref = await resolveSongCatalogRef(song as UnifiedSong, 'album', album);
            if (ref) {
                navigateToCollection({
                    source: 'online',
                    providerId: ref.providerId,
                    id: ref.id,
                    type: 'album',
                    name: album.name || t('home.albums'),
                    coverUrl: album.coverUrl,
                }, 'player');
                return;
            }
        } catch (error) {
            console.warn('[CatalogNavigation] Failed to resolve player album:', error);
        }
        setStatusMsg({ type: 'error', text: t('search.catalogUnavailable') });
    }, [navigateToCollection, t]);

    const handlePlayerPanelArtistSelect = useCallback(async (song: SongResult, artist: Artist) => {
        try {
            const ref = await resolveSongCatalogRef(song as UnifiedSong, 'artist', artist);
            if (ref) {
                navigateToCollection({
                    source: 'online',
                    providerId: ref.providerId,
                    id: ref.id,
                    type: 'artist',
                    name: artist.name || t('navidrome.artists'),
                }, 'player');
                return;
            }
        } catch (error) {
            console.warn('[CatalogNavigation] Failed to resolve player artist:', error);
        }
        setStatusMsg({ type: 'error', text: t('search.catalogUnavailable') });
    }, [navigateToCollection, t]);

    const playerDisplayCatalogIndex = useMemo(() => buildLocalLibraryIndex(
        localLibraryCatalog.entities,
        localLibraryCatalog.assignments,
    ), [localLibraryCatalog.assignments, localLibraryCatalog.entities]);
    const playerDisplayCurrentSong = useMemo(() => (
        displaySong
            ? applyLocalLibraryEntityDisplay(displaySong, localLibraryCatalog, playerDisplayCatalogIndex)
            : null
    ), [displaySong, localLibraryCatalog, playerDisplayCatalogIndex]);
    const playerDisplayQueue = useMemo(() => (
        playQueue.map(song => applyLocalLibraryEntityDisplay(song, localLibraryCatalog, playerDisplayCatalogIndex))
    ), [localLibraryCatalog, playQueue, playerDisplayCatalogIndex]);
    const resolveSearchResultDisplay = useCallback((track: UnifiedSong) => (
        track.isLocal
            ? applyLocalLibraryEntityDisplay(track, localLibraryCatalog, playerDisplayCatalogIndex)
            : track
    ), [localLibraryCatalog, playerDisplayCatalogIndex]);

    const nowPlayingDebugSnapshot = useMemo(() => (
        stageController.stageSource === 'now-playing'
            ? {
                connectionStatus: stageController.nowPlayingConnectionStatus,
                isActive: stageController.isNowPlayingStageActive,
                paused: stageController.nowPlayingPaused,
                progressMs: stageController.nowPlayingProgressMs,
                progressQuality: stageController.nowPlayingProgressQuality,
                trackTitle: stageController.nowPlayingTrack?.title ?? stageController.nowPlayingLyricPayload?.title ?? null,
                durationSec: (stageController.nowPlayingTrack?.durationMs ?? stageController.nowPlayingLyricPayload?.durationMs ?? 0) / 1000,
                ...stageController.nowPlayingDebugInfo,
            }
            : null
    ), [
        stageController.isNowPlayingStageActive,
        stageController.nowPlayingConnectionStatus,
        stageController.nowPlayingDebugInfo,
        stageController.nowPlayingLyricPayload?.durationMs,
        stageController.nowPlayingLyricPayload?.title,
        stageController.nowPlayingPaused,
        stageController.nowPlayingProgressMs,
        stageController.nowPlayingProgressQuality,
        stageController.nowPlayingTrack?.durationMs,
        stageController.nowPlayingTrack?.title,
        stageController.stageSource,
    ]);
    const activeDualTheme = useMemo(() => {
        if (bgMode === 'custom' && customTheme) {
            return customTheme;
        }
        if (bgMode === 'ai') {
            return aiTheme ?? FALLBACK_AI_DUAL_THEME;
        }
        return BASE_DUAL_THEME;
    }, [bgMode, customTheme, aiTheme]);

    const devDebugOverlayDeps = useMemo(() => ({
        shortcutLabel: DEV_DEBUG_SHORTCUT_LABEL,
        currentSong,
        playerState,
        lyrics,
        audioSrc,
        coverUrl,
        nowPlayingDebug: nowPlayingDebugSnapshot,
        themeMode: bgMode,
        activeDualTheme,
    }), [
        activeDualTheme,
        audioSrc,
        bgMode,
        coverUrl,
        currentSong,
        lyrics,
        nowPlayingDebugSnapshot,
        playerState,
    ]);

    return {
        appStyle,
        appShellProps,
        isDaylight,
        wallpaperMode,
        transparentPlayerBackground,
        handleToggleTransparentPlayerBackground,
        toggleTransparentModeWithHandoffRef,
        toggleTransparentModeWithHandoff,
        handleToggleMainWindowClickThrough,
        isHomeFullyHidden,
        isPlayerChromeHidden,
        visualizerMode,
        visualizerTheme,
        visualizerSubtitleTheme,
        visualizerGeometrySeed,
        visualizerAroundWall,
        reduceLatticeMotion,
        reduceTransitionOverlay,
        isPlayerPageTransparent,
        isPlayerView,
        shouldPauseVisualizerBackground,
        shouldHidePlayerProgressBar,
        shouldHidePlayerTranslationSubtitle,
        shouldHidePlayerRightPanelButton,
        canToggleCurrentPlayback,
        shouldHidePlayerCursor,
        idleCursorHidden,
        stageTrackPillOnScreen,
        wallHandoff,
        shouldShowHomeSurface,
        isHomeSurfaceRevealed,
        holdsHomeForFlight,
        shouldMountVisualizer,
        blursVisualizerBackdrop,
        handleDirectHomeFromPanel,
        openHomeCollection,
        openSongCardPanel,
        handleOpenLattice,
        handleOpenThemePark,
        handleOpenAiSettings,
        handleSearchResultArtistOpen,
        handleSearchResultAlbumOpen,
        handleSearchResultCollectionOpen,
        handlePlayerPanelAlbumSelect,
        handlePlayerPanelArtistSelect,
        playerDisplayCurrentSong,
        playerDisplayQueue,
        resolveSearchResultDisplay,
        devDebugOverlayDeps,
    };
};
