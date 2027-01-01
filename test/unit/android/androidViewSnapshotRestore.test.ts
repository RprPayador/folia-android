// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY,
    clearAndroidUiSessionSnapshot,
    parseAndroidUiSessionSnapshot,
    readAndroidUiSessionSnapshot,
    sanitizeSelectedCollectionForSnapshot,
    useAndroidUiStore,
} from '@/components/android/androidUiStore';
import { LAST_APP_VIEW_KEY, serializeLastAppViewSnapshot, useAppNavigation } from '@/hooks/useAppNavigation';
import { useAndroidSystemBarsAndBack } from '@/hooks/android-bridge/useAndroidSystemBarsAndBack';
import type { AndroidBridgeRuntime, AndroidBridgeSharedRefs } from '@/hooks/android-bridge/bridgeContext';
import {
    ANDROID_LAUNCH_CONTEXT_GLOBAL,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    type AndroidLaunchContext,
} from '@/platform/runtime';
import { useAppViewStore } from '@/stores/useAppViewStore';
import { usePlaybackEntryViewStore } from '@/stores/usePlaybackEntryViewStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { PlayerState, type SongResult } from '@/types';
import type { ProviderCollection } from '@/types/onlineMusic';
import { createFakeFoliaAndroidPlugin } from './fakeFoliaAndroidPlugin';

// Guards Android savedInstanceState-driven view snapshot persistence, restoration, cold-start isolation,
// external-intent priority, deferred Lattice hydration, and post-restore system bar reconciliation.

const setNativeAndroidEnvironment = (enabled: boolean) => {
    const win = window as unknown as Record<string, unknown>;
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        delete win.Capacitor;
    }
};

const setLaunchContextGlobal = (context: AndroidLaunchContext | null) => {
    const win = window as unknown as Record<string, unknown>;
    try {
        delete win[ANDROID_LAUNCH_CONTEXT_GLOBAL];
    } catch {
        // Ignore if non-configurable.
    }
    if (context) {
        Object.defineProperty(win, ANDROID_LAUNCH_CONTEXT_GLOBAL, {
            value: Object.freeze({ ...context }),
            writable: false,
            configurable: true,
        });
    }
};

const setPendingExternalIntentGlobal = (payload: Record<string, unknown> | null) => {
    const win = window as unknown as Record<string, unknown>;
    if (payload) {
        win[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = payload;
    } else {
        delete win[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL];
    }
};

const resetStores = () => {
    localStorage.clear();
    useAppViewStore.setState({ view: 'home', latticeSource: 'queue', latticeReturnTileId: null });
    usePlaybackEntryViewStore.setState({ playbackEntryView: 'player' });
    usePlaybackStore.setState({ playQueue: [], currentSong: null });
    useAndroidUiStore.setState({
        activeSection: 'streaming',
        activeTab: 'playlists',
        selectedCollection: null,
        stageStyle: 'auto',
        useClassicGrid: false,
        manualImmersiveOverride: null,
        isQueueSheetOpen: false,
        isStylePickerOpen: false,
        isQualityPickerOpen: false,
        isCommandPaletteOpen: false,
        isCookieDialogOpen: false,
        expandedCarouselSectionId: null,
    });
};

const makeSong = (id: string): SongResult => ({
    id,
    name: `Song ${id}`,
    artists: [{ id: 'a1', name: 'Artist' }],
    album: { id: 'al1', name: 'Album' },
    durationMs: 180000,
});

const createMinimalBridgeRefs = (): AndroidBridgeSharedRefs => ({
    callbacksRef: {
        current: {
            onNavigateHome: vi.fn(),
            onCloseOverlay: vi.fn(() => false),
            onPlay: vi.fn(),
            onPause: vi.fn(),
            onPrev: vi.fn(),
            onNext: vi.fn(),
            onSeek: vi.fn(),
            currentSong: null,
            currentView: 'home',
            playerState: PlayerState.PAUSED,
            effectiveIsPlaying: false,
            isFmMode: false,
            effectiveRepeatMode: 'all',
            canShuffleQueue: false,
            isQueueShuffled: false,
            queueMembersKey: '',
        },
    },
    pushMediaStateRef: { current: null },
    stopPositionSyncTimerRef: { current: null },
    dismissalControllerRef: { current: null },
    lastCloseGenerationRef: { current: 0 },
    localCoverCacheRef: { current: null },
    lastSyncedMediaStructureRef: { current: null },
    syncSystemBarAppearanceRef: { current: null },
    handledMediaSeqsRef: { current: new Set() },
    handledSourceAuthSeqsRef: { current: new Set() },
    handledSharedContentSeqsRef: { current: new Set() },
    handledExternalIntentSeqsRef: { current: new Set() },
    isPlaybackHydratedRef: { current: true },
    pendingHydrationExternalIntentRef: { current: null },
    executeExternalIntentRef: { current: null },
    lastBackgroundRef: { current: null },
    handleMediaActionRef: { current: null },
    bridgeReadyNotifiedRef: { current: false },
    shuffledQueueMembersKeyRef: { current: null },
    runPlayRef: { current: () => undefined },
});

const renderWithRoot = (element: React.ReactElement) => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    act(() => {
        root.render(element);
    });
    return {
        rerender: (nextElement: React.ReactElement) => {
            act(() => {
                root.render(nextElement);
            });
        },
        unmount: () => {
            act(() => {
                root.unmount();
            });
            container.remove();
        },
    };
};

describe('androidUiStore session snapshot persistence and sanitization', () => {
    beforeEach(() => {
        resetStores();
        setNativeAndroidEnvironment(true);
        setLaunchContextGlobal(null);
        setPendingExternalIntentGlobal(null);
    });

    afterEach(() => {
        setNativeAndroidEnvironment(false);
        setLaunchContextGlobal(null);
        setPendingExternalIntentGlobal(null);
        resetStores();
    });

    it('persists lightweight shell state on Android and strips oversized or non-serializable collection fields', () => {
        const heavyCollection = {
            providerId: 'netease',
            id: 'pl-42',
            name: 'Night Drive',
            type: 'playlist',
            coverUrl: 'https://example.com/cover.jpg',
            trackCount: 18,
            tracks: [{ id: 't1', name: 'huge track payload' }],
            providerData: { hugeBlob: 'x'.repeat(500) },
            nonSerializable: () => 'nope',
        } as unknown as ProviderCollection;

        useAndroidUiStore.getState().setActiveSection('local');
        useAndroidUiStore.getState().setActiveTab('albums');
        useAndroidUiStore.getState().setSelectedCollection(heavyCollection);
        useAndroidUiStore.getState().setStageStyle('fullscreen');
        useAndroidUiStore.getState().setManualImmersiveOverride(true);
        useAndroidUiStore.getState().setUseClassicGrid(true);
        // Transient overlays must not be serialized into the snapshot.
        useAndroidUiStore.getState().setQueueSheetOpen(true);
        useAndroidUiStore.getState().setCommandPaletteOpen(true);

        const raw = localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY);
        expect(raw).not.toBeNull();
        expect(raw).not.toContain('huge track payload');
        expect(raw).not.toContain('hugeBlob');
        expect(raw).not.toContain('isQueueSheetOpen');
        expect(raw).not.toContain('isCommandPaletteOpen');

        const parsed = readAndroidUiSessionSnapshot();
        expect(parsed).toEqual({
            version: 1,
            activeSection: 'local',
            activeTab: 'albums',
            selectedCollection: {
                providerId: 'netease',
                id: 'pl-42',
                name: 'Night Drive',
                type: 'playlist',
                coverUrl: 'https://example.com/cover.jpg',
                trackCount: 18,
            },
            stageStyle: 'fullscreen',
            manualImmersiveOverride: true,
            useClassicGrid: true,
        });
    });

    it('preserves lightweight artists, creator, and local album/artist filter keys for AndroidCollectionDetail restoration', () => {
        const onlineAlbum: ProviderCollection = {
            providerId: 'netease',
            id: 'alb-9',
            name: 'After Hours',
            type: 'album',
            artists: [
                { id: 'ar-1', name: 'The Weeknd' },
                { id: '', name: 'Featured Artist' },
            ],
            creator: { id: 'u-1', nickname: 'Curator', avatarUrl: 'https://example.com/avatar.jpg' },
            providerData: { hugeBlob: 'drop-me' },
        };
        expect(sanitizeSelectedCollectionForSnapshot(onlineAlbum)).toEqual({
            providerId: 'netease',
            id: 'alb-9',
            name: 'After Hours',
            type: 'album',
            artists: [
                { id: 'ar-1', name: 'The Weeknd' },
                { id: '', name: 'Featured Artist' },
            ],
            creator: { id: 'u-1', nickname: 'Curator' },
        });

        const localAlbum: ProviderCollection = {
            providerId: 'local',
            id: 'local_album:Midnight',
            name: 'Midnight',
            type: 'local_album',
            artists: [{ id: '', name: 'Local Band' }],
            providerData: {
                localAlbumName: 'Midnight',
                localArtistName: 'Local Band',
                hugeBlob: 'drop-me',
            },
        };
        expect(sanitizeSelectedCollectionForSnapshot(localAlbum)).toEqual({
            providerId: 'local',
            id: 'local_album:Midnight',
            name: 'Midnight',
            type: 'local_album',
            artists: [{ id: '', name: 'Local Band' }],
            providerData: {
                localAlbumName: 'Midnight',
                localArtistName: 'Local Band',
            },
        });
    });

    it('does not write Android UI session snapshot outside Android runtime', () => {
        setNativeAndroidEnvironment(false);
        useAndroidUiStore.getState().setActiveSection('folia');
        useAndroidUiStore.getState().setStageStyle('split');
        useAndroidUiStore.getState().setUseClassicGrid(true);
        expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();
    });

    it('defaults missing useClassicGrid to false for legacy v1 snapshots and rejects non-boolean values', () => {
        const legacyParsed = parseAndroidUiSessionSnapshot(JSON.stringify({
            v: 1,
            activeSection: 'folia',
            activeTab: 'playlists',
            selectedCollection: null,
            stageStyle: 'auto',
            manualImmersiveOverride: null,
        }));
        expect(legacyParsed).toEqual({
            version: 1,
            activeSection: 'folia',
            activeTab: 'playlists',
            selectedCollection: null,
            stageStyle: 'auto',
            manualImmersiveOverride: null,
            useClassicGrid: false,
        });

        localStorage.setItem(
            ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY,
            JSON.stringify({
                v: 1,
                activeSection: 'folia',
                activeTab: 'playlists',
                selectedCollection: null,
                stageStyle: 'auto',
                manualImmersiveOverride: null,
                useClassicGrid: 'invalid',
            }),
        );
        expect(readAndroidUiSessionSnapshot()).toBeNull();
        expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();
    });

    it('rejects corrupted snapshots and clears the broken storage key', () => {
        localStorage.setItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY, '{not-json');
        expect(readAndroidUiSessionSnapshot()).toBeNull();
        expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();

        localStorage.setItem(
            ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY,
            JSON.stringify({
                v: 1,
                activeSection: 'invalid_section',
                activeTab: 'playlists',
                selectedCollection: null,
                stageStyle: 'auto',
                manualImmersiveOverride: null,
            }),
        );
        expect(readAndroidUiSessionSnapshot()).toBeNull();
        expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();

        expect(parseAndroidUiSessionSnapshot(JSON.stringify({ v: 2 }))).toBeNull();
        expect(sanitizeSelectedCollectionForSnapshot({ providerId: '', id: '1', name: 'x', type: 'album' })).toBeNull();
    });
});

describe('useAppNavigation Android saved-state restoration', () => {
    beforeEach(() => {
        resetStores();
        setNativeAndroidEnvironment(true);
        setLaunchContextGlobal(null);
        setPendingExternalIntentGlobal(null);
    });

    afterEach(() => {
        setNativeAndroidEnvironment(false);
        setLaunchContextGlobal(null);
        setPendingExternalIntentGlobal(null);
        resetStores();
    });

    const mountNavigation = () => {
        let latest: ReturnType<typeof useAppNavigation> | null = null;
        const Probe: React.FC = () => {
            latest = useAppNavigation();
            return null;
        };
        const rendered = renderWithRoot(React.createElement(Probe));
        return {
            getLatest: () => latest!,
            unmount: rendered.unmount,
        };
    };

    it('restores player view and Android UI snapshot when restoredFromSavedState is true', () => {
        localStorage.setItem('folia_local_music_last_row', '2');
        localStorage.setItem(LAST_APP_VIEW_KEY, serializeLastAppViewSnapshot('player'));
        localStorage.setItem(
            ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY,
            JSON.stringify({
                v: 1,
                activeSection: 'local',
                activeTab: 'albums',
                selectedCollection: {
                    providerId: 'netease',
                    id: 'alb-9',
                    name: 'Restored Album',
                    type: 'album',
                },
                stageStyle: 'fullscreen',
                manualImmersiveOverride: false,
                useClassicGrid: true,
            }),
        );
        setLaunchContextGlobal({
            restoredFromSavedState: true,
            immersiveRequested: true,
            lightSystemBarsRequested: false,
        });

        const { getLatest, unmount } = mountNavigation();

        expect(getLatest().isInitialViewResolved).toBe(true);
        expect(useAppViewStore.getState().view).toBe('player');
        // Skips resetLocalNavigationContext() on saved-state restore.
        expect(getLatest().localMusicState.activeRow).toBe(2);
        const ui = useAndroidUiStore.getState();
        expect(ui.activeSection).toBe('local');
        expect(ui.activeTab).toBe('albums');
        expect(ui.selectedCollection?.id).toBe('alb-9');
        expect(ui.stageStyle).toBe('fullscreen');
        expect(ui.manualImmersiveOverride).toBe(false);
        expect(ui.useClassicGrid).toBe(true);
        unmount();
    });

    it('defers restored queue-based Lattice until IndexedDB playback queue hydrates', () => {
        localStorage.setItem(LAST_APP_VIEW_KEY, serializeLastAppViewSnapshot('lattice', 'queue'));
        setLaunchContextGlobal({
            restoredFromSavedState: true,
            immersiveRequested: true,
            lightSystemBarsRequested: false,
        });

        const { unmount } = mountNavigation();
        // Queue is still empty on initial mount -> starts safely on player.
        expect(useAppViewStore.getState().view).toBe('player');

        // Once playback hydration fills playQueue, upgrades in place to lattice.
        act(() => {
            usePlaybackStore.setState({ playQueue: [makeSong('s1')] });
        });
        expect(useAppViewStore.getState().view).toBe('lattice');
        expect(useAppViewStore.getState().latticeSource).toBe('queue');
        unmount();
    });

    it('preserves cold-start behavior and clears stale Android snapshot when restoredFromSavedState is false', () => {
        localStorage.setItem('folia_local_music_last_row', '2');
        localStorage.setItem(LAST_APP_VIEW_KEY, serializeLastAppViewSnapshot('player'));
        localStorage.setItem(
            ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY,
            JSON.stringify({
                v: 1,
                activeSection: 'folia',
                activeTab: 'recommended',
                selectedCollection: null,
                stageStyle: 'split',
                manualImmersiveOverride: true,
                useClassicGrid: true,
            }),
        );
        setLaunchContextGlobal({
            restoredFromSavedState: false,
            immersiveRequested: false,
            lightSystemBarsRequested: true,
        });

        const { getLatest, unmount } = mountNavigation();
        expect(getLatest().isInitialViewResolved).toBe(true);
        expect(useAppViewStore.getState().view).toBe('home');
        expect(getLatest().localMusicState.activeRow).toBe(0);
        expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();
        expect(useAndroidUiStore.getState().activeSection).toBe('streaming');
        expect(useAndroidUiStore.getState().useClassicGrid).toBe(false);
        unmount();
    });

    it('lets pending external intent take priority over saved-state view snapshot restore', () => {
        localStorage.setItem(LAST_APP_VIEW_KEY, serializeLastAppViewSnapshot('player'));
        localStorage.setItem(
            ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY,
            JSON.stringify({
                v: 1,
                activeSection: 'local',
                activeTab: 'albums',
                selectedCollection: null,
                stageStyle: 'fullscreen',
                manualImmersiveOverride: true,
            }),
        );
        setLaunchContextGlobal({
            restoredFromSavedState: true,
            immersiveRequested: true,
            lightSystemBarsRequested: false,
        });
        setPendingExternalIntentGlobal({ seq: 1, kind: 'open-url', url: 'folia://play?id=123' });

        const { unmount } = mountNavigation();
        expect(useAppViewStore.getState().view).toBe('home');
        expect(localStorage.getItem(ANDROID_UI_SESSION_SNAPSHOT_STORAGE_KEY)).toBeNull();
        expect(useAndroidUiStore.getState().activeSection).toBe('streaming');
        unmount();
    });

    it('keeps non-Android (Web/Electron) startup isolated from Android view snapshots', () => {
        setNativeAndroidEnvironment(false);
        localStorage.setItem(LAST_APP_VIEW_KEY, serializeLastAppViewSnapshot('player'));
        const { unmount } = mountNavigation();
        expect(useAppViewStore.getState().view).toBe('home');
        clearAndroidUiSessionSnapshot();
        unmount();
    });
});

describe('useAndroidSystemBarsAndBack post-restore reconciliation', () => {
    beforeEach(() => {
        resetStores();
        setNativeAndroidEnvironment(true);
        setLaunchContextGlobal(null);
    });

    afterEach(() => {
        setNativeAndroidEnvironment(false);
        setLaunchContextGlobal(null);
        resetStores();
    });

    it('gates bar mutations until initial view resolves and skips redundant calls when restored bars already match', async () => {
        setLaunchContextGlobal({
            restoredFromSavedState: true,
            immersiveRequested: true,
            lightSystemBarsRequested: false,
        });
        const fake = createFakeFoliaAndroidPlugin({
            initialImmersiveState: {
                immersive: true,
                statusBarVisible: false,
                navigationBarVisible: false,
            },
            initialLaunchContext: {
                restoredFromSavedState: true,
                immersiveRequested: true,
                lightSystemBarsRequested: false,
            },
        });
        const runtime: AndroidBridgeRuntime = {
            isAndroidApp: () => true,
            getAndroidNativePlugin: () => fake.plugin,
            runAndroidBackHandlers: () => false,
        };
        const refs = createMinimalBridgeRefs();

        const Harness: React.FC<{ isInitialViewResolved: boolean; currentView: 'home' | 'player' | 'lattice'; isDaylight: boolean }> = ({
            isInitialViewResolved,
            currentView,
            isDaylight,
        }) => {
            useAndroidSystemBarsAndBack({
                runtime,
                refs,
                isInitialViewResolved,
                currentView,
                isDaylight,
                playerState: PlayerState.PAUSED,
                useClassicGrid: false,
                isOverlayOpen: false,
                isSearchOpen: false,
                hasHomeSubView: false,
                backHandlerCount: 0,
                keepScreenOn: false,
                preventDisplaySleepDuringPlayback: false,
                manualImmersiveOverride: null,
            });
            return null;
        };

        // Initial render before view resolves (still default 'home', daylight=true): must NOT flip bars!
        const rendered = renderWithRoot(
            React.createElement(Harness, {
                isInitialViewResolved: false,
                currentView: 'home',
                isDaylight: true,
            }),
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(fake.plugin.setImmersiveMode).not.toHaveBeenCalled();
        expect(fake.plugin.setSystemBarAppearance).not.toHaveBeenCalled();

        // View settles on restored 'player' (shouldImmerse=true, darkIcons=false -> matches native restored state).
        rendered.rerender(
            React.createElement(Harness, {
                isInitialViewResolved: true,
                currentView: 'player',
                isDaylight: true,
            }),
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(fake.plugin.setImmersiveMode).not.toHaveBeenCalled();
        expect(fake.plugin.setSystemBarAppearance).not.toHaveBeenCalled();

        // Navigating to daylight home later reconciles once to non-immersive + dark icons.
        rendered.rerender(
            React.createElement(Harness, {
                isInitialViewResolved: true,
                currentView: 'home',
                isDaylight: true,
            }),
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(fake.plugin.setImmersiveMode).toHaveBeenCalledTimes(1);
        expect(fake.plugin.setImmersiveMode).toHaveBeenCalledWith({ enabled: false });
        expect(fake.plugin.setSystemBarAppearance).toHaveBeenCalledTimes(1);
        expect(fake.plugin.setSystemBarAppearance).toHaveBeenCalledWith({ light: true });

        rendered.unmount();
    });
});
