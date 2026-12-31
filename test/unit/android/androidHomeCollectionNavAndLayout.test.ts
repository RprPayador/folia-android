// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidHomeSurface } from '../../../src/components/android/AndroidHomeSurface';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { getOpenDialogCount } from '../../../src/components/shared/useDialogA11y';
import { useAndroidNativeBridge } from '../../../src/hooks/useAndroidNativeBridge';
import { useCollectionNavigationStore } from '../../../src/stores/useCollectionNavigationStore';
import { useAppViewStore } from '../../../src/stores/useAppViewStore';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { useLoginWindowStore } from '../../../src/components/login/loginWindowStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import { ANDROID_BACK_EVENT, runAndroidBackHandlers } from '../../../src/utils/androidRuntime';
import { omni } from '../../../src/services/onlineMusic/omni';
import type { LibraryAccountController } from '../../../src/library/core/account/account.contract';
import type { LibraryHomeResources } from '../../../src/library/core/home/homeModel.contract';
import type { ProviderCollection } from '../../../src/types/onlineMusic';
import { PlayerState, type Theme, type UnifiedSong } from '../../../src/types';
import {
    createFakeFoliaAndroidPlugin,
    resetAndroidDocumentRootStyles,
} from './fakeFoliaAndroidPlugin';

// Verifies Android Touch Home mounts GridViewOverlayHost with inert/back-key coordination,
// and keeps a single AndroidCollectionDetail instance + loaded pages + scrollTop across breakpoint switches.

const capturedCollectionSurfaceProps: Array<{
    collection: { source: string; id: string | number; type: string; name: string };
    isInteractive: boolean;
}> = [];

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, params?: Record<string, unknown>) => {
                if (key === 'android.meta.tracksCount' && params && 'count' in params) {
                    return `${String(params.count)} tracks`;
                }
                return key;
            },
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
    };
});

vi.mock('../../../src/library/registry', () => {
    const MockCollectionSurface: React.FC<{
        collection: { source: string; id: string | number; type: string; name: string };
        isInteractive: boolean;
        onBack: () => void;
    }> = ({ collection, isInteractive, onBack }) => {
        capturedCollectionSurfaceProps.push({ collection, isInteractive });
        return React.createElement(
            'div',
            {
                'data-testid': 'mock-global-collection-surface',
                'data-source': collection.source,
                'data-type': collection.type,
                'data-id': String(collection.id),
                'data-interactive': String(isInteractive),
            },
            React.createElement('button', { type: 'button', 'data-testid': 'mock-global-back', onClick: onBack }, 'Back'),
            collection.name,
        );
    };
    const MockArtistSurface: React.FC<{
        collection: { source: string; id: string | number; type: string; name: string };
        isInteractive: boolean;
        onBack: () => void;
    }> = ({ collection, isInteractive, onBack }) => {
        capturedCollectionSurfaceProps.push({ collection, isInteractive });
        return React.createElement(
            'div',
            {
                'data-testid': 'mock-global-artist-surface',
                'data-source': collection.source,
                'data-type': collection.type,
                'data-id': String(collection.id),
                'data-interactive': String(isInteractive),
            },
            React.createElement('button', { type: 'button', 'data-testid': 'mock-global-back', onClick: onBack }, 'Back'),
            collection.name,
        );
    };
    const MockLibraryStage: React.FC = () => (
        React.createElement('div', { 'data-testid': 'mock-library-stage' })
    );
    return {
        resolveLibrarySurface: (surface: string) => ({
            suiteId: 'grid',
            component: surface === 'artist' ? MockArtistSurface : MockCollectionSurface,
            declaredActions: [],
            transitions: undefined,
        }),
        resolveLibraryStage: () => ({
            suiteId: 'bravais',
            component: MockLibraryStage,
        }),
        hasLibrarySuiteChoice: () => false,
        listLibrarySuites: () => [],
        listLibrarySuiteOverlays: () => [],
        forgetLibraryLayouts: () => {},
    };
});

vi.mock('../../../src/library/app/LibraryAccountHost', () => ({
    default: () => null,
}));

vi.mock('../../../src/library/app/useLibraryDirectoryBatchController', () => ({
    useLibraryDirectoryBatchController: () => ({}),
}));

vi.mock('../../../src/library/app/useLibraryHomeResources', () => ({
    useLibraryHomeResources: () => makeHomeResources(),
}));

vi.mock('../../../src/components/android/useAndroidStreamingFeeds', () => ({
    useAndroidStreamingFeeds: () => ({
        playlistSections: [],
        albumSections: [],
        recommendedSections: [],
        isLoadingAny: false,
        refresh: vi.fn(),
        refreshFromStart: vi.fn(),
        refreshProvider: vi.fn(),
        loadMoreExploreSection: vi.fn(),
        loadMoreProviderAlbums: vi.fn(),
    }),
}));

vi.mock('../../../src/services/navidromeService', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        getNavidromeConfig: () => null,
        navidromeApi: { getPlaylists: vi.fn().mockResolvedValue([]) },
    };
});

vi.mock('../../../src/utils/colorExtractor', () => ({
    loadImagePixels: vi.fn().mockResolvedValue(null),
}));

import Home from '../../../src/components/app/Home';
import type { HomeViewModel } from '../../../src/components/app/home/buildHomeModel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setNativeAndroid = (enabled: boolean) => {
    const win = window as unknown as { Capacitor?: unknown };
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        delete win.Capacitor;
    }
};

const setViewportSize = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
};

const sampleTheme: Theme = {
    name: 'Test',
    description: 'Test theme',
    primaryColor: '#ffffff',
    secondaryColor: '#a1a1aa',
    accentColor: '#3b82f6',
    backgroundColor: '#09090b',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const makeSong = (id: string, name = `Track ${id}`): UnifiedSong => ({
    id,
    name,
    artists: [{ id: 'a1', name: 'Artist 1' }],
    album: { id: 'al1', name: 'Album 1' },
    durationMs: 210000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: id },
} as unknown as UnifiedSong);

const makeAccount = (): LibraryAccountController => {
    const snapshot = {
        activeProviderId: 'netease',
        providers: [{
            providerId: 'netease',
            displayName: 'NetEase',
            shortName: 'NetEase',
            availability: { configured: true },
            requiresAccount: false,
            status: 'anonymous',
            user: null,
            collections: [],
        }],
    };
    return {
        subscribe: () => () => {},
        getSnapshot: () => snapshot,
        logout: vi.fn(),
        submitFormLogin: vi.fn(),
    } as unknown as LibraryAccountController;
};

function makeHomeResources(): LibraryHomeResources {
    const actionsSnapshot = {
        importingFolder: false,
        refreshingFolders: false,
        scan: null,
    };
    return {
        actions: {
            subscribe: () => () => {},
            getSnapshot: () => actionsSnapshot,
            importFolder: vi.fn(),
            refreshFolders: vi.fn(),
        },
    } as unknown as LibraryHomeResources;
}

const makeHomeModel = (overrides?: Partial<HomeViewModel>): HomeViewModel => ({
    account: makeAccount(),
    onOpenCollection: vi.fn(),
    onPushCollection: vi.fn(),
    onPopCollectionTo: vi.fn(),
    onBackCollection: vi.fn(() => {
        useCollectionNavigationStore.getState().clear();
    }),
    surfaceProps: {
        theme: sampleTheme,
        user: null,
        playlists: [],
        localSongs: [],
        localPlaylists: [],
        localLibraryCatalog: {
            ready: true,
            entities: [],
            assignments: [],
            reload: vi.fn(),
        },
        onRefreshLocalPlaylists: vi.fn(),
        onRefreshLocalSongs: vi.fn(),
        currentTrack: null,
        onPlaySong: vi.fn(),
        onTogglePlayback: vi.fn(),
        onBackToPlayer: vi.fn(),
        onOpenLattice: vi.fn(),
        onRefreshUser: vi.fn(),
        onOpenSettings: vi.fn(),
        onStatusMessage: vi.fn(),
    },
    ...overrides,
} as unknown as HomeViewModel);

describe('Android Touch Home global collection overlay & single-slot detail layout stability', () => {
    let container: HTMLDivElement;
    let root: Root;
    let rafCallbacks: FrameRequestCallback[];

    beforeEach(() => {
        capturedCollectionSurfaceProps.length = 0;
        rafCallbacks = [];
        vi.stubGlobal('ResizeObserver', class ResizeObserverMock {
            observe() {}
            unobserve() {}
            disconnect() {}
        });
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        });
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

        setNativeAndroid(true);
        setViewportSize(1280, 800);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        useAppViewStore.setState({ view: 'home', isLatticeLeftForPage: false });
        useThemeSettingsStore.setState({ isDaylight: false });
        useCollectionNavigationStore.getState().clear();
        useLoginWindowStore.setState({ isOpen: false });
        useSettingsModalStore.setState({
            settingsModalState: { isOpen: false, initialTab: 'options' },
        });
        useAndroidUiStore.setState({
            useClassicGrid: false,
            activeSection: 'streaming',
            selectedCollection: null,
            isCookieDialogOpen: false,
        });
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        setNativeAndroid(false);
        useCollectionNavigationStore.getState().clear();
        useAndroidUiStore.setState({
            useClassicGrid: false,
            selectedCollection: null,
        });
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('mounts GridViewOverlayHost on Android Touch Home, renders Navidrome/local/online collections, isolates AndroidHomeSurface with inert, and prioritizes Back for the global stack', async () => {
        const onBackCollection = vi.fn(() => {
            const current = useCollectionNavigationStore.getState().snapshot;
            if (!current || current.stack.length <= 1) {
                useCollectionNavigationStore.getState().clear();
                return;
            }
            useCollectionNavigationStore.getState().restore({
                ...current,
                stack: current.stack.slice(0, -1),
            });
        });

        const model = makeHomeModel({ onBackCollection });

        await act(async () => {
            root.render(React.createElement(Home, { model, isInteractive: true }));
            await Promise.resolve();
        });

        const homeSurface = container.querySelector<HTMLElement>('[data-testid="android-home-surface"]');
        expect(homeSurface).not.toBeNull();
        const isolationWrapper = homeSurface!.parentElement!;
        expect(isolationWrapper.className).toContain('isolate');
        expect(isolationWrapper.className).toContain('z-0');
        expect(isolationWrapper.hasAttribute('inert')).toBe(false);
        expect(container.querySelector('[data-testid="mock-library-stage"]')).toBeNull();

        // Open a fullscreen local touch detail sheet first (phone portrait) to test Back-key priority conflict.
        setViewportSize(412, 915);
        await act(async () => {
            window.dispatchEvent(new Event('resize'));
            while (rafCallbacks.length > 0) rafCallbacks.shift()!(16);
            useAndroidUiStore.getState().setSelectedCollection({
                id: 'touch-local-1',
                providerId: 'local',
                type: 'local_all',
                name: 'Touch Local Sheet',
            });
            await Promise.resolve();
        });
        expect(container.querySelector('[data-testid="android-collection-detail"]')).not.toBeNull();

        // Open a Navidrome collection via global collection navigation store (as Search / Locator / Lattice does).
        await act(async () => {
            useCollectionNavigationStore.getState().openRoot({
                source: 'navidrome',
                id: 'nd-album-42',
                name: 'Navidrome Midnight',
                type: 'album',
            }, 'search');
            await Promise.resolve();
        });

        const globalOverlay = container.querySelector<HTMLElement>('[data-testid="mock-global-collection-surface"]');
        expect(globalOverlay).not.toBeNull();
        expect(globalOverlay?.getAttribute('data-source')).toBe('navidrome');
        expect(globalOverlay?.getAttribute('data-id')).toBe('nd-album-42');
        expect(isolationWrapper.hasAttribute('inert')).toBe(true);
        expect(container.querySelector('[data-testid="mock-library-stage"]')).not.toBeNull();

        // Push a second layer (online artist) onto the global collection stack.
        await act(async () => {
            useCollectionNavigationStore.getState().push({
                source: 'online',
                providerId: 'netease',
                id: 6452,
                name: 'Jay Chou',
                type: 'artist',
            });
            await Promise.resolve();
        });
        expect(container.querySelector('[data-testid="mock-global-artist-surface"]')).not.toBeNull();

        // 1st Android hardware Back pops the top global artist layer (leaving Navidrome album open, touch sheet untouched).
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
            await Promise.resolve();
        });
        expect(onBackCollection).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[data-testid="mock-global-collection-surface"]')?.getAttribute('data-id')).toBe('nd-album-42');
        expect(useAndroidUiStore.getState().selectedCollection?.id).toBe('touch-local-1');

        // 2nd Android hardware Back closes the global Navidrome album and restores AndroidHomeSurface interactivity.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
            await Promise.resolve();
        });
        expect(onBackCollection).toHaveBeenCalledTimes(2);
        expect(useCollectionNavigationStore.getState().snapshot).toBeNull();
        expect(container.querySelector('[data-testid="mock-global-collection-surface"]')).toBeNull();
        expect(container.querySelector('[data-testid="mock-library-stage"]')).toBeNull();
        expect(isolationWrapper.hasAttribute('inert')).toBe(false);

        // 3rd Android hardware Back now reaches the restored Touch Home fullscreen detail sheet.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
            await Promise.resolve();
        });
        expect(useAndroidUiStore.getState().selectedCollection).toBeNull();
    });

    it('preserves AndroidCollectionDetail instance, loaded pagination tracks, and scrollTop across tablet-landscape and tablet-portrait switches', async () => {
        const page1 = Array.from({ length: 100 }, (_, i) => makeSong(`p1-${i + 1}`, `Song ${i + 1}`));
        const page2 = Array.from({ length: 20 }, (_, i) => makeSong(`p2-${i + 1}`, `Song ${101 + i}`));
        const album2Tracks = [makeSong('b-1', 'Other Album Track')];

        const getCollectionTracksSpy = vi.spyOn(omni, 'getCollectionTracks').mockImplementation(
            async (col, pagination) => {
                if (String(col.id) === 'album-2') {
                    return { items: album2Tracks, hasMore: false, nextOffset: 1 };
                }
                if ((pagination?.offset ?? 0) === 0) {
                    return { items: page1, hasMore: true, nextOffset: 100 };
                }
                return { items: page2, hasMore: false, nextOffset: 120 };
            },
        );
        vi.spyOn(omni, 'getProviderLabel').mockReturnValue('NetEase');
        vi.spyOn(omni, 'getProviderMark').mockReturnValue({ letter: 'N', color: '#e3342a' });
        vi.spyOn(omni, 'getProviderCapabilities').mockReturnValue({ playlists: true } as ReturnType<typeof omni.getProviderCapabilities>);

        const album1: ProviderCollection = {
            id: 'album-1',
            providerId: 'netease',
            type: 'playlist',
            name: 'Long Paginated Playlist',
            trackCount: 120,
        };
        const album2: ProviderCollection = {
            id: 'album-2',
            providerId: 'netease',
            type: 'album',
            name: 'Second Album',
            trackCount: 1,
        };

        setViewportSize(1280, 800); // tablet-landscape -> useSplitPane = true
        useAndroidUiStore.setState({ selectedCollection: album1 });

        const renderSurface = () => React.createElement(AndroidHomeSurface, {
            account: makeAccount(),
            homeResources: makeHomeResources(),
            user: null,
            playlists: [],
            localSongs: [],
            localPlaylists: [],
            onRefreshLocalPlaylists: vi.fn(),
            onRefreshLocalSongs: vi.fn(),
            currentTrack: null,
            onPlaySong: vi.fn(),
            onTogglePlayback: vi.fn(),
            onBackToPlayer: vi.fn(),
            onOpenLattice: vi.fn(),
            onRefreshUser: vi.fn(),
            onOpenSettings: vi.fn(),
        });

        await act(async () => {
            root.render(renderSurface());
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(getCollectionTracksSpy).toHaveBeenCalledTimes(1);
        const slot = container.querySelector<HTMLElement>('[data-testid="android-collection-detail-slot"]');
        const detailEl = container.querySelector<HTMLElement>('[data-testid="android-collection-detail"]');
        expect(slot?.getAttribute('data-layout-mode')).toBe('split');
        expect(slot?.className).not.toContain('w-[436px]');
        expect(slot?.style.width).toBe('calc(var(--android-split-pane-width, 436px) + var(--folia-safe-right))');
        expect(slot?.style.paddingTop).toBe('');
        expect(slot?.style.paddingRight).toBe('');
        expect(detailEl).not.toBeNull();
        expect(detailEl?.className).toContain('is-split');
        expect(detailEl?.style.paddingTop).toBe('var(--folia-safe-top)');
        expect(detailEl?.style.paddingRight).toBe('var(--folia-safe-right)');
        expect(detailEl?.style.paddingLeft).toBe('');

        // Load second page (100 -> 120 tracks).
        const scrollEl = detailEl!.querySelector<HTMLElement>('.android-scroll')!;
        expect(scrollEl).not.toBeNull();
        // Scroll near bottom so Load More button renders in the virtualized footer, or trigger directly.
        await act(async () => {
            scrollEl.scrollTop = 6400;
            scrollEl.dispatchEvent(new Event('scroll', { bubbles: true }));
            await Promise.resolve();
        });
        const loadMoreBtn = Array.from(detailEl!.querySelectorAll<HTMLButtonElement>('button'))
            .find(btn => btn.textContent?.includes('android.streaming.loadMore'));
        expect(loadMoreBtn).toBeDefined();
        await act(async () => {
            loadMoreBtn!.click();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(getCollectionTracksSpy).toHaveBeenCalledTimes(2);
        expect(getCollectionTracksSpy).toHaveBeenLastCalledWith(
            expect.objectContaining({ id: 'album-1' }),
            expect.objectContaining({ offset: 100 }),
        );

        // Set a specific non-zero scroll offset before crossing the tablet-landscape breakpoint.
        await act(async () => {
            scrollEl.scrollTop = 420;
            scrollEl.dispatchEvent(new Event('scroll', { bubbles: true }));
            await Promise.resolve();
        });
        expect(scrollEl.scrollTop).toBe(420);

        // Rotate to tablet-portrait (800x1280 -> useSplitPane = false).
        await act(async () => {
            setViewportSize(800, 1280);
            window.dispatchEvent(new Event('resize'));
            while (rafCallbacks.length > 0) rafCallbacks.shift()!(32);
            await Promise.resolve();
        });

        const slotPortrait = container.querySelector<HTMLElement>('[data-testid="android-collection-detail-slot"]');
        const detailPortrait = container.querySelector<HTMLElement>('[data-testid="android-collection-detail"]');
        expect(slotPortrait).toBe(slot);
        expect(detailPortrait).toBe(detailEl);
        expect(slotPortrait?.getAttribute('data-layout-mode')).toBe('fullscreen');
        expect(slotPortrait?.className).toContain('fixed');
        expect(slotPortrait?.className).toContain('inset-0');
        expect(detailPortrait?.className).not.toContain('is-split');
        expect(detailPortrait?.style.paddingTop).toBe('var(--folia-safe-top)');
        expect(detailPortrait?.getAttribute('role')).toBe('dialog');
        expect(detailPortrait?.getAttribute('aria-modal')).toBe('true');
        expect(container.querySelector('main#main-content')?.hasAttribute('inert')).toBe(true);
        expect(container.querySelector('[data-testid="android-left-rail"]')?.hasAttribute('inert')).toBe(true);

        // No duplicate network call, scrollTop preserved, and all 120 tracks retained!
        expect(getCollectionTracksSpy).toHaveBeenCalledTimes(2);
        expect(detailPortrait!.querySelector<HTMLElement>('.android-scroll')).toBe(scrollEl);
        expect(scrollEl.scrollTop).toBe(420);

        // Rotate back to tablet-landscape (1280x800 -> useSplitPane = true).
        await act(async () => {
            setViewportSize(1280, 800);
            window.dispatchEvent(new Event('resize'));
            while (rafCallbacks.length > 0) rafCallbacks.shift()!(48);
            await Promise.resolve();
        });

        expect(container.querySelector<HTMLElement>('[data-testid="android-collection-detail"]')).toBe(detailEl);
        expect(slot?.getAttribute('data-layout-mode')).toBe('split');
        expect(getCollectionTracksSpy).toHaveBeenCalledTimes(2);
        expect(scrollEl.scrollTop).toBe(420);
        expect(container.querySelector('main#main-content')?.hasAttribute('inert')).toBe(false);
        expect(container.querySelector('[data-testid="android-left-rail"]')?.hasAttribute('inert')).toBe(false);

        // Switching to a different selectedCollection resets and loads the new collection.
        await act(async () => {
            useAndroidUiStore.getState().setSelectedCollection(album2);
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(getCollectionTracksSpy).toHaveBeenCalledTimes(3);
        expect(getCollectionTracksSpy).toHaveBeenLastCalledWith(
            expect.objectContaining({ id: 'album-2' }),
            expect.objectContaining({ offset: 0 }),
        );
        expect(detailEl!.textContent).toContain('Other Album Track');
    });

    it('mounts streaming tabpanel directly under main.android-catalog, keeps single safe-right mini-player offset in split mode, and compacts phone-landscape rail/header', async () => {
        setViewportSize(1480, 924);
        const album: ProviderCollection = {
            id: 'album-split-1',
            providerId: 'netease',
            type: 'album',
            name: 'Split Album',
            trackCount: 1,
        };
        const currentTrack = makeSong('track-now-1', 'Now Playing');
        vi.spyOn(omni, 'getCollectionTracks').mockResolvedValue({
            items: [currentTrack],
            total: 1,
            hasMore: false,
            nextOffset: 1,
        });
        useAndroidUiStore.setState({
            activeSection: 'streaming',
            selectedStreamingSources: ['netease'],
            selectedCollection: album,
        });

        const renderSurface = () => React.createElement(AndroidHomeSurface, {
            account: makeAccount(),
            homeResources: makeHomeResources(),
            user: null,
            playlists: [],
            localSongs: [],
            localPlaylists: [],
            onRefreshLocalPlaylists: vi.fn(),
            onRefreshLocalSongs: vi.fn(),
            currentTrack,
            onPlaySong: vi.fn(),
            onTogglePlayback: vi.fn(),
            onBackToPlayer: vi.fn(),
            onOpenLattice: vi.fn(),
            onRefreshUser: vi.fn(),
            onOpenSettings: vi.fn(),
        });

        await act(async () => {
            root.render(renderSurface());
            await Promise.resolve();
            await Promise.resolve();
        });

        const mainCatalog = container.querySelector<HTMLElement>('main.android-catalog');
        const streamingPanel = container.querySelector<HTMLElement>('main.android-catalog [role="tabpanel"]');
        expect(mainCatalog).not.toBeNull();
        expect(streamingPanel).not.toBeNull();
        expect(streamingPanel?.parentElement).toBe(mainCatalog);
        expect(streamingPanel?.getAttribute('role')).toBe('tabpanel');
        expect(streamingPanel?.getAttribute('aria-labelledby')).toBeTruthy();

        const miniPlayer = container.querySelector<HTMLElement>('[data-testid="android-mini-player"]');
        expect(miniPlayer?.style.right).toBe('calc(var(--android-split-pane-width, 436px) + var(--folia-safe-right) + 16px)');

        // Closing split detail restores standard right offset.
        await act(async () => {
            useAndroidUiStore.getState().setSelectedCollection(null);
            await Promise.resolve();
        });
        expect(miniPlayer?.style.right).toBe('calc(var(--folia-safe-right) + 16px)');

        // Switch to phone-landscape (844x390): search button stays 44px icon-only and left rail tracks scrollability.
        await act(async () => {
            setViewportSize(844, 390);
            window.dispatchEvent(new Event('resize'));
            while (rafCallbacks.length > 0) rafCallbacks.shift()!(64);
            await Promise.resolve();
        });

        const searchBtn = container.querySelector<HTMLButtonElement>('[data-testid="android-header-search-btn"]');
        expect(searchBtn).not.toBeNull();
        expect(searchBtn?.className).toContain('is-icon');
        expect(searchBtn?.className).not.toContain('is-wide-sm');
        expect(searchBtn?.querySelector('span')).toBeNull();

        const leftRail = container.querySelector<HTMLElement>('[data-testid="android-left-rail"]');
        expect(leftRail).not.toBeNull();
        expect(leftRail?.getAttribute('data-rail-can-scroll-down')).toBe('false');
        expect(leftRail?.getAttribute('data-rail-can-scroll-up')).toBe('false');

        // Simulate vertical overflow in left rail and verify scroll cues update.
        Object.defineProperty(leftRail!, 'clientHeight', { value: 334, configurable: true });
        Object.defineProperty(leftRail!, 'scrollHeight', { value: 420, configurable: true });
        Object.defineProperty(leftRail!, 'scrollTop', { value: 0, configurable: true, writable: true });
        await act(async () => {
            leftRail!.dispatchEvent(new Event('scroll', { bubbles: false }));
            await Promise.resolve();
        });
        expect(leftRail?.getAttribute('data-rail-can-scroll-down')).toBe('true');
        expect(leftRail?.getAttribute('data-rail-can-scroll-up')).toBe('false');

        // Scroll to bottom: bottom cue hides and top cue activates.
        leftRail!.scrollTop = 86;
        await act(async () => {
            leftRail!.dispatchEvent(new Event('scroll', { bubbles: false }));
            await Promise.resolve();
        });
        expect(leftRail?.getAttribute('data-rail-can-scroll-down')).toBe('false');
        expect(leftRail?.getAttribute('data-rail-can-scroll-up')).toBe('true');

        // Switch to phone-portrait (390x480): mini player left/right gaps are both 16px,
        // and mobile streaming drawer respects safe areas, dynamic maxHeight, and internal scrolling.
        await act(async () => {
            setViewportSize(390, 480);
            window.dispatchEvent(new Event('resize'));
            while (rafCallbacks.length > 0) rafCallbacks.shift()!(80);
            await Promise.resolve();
        });

        expect(miniPlayer?.style.left).toBe('calc(var(--folia-safe-left) + 16px)');
        expect(miniPlayer?.style.right).toBe('calc(var(--folia-safe-right) + 16px)');

        const drawerTrigger = container.querySelector<HTMLButtonElement>('[data-testid="android-mobile-streaming-menu-trigger"]');
        expect(drawerTrigger).not.toBeNull();
        await act(async () => {
            drawerTrigger?.click();
            await Promise.resolve();
        });

        const drawerPanel = container.querySelector<HTMLElement>('[data-testid="android-mobile-streaming-panel"]');
        const drawerList = container.querySelector<HTMLElement>('[data-testid="android-mobile-streaming-list"]');
        expect(drawerPanel).not.toBeNull();
        expect(drawerPanel?.className).not.toContain('left-3');
        expect(drawerPanel?.className).not.toContain('right-3');
        expect(drawerPanel?.style.left).toBe('calc(var(--folia-safe-left) + 12px)');
        expect(drawerPanel?.style.right).toBe('calc(var(--folia-safe-right) + 12px)');
        expect(drawerPanel?.style.maxHeight).toContain('var(--folia-safe-bottom)');
        expect(drawerPanel?.style.maxHeight).toContain('60px');
        expect(drawerList).not.toBeNull();
        expect(drawerList?.className).toContain('min-h-0');
        expect(drawerList?.className).toContain('flex-1');
        expect(drawerList?.className).toContain('overflow-y-auto');
        expect(drawerList?.className).toContain('overscroll-contain');
    });

    it('clears local mobile streaming drawer state and releases native dialog, back interception, and immersion on layout, section, interactivity, and unmount transitions', async () => {
        const fakeNative = createFakeFoliaAndroidPlugin();
        fakeNative.install();

        const currentTime = motionValue(0);
        const onNavigateHome = vi.fn();

        const Harness: React.FC<{
            currentView: 'home' | 'player' | 'lattice';
            isInteractive?: boolean;
            mountHome?: boolean;
        }> = ({ currentView, isInteractive = true, mountHome = true }) => {
            useAndroidNativeBridge({
                currentSong: null,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: 0,
                currentTime,
                unknownArtistLabel: 'Unknown',
                currentView,
                isDaylight: false,
                onNavigateHome,
                onCloseOverlay: () => useAndroidUiStore.getState().closeTopOverlay(currentView),
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            if (!mountHome) return null;
            return React.createElement(AndroidHomeSurface, {
                account: makeAccount(),
                homeResources: makeHomeResources(),
                user: null,
                playlists: [],
                localSongs: [],
                localPlaylists: [],
                onRefreshLocalPlaylists: vi.fn(),
                onRefreshLocalSongs: vi.fn(),
                currentTrack: null,
                onPlaySong: vi.fn(),
                onTogglePlayback: vi.fn(),
                onBackToPlayer: vi.fn(),
                onOpenLattice: vi.fn(),
                onRefreshUser: vi.fn(),
                onOpenSettings: vi.fn(),
                isInteractive,
            });
        };

        try {
            setViewportSize(412, 915);
            await act(async () => {
                root.render(React.createElement(Harness, { currentView: 'home' }));
                await Promise.resolve();
                await Promise.resolve();
            });

            expect(getOpenDialogCount()).toBe(0);
            expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });

            // 1) Portrait open -> increments openDialogCount, enables back interception, keeps bars visible,
            //    and Back closes drawer + restores focus to trigger.
            const trigger = container.querySelector<HTMLButtonElement>('[data-testid="android-mobile-streaming-menu-trigger"]');
            expect(trigger).not.toBeNull();
            trigger!.focus();
            await act(async () => {
                trigger!.click();
                await Promise.resolve();
                await Promise.resolve();
            });

            expect(trigger?.getAttribute('aria-expanded')).toBe('true');
            expect(container.querySelector('[data-testid="android-mobile-streaming-panel"]')).not.toBeNull();
            expect(getOpenDialogCount()).toBe(1);
            expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: true });

            await act(async () => {
                expect(runAndroidBackHandlers()).toBe(true);
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(container.querySelector('[data-testid="android-mobile-streaming-panel"]')).toBeNull();
            expect(trigger?.getAttribute('aria-expanded')).toBe('false');
            expect(getOpenDialogCount()).toBe(0);
            expect(document.activeElement).toBe(trigger);
            expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });

            // 2) Re-open in portrait, then rotate to landscape / unfold (useLeftRail === true):
            //    drawer unmounts, openDialogCount returns to 0, predictive back is restored,
            //    no ghost closeTopOverlay consumption, and entering player/classic grid immerses immediately.
            await act(async () => {
                trigger!.click();
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(getOpenDialogCount()).toBe(1);
            expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: true });

            await act(async () => {
                setViewportSize(1280, 800);
                window.dispatchEvent(new Event('resize'));
                while (rafCallbacks.length > 0) rafCallbacks.shift()!(16);
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(container.querySelector('[data-testid="android-mobile-streaming-panel"]')).toBeNull();
            expect(getOpenDialogCount()).toBe(0);
            expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });
            expect(useAndroidUiStore.getState().closeTopOverlay('home')).toBe(false);

            // Entering player immerses immediately and first hardware back navigates home (not swallowed).
            await act(async () => {
                root.render(React.createElement(Harness, { currentView: 'player', isInteractive: false }));
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
            await act(async () => {
                fakeNative.emitBrowserEvent(ANDROID_BACK_EVENT);
                await Promise.resolve();
            });
            expect(onNavigateHome).toHaveBeenCalledTimes(1);

            // Enabling Classic Grid on Home also immerses immediately.
            await act(async () => {
                useAndroidUiStore.getState().setUseClassicGrid(true);
                root.render(React.createElement(Harness, { currentView: 'home', isInteractive: true }));
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(fakeNative.plugin.setImmersiveMode).toHaveBeenLastCalledWith({ enabled: true });
            await act(async () => {
                useAndroidUiStore.getState().setUseClassicGrid(false);
                await Promise.resolve();
            });

            // 3) Rotating back to portrait must NOT resurrect the drawer.
            await act(async () => {
                setViewportSize(412, 915);
                window.dispatchEvent(new Event('resize'));
                while (rafCallbacks.length > 0) rafCallbacks.shift()!(32);
                await Promise.resolve();
                await Promise.resolve();
            });
            const portraitTrigger = container.querySelector<HTMLButtonElement>('[data-testid="android-mobile-streaming-menu-trigger"]');
            expect(portraitTrigger?.getAttribute('aria-expanded')).toBe('false');
            expect(container.querySelector('[data-testid="android-mobile-streaming-panel"]')).toBeNull();
            expect(getOpenDialogCount()).toBe(0);

            // 4) Leaving streaming section closes and resets local drawer state.
            await act(async () => {
                portraitTrigger?.click();
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(getOpenDialogCount()).toBe(1);
            await act(async () => {
                useAndroidUiStore.getState().setActiveSection('local');
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(getOpenDialogCount()).toBe(0);
            await act(async () => {
                useAndroidUiStore.getState().setActiveSection('streaming');
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(container.querySelector('[data-testid="android-mobile-streaming-panel"]')).toBeNull();
            expect(getOpenDialogCount()).toBe(0);

            // 5) Becoming non-interactive closes and resets local drawer state, and unmounting cleans up cleanly.
            const reopenedTrigger = container.querySelector<HTMLButtonElement>('[data-testid="android-mobile-streaming-menu-trigger"]');
            await act(async () => {
                reopenedTrigger?.click();
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(getOpenDialogCount()).toBe(1);
            await act(async () => {
                root.render(React.createElement(Harness, { currentView: 'home', isInteractive: false }));
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(getOpenDialogCount()).toBe(0);
            await act(async () => {
                root.render(React.createElement(Harness, { currentView: 'home', isInteractive: true }));
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(container.querySelector('[data-testid="android-mobile-streaming-panel"]')).toBeNull();

            const unmountTrigger = container.querySelector<HTMLButtonElement>('[data-testid="android-mobile-streaming-menu-trigger"]');
            await act(async () => {
                unmountTrigger?.click();
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(getOpenDialogCount()).toBe(1);
            await act(async () => {
                root.render(React.createElement(Harness, { currentView: 'home', mountHome: false }));
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(getOpenDialogCount()).toBe(0);
            expect(fakeNative.plugin.setBackInterceptionEnabled).toHaveBeenLastCalledWith({ enabled: false });
        } finally {
            fakeNative.restore();
            resetAndroidDocumentRootStyles();
        }
    });

    it('yields GridViewOverlayHost Android back handling when a blocking keyboard window, settings modal, or login window is open', async () => {
        const onBackCollection = vi.fn(() => {
            useCollectionNavigationStore.getState().clear();
        });
        const model = makeHomeModel({ onBackCollection });

        await act(async () => {
            root.render(React.createElement(Home, { model, isInteractive: true }));
            await Promise.resolve();
        });

        await act(async () => {
            useCollectionNavigationStore.getState().openRoot({
                source: 'local',
                id: 'local-album-guard',
                name: 'Guarded Album',
                type: 'album',
                songIds: [],
            }, 'search');
            await Promise.resolve();
        });
        expect(container.querySelector('[data-testid="mock-global-collection-surface"]')).not.toBeNull();

        // Blocking [data-folia-keyboard-window="true"] modal (e.g. Search workspace / Command Palette) must prevent popping collection.
        const blockingWindow = document.createElement('div');
        blockingWindow.setAttribute('data-folia-keyboard-window', 'true');
        document.body.appendChild(blockingWindow);
        try {
            expect(runAndroidBackHandlers()).toBe(false);
            expect(onBackCollection).not.toHaveBeenCalled();
        } finally {
            blockingWindow.remove();
        }

        // Settings modal open must also prevent popping collection.
        useSettingsModalStore.setState(prev => ({
            settingsModalState: { ...prev.settingsModalState, isOpen: true },
        }));
        expect(runAndroidBackHandlers()).toBe(false);
        expect(onBackCollection).not.toHaveBeenCalled();
        useSettingsModalStore.setState(prev => ({
            settingsModalState: { ...prev.settingsModalState, isOpen: false },
        }));

        // Login window open must also prevent popping collection.
        useLoginWindowStore.setState({ isOpen: true });
        expect(runAndroidBackHandlers()).toBe(false);
        expect(onBackCollection).not.toHaveBeenCalled();
        useLoginWindowStore.setState({ isOpen: false });

        // Once all blocking overlays are closed, Android Back pops the collection normally.
        await act(async () => {
            expect(runAndroidBackHandlers()).toBe(true);
            await Promise.resolve();
        });
        expect(onBackCollection).toHaveBeenCalledTimes(1);
    });
});
