// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_NAV_SNAPSHOT_STORAGE_KEY,
    clearAndroidNavSessionSnapshot,
    parseAndroidNavSessionSnapshot,
    useAppNavigation,
} from '@/hooks/useAppNavigation';
import {
    ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY,
    clearAndroidUiSessionSnapshot,
    parseAndroidUiSessionSnapshot,
    restoreAndroidUiSessionSnapshot,
    sanitizeAndroidSessionCollection,
    useAndroidUiStore,
} from '@/components/android/androidUiStore';
import { useAndroidNativeBridge, type UseAndroidNativeBridgeOptions } from '@/hooks/useAndroidNativeBridge';
import { useAppViewStore } from '@/stores/useAppViewStore';
import { useCollectionNavigationStore } from '@/stores/useCollectionNavigationStore';
import { usePlaybackEntryViewStore } from '@/stores/usePlaybackEntryViewStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { PlayerState, type SongResult } from '@/types';
import type { ProviderCollection } from '@/types/onlineMusic';
import {
    ANDROID_LAUNCH_CONTEXT_GLOBAL,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    type AndroidLaunchContext,
} from '@/utils/androidRuntime';
import {
    createDeferred,
    createFakeFoliaAndroidPlugin,
    resetAndroidDocumentRootStyles,
} from './fakeFoliaAndroidPlugin';

// Behavioral tests for Android Activity recreation signal, navigation/UI snapshot restore, and flicker-free system bar sync.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sampleSong: SongResult = {
    id: 'track-restore-1',
    name: 'Clair de Lune',
    artists: [{ id: 1, name: 'Debussy' }],
    album: { id: 2, name: 'Suite bergamasque' },
    durationMs: 300000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'track-restore-1' },
};

const sampleCollection: ProviderCollection = {
    providerId: 'netease',
    id: 'pl-100',
    name: 'Night Piano',
    type: 'playlist',
    coverUrl: 'https://example.com/cover.jpg',
    trackCount: 24,
    isOwned: true,
    creator: { id: 9, nickname: 'Heavy Nested Object' },
    artists: [{ id: 7, name: 'Should Be Stripped' }],
    providerData: { largeBlob: 'strip-me' },
};

const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

const clearLaunchGlobals = () => {
    const win = window as unknown as Record<string, unknown>;
    delete win[ANDROID_LAUNCH_CONTEXT_GLOBAL];
    delete win[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL];
};

const resetStores = () => {
    useAppViewStore.setState({
        view: 'home',
        latticeSource: 'queue',
        latticeReturnTileId: null,
        isLatticeLeftForPage: false,
        isPanelOpen: false,
        isHomeFullyHidden: false,
        isInitialNavigationRestoring: false,
    });
    useAndroidUiStore.setState({
        activeSection: 'streaming',
        activeTab: 'playlists',
        selectedCollection: null,
        stageStyle: 'auto',
        useClassicGrid: false,
        isQueueSheetOpen: false,
        isStylePickerOpen: false,
        isQualityPickerOpen: false,
        isCommandPaletteOpen: false,
        isCookieDialogOpen: false,
        expandedCarouselSectionId: null,
        keepScreenOn: false,
        manualImmersiveOverride: null,
    });
    usePlaybackStore.setState({
        currentSong: null,
        playQueue: [],
        audioSrc: null,
        playerState: PlayerState.PAUSED,
        isLoadingToPlay: false,
        duration: 0,
    });
    usePlaybackEntryViewStore.setState({
        playbackEntryView: 'player',
        isPlaybackEntryViewPromptOpen: false,
        promptPages: [],
    });
    useCollectionNavigationStore.getState().clear();
    useSearchNavigationStore.getState().hideSearchOverlay();
};

describe('Android Activity recreation snapshot & system bar restoration', () => {
    let container: HTMLDivElement;
    let root: Root;
    let fakeNative: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;

    beforeEach(() => {
        localStorage.clear();
        clearLaunchGlobals();
        resetStores();
        resetAndroidDocumentRootStyles();
        window.history.replaceState(null, '', '/');
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        fakeNative?.restore();
        fakeNative = null;
        clearLaunchGlobals();
        localStorage.clear();
        resetStores();
        resetAndroidDocumentRootStyles();
        vi.restoreAllMocks();
    });

    describe('snapshot parsers and sanitization', () => {
        it('whitelists lightweight collection fields and rejects malformed objects', () => {
            const sanitized = sanitizeAndroidSessionCollection(sampleCollection);
            expect(sanitized).toEqual({
                providerId: 'netease',
                id: 'pl-100',
                name: 'Night Piano',
                type: 'playlist',
                coverUrl: 'https://example.com/cover.jpg',
                trackCount: 24,
                isOwned: true,
                creator: { id: 9, nickname: 'Heavy Nested Object' },
                artists: [{ id: 7, name: 'Should Be Stripped' }],
            });
            expect(sanitized?.providerData).toBeUndefined();

            expect(sanitizeAndroidSessionCollection(null)).toBeNull();
            expect(sanitizeAndroidSessionCollection({ providerId: '', id: '1', name: 'x', type: 'album' })).toBeNull();
            expect(sanitizeAndroidSessionCollection({ providerId: 'netease', id: Number.NaN, name: 'x', type: 'album' })).toBeNull();
        });

        it('validates UI and navigation snapshots strictly and clears corrupted data on restore', () => {
            expect(parseAndroidUiSessionSnapshot('{bad-json')).toBeNull();
            expect(parseAndroidUiSessionSnapshot(JSON.stringify({ version: 2, activeSection: 'folia' }))).toBeNull();
            expect(parseAndroidUiSessionSnapshot(JSON.stringify({
                version: 1,
                activeSection: 'invalid',
                activeTab: 'playlists',
                selectedCollection: null,
                stageStyle: 'auto',
                manualImmersiveOverride: null,
            }))).toBeNull();

            expect(parseAndroidUiSessionSnapshot(JSON.stringify({
                version: 1,
                activeSection: 'folia',
                activeTab: 'playlists',
                selectedCollection: null,
                stageStyle: 'auto',
                manualImmersiveOverride: null,
                useClassicGrid: 'true',
            }))).toBeNull();
            expect(parseAndroidUiSessionSnapshot(JSON.stringify({
                version: 1,
                activeSection: 'folia',
                activeTab: 'playlists',
                selectedCollection: null,
                stageStyle: 'auto',
                manualImmersiveOverride: null,
                useClassicGrid: null,
            }))).toBeNull();
            // Legacy v1 snapshot without useClassicGrid defaults safely to false.
            expect(parseAndroidUiSessionSnapshot(JSON.stringify({
                version: 1,
                activeSection: 'folia',
                activeTab: 'albums',
                selectedCollection: null,
                stageStyle: 'split',
                manualImmersiveOverride: true,
            }))).toEqual({
                version: 1,
                activeSection: 'folia',
                activeTab: 'albums',
                selectedCollection: null,
                stageStyle: 'split',
                manualImmersiveOverride: true,
                useClassicGrid: false,
            });

            expect(parseAndroidNavSessionSnapshot('{bad-json', 'player')).toBeNull();
            expect(parseAndroidNavSessionSnapshot(null, 'player')).toEqual({ version: 1, view: 'player' });
            expect(parseAndroidNavSessionSnapshot(
                JSON.stringify({ version: 1, view: 'lattice', latticeSource: 'explore' }),
            )).toEqual({ version: 1, view: 'lattice', latticeSource: 'explore' });

            localStorage.setItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY, '{corrupted');
            expect(restoreAndroidUiSessionSnapshot()).toBeNull();
            expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();

            localStorage.setItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY, JSON.stringify({
                version: 1,
                activeSection: 'folia',
                activeTab: 'playlists',
                selectedCollection: null,
                stageStyle: 'auto',
                manualImmersiveOverride: null,
                useClassicGrid: 1,
            }));
            expect(restoreAndroidUiSessionSnapshot()).toBeNull();
            expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();
        });

        it('persists UI snapshot only on Android runtime and not on Web runtime', () => {
            // Web runtime: mutations must not write Android session snapshot.
            useAndroidUiStore.getState().setActiveSection('local');
            useAndroidUiStore.getState().setUseClassicGrid(true);
            expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();
            useAndroidUiStore.getState().setUseClassicGrid(false);

            // Android runtime: mutations persist sanitized snapshot.
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();
            useAndroidUiStore.getState().setActiveSection('folia');
            useAndroidUiStore.getState().setActiveTab('albums');
            useAndroidUiStore.getState().setSelectedCollection(sampleCollection);
            useAndroidUiStore.getState().setStageStyle('fullscreen');
            useAndroidUiStore.getState().setManualImmersiveOverride(false);
            useAndroidUiStore.getState().setUseClassicGrid(true);

            const parsed = parseAndroidUiSessionSnapshot(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY));
            expect(parsed).toEqual({
                version: 1,
                activeSection: 'folia',
                activeTab: 'albums',
                selectedCollection: {
                    providerId: 'netease',
                    id: 'pl-100',
                    name: 'Night Piano',
                    type: 'playlist',
                    coverUrl: 'https://example.com/cover.jpg',
                    trackCount: 24,
                    isOwned: true,
                    creator: { id: 9, nickname: 'Heavy Nested Object' },
                    artists: [{ id: 7, name: 'Should Be Stripped' }],
                },
                stageStyle: 'fullscreen',
                manualImmersiveOverride: false,
                useClassicGrid: true,
            });
            clearAndroidUiSessionSnapshot();
            clearAndroidNavSessionSnapshot();
        });
    });

    describe('useAppNavigation cold start vs Activity recreation', () => {
        const mountNav = () => {
            let navApi!: ReturnType<typeof useAppNavigation>;
            const Probe: React.FC = () => {
                navApi = useAppNavigation();
                return null;
            };
            const render = async () => {
                await act(async () => {
                    root.render(React.createElement(Probe));
                    await flushMicrotasks();
                });
            };
            return {
                render,
                getNav: () => navApi,
            };
        };

        it('preserves cold-start startup view and clears stale snapshots when restoredFromSavedState is false', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();
            (window as unknown as Record<string, unknown>)[ANDROID_LAUNCH_CONTEXT_GLOBAL] = {
                restoredFromSavedState: false,
            };
            localStorage.setItem('folia_local_music_last_row', '2');
            localStorage.setItem(ANDROID_NAV_SNAPSHOT_STORAGE_KEY, JSON.stringify({ version: 1, view: 'player' }));
            localStorage.setItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY, JSON.stringify({
                version: 1,
                activeSection: 'local',
                activeTab: 'albums',
                selectedCollection: null,
                stageStyle: 'split',
                manualImmersiveOverride: true,
                useClassicGrid: true,
            }));

            const harness = mountNav();
            await harness.render();

            expect(useAppViewStore.getState().view).toBe('home');
            expect(useAndroidUiStore.getState().activeSection).toBe('streaming');
            expect(useAndroidUiStore.getState().stageStyle).toBe('auto');
            expect(useAndroidUiStore.getState().manualImmersiveOverride).toBeNull();
            expect(useAndroidUiStore.getState().useClassicGrid).toBe(false);
            expect(harness.getNav().localMusicState.activeRow).toBe(0);
            expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();
        });

        it('restores player view, Android UI snapshot, and local row on synchronous Activity recreation', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();
            (window as unknown as Record<string, unknown>)[ANDROID_LAUNCH_CONTEXT_GLOBAL] = {
                restoredFromSavedState: true,
            };
            localStorage.setItem('folia_local_music_last_row', '2');
            localStorage.setItem(ANDROID_NAV_SNAPSHOT_STORAGE_KEY, JSON.stringify({ version: 1, view: 'player' }));
            localStorage.setItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY, JSON.stringify({
                version: 1,
                activeSection: 'local',
                activeTab: 'recommended',
                selectedCollection: sampleCollection,
                stageStyle: 'fullscreen',
                manualImmersiveOverride: false,
                useClassicGrid: true,
            }));

            const harness = mountNav();
            await harness.render();

            expect(useAppViewStore.getState().view).toBe('player');
            expect(useAppViewStore.getState().isInitialNavigationRestoring).toBe(false);
            expect(harness.getNav().localMusicState.activeRow).toBe(2);
            expect(useAndroidUiStore.getState().activeSection).toBe('local');
            expect(useAndroidUiStore.getState().activeTab).toBe('recommended');
            expect(useAndroidUiStore.getState().stageStyle).toBe('fullscreen');
            expect(useAndroidUiStore.getState().manualImmersiveOverride).toBe(false);
            expect(useAndroidUiStore.getState().useClassicGrid).toBe(true);
            expect(useAndroidUiStore.getState().selectedCollection?.id).toBe('pl-100');
        });

        it('defers restored queue-lattice upgrade until playQueue hydrates and upgrades in place', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();
            (window as unknown as Record<string, unknown>)[ANDROID_LAUNCH_CONTEXT_GLOBAL] = {
                restoredFromSavedState: true,
            };
            localStorage.setItem(ANDROID_NAV_SNAPSHOT_STORAGE_KEY, JSON.stringify({
                version: 1,
                view: 'lattice',
                latticeSource: 'queue',
            }));

            const harness = mountNav();
            await harness.render();

            // Queue not hydrated yet -> starts on player while keeping lattice snapshot intact.
            expect(useAppViewStore.getState().view).toBe('player');

            await act(async () => {
                usePlaybackStore.setState({ playQueue: [sampleSong] });
                await flushMicrotasks();
            });

            expect(useAppViewStore.getState().view).toBe('lattice');
            expect(useAppViewStore.getState().latticeSource).toBe('queue');
        });

        it('restores explore-lattice immediately even when playQueue is empty', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();
            (window as unknown as Record<string, unknown>)[ANDROID_LAUNCH_CONTEXT_GLOBAL] = {
                restoredFromSavedState: true,
            };
            localStorage.setItem(ANDROID_NAV_SNAPSHOT_STORAGE_KEY, JSON.stringify({
                version: 1,
                view: 'lattice',
                latticeSource: 'explore',
            }));

            const harness = mountNav();
            await harness.render();

            expect(useAppViewStore.getState().view).toBe('lattice');
            expect(useAppViewStore.getState().latticeSource).toBe('explore');
        });

        it('yields to pending external intent on Activity recreation', async () => {
            fakeNative = createFakeFoliaAndroidPlugin();
            fakeNative.install();
            (window as unknown as Record<string, unknown>)[ANDROID_LAUNCH_CONTEXT_GLOBAL] = {
                restoredFromSavedState: true,
            };
            (window as unknown as Record<string, unknown>)[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = {
                kind: 'deeplink',
                target: 'search',
                seq: 1,
            };
            localStorage.setItem(ANDROID_NAV_SNAPSHOT_STORAGE_KEY, JSON.stringify({ version: 1, view: 'player' }));

            const harness = mountNav();
            await harness.render();

            expect(useAppViewStore.getState().view).toBe('home');
        });

        it('falls back to async plugin.getLaunchContext when early global is absent and defers system bars until settled', async () => {
            const launchDeferred = createDeferred<AndroidLaunchContext>();
            fakeNative = createFakeFoliaAndroidPlugin({
                initialImmersiveState: {
                    immersive: true,
                    statusBarVisible: false,
                    navigationBarVisible: false,
                },
                getLaunchContext: () => launchDeferred.promise,
            });
            fakeNative.install();
            localStorage.setItem(ANDROID_NAV_SNAPSHOT_STORAGE_KEY, JSON.stringify({ version: 1, view: 'player' }));

            const CombinedProbe: React.FC = () => {
                const nav = useAppNavigation();
                const bridgeOptions: UseAndroidNativeBridgeOptions = {
                    currentSong: null,
                    cachedCoverUrl: null,
                    playerState: PlayerState.PAUSED,
                    duration: 0,
                    currentTime: motionValue(0),
                    unknownArtistLabel: 'Unknown',
                    currentView: nav.currentView,
                    isDaylight: true,
                    onNavigateHome: nav.navigateToHome,
                    onCloseOverlay: () => false,
                    onPlay: vi.fn(),
                    onPause: vi.fn(),
                    onPrev: vi.fn(),
                    onNext: vi.fn(),
                    onSeek: vi.fn(),
                };
                useAndroidNativeBridge(bridgeOptions);
                return null;
            };

            await act(async () => {
                root.render(React.createElement(CombinedProbe));
                await flushMicrotasks();
            });

            // While getLaunchContext is in flight, neither setImmersiveMode nor setSystemBarAppearance fires for transient 'home'.
            expect(useAppViewStore.getState().isInitialNavigationRestoring).toBe(true);
            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();
            expect(fakeNative.plugin.setSystemBarAppearance).not.toHaveBeenCalled();

            await act(async () => {
                launchDeferred.resolve({ restoredFromSavedState: true });
                await flushMicrotasks();
            });

            // Restored directly to 'player'; native was already immersive=true so setImmersiveMode is never toggled,
            // and setSystemBarAppearance runs once with dark-background light=false (no daylight home flicker).
            expect(useAppViewStore.getState().view).toBe('player');
            expect(useAppViewStore.getState().isInitialNavigationRestoring).toBe(false);
            expect(fakeNative.plugin.setImmersiveMode).not.toHaveBeenCalled();
            expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenCalledTimes(1);
            expect(fakeNative.plugin.setSystemBarAppearance).toHaveBeenCalledWith({ light: false });
        });
    });
});
