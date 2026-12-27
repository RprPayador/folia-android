// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildAndroidMediaQueuePayload,
    useAndroidNativeBridge,
} from '@/hooks/useAndroidNativeBridge';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { PlayerState, type SongResult } from '@/types';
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
});
