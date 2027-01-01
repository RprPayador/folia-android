// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildAndroidMediaQueuePayload,
    resolveSongByMediaId,
    resolveSongByVoiceSearch,
    resolveSongMediaId,
    useAndroidNativeBridge,
} from '@/hooks/useAndroidNativeBridge';
import * as db from '@/services/db';
import * as localLibraryEntityRepository from '@/services/localLibraryEntityRepository';
import { omni } from '@/services/onlineMusic/omni';
import { navidromeApi } from '@/services/navidromeService';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { PlayerState, type LocalSong, type SongResult, type UnifiedSong } from '@/types';
import type { NavidromeConfig, NavidromeSong, SubsonicSong } from '@/types/navidrome';
import {
    ANDROID_MEDIA_ACTION_EVENT,
    type AndroidMediaActionEvent,
    type AndroidMediaStatePayload,
} from '@/utils/androidRuntime';
import { createFakeFoliaAndroidPlugin, resetAndroidDocumentRootStyles } from './fakeFoliaAndroidPlugin';

// Regression tests for Android cold-start media readiness handshake, playFromMediaId resolution, and queue sync.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const songA: SongResult = {
    id: 101,
    name: 'Nocturne',
    artists: [{ id: 1, name: 'Chopin' }],
    album: { id: 11, name: 'Op. 9' },
    durationMs: 240000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '101' },
};

const songB: SongResult = {
    id: 202,
    name: 'Clair de Lune',
    artists: [{ id: 2, name: 'Debussy' }],
    album: { id: 22, name: 'Suite bergamasque' },
    durationMs: 300000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '202' },
};

const flushMicrotasks = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    });
};

describe('useAndroidNativeBridge cold-start readiness handshake and playFromMediaId', () => {
    let root: Root | null = null;
    let fake: ReturnType<typeof createFakeFoliaAndroidPlugin> | null = null;

    beforeEach(() => {
        usePlaybackStore.setState({
            currentSong: songA,
            playQueue: [songA, songB],
            audioSrc: 'https://cdn.example/nocturne.mp3',
            playerState: PlayerState.PAUSED,
            isLoadingToPlay: false,
            duration: 240,
            sessionStateHydrated: false,
            sessionRestoreSettled: false,
        });
    });

    afterEach(() => {
        act(() => root?.unmount());
        root = null;
        fake?.restore();
        fake = null;
        resetAndroidDocumentRootStyles();
        vi.restoreAllMocks();
    });

    it('waits for both mediaAction listener registration and playback hydration before calling notifyMediaBridgeReady', async () => {
        const pendingAction: AndroidMediaActionEvent = {
            seq: 901,
            action: 'playFromMediaId',
            mediaId: 'netease:202',
        };
        fake = createFakeFoliaAndroidPlugin({
            notifyMediaBridgeReady: async () => ({ pendingAction }),
        });
        fake.install();

        const onPlay = vi.fn();
        const onPlaySong = vi.fn();
        const currentTime = motionValue(12);

        const Harness = ({ hydrated }: { hydrated: boolean }) => {
            useAndroidNativeBridge({
                currentSong: songA,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: 240,
                currentTime,
                isPlaybackHydrated: hydrated,
                unknownArtistLabel: 'Unknown',
                currentView: 'home',
                isDaylight: false,
                onNavigateHome: () => undefined,
                onCloseOverlay: () => false,
                onPlay,
                onPlaySong,
                onPause: () => undefined,
                onPrev: () => undefined,
                onNext: () => undefined,
                onSeek: () => undefined,
            });
            return null;
        };

        const container = document.createElement('div');
        root = createRoot(container);

        await act(async () => {
            root?.render(React.createElement(Harness, { hydrated: false }));
        });
        await flushMicrotasks();

        expect(fake.plugin.notifyMediaBridgeReady).not.toHaveBeenCalled();
        expect(onPlaySong).not.toHaveBeenCalled();

        await act(async () => {
            root?.render(React.createElement(Harness, { hydrated: true }));
        });
        await flushMicrotasks();

        expect(fake.plugin.notifyMediaBridgeReady).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(songB);
        expect(onPlay).not.toHaveBeenCalled();

        // Duplicate seq arriving via browser event must be deduplicated
        act(() => {
            fake?.emitBrowserEvent(ANDROID_MEDIA_ACTION_EVENT, pendingAction);
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(1);
    });

    it('falls back to onPlay when playFromMediaId targets current song or an unknown mediaId', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onPlay = vi.fn();
        const onPlaySong = vi.fn();
        const currentTime = motionValue(0);

        const Harness = () => {
            useAndroidNativeBridge({
                currentSong: songA,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: 240,
                currentTime,
                isPlaybackHydrated: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: () => undefined,
                onCloseOverlay: () => false,
                onPlay,
                onPlaySong,
                onPause: () => undefined,
                onPrev: () => undefined,
                onNext: () => undefined,
                onSeek: () => undefined,
            });
            return null;
        };

        const container = document.createElement('div');
        root = createRoot(container);

        await act(async () => {
            root?.render(React.createElement(Harness));
        });
        await flushMicrotasks();

        // Targets currentSong -> resumes without reloading via onPlaySong
        act(() => {
            fake?.emitPluginEvent('mediaAction', {
                seq: 1001,
                action: 'playFromMediaId',
                mediaId: 'netease:101',
            });
        });
        await flushMicrotasks();
        expect(onPlay).toHaveBeenCalledTimes(1);
        expect(onPlaySong).not.toHaveBeenCalled();

        // Targets unknown mediaId -> falls back cleanly to onPlay
        act(() => {
            fake?.emitPluginEvent('mediaAction', {
                seq: 1002,
                action: 'playFromMediaId',
                mediaId: 'unknown:999999',
            });
        });
        await flushMicrotasks();
        expect(onPlay).toHaveBeenCalledTimes(2);
        expect(onPlaySong).not.toHaveBeenCalled();
    });

    it('syncs summarized active playback queue in updateMediaState payload', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const currentTime = motionValue(30);
        const Harness = () => {
            useAndroidNativeBridge({
                currentSong: songA,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 240,
                currentTime,
                isPlaybackHydrated: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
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
        };

        const container = document.createElement('div');
        root = createRoot(container);
        await act(async () => {
            root?.render(React.createElement(Harness));
        });
        await flushMicrotasks();

        const calls = fake.plugin.updateMediaState.mock.calls as unknown as [AndroidMediaStatePayload][];
        expect(calls.length).toBeGreaterThan(0);
        const lastPayload = calls[calls.length - 1]?.[0];
        expect(lastPayload?.mediaId).toBe('netease:101');
        expect(lastPayload?.queue?.map(item => item.mediaId)).toEqual(['netease:101', 'netease:202']);

        const queueSummary = buildAndroidMediaQueuePayload([songA, songB], songA, 'Unknown', 1);
        expect(queueSummary).toHaveLength(1);
        expect(queueSummary[0]?.mediaId).toBe('netease:101');
    });

    it('delegates play and toggle to onPlaySong when currentSong is hydrated but audioSrc has not landed yet', async () => {
        usePlaybackStore.setState({
            currentSong: songA,
            playQueue: [songA, songB],
            audioSrc: null,
            playerState: PlayerState.PAUSED,
            isLoadingToPlay: false,
            sessionStateHydrated: true,
            sessionRestoreSettled: false,
        });
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const onPlay = vi.fn();
        const onPlaySong = vi.fn();
        const currentTime = motionValue(0);

        const Harness = () => {
            useAndroidNativeBridge({
                currentSong: songA,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: 240,
                currentTime,
                isPlaybackHydrated: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: () => undefined,
                onCloseOverlay: () => false,
                onPlay,
                onPlaySong,
                onPause: () => undefined,
                onPrev: () => undefined,
                onNext: () => undefined,
                onSeek: () => undefined,
            });
            return null;
        };

        const container = document.createElement('div');
        root = createRoot(container);
        await act(async () => {
            root?.render(React.createElement(Harness));
        });
        await flushMicrotasks();

        act(() => {
            fake?.emitPluginEvent('mediaAction', { seq: 1101, action: 'play' });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(onPlaySong).toHaveBeenCalledWith(songA);
        expect(onPlay).not.toHaveBeenCalled();

        act(() => {
            fake?.emitPluginEvent('mediaAction', { seq: 1102, action: 'toggle' });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(2);
        expect(onPlay).not.toHaveBeenCalled();

        // While playSong is already loading the track, duplicate play does not double-trigger.
        usePlaybackStore.setState({ isLoadingToPlay: true });
        act(() => {
            fake?.emitPluginEvent('mediaAction', { seq: 1103, action: 'play' });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(2);
        expect(onPlay).not.toHaveBeenCalled();
    });

    it('sends explicit empty queue array when playQueue is cleared while currentSong remains active', async () => {
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const currentTime = motionValue(15);
        const Harness = () => {
            useAndroidNativeBridge({
                currentSong: songA,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 240,
                currentTime,
                isPlaybackHydrated: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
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
        };

        const container = document.createElement('div');
        root = createRoot(container);
        await act(async () => {
            root?.render(React.createElement(Harness));
        });
        await flushMicrotasks();

        const initialCalls = fake.plugin.updateMediaState.mock.calls as unknown as [AndroidMediaStatePayload][];
        expect(initialCalls[initialCalls.length - 1]?.[0]?.queue?.map(item => item.mediaId)).toEqual(['netease:101', 'netease:202']);

        await act(async () => {
            usePlaybackStore.setState({ playQueue: [] });
        });
        await flushMicrotasks();

        const updatedCalls = fake.plugin.updateMediaState.mock.calls as unknown as [AndroidMediaStatePayload][];
        const latestPayload = updatedCalls[updatedCalls.length - 1]?.[0];
        expect(latestPayload?.mediaId).toBe('netease:101');
        expect(latestPayload?.queue).toEqual([]);
    });

    it('normalizes Navidrome mediaId and resolves cold-start navidrome:<id> via navidromeApi.getSong', async () => {
        const navidromeConfig: NavidromeConfig = {
            serverUrl: 'https://music.example.test',
            username: 'alice',
            passwordHash: '0123456789abcdef0123456789abcdef',
        };
        const subsonicTrack: SubsonicSong = {
            id: 'tr-abc-999',
            parent: 'al-1',
            isDir: false,
            title: 'Starlight',
            album: 'Midnight Signals',
            artist: 'Synth Wave',
            duration: 215,
            coverArt: 'cov-999',
            size: 4096000,
            contentType: 'audio/flac',
            suffix: 'flac',
            path: 'Synth Wave/Midnight Signals/01 Starlight.flac',
            created: '2026-01-01T00:00:00Z',
            albumId: 'al-1',
            artistId: 'ar-1',
            type: 'music',
            isVideo: false,
        };
        const navidromeSong: NavidromeSong = {
            id: -999,
            name: 'Starlight',
            artists: [{ id: 0, name: 'Synth Wave' }],
            album: { id: 0, name: 'Midnight Signals', coverUrl: 'https://music.example.test/rest/getCoverArt?id=cov-999' },
            durationMs: 215000,
            isNavidrome: true,
            sourceRef: { kind: 'navidrome', mediaId: 'tr-abc-999' },
            navidromeData: {
                id: 'tr-abc-999',
                streamUrl: 'https://music.example.test/rest/stream?id=tr-abc-999',
                coverArtUrl: 'https://music.example.test/rest/getCoverArt?id=cov-999',
                albumId: 'al-1',
                artistId: 'ar-1',
                path: 'Synth Wave/Midnight Signals/01 Starlight.flac',
                suffix: 'flac',
            },
        };
        const legacyNavidromeSong: NavidromeSong = {
            ...navidromeSong,
            sourceRef: undefined,
        };

        expect(resolveSongMediaId(navidromeSong)).toBe('navidrome:tr-abc-999');
        expect(resolveSongMediaId(legacyNavidromeSong)).toBe('navidrome:tr-abc-999');

        const queuePayload = buildAndroidMediaQueuePayload([navidromeSong], navidromeSong, 'Unknown');
        expect(queuePayload).toHaveLength(1);
        expect(queuePayload[0]?.mediaId).toBe('navidrome:tr-abc-999');

        // Unconfigured Navidrome returns null without calling navidromeApi.getSong
        localStorage.removeItem('navidrome_config');
        const getSongSpy = vi.spyOn(navidromeApi, 'getSong').mockResolvedValue(subsonicTrack);
        const unconfiguredResult = await resolveSongByMediaId('navidrome:tr-abc-999', {
            currentSong: null,
            playQueue: [],
        });
        expect(unconfiguredResult).toBeNull();
        expect(getSongSpy).not.toHaveBeenCalled();

        // Configured Navidrome resolves cold-start track via getSong + toNavidromeSong
        localStorage.setItem('navidrome_config', JSON.stringify(navidromeConfig));
        const resolved = await resolveSongByMediaId('navidrome:tr-abc-999', {
            currentSong: null,
            playQueue: [],
        });
        expect(getSongSpy).toHaveBeenCalledTimes(1);
        expect(getSongSpy).toHaveBeenCalledWith(navidromeConfig, 'tr-abc-999');
        expect(resolved).not.toBeNull();
        expect(resolveSongMediaId(resolved)).toBe('navidrome:tr-abc-999');
        expect(resolved?.name).toBe('Starlight');

        // Query failure safely returns null without throwing
        getSongSpy.mockRejectedValueOnce(new Error('network down'));
        const failed = await resolveSongByMediaId('navidrome:tr-abc-999', {
            currentSong: null,
            playQueue: [],
        });
        expect(failed).toBeNull();
        localStorage.removeItem('navidrome_config');
    });

    it('unifies buildAndroidMediaQueuePayload remote artwork size to 600px matching current track', () => {
        const songWithCover: SongResult = {
            ...songA,
            album: {
                id: 11,
                name: 'Op. 9',
                coverUrl: 'https://is1-ssl.mzstatic.com/image/thumb/Music/v4/aa/bb/cc/512x512bb.jpg',
            },
        };
        const queuePayload = buildAndroidMediaQueuePayload([songWithCover], songWithCover, 'Unknown');
        expect(queuePayload).toHaveLength(1);
        expect(queuePayload[0]?.coverUrl).toContain('600x600bb.jpg');
        expect(queuePayload[0]?.coverUrl).not.toContain('256x256bb.jpg');
    });

    it('handles playFromSearch mediaAction and voice_search externalIntent via local queue or omni.searchSongs', async () => {
        const remoteHit: UnifiedSong = {
            id: 777,
            name: 'Bohemian Rhapsody',
            artists: [{ id: 7, name: 'Queen' }],
            album: { id: 77, name: 'A Night at the Opera' },
            durationMs: 354000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '777' },
        };
        const searchSpy = vi.spyOn(omni, 'searchSongs').mockResolvedValue({
            items: [remoteHit],
            total: 1,
            hasMore: false,
            nextOffset: 1,
        });

        // 1. Direct helper: empty query, local queue hit, online hit, no results
        const emptyRes = await resolveSongByVoiceSearch({ query: '   ' }, { currentSong: songA, playQueue: [songA, songB] });
        expect(emptyRes).toEqual({ kind: 'empty' });

        const queueRes = await resolveSongByVoiceSearch({ query: 'clair de lune' }, { currentSong: songA, playQueue: [songA, songB] });
        expect(queueRes.kind).toBe('matched');
        if (queueRes.kind === 'matched') {
            expect(resolveSongMediaId(queueRes.song)).toBe('netease:202');
        }
        expect(searchSpy).not.toHaveBeenCalled();

        const onlineRes = await resolveSongByVoiceSearch({ query: 'Bohemian Rhapsody' }, { currentSong: songA, playQueue: [songA, songB] });
        expect(onlineRes.kind).toBe('matched');
        expect(searchSpy).toHaveBeenCalledWith('Bohemian Rhapsody', { limit: 10, offset: 0 });

        searchSpy.mockResolvedValueOnce({ items: [], total: 0, hasMore: false, nextOffset: 0 });
        const missRes = await resolveSongByVoiceSearch({ query: 'Nonexistent Track XYZ' }, { currentSong: songA, playQueue: [songA, songB] });
        expect(missRes).toEqual({ kind: 'no_results', query: 'Nonexistent Track XYZ' });

        // 2. End-to-end hook: playFromSearch mediaAction & voice_search externalIntent
        fake = createFakeFoliaAndroidPlugin();
        fake.install();
        useStatusMessageStore.setState({ message: null });

        const onPlay = vi.fn();
        const onPlaySong = vi.fn();
        const currentTime = motionValue(0);
        const Harness = () => {
            useAndroidNativeBridge({
                currentSong: songA,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: 240,
                currentTime,
                isPlaybackHydrated: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'home',
                isDaylight: false,
                onNavigateHome: () => undefined,
                onCloseOverlay: () => false,
                onPlay,
                onPlaySong,
                onPause: () => undefined,
                onPrev: () => undefined,
                onNext: () => undefined,
                onSeek: () => undefined,
            });
            return null;
        };

        const container = document.createElement('div');
        root = createRoot(container);
        await act(async () => {
            root?.render(React.createElement(Harness));
        });
        await flushMicrotasks();

        // MediaAction playFromSearch -> online search -> plays first valid hit
        act(() => {
            fake?.emitPluginEvent('mediaAction', {
                seq: 2001,
                action: 'playFromSearch',
                query: 'Bohemian Rhapsody',
                artist: 'Queen',
            });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledWith(remoteHit);

        // ExternalIntent voice_search with no results -> shows clear status message without disturbing playback
        searchSpy.mockResolvedValueOnce({ items: [], total: 0, hasMore: false, nextOffset: 0 });
        act(() => {
            fake?.emitPluginEvent('externalIntent', {
                seq: 2002,
                kind: 'voice_search',
                query: 'Missing Song 404',
            });
        });
        await flushMicrotasks();
        expect(onPlaySong).toHaveBeenCalledTimes(1);
        expect(useStatusMessageStore.getState().message?.text).toContain('Missing Song 404');
    });

    it('suppresses clearMediaState during cold start until playback hydration settles', async () => {
        usePlaybackStore.setState({
            currentSong: null,
            playQueue: [],
            audioSrc: null,
            playerState: PlayerState.PAUSED,
            isLoadingToPlay: false,
            duration: 0,
            sessionStateHydrated: false,
            sessionRestoreSettled: false,
        });
        fake = createFakeFoliaAndroidPlugin();
        fake.install();

        const currentTime = motionValue(0);
        const Harness = ({ song, hydrated }: { song: SongResult | null; hydrated: boolean }) => {
            useAndroidNativeBridge({
                currentSong: song,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: song ? 240 : 0,
                currentTime,
                isPlaybackHydrated: hydrated,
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
        };

        const container = document.createElement('div');
        root = createRoot(container);

        // 1. Cold start before hydration: currentSong is null, must NOT call clearMediaState().
        await act(async () => {
            root?.render(React.createElement(Harness, { song: null, hydrated: false }));
        });
        await flushMicrotasks();
        expect(fake.plugin.clearMediaState).not.toHaveBeenCalled();
        expect(fake.plugin.updateMediaState).not.toHaveBeenCalled();

        // 2. Hydration restores a track: syncs media state directly without ever clearing native state.
        await act(async () => {
            usePlaybackStore.setState({
                currentSong: songA,
                playQueue: [songA],
                sessionStateHydrated: true,
            });
            root?.render(React.createElement(Harness, { song: songA, hydrated: true }));
        });
        await flushMicrotasks();
        expect(fake.plugin.clearMediaState).not.toHaveBeenCalled();
        expect(fake.plugin.updateMediaState).toHaveBeenCalled();

        // 3. After hydration, when there is genuinely no currentSong, clearMediaState() IS called.
        await act(async () => {
            usePlaybackStore.setState({
                currentSong: null,
                playQueue: [],
                sessionStateHydrated: true,
            });
            root?.render(React.createElement(Harness, { song: null, hydrated: true }));
        });
        await flushMicrotasks();
        expect(fake.plugin.clearMediaState).toHaveBeenCalledTimes(1);
    });

    it('resolves local:<id> via getLocalSongResult instead of getLocalSongs and logs warnAndroidBridge on read failure', async () => {
        const localRecord = {
            id: 'local-track-42',
            title: 'Local Nocturne',
            artist: 'Local Pianist',
            album: 'Home Sessions',
            duration: 195000,
            fileName: 'local-nocturne.flac',
            filePath: 'Music/local-nocturne.flac',
            importedMetadata: {
                title: 'Local Nocturne',
                artistNames: ['Local Pianist'],
                albumName: 'Home Sessions',
            },
        } as unknown as LocalSong;

        vi.spyOn(db, 'getFromCache').mockResolvedValue(null);
        const getLocalSongResultSpy = vi.spyOn(db, 'getLocalSongResult').mockResolvedValueOnce({
            ok: true,
            song: localRecord,
        });
        const getLocalSongsSpy = vi.spyOn(db, 'getLocalSongs');
        const catalogSpy = vi.spyOn(localLibraryEntityRepository, 'getLocalLibraryCatalogSnapshot').mockResolvedValue({
            entities: [],
            assignments: [],
        });

        const resolved = await resolveSongByMediaId('local:local-track-42', {
            currentSong: null,
            playQueue: [],
        });

        expect(getLocalSongResultSpy).toHaveBeenCalledTimes(1);
        expect(getLocalSongResultSpy).toHaveBeenCalledWith('local-track-42');
        expect(getLocalSongsSpy).not.toHaveBeenCalled();
        expect(catalogSpy).toHaveBeenCalledTimes(1);
        expect(resolved).not.toBeNull();
        expect(resolveSongMediaId(resolved)).toBe('local:local-track-42');
        expect(resolved?.name).toBe('Local Nocturne');

        // Miss: returns null without calling getLocalSongs or getLocalLibraryCatalogSnapshot
        getLocalSongResultSpy.mockResolvedValueOnce({ ok: true, song: undefined });
        const missed = await resolveSongByMediaId('local:missing-id', {
            currentSong: null,
            playQueue: [],
        });
        expect(missed).toBeNull();
        expect(getLocalSongsSpy).not.toHaveBeenCalled();
        expect(catalogSpy).toHaveBeenCalledTimes(1);

        // Read failure: records warnAndroidBridge and returns null
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const readError = new Error('local_music get failed');
        getLocalSongResultSpy.mockResolvedValueOnce({ ok: false, error: readError });
        const failed = await resolveSongByMediaId('local:broken-id', {
            currentSong: null,
            playQueue: [],
        });
        expect(failed).toBeNull();
        expect(getLocalSongsSpy).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
            '[AndroidBridge] resolveSongByMediaId.localLibrary failed',
            { mediaId: 'local:broken-id' },
            readError,
        );
    });
});
