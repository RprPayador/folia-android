// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import { PlayerState, type LocalSong, type SongResult } from '../../../src/types';
import {
    shouldUseDarkAndroidBarIcons,
    useAndroidNativeBridge,
} from '../../../src/hooks/useAndroidNativeBridge';
import { useAppPreferences } from '../../../src/hooks/useAppPreferences';
import { useThemeSettingsStore } from '../../../src/stores/useThemeSettingsStore';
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
    onPlayExternalAudio?: (song: LocalSong, queue?: LocalSong[]) => Promise<void> | void;
}

const BridgeHarness: React.FC<BridgeHarnessProps> = ({
    currentView = 'home',
    currentSong = null,
    isDaylight = false,
    onNavigateHome = () => undefined,
    onNavigateToPlayer = () => undefined,
    onPlay = () => undefined,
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
        onCloseOverlay: () => false,
        onPlay,
        onPause: () => undefined,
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
});
