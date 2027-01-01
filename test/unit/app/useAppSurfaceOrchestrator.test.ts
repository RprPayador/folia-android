// @vitest-environment jsdom
import { act, createElement, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { PlayerState, type Album, type Artist, type SongResult, type UnifiedSong } from '@/types';
import type { MediaId } from '@/types/onlineMusic';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { useAppViewStore, type AppView } from '@/stores/useAppViewStore';
import { useAppChromeStore } from '@/stores/useAppChromeStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { useWallHandoffStore } from '@/stores/useWallHandoffStore';
import type { GridViewCollectionDescriptor } from '@/components/app/home/gridViewCollectionAdapters';
import type { useTransportCommandRefs } from '@/components/app/playback/bridges/useTransportCommandRefs';

// test/unit/app/useAppSurfaceOrchestrator.test.ts
// 验证视图层与跨端壳层编排 Hook 的播放器面板离开自动收起、Home/Lattice/Player 显隐切换、
// 桌面透明窗口回退、主窗口穿透切换回调及 AppShell 属性装配。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    setMainWindowClickThroughEnabled: vi.fn<(enabled: boolean) => Promise<void>>(),
    setMainWindowClickThroughUnlockHover: vi.fn<(hovered: boolean) => Promise<void>>(),
    getElectronBridge: vi.fn(),
    useWallHandoffDirector: vi.fn(),
    useRandomVisualizerMode: vi.fn(),
    usePlayerBottomBarOffset: vi.fn(),
    usePlayerBottomBarPositioningEntry: vi.fn(),
    useIdleCursorHide: vi.fn(() => false),
    useLibraryOcclusionSettled: vi.fn(() => false),
    createSearchArtistCollection: vi.fn<(track: UnifiedSong, artistName: string, artistId?: MediaId, entityId?: string) => Promise<GridViewCollectionDescriptor | null>>(),
    createSearchAlbumCollection: vi.fn<(track: UnifiedSong, albumName: string, albumId?: MediaId, entityId?: string) => Promise<GridViewCollectionDescriptor | null>>(),
    resolveSongCatalogRef: vi.fn<(song: UnifiedSong, kind: 'album' | 'artist', target: Album | Artist) => Promise<{ providerId: string; id: MediaId } | null>>(),
}));

vi.mock('@/platform/runtime', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        getElectronBridge: mocks.getElectronBridge,
    };
});
vi.mock('@/components/app/presentation/wallHandoffDirector', () => ({
    useWallHandoffDirector: mocks.useWallHandoffDirector,
}));
vi.mock('@/hooks/useRandomVisualizerMode', () => ({
    useRandomVisualizerMode: mocks.useRandomVisualizerMode,
}));
vi.mock('@/hooks/usePlayerBottomBarOffset', () => ({
    usePlayerBottomBarOffset: mocks.usePlayerBottomBarOffset,
}));
vi.mock('@/hooks/usePlayerBottomBarPositioningEntry', () => ({
    usePlayerBottomBarPositioningEntry: mocks.usePlayerBottomBarPositioningEntry,
}));
vi.mock('@/hooks/useIdleCursorHide', () => ({
    useIdleCursorHide: mocks.useIdleCursorHide,
}));
vi.mock('@/hooks/useLibraryOcclusionSettled', () => ({
    useLibraryOcclusionSettled: mocks.useLibraryOcclusionSettled,
}));
vi.mock('@/components/app/search/searchCollectionAdapters', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        createSearchArtistCollection: mocks.createSearchArtistCollection,
        createSearchAlbumCollection: mocks.createSearchAlbumCollection,
    };
});
vi.mock('@/services/onlineMusic/catalogRefs', () => ({
    resolveSongCatalogRef: mocks.resolveSongCatalogRef,
}));

import { useAppSurfaceOrchestrator } from '@/components/app/presentation/useAppSurfaceOrchestrator';

describe('useAppSurfaceOrchestrator', () => {
    let container: HTMLDivElement;
    let root: Root;
    let latest: ReturnType<typeof useAppSurfaceOrchestrator> | null;
    const t = ((key: string) => key) as unknown as TFunction;
    const navigateToCollection = vi.fn();
    const audioRef: RefObject<HTMLAudioElement | null> = { current: null };
    const audioAnalysisActiveRef: RefObject<boolean> = { current: true };
    const isNowPlayingControlDisabledRef: RefObject<boolean> = { current: false };
    const transportCommandRefs: ReturnType<typeof useTransportCommandRefs> = {
        mediaSessionPlayRef: { current: vi.fn() },
        mediaSessionPauseRef: { current: vi.fn() },
        mediaSessionPrevRef: { current: vi.fn() },
        mediaSessionNextRef: { current: vi.fn() },
        taskbarHasTrackRef: { current: false },
        taskbarPlayerStateRef: { current: PlayerState.IDLE },
    };

    const Probe = ({
        currentView = 'home',
        isSearchOpen = false,
        isElectronWindow = true,
        mountDesktopElectronHost = false,
    }: {
        currentView?: AppView;
        isSearchOpen?: boolean;
        isElectronWindow?: boolean;
        mountDesktopElectronHost?: boolean;
    }) => {
        latest = useAppSurfaceOrchestrator({
            t,
            currentView,
            isSettingsModalOpen: false,
            isSearchOpen,
            isAndroidRuntime: false,
            isElectronWindow,
            mountDesktopElectronHost,
            preloadLattice: vi.fn(() => Promise.resolve()),
            navigateDirectHome: vi.fn(),
            navigateToLattice: vi.fn(),
            navigateToPlayer: vi.fn(),
            navigateToCollection,
            theme: DEFAULT_THEME,
            bgMode: 'default',
            aiTheme: null,
            customTheme: null,
            playerChromeVisibilityMode: 'auto-hide',
            currentSong: null,
            displaySong: null,
            lyrics: null,
            audioSrc: null,
            coverUrl: null,
            duration: 0,
            playerState: PlayerState.IDLE,
            playQueue: [],
            playbackRoute: 'web',
            activePlaybackContext: 'main',
            isNowPlayingControlDisabled: false,
            isNowPlayingControlDisabledRef,
            audioRef,
            transportCommandRefs,
            localLibraryCatalog: { entities: [], assignments: [] } as unknown as Parameters<typeof useAppSurfaceOrchestrator>[0]['localLibraryCatalog'],
            audioAnalysisActiveRef,
            stageController: {
                stageActiveEntryKind: null,
                stageSource: null,
                nowPlayingConnectionStatus: 'connected',
                isNowPlayingStageActive: false,
                nowPlayingPaused: false,
                nowPlayingProgressMs: 0,
                nowPlayingProgressQuality: 'coarse',
                nowPlayingTrack: null,
                nowPlayingLyricPayload: null,
                nowPlayingDebugInfo: {} as Parameters<typeof useAppSurfaceOrchestrator>[0]['stageController']['nowPlayingDebugInfo'],
            },
        });
        return null;
    };

    beforeEach(() => {
        latest = null;
        mocks.setMainWindowClickThroughEnabled.mockReset().mockResolvedValue(undefined);
        mocks.setMainWindowClickThroughUnlockHover.mockReset().mockResolvedValue(undefined);
        mocks.getElectronBridge.mockReset().mockReturnValue({
            setMainWindowClickThroughEnabled: mocks.setMainWindowClickThroughEnabled,
            setMainWindowClickThroughUnlockHover: mocks.setMainWindowClickThroughUnlockHover,
        });
        mocks.createSearchArtistCollection.mockReset().mockResolvedValue(null);
        mocks.createSearchAlbumCollection.mockReset().mockResolvedValue(null);
        mocks.resolveSongCatalogRef.mockReset().mockResolvedValue(null);
        navigateToCollection.mockReset();

        useStatusMessageStore.setState({ message: null, held: false });

        useAppViewStore.setState({
            isPanelOpen: false,
            isHomeFullyHidden: false,
        });
        useAppChromeStore.setState({
            isTitlebarRevealed: true,
            showTransparentWindowBorder: false,
            isMainWindowClickThroughEnabled: false,
            isClickThroughToggleHotspotActive: false,
            isPlayerPanelGuideHotspotActive: false,
            isPlayerChromeHidden: false,
        });
        usePlayerChromeSettingsStore.setState({
            transparentPlayerBackground: false,
            enablePlayerPageNativeBlur: false,
        });
        useDesktopSettingsStore.setState({
            wallpaperMode: false,
        });
        useWallHandoffStore.setState({
            session: null,
            homePeer: null,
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
        useStatusMessageStore.setState({ message: null, held: false });
        vi.restoreAllMocks();
    });

    it('auto-closes player panel when leaving player view and clears guide hotspot when panel opens', () => {
        useAppViewStore.setState({ isPanelOpen: true });
        useAppChromeStore.setState({ isPlayerPanelGuideHotspotActive: true });

        act(() => {
            root.render(createElement(Probe, { currentView: 'player' }));
        });
        expect(useAppViewStore.getState().isPanelOpen).toBe(true);
        expect(useAppChromeStore.getState().isPlayerPanelGuideHotspotActive).toBe(false);

        act(() => {
            root.render(createElement(Probe, { currentView: 'home' }));
        });
        expect(useAppViewStore.getState().isPanelOpen).toBe(false);
    });

    it('toggles Home visibility and delays isHomeFullyHidden when entering player view', () => {
        vi.useFakeTimers();

        act(() => {
            root.render(createElement(Probe, { currentView: 'home' }));
        });
        expect(latest?.shouldShowHomeSurface).toBe(true);
        expect(latest?.isHomeSurfaceRevealed).toBe(true);
        expect(useAppViewStore.getState().isHomeFullyHidden).toBe(false);

        act(() => {
            root.render(createElement(Probe, { currentView: 'player' }));
        });
        expect(latest?.shouldShowHomeSurface).toBe(false);
        expect(latest?.appShellProps.isPlayerView).toBe(true);
        expect(useAppViewStore.getState().isHomeFullyHidden).toBe(false);

        act(() => {
            vi.advanceTimersByTime(350);
        });
        expect(useAppViewStore.getState().isHomeFullyHidden).toBe(true);
    });

    it('isolates Home interactivity while keeping it mounted and revealed when search is open', () => {
        act(() => {
            root.render(createElement(Probe, { currentView: 'home', isSearchOpen: false }));
        });
        expect(latest?.shouldShowHomeSurface).toBe(true);
        expect(latest?.isHomeSurfaceRevealed).toBe(true);

        act(() => {
            root.render(createElement(Probe, { currentView: 'home', isSearchOpen: true }));
        });
        expect(latest?.shouldShowHomeSurface).toBe(false);
        expect(latest?.isHomeSurfaceRevealed).toBe(true);
        expect(useAppViewStore.getState().isHomeFullyHidden).toBe(false);

        act(() => {
            root.render(createElement(Probe, { currentView: 'home', isSearchOpen: false }));
        });
        expect(latest?.shouldShowHomeSurface).toBe(true);
        expect(latest?.isHomeSurfaceRevealed).toBe(true);
    });

    it('falls back to direct transparent player background toggle when desktop electron host is unmounted', async () => {
        act(() => {
            root.render(createElement(Probe, { mountDesktopElectronHost: false }));
        });

        await act(async () => {
            await latest?.toggleTransparentModeWithHandoff(true);
        });
        expect(usePlayerChromeSettingsStore.getState().transparentPlayerBackground).toBe(true);
    });

    it('toggles main window click-through via Electron bridge and assembles AppShell props', () => {
        usePlayerChromeSettingsStore.setState({ transparentPlayerBackground: true });

        act(() => {
            root.render(createElement(Probe, { currentView: 'player', isElectronWindow: true }));
        });

        expect(latest?.appShellProps.usesCustomWindowChrome).toBe(true);
        expect(latest?.appShellProps.useCustomWindowRadius).toBe(true);
        expect(latest?.appShellProps.showMainWindowClickThroughToggle).toBe(true);

        // Enable click-through
        act(() => {
            latest?.appShellProps.onToggleMainWindowClickThrough();
        });
        expect(mocks.setMainWindowClickThroughEnabled).toHaveBeenCalledWith(true);
        expect(mocks.setMainWindowClickThroughUnlockHover).not.toHaveBeenCalled();

        // Disable click-through: clears hotspot and disables unlock hover
        act(() => {
            useAppChromeStore.setState({
                isMainWindowClickThroughEnabled: true,
                isClickThroughToggleHotspotActive: true,
            });
        });
        act(() => {
            latest?.appShellProps.onToggleMainWindowClickThrough();
        });
        expect(useAppChromeStore.getState().isClickThroughToggleHotspotActive).toBe(false);
        expect(mocks.setMainWindowClickThroughEnabled).toHaveBeenCalledWith(false);
        expect(mocks.setMainWindowClickThroughUnlockHover).toHaveBeenCalledWith(false);
    });

    describe('catalog navigation callbacks and catalogUnavailable fallback', () => {
        const sampleSong = {
            id: 'netease:101',
            name: 'Sample Track',
            source: 'netease',
        } as unknown as UnifiedSong;

        it('handles handleSearchResultArtistOpen for success, null result, and thrown error', async () => {
            const artistCollection = {
                source: 'online',
                providerId: 'netease',
                id: 'artist-7',
                type: 'artist',
                name: 'Artist Seven',
            } as unknown as GridViewCollectionDescriptor;

            act(() => {
                root.render(createElement(Probe));
            });

            mocks.createSearchArtistCollection.mockResolvedValueOnce(artistCollection);
            await act(async () => {
                await latest?.handleSearchResultArtistOpen(sampleSong, 'Artist Seven', 'artist-7', 'entity-7');
            });
            expect(mocks.createSearchArtistCollection).toHaveBeenCalledWith(sampleSong, 'Artist Seven', 'artist-7', 'entity-7');
            expect(navigateToCollection).toHaveBeenCalledWith(artistCollection, 'search');
            expect(useStatusMessageStore.getState().message).toBeNull();

            // Null result -> error toast, no navigation
            navigateToCollection.mockClear();
            mocks.createSearchArtistCollection.mockResolvedValueOnce(null);
            await act(async () => {
                await latest?.handleSearchResultArtistOpen(sampleSong, 'Missing Artist');
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });

            // Thrown error -> caught, error toast, no navigation
            useStatusMessageStore.setState({ message: null, held: false });
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            mocks.createSearchArtistCollection.mockRejectedValueOnce(new Error('network error'));
            await act(async () => {
                await latest?.handleSearchResultArtistOpen(sampleSong, 'Broken Artist');
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });
        });

        it('handles handleSearchResultAlbumOpen for success, null result, and thrown error', async () => {
            const albumCollection = {
                source: 'online',
                providerId: 'netease',
                id: 'album-9',
                type: 'album',
                name: 'Album Nine',
            } as unknown as GridViewCollectionDescriptor;

            act(() => {
                root.render(createElement(Probe));
            });

            mocks.createSearchAlbumCollection.mockResolvedValueOnce(albumCollection);
            await act(async () => {
                await latest?.handleSearchResultAlbumOpen(sampleSong, 'Album Nine', 'album-9', 'entity-9');
            });
            expect(mocks.createSearchAlbumCollection).toHaveBeenCalledWith(sampleSong, 'Album Nine', 'album-9', 'entity-9');
            expect(navigateToCollection).toHaveBeenCalledWith(albumCollection, 'search');
            expect(useStatusMessageStore.getState().message).toBeNull();

            // Null result
            navigateToCollection.mockClear();
            mocks.createSearchAlbumCollection.mockResolvedValueOnce(null);
            await act(async () => {
                await latest?.handleSearchResultAlbumOpen(sampleSong, 'Missing Album');
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });

            // Thrown error
            useStatusMessageStore.setState({ message: null, held: false });
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            mocks.createSearchAlbumCollection.mockRejectedValueOnce(new Error('timeout'));
            await act(async () => {
                await latest?.handleSearchResultAlbumOpen(sampleSong, 'Broken Album');
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });
        });

        it('handles handlePlayerPanelAlbumSelect for success, empty name fallback, null result, and thrown error', async () => {
            act(() => {
                root.render(createElement(Probe));
            });

            const namedAlbum = { id: 'a1', name: 'Named Album', coverUrl: 'https://cdn.example/a1.jpg' } as unknown as Album;
            mocks.resolveSongCatalogRef.mockResolvedValueOnce({ providerId: 'netease', id: 'a1' });
            await act(async () => {
                await latest?.handlePlayerPanelAlbumSelect(sampleSong as unknown as SongResult, namedAlbum);
            });
            expect(navigateToCollection).toHaveBeenCalledWith({
                source: 'online',
                providerId: 'netease',
                id: 'a1',
                type: 'album',
                name: 'Named Album',
                coverUrl: 'https://cdn.example/a1.jpg',
            }, 'player');

            // Empty name falls back to home.albums
            navigateToCollection.mockClear();
            const unnamedAlbum = { id: 'a2', name: '', coverUrl: undefined } as unknown as Album;
            mocks.resolveSongCatalogRef.mockResolvedValueOnce({ providerId: 'netease', id: 'a2' });
            await act(async () => {
                await latest?.handlePlayerPanelAlbumSelect(sampleSong as unknown as SongResult, unnamedAlbum);
            });
            expect(navigateToCollection).toHaveBeenCalledWith({
                source: 'online',
                providerId: 'netease',
                id: 'a2',
                type: 'album',
                name: 'home.albums',
                coverUrl: undefined,
            }, 'player');

            // Null ref -> catalogUnavailable
            navigateToCollection.mockClear();
            mocks.resolveSongCatalogRef.mockResolvedValueOnce(null);
            await act(async () => {
                await latest?.handlePlayerPanelAlbumSelect(sampleSong as unknown as SongResult, namedAlbum);
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });

            // Thrown error -> catalogUnavailable
            useStatusMessageStore.setState({ message: null, held: false });
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            mocks.resolveSongCatalogRef.mockRejectedValueOnce(new Error('lookup failed'));
            await act(async () => {
                await latest?.handlePlayerPanelAlbumSelect(sampleSong as unknown as SongResult, namedAlbum);
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });
        });

        it('handles handlePlayerPanelArtistSelect for success, empty name fallback, null result, and thrown error', async () => {
            act(() => {
                root.render(createElement(Probe));
            });

            const namedArtist = { id: 'ar1', name: 'Named Artist' } as unknown as Artist;
            mocks.resolveSongCatalogRef.mockResolvedValueOnce({ providerId: 'netease', id: 'ar1' });
            await act(async () => {
                await latest?.handlePlayerPanelArtistSelect(sampleSong as unknown as SongResult, namedArtist);
            });
            expect(navigateToCollection).toHaveBeenCalledWith({
                source: 'online',
                providerId: 'netease',
                id: 'ar1',
                type: 'artist',
                name: 'Named Artist',
            }, 'player');

            // Empty name falls back to navidrome.artists
            navigateToCollection.mockClear();
            const unnamedArtist = { id: 'ar2', name: '' } as unknown as Artist;
            mocks.resolveSongCatalogRef.mockResolvedValueOnce({ providerId: 'netease', id: 'ar2' });
            await act(async () => {
                await latest?.handlePlayerPanelArtistSelect(sampleSong as unknown as SongResult, unnamedArtist);
            });
            expect(navigateToCollection).toHaveBeenCalledWith({
                source: 'online',
                providerId: 'netease',
                id: 'ar2',
                type: 'artist',
                name: 'navidrome.artists',
            }, 'player');

            // Null ref -> catalogUnavailable
            navigateToCollection.mockClear();
            mocks.resolveSongCatalogRef.mockResolvedValueOnce(null);
            await act(async () => {
                await latest?.handlePlayerPanelArtistSelect(sampleSong as unknown as SongResult, namedArtist);
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });

            // Thrown error -> catalogUnavailable
            useStatusMessageStore.setState({ message: null, held: false });
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            mocks.resolveSongCatalogRef.mockRejectedValueOnce(new Error('lookup failed'));
            await act(async () => {
                await latest?.handlePlayerPanelArtistSelect(sampleSong as unknown as SongResult, namedArtist);
            });
            expect(navigateToCollection).not.toHaveBeenCalled();
            expect(useStatusMessageStore.getState().message).toEqual({
                type: 'error',
                text: 'search.catalogUnavailable',
            });
        });
    });
});
