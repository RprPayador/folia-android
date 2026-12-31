// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ArtistGridView from '../../../src/library/suites/grid/artist/ArtistGridView';
import { ARTIST_INTRO_ATTR, ARTIST_INTRO_VALUE_BIO } from '../../../src/library/suites/grid/transitions/gridMorphContract';
import { Grid3D } from '../../../src/library/suites/grid/home/Grid3D';
import type { LibraryArtistResource, LibraryArtistSnapshot } from '../../../src/library/core/artist/artist.contract';
import type { LibraryAccountController } from '../../../src/library/core/account/account.contract';
import type { LibraryHomeResources } from '../../../src/library/core/home/homeModel.contract';
import type { LibraryPlaybackPort } from '../../../src/library/core/shared/ports.contract';
import type { Theme } from '../../../src/types';
import { useBottomDockStore } from '../../../src/stores/useBottomDockStore';
import { useSearchNavigationStore } from '../../../src/stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import { useLoginWindowStore } from '../../../src/components/login/loginWindowStore';
import {
    getAndroidBackHandlerCount,
    registerAndroidBackHandler,
    runAndroidBackHandlers,
} from '../../../src/utils/androidRuntime';

// test/unit/android/androidClassicGridBackAndCompactOverlays.test.ts
// Verifies Android back dismissal, dialog a11y, and 100dvh/safe-area viewport adaptation
// for Classic Grid artist biography modal and Grid3D compact header overlays.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    const stripMotionProps = (rest: Record<string, unknown>) => {
        const domProps: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rest)) {
            if (!['initial', 'animate', 'exit', 'transition', 'variants', 'drag', 'dragControls', 'dragListener', 'dragMomentum', 'dragElastic', 'dragConstraints', 'dragTransition', 'onDragStart', 'onDrag', 'onDragEnd', 'whileHover', 'whileTap', 'layout', 'layoutId'].includes(k)) {
                domProps[k] = v;
            }
        }
        return domProps;
    };
    const motionCache = new Map<string, React.ForwardRefExoticComponent<Record<string, unknown>>>();
    const motionProxy = new Proxy({}, {
        get: (_target, prop) => {
            const tag = String(prop);
            let comp = motionCache.get(tag);
            if (!comp) {
                comp = React.forwardRef<HTMLElement, Record<string, unknown>>((props, ref) => {
                    const { children, ...rest } = props;
                    return React.createElement(tag, { ...stripMotionProps(rest), ref }, children as React.ReactNode);
                });
                motionCache.set(tag, comp);
            }
            return comp;
        },
    });
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        useIsPresent: () => true,
        motion: motionProxy,
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setNativeAndroid = (enabled: boolean) => {
    const win = window as unknown as { Capacitor?: unknown };
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        Reflect.deleteProperty(win, 'Capacitor');
    }
};

class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const TEST_THEME: Theme = {
    name: 'Test',
    backgroundColor: '#000',
    primaryColor: '#fff',
    secondaryColor: '#999',
    accentColor: '#fff',
    fontStyle: 'sans',
    animationIntensity: 'normal',
};

const createArtistResourceStub = (snapshot: LibraryArtistSnapshot): LibraryArtistResource => ({
    key: snapshot.key,
    source: 'online',
    canReuse: () => true,
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    ensure: () => {},
    reload: () => {},
    retryAlbums: () => {},
    pause: () => {},
    dispose: () => {},
});

const createPlaybackPortStub = (): LibraryPlaybackPort => ({
    playTrack: vi.fn(),
    enqueueTrack: vi.fn(),
    playAll: vi.fn(),
    enqueueAll: vi.fn(),
});

const createHomeAccountStub = (): LibraryAccountController => {
    const snapshot = {
        providers: [],
        activeProviderId: null,
        activeProviderLabel: '',
        activeUser: null,
        accountView: 'guest' as const,
        needsRelogin: false,
        canUseExplore: false,
    };
    return {
        getSnapshot: () => snapshot,
        subscribe: () => () => {},
        openLogin: vi.fn(),
        switchProvider: vi.fn(),
        refreshActive: vi.fn(),
        logoutActive: vi.fn(),
    } as unknown as LibraryAccountController;
};

const createHomeResourcesStub = (): LibraryHomeResources => {
    const favoriteAlbumsSnapshot = { owner: null, status: 'idle' as const, loaded: false, data: [] };
    const radioFeedSnapshot = { owner: null, status: 'idle' as const, loaded: false, data: null };
    const actionSnapshot = { scan: null };
    const navidromeSnapshot = { status: 'idle' as const, albums: [], artists: [], playlists: [], error: null };
    const localTreesSnapshot = { status: 'idle' as const, trees: [] };
    return {
        favoriteAlbums: {
            getSnapshot: () => favoriteAlbumsSnapshot,
            subscribe: () => () => {},
            setOwner: () => {},
            ensure: async () => {},
            reload: async () => {},
            dispose: () => {},
        },
        radioFeed: {
            getSnapshot: () => radioFeedSnapshot,
            subscribe: () => () => {},
            setOwner: () => {},
            ensure: async () => {},
            reload: async () => {},
            dispose: () => {},
        },
        actions: {
            getSnapshot: () => actionSnapshot,
            subscribe: () => () => {},
            openOnlineCard: vi.fn(),
        },
        navidromeOverview: {
            getSnapshot: () => navidromeSnapshot,
            subscribe: () => () => {},
            ensure: async () => {},
            invalidate: () => {},
        },
        localDirectoryTrees: {
            getSnapshot: () => localTreesSnapshot,
            subscribe: () => () => {},
            ensure: async () => {},
            invalidate: () => {},
        },
    } as unknown as LibraryHomeResources;
};

describe('Android Classic Grid bio dialog and Grid3D compact overlays', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    const originalResizeObserver = globalThis.ResizeObserver;

    beforeEach(() => {
        setNativeAndroid(true);
        globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
        container = document.createElement('div');
        document.body.appendChild(container);
        useBottomDockStore.setState({ layout: 'compact' });
        useSearchNavigationStore.setState({
            searchQuery: '',
            isSearching: false,
            searchHistory: [],
        });
        useSettingsModalStore.setState(state => ({
            settingsModalState: { ...state.settingsModalState, isOpen: false },
        }));
        useLoginWindowStore.setState({ isOpen: false });
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        useBottomDockStore.setState({ layout: 'desktop' });
        useSearchNavigationStore.setState({
            searchQuery: '',
            isSearching: false,
            searchHistory: [],
        });
        useSettingsModalStore.setState(state => ({
            settingsModalState: { ...state.settingsModalState, isOpen: false },
        }));
        useLoginWindowStore.setState({ isOpen: false });
        globalThis.ResizeObserver = originalResizeObserver;
        setNativeAndroid(false);
    });

    it('dismisses ArtistGridView bio dialog on Android back before GridViewOverlayHost handler and exposes dialog a11y + safe-area sizing', async () => {
        const lowerOverlayHostBack = vi.fn(() => true);
        const unregisterHostBack = registerAndroidBackHandler(lowerOverlayHostBack);

        const snapshot: LibraryArtistSnapshot = {
            key: 'online:netease:artist:42',
            status: 'ready',
            detail: {
                id: 42,
                name: 'Sakamoto Ryuichi',
                description: 'Full biography text for testing Android back interception and dialog semantics.',
                aliases: ['坂本龍一'],
                trackCount: 12,
                albumCount: 3,
            },
            topSongs: [],
            hasMoreSongs: false,
            albums: [],
            albumSync: { state: 'none' },
            error: null,
            hint: 'urgent',
        };
        const resource = createArtistResourceStub(snapshot);

        try {
            const baseCount = getAndroidBackHandlerCount();
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(ArtistGridView, {
                    collection: {
                        type: 'artist',
                        id: 42,
                        name: 'Sakamoto Ryuichi',
                        source: 'online',
                        providerId: 'netease',
                    },
                    resource,
                    playback: createPlaybackPortStub(),
                    declaredActions: { actions: [], extraActions: [] },
                    onBack: vi.fn(),
                    onDone: vi.fn(),
                    theme: TEST_THEME,
                    isDaylight: false,
                    isInteractive: true,
                }));
            });

            // Click the biography card twice: first centers index 1, second opens the full bio dialog.
            const bioCardButton = container?.querySelector<HTMLButtonElement>(
                `[${ARTIST_INTRO_ATTR}="${ARTIST_INTRO_VALUE_BIO}"] button`,
            );
            expect(bioCardButton).not.toBeNull();

            await act(async () => {
                bioCardButton?.click();
            });
            await act(async () => {
                bioCardButton?.click();
            });

            const dialog = container?.querySelector<HTMLElement>('[role="dialog"]');
            expect(dialog).not.toBeNull();
            expect(dialog?.getAttribute('aria-modal')).toBe('true');
            expect(dialog?.getAttribute('tabindex')).toBe('-1');
            const labelledBy = dialog?.getAttribute('aria-labelledby');
            expect(labelledBy).toBeTruthy();
            expect(document.getElementById(labelledBy as string)?.textContent).toBe('Sakamoto Ryuichi');

            // Dialog container uses 100dvh and safe-area inset variables.
            expect(dialog?.className).toContain('100dvh');
            expect(dialog?.className).toContain('--folia-safe-top');
            expect(dialog?.className).toContain('--folia-safe-bottom');

            // Close button has type="button", aria-label, and >= 44px hit target (h-11 w-11).
            const closeBtn = dialog?.querySelector<HTMLButtonElement>('button[type="button"]');
            expect(closeBtn).not.toBeNull();
            expect(closeBtn?.getAttribute('aria-label')).toBe('ui.close');
            expect(closeBtn?.className).toContain('h-11');
            expect(closeBtn?.className).toContain('w-11');

            // Android back handler registered on top of lower GridViewOverlayHost handler.
            expect(getAndroidBackHandlerCount()).toBe(baseCount + 1);
            let handled = false;
            await act(async () => {
                handled = runAndroidBackHandlers();
            });
            expect(handled).toBe(true);
            expect(container?.querySelector('[role="dialog"]')).toBeNull();
            expect(lowerOverlayHostBack).not.toHaveBeenCalled();
            expect(getAndroidBackHandlerCount()).toBe(baseCount);

            // Second back press falls through to GridViewOverlayHost collection pop handler.
            expect(runAndroidBackHandlers()).toBe(true);
            expect(lowerOverlayHostBack).toHaveBeenCalledTimes(1);

            // Re-open bio dialog -> Escape closes it via useDialogA11y.
            await act(async () => {
                bioCardButton?.click();
            });
            expect(container?.querySelector('[role="dialog"]')).not.toBeNull();
            await act(async () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });
            expect(container?.querySelector('[role="dialog"]')).toBeNull();
        } finally {
            unregisterHostBack();
        }
    });

    it('dismisses Grid3D compact tabs menu on Android back, restores focus, and uses 100dvh with --folia-safe-bottom', async () => {
        const lowerHomeBack = vi.fn(() => true);
        const unregisterLower = registerAndroidBackHandler(lowerHomeBack);

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(Grid3D, {
                    account: createHomeAccountStub(),
                    onPlaySong: vi.fn(),
                    onBackToPlayer: vi.fn(),
                    onRefreshUser: vi.fn(),
                    user: null,
                    playlists: [],
                    localSongs: [],
                    localLibraryCatalog: {
                        ready: true,
                        entities: [],
                        assignments: [],
                        reload: vi.fn().mockResolvedValue(undefined),
                    },
                    localPlaylists: [],
                    onRefreshLocalSongs: vi.fn(),
                    localMusicState: {
                        activeRow: 0,
                        selectedGroup: null,
                        detailStack: [],
                        detailOriginView: null,
                        focusedFolderIndex: 0,
                        focusedAlbumIndex: 0,
                        focusedArtistIndex: 0,
                        focusedPlaylistIndex: 0,
                    },
                    setLocalMusicState: vi.fn(),
                    onSearchCommitted: vi.fn(),
                    theme: TEST_THEME,
                    homeResources: createHomeResourcesStub(),
                }));
            });

            const toggleBtn = container?.querySelector<HTMLButtonElement>('[data-testid="home-tabs-menu-toggle"]');
            expect(toggleBtn).not.toBeNull();

            await act(async () => {
                toggleBtn?.click();
            });

            const menu = container?.querySelector<HTMLElement>('[data-testid="home-tabs-menu"]');
            expect(menu).not.toBeNull();
            expect(menu?.className).toContain('100dvh');
            expect(menu?.className).toContain('--folia-safe-bottom');
            expect(menu?.className).toContain('overscroll-contain');
            expect(menu?.className).not.toContain('100vh');

            // When settings modal is open, compact tabs back handler yields to blocking overlay.
            useSettingsModalStore.setState(state => ({
                settingsModalState: { ...state.settingsModalState, isOpen: true },
            }));
            expect(runAndroidBackHandlers()).toBe(true);
            expect(lowerHomeBack).toHaveBeenCalledTimes(1);
            expect(container?.querySelector('[data-testid="home-tabs-menu"]')).not.toBeNull();

            // Close settings modal -> Android back closes compact tabs menu and restores focus.
            useSettingsModalStore.setState(state => ({
                settingsModalState: { ...state.settingsModalState, isOpen: false },
            }));
            let handled = false;
            await act(async () => {
                handled = runAndroidBackHandlers();
            });
            expect(handled).toBe(true);
            expect(container?.querySelector('[data-testid="home-tabs-menu"]')).toBeNull();
            expect(lowerHomeBack).toHaveBeenCalledTimes(1);
            expect(document.activeElement).toBe(toggleBtn);
        } finally {
            unregisterLower();
        }
    });

    it('dismisses Grid3D compact search history before search layer on Android back while preserving query text', async () => {
        const lowerHomeBack = vi.fn(() => true);
        const unregisterLower = registerAndroidBackHandler(lowerHomeBack);
        useSearchNavigationStore.setState({
            searchQuery: 'debussy',
            searchHistory: ['debussy', 'ravel'],
        });

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(Grid3D, {
                    account: createHomeAccountStub(),
                    onPlaySong: vi.fn(),
                    onBackToPlayer: vi.fn(),
                    onRefreshUser: vi.fn(),
                    user: null,
                    playlists: [],
                    localSongs: [],
                    localLibraryCatalog: {
                        ready: true,
                        entities: [],
                        assignments: [],
                        reload: vi.fn().mockResolvedValue(undefined),
                    },
                    localPlaylists: [],
                    onRefreshLocalSongs: vi.fn(),
                    localMusicState: {
                        activeRow: 0,
                        selectedGroup: null,
                        detailStack: [],
                        detailOriginView: null,
                        focusedFolderIndex: 0,
                        focusedAlbumIndex: 0,
                        focusedArtistIndex: 0,
                        focusedPlaylistIndex: 0,
                    },
                    setLocalMusicState: vi.fn(),
                    onSearchCommitted: vi.fn(),
                    theme: TEST_THEME,
                    homeResources: createHomeResourcesStub(),
                }));
            });

            // Open compact search layer.
            const openSearchBtn = container?.querySelector<HTMLButtonElement>('[data-testid="home-search-toggle"]');
            expect(openSearchBtn).not.toBeNull();
            await act(async () => {
                openSearchBtn?.click();
            });

            const searchForm = container?.querySelector<HTMLFormElement>('form[data-home-search-layer]');
            const searchOverlay = searchForm?.parentElement;
            expect(searchOverlay?.getAttribute('aria-hidden')).toBe('false');

            const searchInput = searchForm?.querySelector<HTMLInputElement>('input[type="text"]');
            expect(searchInput).not.toBeNull();
            expect(searchInput?.value).toBe('debussy');

            // Focus input so HomeSearchHistory opens.
            await act(async () => {
                searchInput?.focus();
            });
            expect(container?.querySelector('#home-search-history-list')).not.toBeNull();

            // 1st Android back closes search history only; compact search stays open with query preserved.
            let handled = false;
            await act(async () => {
                handled = runAndroidBackHandlers();
            });
            expect(handled).toBe(true);
            expect(container?.querySelector('#home-search-history-list')).toBeNull();
            expect(searchOverlay?.getAttribute('aria-hidden')).toBe('false');
            expect(useSearchNavigationStore.getState().searchQuery).toBe('debussy');
            expect(lowerHomeBack).not.toHaveBeenCalled();

            // 2nd Android back closes compact search layer, blurs input, and preserves searchQuery.
            await act(async () => {
                handled = runAndroidBackHandlers();
            });
            expect(handled).toBe(true);
            expect(searchOverlay?.getAttribute('aria-hidden')).toBe('true');
            expect(useSearchNavigationStore.getState().searchQuery).toBe('debussy');
            expect(document.activeElement).not.toBe(searchInput);
            expect(lowerHomeBack).not.toHaveBeenCalled();

            // 3rd Android back falls through to lower home handler.
            expect(runAndroidBackHandlers()).toBe(true);
            expect(lowerHomeBack).toHaveBeenCalledTimes(1);
        } finally {
            unregisterLower();
        }
    });
});
