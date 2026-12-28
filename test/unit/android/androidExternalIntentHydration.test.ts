// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    requiresPlaybackHydration,
    useAndroidNativeBridge,
} from '../../../src/hooks/useAndroidNativeBridge';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useSearchNavigationStore } from '../../../src/stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';
import { PlayerState, type LocalSong, type SongResult, type UnifiedSong } from '../../../src/types';
import type { NavidromeSong } from '../../../src/types/navidrome';
import {
    ANDROID_EXTERNAL_INTENT_EVENT,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    type AndroidExternalIntentEvent,
} from '../../../src/utils/androidRuntime';
import i18n from '../../../src/i18n/config';
import { createFakeFoliaAndroidPlugin, resetAndroidDocumentRootStyles } from './fakeFoliaAndroidPlugin';

// Deterministic unit tests for Android cold-start external intent hydration gating and shared runPlay reload path.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const localSafSong: UnifiedSong = {
    id: 'local-saf-1',
    name: 'Forest Rain',
    artists: [{ id: 0, name: 'Field Archive' }],
    album: { id: 0, name: 'Ambient Tapes' },
    durationMs: 210000,
    isLocal: true,
    sourceRef: { kind: 'local', mediaId: 'saf-doc-1' },
};

const navidromeSong: NavidromeSong = {
    id: -42,
    name: 'Midnight Drive',
    artists: [{ id: 0, name: 'Neon Echo' }],
    album: { id: 0, name: 'Nightlines' },
    durationMs: 245000,
    isNavidrome: true,
    sourceRef: { kind: 'navidrome', mediaId: 'nv-42' },
    navidromeData: {
        id: 'nv-42',
        streamUrl: 'https://music.example.test/rest/stream?id=nv-42',
        coverArtUrl: 'https://music.example.test/rest/getCoverArt?id=cov-42',
        albumId: 'al-42',
        artistId: 'ar-42',
        path: 'Neon Echo/Nightlines/01 Midnight Drive.flac',
        suffix: 'flac',
    },
};

const queueSecondSong: UnifiedSong = {
    id: 303,
    name: 'Starlight Express',
    artists: [{ id: 3, name: 'Horizon' }],
    album: { id: 33, name: 'Signals' },
    durationMs: 198000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '303' },
};

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
};

interface HarnessProps {
    currentSong?: SongResult | null;
    currentView?: 'home' | 'player' | 'lattice';
    isPlaybackHydrated: boolean;
    onNavigateHome?: () => void;
    onNavigateToPlayer?: () => void;
    onPlay?: () => Promise<void> | void;
    onPlaySong?: (song: SongResult) => Promise<void> | void;
    onPlayExternalAudio?: (song: LocalSong, queue?: LocalSong[]) => Promise<void> | void;
}

const HydrationBridgeHarness: React.FC<HarnessProps> = ({
    currentSong = null,
    currentView = 'home',
    isPlaybackHydrated,
    onNavigateHome = () => undefined,
    onNavigateToPlayer = () => undefined,
    onPlay = () => undefined,
    onPlaySong,
    onPlayExternalAudio,
}) => {
    const currentTime = React.useMemo(() => motionValue(0), []);
    useAndroidNativeBridge({
        currentSong,
        cachedCoverUrl: null,
        playerState: PlayerState.PAUSED,
        duration: 210,
        currentTime,
        isPlaybackHydrated,
        unknownArtistLabel: 'Unknown',
        currentView,
        isDaylight: false,
        onNavigateHome,
        onNavigateToPlayer,
        onPlayExternalAudio,
        onPlaySong,
        onCloseOverlay: () => false,
        onPlay,
        onPause: () => undefined,
        onPrev: () => undefined,
        onNext: () => undefined,
        onSeek: () => undefined,
    });
    return null;
};

describe('requiresPlaybackHydration', () => {
    it('returns true only for playback-session-dependent external intents', () => {
        expect(requiresPlaybackHydration({ kind: 'voice_search', query: 'Starlight' })).toBe(true);
        expect(requiresPlaybackHydration({ kind: 'voice_search', query: '' })).toBe(true);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'play' })).toBe(true);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'play', url: 'folia://play' })).toBe(true);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: ' PLAY ', query: '  ', trackId: '' })).toBe(true);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'open', target: 'player' })).toBe(true);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'OPEN', target: ' Player ' })).toBe(true);

        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'play', query: 'YOASOBI' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'play', trackId: '12345' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'play', sourceId: 'netease', trackId: '186016' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'play', url: 'https://music.163.com/#/song?id=186016' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'search', query: 'Chopin' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'open', target: 'settings' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'open', target: 'search' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'deeplink', route: 'open', target: 'home' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'share', text: 'https://example.test/song' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'audio', audioUri: 'folia-external-audio://staged/abc' })).toBe(false);
        expect(requiresPlaybackHydration({ kind: 'unsupported', reason: 'unknown' })).toBe(false);
        expect(requiresPlaybackHydration(null)).toBe(false);
        expect(requiresPlaybackHydration(undefined)).toBe(false);
    });
});

describe('useAndroidNativeBridge cold-start external intent hydration gating and runPlay reload', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    let fake: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        usePlaybackStore.setState({
            currentSong: null,
            playQueue: [],
            audioSrc: null,
            playerState: PlayerState.IDLE,
            isLoadingToPlay: false,
            duration: 0,
            sessionStateHydrated: false,
            sessionRestoreSettled: false,
        });
        useStatusMessageStore.setState({ message: null, held: false });
        useSearchNavigationStore.setState({ searchQuery: '', isSearchOpen: false });
        useSettingsModalStore.getState().closeSettings();
        (window as unknown as Record<string, unknown>)[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = null;
    });

    afterEach(() => {
        if (root) {
            act(() => {
                root?.unmount();
            });
        }
        container?.remove();
        root = null;
        container = null;
        fake?.restore();
        fake = null;
        resetAndroidDocumentRootStyles();
        (window as unknown as Record<string, unknown>)[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = null;
        vi.restoreAllMocks();
    });

    it('stashes cold-start folia://play until isPlaybackHydrated becomes true, then reloads local SAF song via onPlaySong', async () => {
        const pendingPlay: AndroidExternalIntentEvent = {
            kind: 'deeplink',
            route: 'play',
            seq: 501,
        };
        fake = createFakeFoliaAndroidPlugin({
            consumePendingExternalIntent: vi.fn(async () => ({ intent: pendingPlay })),
        });
        fake.install();

        const onNavigateToPlayer = vi.fn();
        const onPlay = vi.fn();
        const onPlaySong = vi.fn();

        await act(async () => {
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: null,
                isPlaybackHydrated: false,
                onNavigateToPlayer,
                onPlay,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        // Must not fire prematurely or show deepLinkPlayNoTrack while unhydrated.
        expect(onNavigateToPlayer).not.toHaveBeenCalled();
        expect(onPlay).not.toHaveBeenCalled();
        expect(onPlaySong).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toBeNull();

        // Simulate IndexedDB hydration restoring a local SAF track with empty audioSrc.
        await act(async () => {
            usePlaybackStore.setState({
                currentSong: localSafSong,
                playQueue: [localSafSong],
                audioSrc: null,
                isLoadingToPlay: false,
                sessionStateHydrated: true,
            });
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: localSafSong,
                isPlaybackHydrated: true,
                onNavigateToPlayer,
                onPlay,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(localSafSong);
        expect(onPlay).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.deepLinkPlayOpened'),
        });

        // Re-delivering the exact same seq via browser or plugin event must be deduplicated.
        act(() => {
            fake?.emitBrowserEvent<AndroidExternalIntentEvent>(ANDROID_EXTERNAL_INTENT_EVENT, pendingPlay);
            fake?.emitPluginEvent('externalIntent', pendingPlay);
        });
        await flushMicrotasks();
        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledTimes(1);
    });

    it('stashes window-pending voice_search until hydration settles and matches restored queue song', async () => {
        const pendingVoice: AndroidExternalIntentEvent = {
            kind: 'voice_search',
            query: 'starlight express',
            seq: 502,
        };
        (window as unknown as Record<string, unknown>)[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = pendingVoice;
        fake = createFakeFoliaAndroidPlugin({
            consumePendingExternalIntent: vi.fn(async () => ({ intent: pendingVoice })),
        });
        fake.install();

        const onPlay = vi.fn();
        const onPlaySong = vi.fn();

        await act(async () => {
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: null,
                isPlaybackHydrated: false,
                onPlay,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        // Window global is cleared on ingest, but voice_search waits for hydration.
        expect((window as unknown as Record<string, unknown>)[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL]).toBeNull();
        expect(onPlaySong).not.toHaveBeenCalled();
        expect(onPlay).not.toHaveBeenCalled();

        await act(async () => {
            usePlaybackStore.setState({
                currentSong: localSafSong,
                playQueue: [localSafSong, queueSecondSong],
                audioSrc: null,
                sessionStateHydrated: true,
            });
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: localSafSong,
                isPlaybackHydrated: true,
                onPlay,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(queueSecondSong);
        expect(onPlay).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.voiceSearchPlaying', { title: 'Starlight Express' }),
        });
    });

    it('stashes folia://open/player until hydration settles and resolves currentSong from playback store fallback', async () => {
        const pendingOpenPlayer: AndroidExternalIntentEvent = {
            kind: 'deeplink',
            route: 'open',
            target: 'player',
            seq: 503,
        };
        fake = createFakeFoliaAndroidPlugin({
            consumePendingExternalIntent: vi.fn(async () => ({ intent: pendingOpenPlayer })),
        });
        fake.install();

        const onNavigateToPlayer = vi.fn();
        const onNavigateHome = vi.fn();

        await act(async () => {
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: null,
                currentView: 'home',
                isPlaybackHydrated: false,
                onNavigateToPlayer,
                onNavigateHome,
            }));
        });
        await flushMicrotasks();

        expect(onNavigateToPlayer).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toBeNull();

        // Hydrate store even if parent prop currentSong has not propagated yet.
        await act(async () => {
            usePlaybackStore.setState({
                currentSong: navidromeSong,
                playQueue: [navidromeSong],
                audioSrc: null,
                sessionStateHydrated: true,
            });
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: null,
                currentView: 'home',
                isPlaybackHydrated: true,
                onNavigateToPlayer,
                onNavigateHome,
            }));
        });
        await flushMicrotasks();

        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.deepLinkViewOpened'),
        });
    });

    it('executes non-playback intents immediately before hydration without discarding a stashed playback intent', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onNavigateToPlayer = vi.fn();
        const onPlaySong = vi.fn();
        const onPlayExternalAudio = vi.fn(async () => undefined);

        await act(async () => {
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: null,
                isPlaybackHydrated: false,
                onNavigateToPlayer,
                onPlaySong,
                onPlayExternalAudio,
            }));
        });
        await flushMicrotasks();

        // Stash a playback-dependent intent first.
        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                seq: 601,
            });
        });
        expect(onNavigateToPlayer).not.toHaveBeenCalled();

        // Non-playback intents execute immediately while isPlaybackHydrated is still false.
        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'open',
                target: 'settings',
                seq: 602,
            });
        });
        expect(useSettingsModalStore.getState().settingsModalState.isOpen).toBe(true);

        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'share',
                text: 'https://music.example.test/track/1',
                url: 'https://music.example.test/track/1',
                seq: 603,
            });
        });
        expect(useSearchNavigationStore.getState().isSearchOpen).toBe(true);
        expect(useSearchNavigationStore.getState().searchQuery).toBe('https://music.example.test/track/1');

        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'audio',
                audioUri: 'folia-external-audio://staged/abcdef1234567890abcdef1234567890',
                mimeType: 'audio/flac',
                displayName: 'Track.flac',
                title: 'External Track',
                seq: 604,
            });
            await Promise.resolve();
        });
        expect(onPlayExternalAudio).toHaveBeenCalledTimes(1);

        // Once hydrated, the earlier stashed folia://play still replays once.
        await act(async () => {
            usePlaybackStore.setState({
                currentSong: navidromeSong,
                playQueue: [navidromeSong],
                audioSrc: null,
                sessionStateHydrated: true,
            });
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: navidromeSong,
                isPlaybackHydrated: true,
                onNavigateToPlayer,
                onPlaySong,
                onPlayExternalAudio,
            }));
        });
        await flushMicrotasks();

        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(navidromeSong);
    });

    it('uses latest-wins overwrite for multiple pre-hydration playback intents and ignores stale duplicate seqs', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onNavigateToPlayer = vi.fn();
        const onPlay = vi.fn();
        const onPlaySong = vi.fn();

        await act(async () => {
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: null,
                isPlaybackHydrated: false,
                onNavigateToPlayer,
                onPlay,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        const firstIntent: AndroidExternalIntentEvent = {
            kind: 'deeplink',
            route: 'play',
            seq: 701,
        };
        const secondIntent: AndroidExternalIntentEvent = {
            kind: 'deeplink',
            route: 'open',
            target: 'player',
            seq: 702,
        };

        act(() => {
            fake?.emitPluginEvent('externalIntent', firstIntent);
            fake?.emitPluginEvent('externalIntent', secondIntent);
            // Stale duplicate of firstIntent must NOT overwrite secondIntent.
            fake?.emitBrowserEvent(ANDROID_EXTERNAL_INTENT_EVENT, firstIntent);
        });

        await act(async () => {
            usePlaybackStore.setState({
                currentSong: localSafSong,
                playQueue: [localSafSong],
                audioSrc: null,
                sessionStateHydrated: true,
            });
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: localSafSong,
                isPlaybackHydrated: true,
                onNavigateToPlayer,
                onPlay,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        // Only secondIntent (folia://open/player) ran: navigates to player without triggering play.
        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(onPlaySong).not.toHaveBeenCalled();
        expect(onPlay).not.toHaveBeenCalled();
    });

    it('discards stashed pre-hydration intent cleanly when unmounted before hydration completes', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onNavigateToPlayer = vi.fn();
        const onPlaySong = vi.fn();

        await act(async () => {
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: null,
                isPlaybackHydrated: false,
                onNavigateToPlayer,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                seq: 750,
            });
        });
        expect(onNavigateToPlayer).not.toHaveBeenCalled();

        // Unmount before hydration completes.
        act(() => {
            root?.unmount();
        });
        root = null;
        await flushMicrotasks();

        expect(onNavigateToPlayer).not.toHaveBeenCalled();
        expect(onPlaySong).not.toHaveBeenCalled();
    });

    it('routes hydrated Navidrome and local SAF tracks without audioSrc through runPlay -> onPlaySong and respects isLoadingToPlay', async () => {
        usePlaybackStore.setState({
            currentSong: navidromeSong,
            playQueue: [navidromeSong],
            audioSrc: '',
            isLoadingToPlay: false,
            sessionStateHydrated: true,
        });
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onNavigateToPlayer = vi.fn();
        const onPlay = vi.fn();
        const onPlaySong = vi.fn();

        await act(async () => {
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: navidromeSong,
                isPlaybackHydrated: true,
                onNavigateToPlayer,
                onPlay,
                onPlaySong,
            }));
        });
        await flushMicrotasks();

        // 1. folia://play on Navidrome track with empty audioSrc -> reloads via onPlaySong.
        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                seq: 801,
            });
        });
        await flushMicrotasks();
        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(navidromeSong);
        expect(onPlay).not.toHaveBeenCalled();

        // 2. voice_search matching current Navidrome track with empty audioSrc -> reloads via onPlaySong.
        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'voice_search',
                query: 'Midnight Drive',
                seq: 802,
            });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(2);
        expect(onPlaySong).toHaveBeenLastCalledWith(navidromeSong);
        expect(onPlay).not.toHaveBeenCalled();

        // 3. voice_search empty query on local SAF track with empty audioSrc -> reloads via onPlaySong.
        await act(async () => {
            usePlaybackStore.setState({
                currentSong: localSafSong,
                playQueue: [localSafSong],
                audioSrc: null,
                isLoadingToPlay: false,
            });
            root?.render(React.createElement(HydrationBridgeHarness, {
                currentSong: localSafSong,
                isPlaybackHydrated: true,
                onNavigateToPlayer,
                onPlay,
                onPlaySong,
            }));
        });
        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'voice_search',
                query: '   ',
                seq: 803,
            });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(3);
        expect(onPlaySong).toHaveBeenLastCalledWith(localSafSong);
        expect(onPlay).not.toHaveBeenCalled();

        // 4. Respects isLoadingToPlay: true -> does not double-trigger onPlaySong.
        act(() => {
            usePlaybackStore.setState({ isLoadingToPlay: true });
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                seq: 804,
            });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(3);
        expect(onPlay).not.toHaveBeenCalled();

        // 5. Once audioSrc is loaded, folia://play resumes via onPlay instead of reloading.
        act(() => {
            usePlaybackStore.setState({
                audioSrc: '/__folia_local_media?treeUri=t&documentUri=d',
                isLoadingToPlay: false,
            });
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                seq: 805,
            });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(3);
        expect(onPlay).toHaveBeenCalledTimes(1);
    });
});
