// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import type * as ReactI18next from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AndroidNativeBridgeHost from '@/components/android/AndroidNativeBridgeHost';
import { useAndroidUiStore } from '@/components/android/androidUiStore';
import { useLoginWindowStore } from '@/components/login/loginWindowStore';
import { useHomeModel } from '@/components/app/home/useHomeModel';
import type { HomeViewModel } from '@/components/app/home/buildHomeModel';
import { usePlayerPanelModel } from '@/components/app/player-panel/usePlayerPanelModel';
import type { PlayerPanelViewModel } from '@/components/app/player-panel/buildPlayerPanelModel';
import { useAppOverlaysModel } from '@/components/app/overlays/useAppOverlaysModel';
import type { AppOverlaysModel } from '@/components/app/overlays/buildAppOverlaysModel';
import { countRender } from '@/dev/renderCount';
import * as mediaResolution from '@/hooks/android-bridge/mediaResolution';
import { useAndroidNativeBridge } from '@/hooks/useAndroidNativeBridge';
import { useStableCallbacks } from '@/hooks/useStableCallbacks';
import { DEFAULT_THEME } from '@/services/baseThemes';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSearchNavigationStore } from '@/stores/useSearchNavigationStore';
import { useSettingsModalStore } from '@/stores/useSettingsModalStore';
import { PlayerState, type SongResult } from '@/types';
import { createFakeFoliaAndroidPlugin } from './fakeFoliaAndroidPlugin';

// Verifies AndroidNativeBridgeHost render isolation, root model memoization stability, and queueMembersKey caching.

const mockTranslate = (key: string) => key;

vi.mock('react-i18next', async importOriginal => ({
    ...await importOriginal<typeof ReactI18next>(),
    useTranslation: () => ({ t: mockTranslate }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type CountedWindow = Window & {
    __renderCounts?: Record<string, number>;
    Capacitor?: {
        isNativePlatform: () => boolean;
        getPlatform: () => string;
        Plugins: {
            FoliaAndroid: ReturnType<typeof createFakeFoliaAndroidPlugin>['plugin'];
        };
    };
};

describe('AndroidNativeBridgeHost isolation, root model memoization, and queueMembersKey caching', () => {
    let container: HTMLDivElement;
    let root: Root | null = null;

    beforeEach(() => {
        const { plugin } = createFakeFoliaAndroidPlugin();
        const win = window as CountedWindow;
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: plugin },
        };
        win.__renderCounts = {};
        useAndroidUiStore.setState({
            isQueueSheetOpen: false,
            isQualityPickerOpen: false,
            isStylePickerOpen: false,
            isCommandPaletteOpen: false,
        });
        useSearchNavigationStore.setState({ isSearchOpen: false });
        useLoginWindowStore.setState({ isOpen: false });
        useSettingsModalStore.getState().closeSettings();
        useSettingsModalStore.setState({ isUserGuideModalOpen: false });
        usePlaybackStore.setState({
            currentSong: null,
            playQueue: [],
            sessionStateHydrated: true,
        });
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        if (root) {
            act(() => {
                root!.unmount();
            });
            root = null;
        }
        container.remove();
        delete (window as CountedWindow).__renderCounts;
        delete (window as CountedWindow).Capacitor;
    });

    it('isolates 20 UI drawer/search/modal store toggles inside AndroidNativeBridgeHost with 0 App/Home/PlayerPanel/AppOverlays re-renders', async () => {
        const timeSignal = motionValue(0);
        const MemoHome = React.memo(function MemoHome() {
            countRender('Home');
            return null;
        });
        const MemoPlayerPanel = React.memo(function MemoPlayerPanel() {
            countRender('PlayerPanel');
            return null;
        });
        const MemoAppOverlays = React.memo(function MemoAppOverlays() {
            countRender('AppOverlays');
            return null;
        });

        function AppShellProbe() {
            countRender('App');
            const callbacks = useStableCallbacks({
                onNavigateHome: () => undefined,
                onCloseOverlay: () => false,
                onPlay: () => undefined,
                onPause: () => undefined,
                onPrev: () => undefined,
                onNext: () => undefined,
                onSeek: () => undefined,
            });
            return React.createElement(
                React.Fragment,
                null,
                React.createElement(AndroidNativeBridgeHost, {
                    currentSong: null,
                    cachedCoverUrl: null,
                    playerState: PlayerState.IDLE,
                    duration: 0,
                    currentTime: timeSignal,
                    unknownArtistLabel: 'Unknown',
                    currentView: 'home',
                    isDaylight: false,
                    onNavigateHome: callbacks.onNavigateHome,
                    onCloseOverlay: callbacks.onCloseOverlay,
                    onPlay: callbacks.onPlay,
                    onPause: callbacks.onPause,
                    onPrev: callbacks.onPrev,
                    onNext: callbacks.onNext,
                    onSeek: callbacks.onSeek,
                }),
                React.createElement(MemoHome),
                React.createElement(MemoPlayerPanel),
                React.createElement(MemoAppOverlays),
            );
        }

        await act(async () => {
            root!.render(React.createElement(AppShellProbe));
            await Promise.resolve();
        });

        const win = window as CountedWindow;
        const baseline = { ...win.__renderCounts };
        expect(baseline.App).toBe(1);
        expect(baseline.Home).toBe(1);
        expect(baseline.PlayerPanel).toBe(1);
        expect(baseline.AppOverlays).toBe(1);

        // Trigger 20 drawer, search, login, and settings store toggles subscribed by useAndroidNativeBridge.
        for (let i = 0; i < 20; i += 1) {
            const open = i % 2 === 0;
            await act(async () => {
                useAndroidUiStore.setState({
                    isQueueSheetOpen: open,
                    isQualityPickerOpen: !open,
                });
                useSearchNavigationStore.setState({ isSearchOpen: open });
                useLoginWindowStore.setState({ isOpen: open });
                if (open) {
                    useSettingsModalStore.getState().openSettings();
                } else {
                    useSettingsModalStore.getState().closeSettings();
                }
                await Promise.resolve();
            });
        }

        expect((win.__renderCounts?.App ?? 0) - (baseline.App ?? 0)).toBe(0);
        expect((win.__renderCounts?.Home ?? 0) - (baseline.Home ?? 0)).toBe(0);
        expect((win.__renderCounts?.PlayerPanel ?? 0) - (baseline.PlayerPanel ?? 0)).toBe(0);
        expect((win.__renderCounts?.AppOverlays ?? 0) - (baseline.AppOverlays ?? 0)).toBe(0);
    });

    it('preserves useHomeModel, usePlayerPanelModel, and useAppOverlaysModel memo references when callbacks are stabilized', async () => {
        const homeModels: HomeViewModel[] = [];
        const panelModels: PlayerPanelViewModel[] = [];
        const overlayModels: AppOverlaysModel[] = [];

        const accountController = {
            subscribe: vi.fn(() => vi.fn()),
            getState: vi.fn(() => ({})),
        } as unknown as Parameters<typeof useHomeModel>[0]['account'];
        const localLibraryCatalog = {
            entities: [],
            assignments: [],
            failed: false,
        } as unknown as Parameters<typeof usePlayerPanelModel>[0]['localLibraryCatalog'];
        const localSongs: Parameters<typeof useHomeModel>[0]['localSongs'] = [];
        const localPlaylists: Parameters<typeof useHomeModel>[0]['localPlaylists'] = [];
        const localMusicState = { tab: 'songs' } as unknown as Parameters<typeof useHomeModel>[0]['localMusicState'];
        const themeSourceModel = {} as Parameters<typeof usePlayerPanelModel>[0]['themeSourceModel'];
        const queueScrollRef = { current: null };
        const stageLyricsClockRef = { current: { startTimeSec: 0 } } as Parameters<typeof useAppOverlaysModel>[0]['stageLyricsClockRef'];
        const devDebugOverlayDeps = {} as unknown as Parameters<typeof useAppOverlaysModel>[0]['devDebugOverlayDeps'];
        const playQueue: SongResult[] = [];
        let triggerRerender: (() => void) | null = null;

        function ModelMemoProbe() {
            const [, setTick] = useState(0);
            triggerRerender = () => setTick(t => t + 1);

            const stable = useStableCallbacks({
                noop: () => undefined,
                noopAsync: async () => undefined,
                isFoliaSongLiked: () => false,
                resolveSearchResultDisplay: (track: unknown) => track,
                canInvokeCommandById: () => true,
            });

            const homeModel = useHomeModel({
                account: accountController,
                activeProvider: undefined,
                playSong: stable.noop,
                navigateToPlayer: stable.noop,
                navigateToLattice: stable.noop,
                togglePlayback: stable.noop,
                enterPlaybackView: stable.noop,
                refreshOnlineProviderPlaylists: stable.noopAsync,
                focusedPlaylistIndex: 0,
                setFocusedPlaylistIndex: stable.noop,
                navigateToSearch: stable.noop,
                localSongs,
                localLibraryCatalog,
                localPlaylists,
                onRefreshLocalPlaylists: stable.noopAsync,
                onRefreshLocalSongs: stable.noopAsync,
                onAddLocalSongToQueue: stable.noop,
                localMusicState,
                setLocalMusicState: stable.noop,
                onAddNavidromeSongsToQueue: stable.noop,
                navidromeFocusedAlbumIndex: 0,
                setNavidromeFocusedAlbumIndex: stable.noop,
                stageSource: null,
                openStagePlayer: stable.noopAsync,
                theme: DEFAULT_THEME,
                playAll: stable.noop,
                shufflePlayAll: stable.noop,
                addAllToQueue: stable.noop,
                addSongToQueue: stable.noop,
                onStatusMessage: stable.noop,
                onOpenCollection: stable.noop,
                onPushCollection: stable.noop,
                onPopCollectionTo: stable.noop,
                onBackCollection: stable.noop,
            });
            homeModels.push(homeModel);

            const playerPanelModel = usePlayerPanelModel({
                navigateToHome: stable.noop,
                navigateToLattice: stable.noop,
                handleDirectHomeFromPanel: stable.noop,
                currentSong: null,
                handleAlbumSelect: stable.noop,
                handleArtistSelect: stable.noop,
                effectiveLoopMode: 'all',
                toggleLoop: stable.noop,
                handleLike: stable.noop,
                generateAITheme: stable.noop,
                isGeneratingTheme: false,
                canGenerateAITheme: false,
                theme: DEFAULT_THEME,
                setTheme: stable.noop,
                handleBgModeChange: stable.noop,
                hasCustomTheme: false,
                themeSourceModel,
                handleResetTheme: stable.noop,
                toggleTransparentModeWithHandoff: stable.noop,
                handleManualMatchOnline: stable.noop,
                handleUpdateLocalLyrics: stable.noop,
                handleChangeLyricsSource: stable.noop,
                handleImportOnlineLyrics: stable.noop,
                handleChangeOnlineLyricsSource: stable.noop,
                handleMatchOnlineLyrics: stable.noop,
                handleClearOnlineLyricsState: stable.noop,
                handleLyricTimelineOffsetChange: stable.noop,
                handleChangeReplayGainMode: stable.noop,
                fmModeLabel: '',
                handleOpenFmModePicker: undefined,
                handleFmTrash: stable.noop,
                handleNextTrack: stable.noop,
                handlePrevTrack: stable.noop,
                togglePlay: stable.noop,
                handlePreviewVolume: stable.noop,
                isNowPlayingControlDisabled: false,
                openCommandPalette: stable.noop,
                isCommandPaletteOpen: false,
                playQueue,
                playSong: stable.noop,
                queueScrollRef,
                shuffleQueue: stable.noop,
                removeQueueSong: stable.noop,
                moveQueueSongToEnd: stable.noop,
                moveQueueSongToNext: stable.noop,
                saveCurrentQueueAsPlaylist: stable.noopAsync,
                accountController,
                handleSyncData: stable.noop,
                isSyncing: false,
                handleToggleDaylight: stable.noop,
                isFoliaSongLiked: stable.isFoliaSongLiked,
                shouldHidePlayerRightPanelButton: false,
                localSongs,
                localLibraryCatalog,
                navigateToCollection: stable.noop,
            });
            panelModels.push(playerPanelModel);

            const appOverlaysModel = useAppOverlaysModel({
                theme: DEFAULT_THEME,
                closeSearchView: stable.noop,
                handleSearchOverlaySubmit: stable.noop,
                handleSearchLoadMore: stable.noopAsync,
                handleSearchResultPlay: stable.noop,
                handleSearchResultAddToQueue: stable.noop,
                handleSearchResultArtistOpen: stable.noop,
                handleSearchResultAlbumOpen: stable.noop,
                handleSearchResultCollectionOpen: stable.noop,
                resolveSearchResultDisplay: stable.resolveSearchResultDisplay as Parameters<typeof useAppOverlaysModel>[0]['resolveSearchResultDisplay'],
                hasLocalSongs: false,
                devDebugOverlayDeps,
                effectiveLoopMode: 'all',
                canToggleCurrentPlayback: true,
                isNowPlayingControlDisabled: false,
                stageActiveEntryKind: null,
                syncStageLyricsClock: stable.noop,
                stageLyricsClockRef,
                togglePlay: stable.noop,
                toggleLoop: stable.noop,
                navigateToPlayer: stable.noop,
                navigateFromPlayerCapsule: stable.noop,
                shouldHidePlayerProgressBar: false,
                onSeekMainAudio: stable.noop,
                onStagePlayerSeek: stable.noopAsync,
                isNowPlayingStageActive: false,
                handlePrevTrack: stable.noop,
                handleNextTrack: stable.noop,
                shuffleQueue: stable.noop,
                handleLike: stable.noop,
                isDisplaySongLiked: false,
                invokeCommandById: stable.noop,
                canInvokeCommandById: stable.canInvokeCommandById,
                stageNextUp: null,
                stageIsNextUp: false,
                stageTrackPillOnScreen: false,
                openSongCardPanel: stable.noop,
            });
            overlayModels.push(appOverlaysModel);

            return null;
        }

        await act(async () => {
            root!.render(React.createElement(ModelMemoProbe));
            await Promise.resolve();
        });
        await act(async () => {
            triggerRerender?.();
            await Promise.resolve();
        });

        expect(homeModels.length).toBe(2);
        expect(homeModels[1]).toBe(homeModels[0]);
        expect(panelModels.length).toBe(2);
        expect(panelModels[1]).toBe(panelModels[0]);
        expect(overlayModels.length).toBe(2);
        expect(overlayModels[1]).toBe(overlayModels[0]);
    });

    it('memoizes queueMembersKey across 100 unrelated bridge renders for a 2000-track queue without re-sorting', async () => {
        const resolveIdSpy = vi.spyOn(mediaResolution, 'resolveSongMediaId');
        const timeSignal = motionValue(0);
        const largeQueue: SongResult[] = Array.from({ length: 2000 }, (_, index) => ({
            id: 50000 + index,
            name: `Track ${index + 1}`,
            artists: [{ id: 1, name: 'Artist' }],
            album: { id: 1, name: 'Album' },
            durationMs: 210_000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: String(50000 + index) },
        }));

        usePlaybackStore.setState({
            currentSong: null,
            playQueue: largeQueue,
            sessionStateHydrated: true,
        });

        function BridgeProbe() {
            useAndroidNativeBridge({
                currentSong: null,
                cachedCoverUrl: null,
                playerState: PlayerState.IDLE,
                duration: 0,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'home',
                isDaylight: false,
                onNavigateHome: () => undefined,
                onCloseOverlay: () => false,
                onPlay: () => undefined,
                onPause: () => undefined,
                onPrev: () => undefined,
                onNext: () => undefined,
                onSeek: () => undefined,
            });
            return null;
        }

        try {
            await act(async () => {
                root!.render(React.createElement(BridgeProbe));
                await Promise.resolve();
            });

            const callsAfterMount = resolveIdSpy.mock.calls.length;
            expect(callsAfterMount).toBe(2000);

            resolveIdSpy.mockClear();
            const startMs = performance.now();
            for (let i = 0; i < 100; i += 1) {
                await act(async () => {
                    useAndroidUiStore.setState({ isQueueSheetOpen: i % 2 === 0 });
                });
            }
            const elapsedMs = performance.now() - startMs;

            expect(resolveIdSpy).toHaveBeenCalledTimes(0);
            expect(elapsedMs).toBeLessThan(2000);
        } finally {
            resolveIdSpy.mockRestore();
        }
    });
});
