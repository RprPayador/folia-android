// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { PlayerState, type LocalSong, type SongResult, type UnifiedSong } from '../../../src/types';
import {
    extractExternalPlayUrl,
    parseSongRefFromExternalUrl,
    resolvePlayDeepLinkSong,
    shouldUseDarkAndroidBarIcons,
    useAndroidNativeBridge,
} from '../../../src/hooks/useAndroidNativeBridge';
import { omni } from '../../../src/services/onlineMusic/omni';
import { resetAndroidAudioInterruptionStateForTests } from '../../../src/services/androidAudioInterruption';
import { useAppPreferences } from '../../../src/hooks/useAppPreferences';
import { resetAndroidSystemThemeSeq, useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
import { usePlaybackStore } from '../../../src/stores/usePlaybackStore';
import { useSearchNavigationStore } from '../../../src/stores/useSearchNavigationStore';
import { useSettingsModalStore } from '../../../src/stores/useSettingsModalStore';
import { useStatusMessageStore } from '../../../src/stores/useStatusMessageStore';
import {
    ANDROID_EXTERNAL_AUDIO_TREE_URI,
    ANDROID_EXTERNAL_INTENT_EVENT,
    ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL,
    ANDROID_SYSTEM_THEME_CHANGED_EVENT,
    type AndroidExternalIntentEvent,
    type AndroidSystemThemeState,
} from '../../../src/utils/androidRuntime';
import i18n from '../../../src/i18n/config';
import { createFakeFoliaAndroidPlugin, resetAndroidDocumentRootStyles } from './fakeFoliaAndroidPlugin';

// test/unit/android/androidThemeAndExternalIntentBridge.test.ts
// Verifies daylight overlay status bar icon polarity, bi-directional DayNight theme sync,
// and unified Android external intent routing (Deep Link, external audio, share, unsupported).

interface BridgeHarnessProps {
    currentView?: 'home' | 'player' | 'lattice';
    currentSong?: SongResult | null;
    isDaylight?: boolean;
    onNavigateHome?: () => void;
    onNavigateToPlayer?: () => void;
    onPlay?: () => void;
    onPause?: (options?: { immediate?: boolean }) => void;
    onPlaySong?: (song: SongResult) => Promise<void> | void;
    onPlayExternalAudio?: (song: LocalSong, queue?: LocalSong[]) => Promise<void> | void;
}

const BridgeHarness: React.FC<BridgeHarnessProps> = ({
    currentView = 'home',
    currentSong = null,
    isDaylight = false,
    onNavigateHome = () => undefined,
    onNavigateToPlayer = () => undefined,
    onPlay = () => undefined,
    onPause = () => undefined,
    onPlaySong,
    onPlayExternalAudio,
}) => {
    const currentTime = React.useMemo(() => motionValue(0), []);
    useAndroidNativeBridge({
        currentSong,
        cachedCoverUrl: null,
        playerState: PlayerState.IDLE,
        duration: 0,
        currentTime,
        unknownArtistLabel: 'Unknown',
        currentView,
        isDaylight,
        onNavigateHome,
        onNavigateToPlayer,
        onPlayExternalAudio,
        onPlaySong,
        onCloseOverlay: () => false,
        onPlay,
        onPause,
        onPrev: () => undefined,
        onNext: () => undefined,
        onSeek: () => undefined,
    });
    return null;
};

const PreferencesHarness: React.FC = () => {
    useAppPreferences();
    return null;
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let fake: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useStatusMessageStore.setState({ message: null, held: false });
    useSearchNavigationStore.setState({ searchQuery: '', isSearchOpen: false });
    useSettingsModalStore.getState().closeSettings();
    usePlaybackStore.setState({ currentSong: null, playQueue: [], audioSrc: 'blob:loaded', isLoadingToPlay: false });
    resetAndroidAudioInterruptionStateForTests();
    resetAndroidSystemThemeSeq();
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
    resetAndroidAudioInterruptionStateForTests();
    resetAndroidSystemThemeSeq();
    (window as unknown as Record<string, unknown>)[ANDROID_PENDING_EXTERNAL_INTENT_GLOBAL] = null;
    vi.restoreAllMocks();
});

describe('shouldUseDarkAndroidBarIcons', () => {
    it('uses dark icons when an overlay opens on the daylight player screen and light icons otherwise', () => {
        expect(shouldUseDarkAndroidBarIcons({
            currentView: 'player',
            isDaylight: true,
            isOverlayOpen: false,
        })).toBe(false);

        expect(shouldUseDarkAndroidBarIcons({
            currentView: 'player',
            isDaylight: true,
            isOverlayOpen: true,
        })).toBe(true);

        expect(shouldUseDarkAndroidBarIcons({
            currentView: 'player',
            isDaylight: false,
            isOverlayOpen: true,
        })).toBe(false);

        expect(shouldUseDarkAndroidBarIcons({
            currentView: 'home',
            backgroundColor: '#ffffff',
            isDaylight: false,
            isOverlayOpen: false,
        })).toBe(true);
    });
});

describe('Android DayNight theme bi-directional bridge', () => {
    it('syncs theme store preference changes to FoliaAndroid.setNativeTheme', () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        useThemeSettingsStore.getState().setFollowSystemTheme(false);
        useThemeSettingsStore.getState().setDaylightPreference(true);
        expect(fake.plugin.setNativeTheme).toHaveBeenLastCalledWith({ mode: 'light' });

        useThemeSettingsStore.getState().setDaylightPreference(false);
        expect(fake.plugin.setNativeTheme).toHaveBeenLastCalledWith({ mode: 'dark' });

        useThemeSettingsStore.getState().setFollowSystemTheme(true);
        expect(fake.plugin.setNativeTheme).toHaveBeenLastCalledWith({ mode: 'system' });
    });

    it('updates isDaylight from getSystemTheme and systemThemeChanged when followSystemTheme is enabled', async () => {
        fake = createFakeFoliaAndroidPlugin({
            initialSystemTheme: {
                mode: 'system',
                systemIsDaylight: true,
                effectiveIsDaylight: true,
                surfaceColorHex: '#ffffff',
            },
        });
        fake.install();

        useThemeSettingsStore.setState({
            followSystemTheme: true,
            isDaylight: false,
        });

        await act(async () => {
            root?.render(React.createElement(PreferencesHarness));
            await Promise.resolve();
        });

        expect(fake.plugin.getSystemTheme).toHaveBeenCalledTimes(1);
        expect(useThemeSettingsStore.getState().isDaylight).toBe(true);

        act(() => {
            fake?.emitBrowserEvent<AndroidSystemThemeState>(ANDROID_SYSTEM_THEME_CHANGED_EVENT, {
                mode: 'system',
                systemIsDaylight: false,
                effectiveIsDaylight: false,
                surfaceColorHex: '#09090b',
            });
        });
        expect(useThemeSettingsStore.getState().isDaylight).toBe(false);

        // When followSystemTheme is disabled, native uiMode changes should not override manual theme.
        act(() => {
            useThemeSettingsStore.getState().setFollowSystemTheme(false);
            useThemeSettingsStore.getState().setDaylightPreference(false);
        });
        act(() => {
            fake?.emitBrowserEvent<AndroidSystemThemeState>(ANDROID_SYSTEM_THEME_CHANGED_EVENT, {
                mode: 'system',
                systemIsDaylight: true,
                effectiveIsDaylight: true,
                surfaceColorHex: '#ffffff',
            });
        });
        expect(useThemeSettingsStore.getState().isDaylight).toBe(false);
    });

    it('uses setNativeTheme returned snapshot on setFollowSystemTheme(true) without being overwritten by stale matchMedia', async () => {
        const originalMatchMedia = window.matchMedia;
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            writable: true,
            value: vi.fn().mockImplementation(() => ({
                matches: true,
                media: '(prefers-color-scheme: light)',
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                addListener: vi.fn(),
                removeListener: vi.fn(),
            })),
        });

        try {
            fake = createFakeFoliaAndroidPlugin({
                setNativeTheme: vi.fn(async ({ mode }) => ({
                    mode,
                    systemIsDaylight: false,
                    effectiveIsDaylight: mode === 'light' ? true : false,
                    surfaceColorHex: mode === 'light' ? '#fafaf9' : '#09090b',
                    seq: 10,
                })),
            });
            fake.install();

            useThemeSettingsStore.setState({
                followSystemTheme: false,
                isDaylight: true,
            });

            await act(async () => {
                useThemeSettingsStore.getState().setFollowSystemTheme(true);
                await Promise.resolve();
                await Promise.resolve();
            });

            expect(fake.plugin.setNativeTheme).toHaveBeenLastCalledWith({ mode: 'system' });
            expect(useThemeSettingsStore.getState().followSystemTheme).toBe(true);
            expect(useThemeSettingsStore.getState().isDaylight).toBe(false);
        } finally {
            Object.defineProperty(window, 'matchMedia', {
                configurable: true,
                writable: true,
                value: originalMatchMedia,
            });
        }
    });

    it('ignores out-of-order native snapshots with older seq across getSystemTheme and theme events', async () => {
        let resolveInitialGetSystemTheme!: (value: AndroidSystemThemeState) => void;
        const getSystemThemePromise = new Promise<AndroidSystemThemeState>(resolve => {
            resolveInitialGetSystemTheme = resolve;
        });

        fake = createFakeFoliaAndroidPlugin({
            getSystemTheme: vi.fn(() => getSystemThemePromise),
        });
        fake.install();

        useThemeSettingsStore.setState({
            followSystemTheme: true,
            isDaylight: true,
        });

        await act(async () => {
            root?.render(React.createElement(PreferencesHarness));
            await Promise.resolve();
        });

        // Newer event (seq 5, dark) arrives before the earlier getSystemTheme() resolves.
        act(() => {
            fake?.emitPluginEvent('systemThemeChanged', {
                mode: 'system',
                systemIsDaylight: false,
                effectiveIsDaylight: false,
                surfaceColorHex: '#09090b',
                seq: 5,
            });
        });
        expect(useThemeSettingsStore.getState().isDaylight).toBe(false);

        // Stale getSystemTheme() response (seq 3, light) must be ignored.
        await act(async () => {
            resolveInitialGetSystemTheme({
                mode: 'system',
                systemIsDaylight: true,
                effectiveIsDaylight: true,
                surfaceColorHex: '#fafaf9',
                seq: 3,
            });
            await Promise.resolve();
        });
        expect(useThemeSettingsStore.getState().isDaylight).toBe(false);

        // Stale browser event (seq 4, light) must also be ignored.
        act(() => {
            fake?.emitBrowserEvent<AndroidSystemThemeState>(ANDROID_SYSTEM_THEME_CHANGED_EVENT, {
                mode: 'system',
                systemIsDaylight: true,
                effectiveIsDaylight: true,
                surfaceColorHex: '#fafaf9',
                seq: 4,
            });
        });
        expect(useThemeSettingsStore.getState().isDaylight).toBe(false);

        // Newer event (seq 6, light) is applied normally.
        act(() => {
            fake?.emitBrowserEvent<AndroidSystemThemeState>(ANDROID_SYSTEM_THEME_CHANGED_EVENT, {
                mode: 'system',
                systemIsDaylight: true,
                effectiveIsDaylight: true,
                surfaceColorHex: '#fafaf9',
                seq: 6,
            });
        });
        expect(useThemeSettingsStore.getState().isDaylight).toBe(true);
    });
});

describe('useAndroidNativeBridge unified external intent routing', () => {
    it('consumes cold-start pending deeplink search intent and deduplicates repeated seq events', async () => {
        const pendingIntent: AndroidExternalIntentEvent = {
            kind: 'deeplink',
            route: 'search',
            query: 'YOASOBI',
            seq: 101,
        };
        fake = createFakeFoliaAndroidPlugin({
            consumePendingExternalIntent: vi.fn(async () => ({ intent: pendingIntent })),
        });
        fake.install();

        const onNavigateHome = vi.fn();
        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                currentView: 'player',
                onNavigateHome,
            }));
            await Promise.resolve();
        });

        expect(onNavigateHome).toHaveBeenCalledTimes(1);
        expect(useSearchNavigationStore.getState().isSearchOpen).toBe(true);
        expect(useSearchNavigationStore.getState().searchQuery).toBe('YOASOBI');
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.deepLinkSearchOpened', { query: 'YOASOBI' }),
        });

        // Re-delivering the exact same seq via browser event must be ignored.
        act(() => {
            fake?.emitBrowserEvent<AndroidExternalIntentEvent>(ANDROID_EXTERNAL_INTENT_EVENT, pendingIntent);
        });
        expect(onNavigateHome).toHaveBeenCalledTimes(1);
    });

    it('routes external audio intent to onPlayExternalAudio with session sentinel treeUri', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const playedSongs: LocalSong[] = [];
        const onPlayExternalAudio = vi.fn(async (song: LocalSong) => {
            playedSongs.push(song);
        });

        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                onPlayExternalAudio,
            }));
            await Promise.resolve();
        });

        const audioUri = 'folia-external-audio://staged/0123456789abcdef0123456789abcdef';
        await act(async () => {
            fake?.emitBrowserEvent<AndroidExternalIntentEvent>(ANDROID_EXTERNAL_INTENT_EVENT, {
                kind: 'audio',
                audioUri,
                mimeType: 'audio/flac',
                displayName: '01 - Night Dancer.flac',
                durationMs: 215000,
                fileSize: 42000000,
                title: 'Night Dancer',
                artist: 'imase',
                album: 'POP CUBE',
                hasEmbeddedCover: true,
                seq: 202,
            });
            await Promise.resolve();
        });

        expect(onPlayExternalAudio).toHaveBeenCalledTimes(1);
        expect(playedSongs[0]?.androidTreeUri).toBe(ANDROID_EXTERNAL_AUDIO_TREE_URI);
        expect(playedSongs[0]?.androidDocumentUri).toBe(audioUri);
        expect(playedSongs[0]?.title).toBe('Night Dancer');
        expect(playedSongs[0]?.duration).toBe(215000);
        expect(playedSongs[0]?.fileSize).toBe(42000000);
        expect(playedSongs[0]?.androidHasEmbeddedCover).toBe(true);
        expect(playedSongs[0]?.importedMetadata).toEqual({
            title: 'Night Dancer',
            titleSource: 'embedded',
            artistNames: ['imase'],
            albumName: 'POP CUBE',
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.externalAudioOpened', { title: 'Night Dancer' }),
        });
    });

    it('queues multi-track shared external audio items in order and surfaces error toast on audio failure reasons', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const receivedCalls: Array<{ first: LocalSong; queue?: LocalSong[] }> = [];
        const onPlayExternalAudio = vi.fn(async (song: LocalSong, queue?: LocalSong[]) => {
            receivedCalls.push({ first: song, queue });
        });

        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                onPlayExternalAudio,
            }));
            await Promise.resolve();
        });

        const uri1 = 'folia-external-audio://staged/11111111111111111111111111111111';
        const uri2 = 'folia-external-audio://staged/22222222222222222222222222222222';
        await act(async () => {
            fake?.emitBrowserEvent<AndroidExternalIntentEvent>(ANDROID_EXTERNAL_INTENT_EVENT, {
                kind: 'audio',
                audioUri: uri1,
                audioItems: [
                    {
                        audioUri: uri1,
                        mimeType: 'audio/flac',
                        displayName: '01.flac',
                        durationMs: 180000,
                        fileSize: 20000000,
                        title: 'First Track',
                        artist: 'Artist A',
                        album: 'Album X',
                        hasEmbeddedCover: true,
                    },
                    {
                        audioUri: uri2,
                        mimeType: 'audio/mpeg',
                        displayName: '02 - Second Track.mp3',
                        durationMs: 195000,
                        fileSize: 8000000,
                        hasEmbeddedCover: false,
                    },
                ],
                seq: 203,
            });
            await Promise.resolve();
        });

        expect(onPlayExternalAudio).toHaveBeenCalledTimes(1);
        expect(receivedCalls[0]?.first.title).toBe('First Track');
        expect(receivedCalls[0]?.queue).toHaveLength(2);
        expect(receivedCalls[0]?.queue?.[0]?.androidDocumentUri).toBe(uri1);
        expect(receivedCalls[0]?.queue?.[1]?.androidDocumentUri).toBe(uri2);
        expect(receivedCalls[0]?.queue?.[1]?.title).toBe('02 - Second Track');
        expect(receivedCalls[0]?.queue?.[1]?.androidHasEmbeddedCover).toBe(false);

        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'unsupported',
                reason: 'file_too_large',
                seq: 204,
            });
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'error',
            text: i18n.t('android.system.externalAudioOpenFailed'),
        });
    });

    it('shows skipped count status message when payload.skippedCount > 0 and keeps default copy when skippedCount is 0', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onPlayExternalAudio = vi.fn(async () => undefined);

        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                onPlayExternalAudio,
            }));
            await Promise.resolve();
        });

        const uri1 = 'folia-external-audio://staged/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const uri2 = 'folia-external-audio://staged/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

        // skippedCount > 0 -> displays title and skipped count.
        await act(async () => {
            fake?.emitBrowserEvent<AndroidExternalIntentEvent>(ANDROID_EXTERNAL_INTENT_EVENT, {
                kind: 'audio',
                audioUri: uri1,
                audioItems: [
                    {
                        audioUri: uri1,
                        mimeType: 'audio/flac',
                        displayName: '01.flac',
                        title: 'Album Opener',
                    },
                    {
                        audioUri: uri2,
                        mimeType: 'audio/flac',
                        displayName: '02.flac',
                        title: 'Track Two',
                    },
                ],
                skippedCount: 8,
                seq: 210,
            });
            await Promise.resolve();
        });

        expect(onPlayExternalAudio).toHaveBeenCalledTimes(1);
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.externalAudioOpenedWithSkipped', {
                title: 'Album Opener',
                count: 8,
            }),
        });
        expect(useStatusMessageStore.getState().message?.text).toContain('8');

        // skippedCount === 0 -> preserves original externalAudioOpened copy.
        await act(async () => {
            fake?.emitBrowserEvent<AndroidExternalIntentEvent>(ANDROID_EXTERNAL_INTENT_EVENT, {
                kind: 'audio',
                audioUri: uri1,
                displayName: '01.flac',
                title: 'Album Opener',
                skippedCount: 0,
                seq: 211,
            });
            await Promise.resolve();
        });

        expect(onPlayExternalAudio).toHaveBeenCalledTimes(2);
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.externalAudioOpened', {
                title: 'Album Opener',
            }),
        });

        // quota_exceeded when no tracks could be staged -> surfaces audio open failure toast.
        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'unsupported',
                reason: 'quota_exceeded',
                seq: 212,
            });
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'error',
            text: i18n.t('android.system.externalAudioOpenFailed'),
        });
    });

    it('routes deeplink play/open and surfaces explicit feedback for unsupported intents', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onNavigateToPlayer = vi.fn();
        const onPlay = vi.fn();
        const song = { id: 'song-1', name: 'Track One', artists: [], album: '' } as unknown as SongResult;

        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                currentView: 'home',
                currentSong: song,
                onNavigateToPlayer,
                onPlay,
            }));
            await Promise.resolve();
        });

        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                seq: 301,
            });
        });
        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(onPlay).toHaveBeenCalledTimes(1);

        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'open',
                target: 'settings',
                seq: 302,
            });
        });
        expect(useSettingsModalStore.getState().settingsModalState.isOpen).toBe(true);

        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'unsupported',
                reason: 'unsupported_deep_link',
                seq: 303,
            });
        });
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.externalIntentUnsupported'),
        });
    });

    it('extracts only HTTP(S) external URLs and parses supported platform track URLs', () => {
        expect(extractExternalPlayUrl('folia://play')).toBe('');
        expect(extractExternalPlayUrl('folia://play?source=netease&id=186016')).toBe('');
        expect(extractExternalPlayUrl('javascript:alert(1)')).toBe('');
        expect(extractExternalPlayUrl('https://music.163.com/#/song?id=186016')).toBe('https://music.163.com/#/song?id=186016');

        expect(parseSongRefFromExternalUrl('https://music.163.com/#/song?id=186016')).toEqual({
            sourceId: 'netease',
            trackId: '186016',
        });
        expect(parseSongRefFromExternalUrl('https://y.music.163.com/m/song/202369/')).toEqual({
            sourceId: 'netease',
            trackId: '202369',
        });
        expect(parseSongRefFromExternalUrl('https://music.163.com/#/playlist?id=12345')).toBeNull();
        expect(parseSongRefFromExternalUrl('https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV')).toEqual({
            sourceId: 'qq',
            trackId: '0039MnYb0qxYhV',
        });
        expect(parseSongRefFromExternalUrl('https://www.kugou.com/song/#hash=ABCDEF1234567890ABCDEF1234567890')).toEqual({
            sourceId: 'kugou',
            trackId: 'ABCDEF1234567890ABCDEF1234567890',
        });
        expect(parseSongRefFromExternalUrl('https://soundcloud.com/lofi-artist/midnight-loop?si=abc')).toEqual({
            sourceId: 'soundcloud',
            trackId: 'https://soundcloud.com/lofi-artist/midnight-loop',
        });
        expect(parseSongRefFromExternalUrl('https://artist.bandcamp.com/track/blue-hour?from=share')).toEqual({
            sourceId: 'bandcamp',
            trackId: 'https://artist.bandcamp.com/track/blue-hour',
        });
        expect(parseSongRefFromExternalUrl('https://example.com/unknown/path')).toBeNull();
    });

    it('resolves folia://play by 4-tier priority: sourceId+trackId, external URL, query, and bare fallback', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const currentTrack: UnifiedSong = {
            id: 1,
            name: 'Unrelated Current Track',
            artists: [{ id: 1, name: 'Current Artist' }],
            album: { id: 1, name: 'Current Album' },
            durationMs: 200000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '1' },
        };
        const resolvedNeteaseTrack: UnifiedSong = {
            id: 186016,
            name: 'Qing Tian',
            artists: [{ id: 6452, name: 'Jay Chou' }],
            album: { id: 18905, name: 'Ye Hui Mei' },
            durationMs: 269000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '186016' },
        };
        const resolvedQqTrack: UnifiedSong = {
            id: 9901,
            name: 'Seven Miles Fragrance',
            artists: [{ id: 10, name: 'Jay Chou' }],
            album: { id: 20, name: 'Common Jasmin Orange' },
            durationMs: 299000,
            sourceRef: { kind: 'online', providerId: 'qq', mediaId: '0039MnYb0qxYhV' },
        };

        const getSongDetailSpy = vi.spyOn(omni, 'getSongDetail').mockImplementation(async (providerId, trackId) => {
            if (providerId === 'netease' && trackId === '186016') return resolvedNeteaseTrack;
            if (providerId === 'qq' && trackId === '0039MnYb0qxYhV') return resolvedQqTrack;
            return null;
        });
        const searchProviderSpy = vi.spyOn(omni, 'searchProviderSongs').mockImplementation(async (providerId, query) => ({
            items: providerId === 'qq' && query === 'Qi Li Xiang' ? [resolvedQqTrack] : [],
            hasMore: false,
            nextOffset: 0,
        }));
        const searchSongsSpy = vi.spyOn(omni, 'searchSongs').mockImplementation(async query => ({
            items: query === 'Qing Tian' ? [resolvedNeteaseTrack] : [],
            hasMore: false,
            nextOffset: 0,
        }));

        const onNavigateToPlayer = vi.fn();
        const onPlay = vi.fn();
        const onPlaySong = vi.fn();

        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                currentView: 'home',
                currentSong: currentTrack,
                onNavigateToPlayer,
                onPlay,
                onPlaySong,
            }));
            await Promise.resolve();
        });

        // Priority 1: sourceId + trackId resolves via omni.getSongDetail and plays directly.
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                sourceId: 'netease',
                trackId: '186016',
                url: 'folia://play?source=netease&id=186016',
                seq: 401,
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(getSongDetailSpy).toHaveBeenCalledWith('netease', '186016');
        expect(onPlaySong).toHaveBeenCalledWith(resolvedNeteaseTrack);
        expect(onNavigateToPlayer).toHaveBeenCalledTimes(1);
        expect(onPlay).not.toHaveBeenCalled();

        // Priority 1 miss must NOT fall back to playing the unrelated currentSong.
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                sourceId: 'netease',
                trackId: '999999999',
                seq: 402,
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlay).not.toHaveBeenCalled();
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.voiceSearchNoResults', { query: 'netease:999999999' }),
        });

        // Priority 2: external platform URL extracts sourceId+trackId and plays directly.
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                url: 'https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV',
                seq: 403,
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(getSongDetailSpy).toHaveBeenCalledWith('qq', '0039MnYb0qxYhV');
        expect(onPlaySong).toHaveBeenLastCalledWith(resolvedQqTrack);
        expect(onPlay).not.toHaveBeenCalled();

        // Priority 2 unmapped external URL falls back to search overlay with the URL (never plays currentSong).
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                url: 'https://music.example.test/playlist/42',
                seq: 404,
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(useSearchNavigationStore.getState().isSearchOpen).toBe(true);
        expect(useSearchNavigationStore.getState().searchQuery).toBe('https://music.example.test/playlist/42');
        expect(onPlay).not.toHaveBeenCalled();

        // Priority 3: query with sourceId uses omni.searchProviderSongs.
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                sourceId: 'qq',
                query: 'Qi Li Xiang',
                seq: 405,
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(searchProviderSpy).toHaveBeenCalledWith('qq', 'Qi Li Xiang', { limit: 10, offset: 0 });
        expect(onPlaySong).toHaveBeenLastCalledWith(resolvedQqTrack);

        // Priority 3: query without sourceId uses resolveSongByVoiceSearch -> omni.searchSongs.
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                query: 'Qing Tian',
                seq: 406,
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(searchSongsSpy).toHaveBeenCalledWith('Qing Tian', { limit: 10, offset: 0 });
        expect(onPlaySong).toHaveBeenLastCalledWith(resolvedNeteaseTrack);

        // Priority 3 miss opens search overlay with query and shows not-found message.
        useSearchNavigationStore.setState({ searchQuery: '', isSearchOpen: false });
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                query: 'Nonexistent Song XYZ',
                seq: 407,
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(useSearchNavigationStore.getState().isSearchOpen).toBe(true);
        expect(useSearchNavigationStore.getState().searchQuery).toBe('Nonexistent Song XYZ');
        expect(useStatusMessageStore.getState().message).toEqual({
            type: 'info',
            text: i18n.t('android.system.voiceSearchNoResults', { query: 'Nonexistent Song XYZ' }),
        });

        // Priority 4: bare folia://play with native-backfilled folia:// url ignores url and resumes currentSong.
        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                url: 'folia://play',
                seq: 408,
            });
            await Promise.resolve();
        });
        expect(onPlay).toHaveBeenCalledTimes(1);
    });

    it('prioritizes explicit sourceId for colon-containing URLs/local IDs, deduplicates matching prefixes, routes HTTP(S) trackId as external URL, and falls back to search for non-source colons', async () => {
        const soundcloudTrackUrl = 'https://soundcloud.com/lofi-artist/midnight-loop';
        const bandcampTrackUrl = 'https://artist.bandcamp.com/track/blue-hour';
        const stagedExternalAudioId = 'android-external-audio:folia-external-audio://staged/0123456789abcdef0123456789abcdef';

        const soundcloudTrack: UnifiedSong = {
            id: soundcloudTrackUrl,
            name: 'Midnight Loop',
            artists: [{ id: 'lofi-artist', name: 'Lofi Artist' }],
            album: { id: 'sc-album', name: 'Midnight Loop' },
            durationMs: 185000,
            sourceRef: { kind: 'online', providerId: 'soundcloud', mediaId: soundcloudTrackUrl },
        };
        const bandcampTrack: UnifiedSong = {
            id: bandcampTrackUrl,
            name: 'Blue Hour',
            artists: [{ id: 'artist', name: 'Artist' }],
            album: { id: 'bc-album', name: 'Blue Hour' },
            durationMs: 210000,
            sourceRef: { kind: 'online', providerId: 'bandcamp', mediaId: bandcampTrackUrl },
        };
        const neteaseTrack: UnifiedSong = {
            id: 186016,
            name: 'Qing Tian',
            artists: [{ id: 6452, name: 'Jay Chou' }],
            album: { id: 18905, name: 'Ye Hui Mei' },
            durationMs: 269000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '186016' },
        };
        const customModTrack: UnifiedSong = {
            id: 'mod-track-9',
            name: 'Custom Mod Track',
            artists: [{ id: 'mod-artist', name: 'Mod Artist' }],
            album: { id: 'mod-album', name: 'Mod Album' },
            durationMs: 180000,
            sourceRef: { kind: 'online', providerId: 'customSource', mediaId: 'mod-track-9' },
        };
        const reZeroTrack: UnifiedSong = {
            id: 909,
            name: 'Re:Zero Opening',
            artists: [{ id: 90, name: 'Myth & Roid' }],
            album: { id: 91, name: 'STYX HELIX' },
            durationMs: 240000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '909' },
        };
        const stagedLocalTrack: UnifiedSong = {
            id: stagedExternalAudioId,
            name: 'Staged External Audio',
            artists: [{ id: 'local', name: 'Local Artist' }],
            album: { id: 'local', name: 'Local Album' },
            durationMs: 190000,
            isLocal: true,
            sourceRef: { kind: 'local', mediaId: stagedExternalAudioId },
        };

        const getSongDetailSpy = vi.spyOn(omni, 'getSongDetail').mockImplementation(async (providerId, trackId) => {
            if (providerId === 'soundcloud' && trackId === soundcloudTrackUrl) return soundcloudTrack;
            if (providerId === 'bandcamp' && trackId === bandcampTrackUrl) return bandcampTrack;
            if (providerId === 'netease' && trackId === '186016') return neteaseTrack;
            if (providerId === 'customSource' && trackId === 'mod-track-9') return customModTrack;
            return null;
        });
        const searchSongsSpy = vi.spyOn(omni, 'searchSongs').mockImplementation(async query => ({
            items: query === 'Re:Zero' ? [reZeroTrack] : [],
            hasMore: false,
            nextOffset: 0,
        }));
        vi.spyOn(omni, 'getProviderSummaries').mockReturnValue([
            { providerId: 'customSource' } as never,
        ]);

        const emptyOptions = { currentSong: null, playQueue: [] };

        // 1. Explicit sourceId + full HTTPS URL trackId for SoundCloud & Bandcamp preserves colons.
        const scRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            sourceId: 'soundcloud',
            trackId: soundcloudTrackUrl,
            url: `folia://play?source=soundcloud&id=${encodeURIComponent(soundcloudTrackUrl)}`,
        }, emptyOptions);
        expect(getSongDetailSpy).toHaveBeenLastCalledWith('soundcloud', soundcloudTrackUrl);
        expect(scRes).toEqual({
            kind: 'matched',
            song: soundcloudTrack,
            query: `soundcloud:${soundcloudTrackUrl}`,
        });

        const bcRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            sourceId: 'bandcamp',
            trackId: bandcampTrackUrl,
        }, emptyOptions);
        expect(getSongDetailSpy).toHaveBeenLastCalledWith('bandcamp', bandcampTrackUrl);
        expect(bcRes).toEqual({
            kind: 'matched',
            song: bandcampTrack,
            query: `bandcamp:${bandcampTrackUrl}`,
        });

        // 2. Duplicate prefix deduplication when trackId already carries the same sourceId (or alias).
        const dedupScRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            sourceId: 'sc',
            trackId: `soundcloud:${soundcloudTrackUrl}`,
        }, emptyOptions);
        expect(getSongDetailSpy).toHaveBeenLastCalledWith('soundcloud', soundcloudTrackUrl);
        expect(dedupScRes).toEqual({
            kind: 'matched',
            song: soundcloudTrack,
            query: `soundcloud:${soundcloudTrackUrl}`,
        });

        const dedupAliasRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            sourceId: 'netease',
            trackId: 'wy:186016',
        }, emptyOptions);
        expect(getSongDetailSpy).toHaveBeenLastCalledWith('netease', '186016');
        expect(dedupAliasRes).toEqual({
            kind: 'matched',
            song: neteaseTrack,
            query: 'netease:186016',
        });

        // 3. Local staged external audio multi-colon IDs resolve cleanly with explicit source=local or local: prefix.
        const localOptions = { currentSong: null, playQueue: [stagedLocalTrack] };
        const explicitLocalRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            sourceId: 'local',
            trackId: stagedExternalAudioId,
        }, localOptions);
        expect(explicitLocalRes).toEqual({
            kind: 'matched',
            song: stagedLocalTrack,
            query: `local:${stagedExternalAudioId}`,
        });

        const prefixedLocalRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            trackId: `local:${stagedExternalAudioId}`,
        }, localOptions);
        expect(prefixedLocalRes).toEqual({
            kind: 'matched',
            song: stagedLocalTrack,
            query: `local:${stagedExternalAudioId}`,
        });

        const dedupLocalRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            sourceId: 'local',
            trackId: `local:${stagedExternalAudioId}`,
        }, localOptions);
        expect(dedupLocalRes).toEqual({
            kind: 'matched',
            song: stagedLocalTrack,
            query: `local:${stagedExternalAudioId}`,
        });

        // 4. Without sourceId, HTTP(S) trackId is routed through Priority 2 external URL parsing (or fallback_search).
        const httpTrackIdMatched = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            trackId: bandcampTrackUrl,
            url: `folia://play?id=${encodeURIComponent(bandcampTrackUrl)}`,
        }, emptyOptions);
        expect(getSongDetailSpy).toHaveBeenLastCalledWith('bandcamp', bandcampTrackUrl);
        expect(httpTrackIdMatched).toEqual({
            kind: 'matched',
            song: bandcampTrack,
            query: bandcampTrackUrl,
        });

        const httpTrackIdFallback = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            trackId: 'https://example.com/unknown/track',
            url: 'folia://play?id=https%3A%2F%2Fexample.com%2Funknown%2Ftrack',
        }, emptyOptions);
        expect(httpTrackIdFallback).toEqual({
            kind: 'fallback_search',
            query: 'https://example.com/unknown/track',
        });

        // 5. Without sourceId, whitelisted aliases and registered omni provider prefixes still use Priority 1.
        const aliasPrefixRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            trackId: 'wy:186016',
        }, emptyOptions);
        expect(getSongDetailSpy).toHaveBeenLastCalledWith('netease', '186016');
        expect(aliasPrefixRes).toEqual({
            kind: 'matched',
            song: neteaseTrack,
            query: 'netease:186016',
        });

        const registeredProviderRes = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            trackId: 'customSource:mod-track-9',
        }, emptyOptions);
        expect(getSongDetailSpy).toHaveBeenLastCalledWith('customSource', 'mod-track-9');
        expect(registeredProviderRes).toEqual({
            kind: 'matched',
            song: customModTrack,
            query: 'customSource:mod-track-9',
        });

        // 6. Without sourceId, non-source colon text like "Re:Zero" falls through to Priority 3 search.
        getSongDetailSpy.mockClear();
        const colonSearchMatched = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            trackId: 'Re:Zero',
        }, emptyOptions);
        expect(getSongDetailSpy).not.toHaveBeenCalled();
        expect(searchSongsSpy).toHaveBeenCalledWith('Re:Zero', { limit: 10, offset: 0 });
        expect(colonSearchMatched).toEqual({
            kind: 'matched',
            song: reZeroTrack,
            query: 'Re:Zero',
        });

        const colonSearchNotFound = await resolvePlayDeepLinkSong({
            kind: 'deeplink',
            route: 'play',
            trackId: 'Unknown:Colon Track',
        }, emptyOptions);
        expect(getSongDetailSpy).not.toHaveBeenCalled();
        expect(colonSearchNotFound).toEqual({
            kind: 'not_found',
            query: 'Unknown:Colon Track',
            openSearch: true,
        });
    });

    it('ignores stale out-of-order folia://play resolutions when a newer deep link arrives', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        let resolveFirst: ((song: UnifiedSong | null) => void) | null = null;
        let resolveSecond: ((song: UnifiedSong | null) => void) | null = null;

        const firstSong: UnifiedSong = {
            id: 101,
            name: 'Stale First Song',
            artists: [{ id: 1, name: 'Artist A' }],
            album: { id: 1, name: 'Album A' },
            durationMs: 180000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '101' },
        };
        const secondSong: UnifiedSong = {
            id: 202,
            name: 'Latest Second Song',
            artists: [{ id: 2, name: 'Artist B' }],
            album: { id: 2, name: 'Album B' },
            durationMs: 210000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '202' },
        };

        vi.spyOn(omni, 'getSongDetail').mockImplementation((_providerId, trackId) => new Promise(resolve => {
            if (trackId === '101') resolveFirst = resolve;
            if (trackId === '202') resolveSecond = resolve;
        }));

        const onPlaySong = vi.fn();
        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                currentView: 'home',
                onPlaySong,
            }));
            await Promise.resolve();
        });

        await act(async () => {
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                sourceId: 'netease',
                trackId: '101',
                seq: 451,
            });
            fake?.emitPluginEvent('externalIntent', {
                kind: 'deeplink',
                route: 'play',
                sourceId: 'netease',
                trackId: '202',
                seq: 452,
            });
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(resolveFirst).not.toBeNull();
        expect(resolveSecond).not.toBeNull();

        await act(async () => {
            resolveSecond?.(secondSong);
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(secondSong);

        await act(async () => {
            resolveFirst?.(firstSong);
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).not.toHaveBeenCalledWith(firstSong);
    });

    it('passes { immediate: true } to onPause on becoming_noisy while keeping normal mediaAction pause faded', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onPause = vi.fn();
        await act(async () => {
            root?.render(React.createElement(BridgeHarness, {
                currentView: 'player',
                onPause,
            }));
            await Promise.resolve();
        });

        act(() => {
            fake?.emitPluginEvent('audioInterruption', {
                seq: 1,
                serviceGeneration: 1,
                active: false,
                phase: 'noisy',
                kind: 'becoming_noisy',
            });
        });
        expect(onPause).toHaveBeenCalledTimes(1);
        expect(onPause).toHaveBeenLastCalledWith({ immediate: true });

        act(() => {
            fake?.emitPluginEvent('mediaAction', {
                action: 'pause',
                seq: 2,
            });
        });
        expect(onPause).toHaveBeenCalledTimes(2);
        expect(onPause).toHaveBeenLastCalledWith();
    });
});
