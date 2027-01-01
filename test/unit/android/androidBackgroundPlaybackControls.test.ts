// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import type * as ReactI18next from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mediaResolution from '@/hooks/android-bridge/mediaResolution';
import {
    ANDROID_CLOSING_FALLBACK_TIMEOUT_MS,
    createAndroidDismissalController,
    resolveTrackRequiresNetwork,
    useAndroidNativeBridge,
} from '@/hooks/useAndroidNativeBridge';
import { useMediaSessionBridge } from '@/hooks/useMediaSessionBridge';
import { usePlaybackAudioBridge } from '@/components/app/playback/bridges/usePlaybackAudioBridge';
import { usePlaybackTransportController } from '@/components/app/playback/bridges/usePlaybackTransportController';
import { applyMainAudioSeek, consumeLoadedMetadataResumeTime } from '@/components/app/playback/seekAndMetadataResume';
import { usePlaybackQueueOperations } from '@/components/app/playback/start/usePlaybackQueueOperations';
import { useAudioSettingsStore } from '@/stores/useAudioSettingsStore';
import {
    noteExplicitPauseIntent,
    playbackFade,
    registerPlaybackFadeGraph,
} from '@/services/playbackFade';
import { useAndroidUiStore } from '@/components/android/androidUiStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSettingsModalStore } from '@/stores/useSettingsModalStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { PlayerState, type SongResult, type StageLoopMode } from '@/types';
import {
    ANDROID_BACKGROUND_EVENT,
    ANDROID_MEDIA_ACTION_EVENT,
    type AndroidMediaActionEvent,
} from '@/utils/androidRuntime';
import { createFakeFadeGraph } from '../services/fakeFadeGraph';

// Regression tests for Android background playback continuity and dual-channel notification controls.

vi.hoisted(() => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
            clear: () => values.clear(),
        },
    });
});

vi.mock('react-i18next', async importOriginal => ({
    ...await importOriginal<typeof ReactI18next>(),
    useTranslation: () => ({ t: (key: string) => key }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sampleSong: SongResult = {
    id: 10086,
    name: '夜曲',
    artists: [{ id: 1, name: '周杰伦' }],
    album: { id: 2, name: '十一月的萧邦' },
    durationMs: 226000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '10086' },
};

const originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;
const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');

const setDocumentVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => state,
    });
};

const restoreDocumentVisibility = () => {
    if (originalVisibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', originalVisibilityDescriptor);
    } else {
        delete (document as unknown as { visibilityState?: unknown }).visibilityState;
    }
};

let root: Root | null = null;

beforeEach(() => {
    usePlaybackStore.setState({
        activePlaybackContext: 'main',
        currentSong: sampleSong,
        audioSrc: 'https://cdn.example/song.mp3',
        playerState: PlayerState.PLAYING,
        isLoadingToPlay: false,
        playbackRoute: 'web',
        duration: 226,
        replayGainMode: 'off',
    });
    useStatusMessageStore.setState({ message: null });
    setDocumentVisibility('visible');
});

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    playbackFade.cancel();
    registerPlaybackFadeGraph(null);
    (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
    restoreDocumentVisibility();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('useAndroidNativeBridge notification controls and background lifecycle', () => {
    const installNativePlugin = () => {
        const listeners: Record<string, ((event: unknown) => void)[]> = {};
        const plugin = {
            updateMediaState: vi.fn(() => Promise.resolve()),
            clearMediaState: vi.fn(() => Promise.resolve()),
            moveTaskToBack: vi.fn(() => Promise.resolve()),
            getSafeAreaInsets: vi.fn(() => Promise.resolve({
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            })),
            setImmersiveMode: vi.fn(() => Promise.resolve({
                top: 0,
                right: 0,
                bottom: 0,
                left: 0,
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            })),
            getImmersiveMode: vi.fn(() => Promise.resolve({
                immersive: false,
                statusBarVisible: true,
                navigationBarVisible: true,
            })),
            setKeepScreenOn: vi.fn(() => Promise.resolve()),
            setSystemBarAppearance: vi.fn(() => Promise.resolve()),
            addListener: vi.fn(async (eventName: string, listener: (event: unknown) => void) => {
                listeners[eventName] ??= [];
                listeners[eventName].push(listener);
                return { remove: vi.fn(() => Promise.resolve()) };
            }),
        };
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: plugin },
        };
        return { plugin, listeners };
    };

    it('deduplicates dual-channel mediaAction events by seq and handles play/pause/toggle/next/previous/seekTo', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin, listeners } = installNativePlugin();

        const onPlay = vi.fn(() => Promise.resolve());
        const onPause = vi.fn();
        const onPrev = vi.fn();
        const onNext = vi.fn(() => Promise.resolve());
        const onSeek = vi.fn();
        const timeSignal = motionValue(12);
        let liveState = PlayerState.PLAYING;

        function Probe({ state }: { state: PlayerState }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: state,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay,
                onPause,
                onPrev,
                onNext,
                onSeek,
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { state: liveState }));
            await Promise.resolve();
        });

        const emitBothChannels = (event: AndroidMediaActionEvent) => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, { detail: event }));
            for (const fn of listeners.mediaAction ?? []) {
                fn(event);
            }
        };

        // Same seq arriving on both direct WebView CustomEvent and Capacitor listener fires only once.
        await act(async () => {
            emitBothChannels({ seq: 1, action: 'pause' });
            await Promise.resolve();
        });
        expect(onPause).toHaveBeenCalledTimes(1);

        // Toggle while PAUSED invokes play; update rendered state first.
        liveState = PlayerState.PAUSED;
        await act(async () => {
            root!.render(React.createElement(Probe, { state: liveState }));
            await Promise.resolve();
        });
        await act(async () => {
            emitBothChannels({ seq: 2, action: 'toggle' });
            await Promise.resolve();
        });
        expect(onPlay).toHaveBeenCalledTimes(1);

        // Next and previous actions.
        await act(async () => {
            emitBothChannels({ seq: 3, action: 'next' });
            emitBothChannels({ seq: 4, action: 'previous' });
            await Promise.resolve();
        });
        expect(onNext).toHaveBeenCalledTimes(1);
        expect(onPrev).toHaveBeenCalledTimes(1);

        // Seek converts ms -> sec and pushes immediate position resync back to MediaPlaybackService.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitBothChannels({ seq: 5, action: 'seekTo', positionMs: 65_500 });
            await Promise.resolve();
        });
        expect(onSeek).toHaveBeenCalledWith(65.5);
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            positionMs: 65_500,
        }));
    });

    it('keeps Android media notification progress synced when native seekTo occurs before loadedmetadata and clamps to real duration', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin, listeners } = installNativePlugin();

        const audioEl = document.createElement('audio');
        let readyState = 0;
        let audioTime = 0;
        let audioDuration = Number.NaN;
        Object.defineProperty(audioEl, 'readyState', {
            get: () => readyState,
            configurable: true,
        });
        Object.defineProperty(audioEl, 'currentTime', {
            get: () => audioTime,
            set: (v: number) => { audioTime = v; },
            configurable: true,
        });
        Object.defineProperty(audioEl, 'duration', {
            get: () => audioDuration,
            configurable: true,
        });

        const pendingResumeTimeRef = { current: null as number | null };
        const timeSignal = motionValue(0);
        const audioRef = { current: audioEl as HTMLAudioElement | null };

        // Simulate orchestrator's onLoadedMetadata listener attached before bridge's useEffect listener.
        audioEl.addEventListener('loadedmetadata', () => {
            consumeLoadedMetadataResumeTime({
                audioElement: audioEl,
                pendingResumeTimeRef,
                setCurrentTime: nextTime => timeSignal.set(nextTime),
            });
        });

        function Probe({ durationSec }: { durationSec: number }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: durationSec,
                currentTime: timeSignal,
                audioRef,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(() => Promise.resolve()),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(() => Promise.resolve()),
                onSeek: (targetSec) => {
                    applyMainAudioSeek({
                        audioElement: audioEl,
                        time: targetSec,
                        pendingResumeTimeRef,
                        setCurrentTime: nextTime => timeSignal.set(nextTime),
                    });
                },
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { durationSec: 0 }));
            await Promise.resolve();
        });

        plugin.updateMediaState.mockClear();
        await act(async () => {
            const event: AndroidMediaActionEvent = { seq: 11, action: 'seekTo', positionMs: 150_000 };
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, { detail: event }));
            for (const fn of listeners.mediaAction ?? []) {
                fn(event);
            }
            await Promise.resolve();
        });

        expect(pendingResumeTimeRef.current).toBe(150);
        expect(timeSignal.get()).toBe(150);
        expect(audioTime).toBe(0);

        // Metadata arrives with a shorter actual duration (120s); progress clamps to 119.75s instead of resetting to 0.
        plugin.updateMediaState.mockClear();
        readyState = HTMLMediaElement.HAVE_METADATA;
        audioDuration = 120;
        await act(async () => {
            audioEl.dispatchEvent(new Event('loadedmetadata'));
            await Promise.resolve();
        });

        expect(audioTime).toBe(119.75);
        expect(timeSignal.get()).toBe(119.75);
        expect(pendingResumeTimeRef.current).toBeNull();
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            durationMs: 120_000,
            positionMs: 119_750,
        }));
    });

    it('still responds to direct browser mediaAction CustomEvents even if Capacitor addListener fails', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { plugin } = installNativePlugin();
        plugin.addListener.mockRejectedValue(new Error('bridge reset'));

        const onNext = vi.fn(() => Promise.resolve());
        const timeSignal = motionValue(0);

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext,
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
                detail: { seq: 99, action: 'next' },
            }));
            await Promise.resolve();
        });
        expect(onNext).toHaveBeenCalledTimes(1);
    });

    it('resyncs media state once when returning from background to foreground', async () => {
        const { plugin, listeners } = installNativePlugin();
        const timeSignal = motionValue(30);

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        plugin.updateMediaState.mockClear();
        await act(async () => {
            // Both channels report entering background, then returning to foreground.
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: true } }));
            for (const fn of listeners.appBackgroundChanged ?? []) fn({ background: true });
            timeSignal.set(48);
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: false } }));
            for (const fn of listeners.appBackgroundChanged ?? []) fn({ background: false });
            await Promise.resolve();
        });

        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            positionMs: 48_000,
            isPlaying: true,
        }));
    });

    it('re-syncs setSystemBarAppearance in daylight mode when overlays close, immersive toggles, or app returns to foreground', async () => {
        const { plugin } = installNativePlugin();
        const timeSignal = motionValue(0);
        useAndroidUiStore.setState({ useClassicGrid: false });
        useSettingsModalStore.setState({
            settingsModalState: { isOpen: true, initialTab: 'options' },
        });

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'home',
                isDaylight: true,
                backgroundColor: '#f7f5f0',
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });
        expect(plugin.setSystemBarAppearance).toHaveBeenLastCalledWith({ light: true });

        // Closing SettingsModal after switching to daylight must re-sync dark icons.
        plugin.setSystemBarAppearance.mockClear();
        await act(async () => {
            useSettingsModalStore.setState({
                settingsModalState: { isOpen: false, initialTab: 'options' },
            });
            await Promise.resolve();
        });
        expect(plugin.setSystemBarAppearance).toHaveBeenCalledWith({ light: true });

        // Toggling immersive mode (classic grid) must also re-sync dark icons.
        plugin.setSystemBarAppearance.mockClear();
        await act(async () => {
            useAndroidUiStore.setState({ useClassicGrid: true });
            await Promise.resolve();
        });
        expect(plugin.setSystemBarAppearance).toHaveBeenCalledWith({ light: true });

        // Returning from background must re-sync dark icons.
        plugin.setSystemBarAppearance.mockClear();
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: true } }));
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: false } }));
            await Promise.resolve();
        });
        expect(plugin.setSystemBarAppearance).toHaveBeenCalledWith({ light: true });

        await act(async () => {
            useAndroidUiStore.setState({ useClassicGrid: false });
            await Promise.resolve();
        });
    });

    it('splits isBuffering from isPlaying while isLoadingToPlay bridges a track transition', async () => {
        const { plugin } = installNativePlugin();
        const timeSignal = motionValue(0);
        usePlaybackStore.setState({
            playerState: PlayerState.IDLE,
            isLoadingToPlay: true,
        });

        function Probe({ state }: { state: PlayerState }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: state,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.IDLE }));
            await Promise.resolve();
        });

        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: false,
            isBuffering: true,
            requiresNetwork: true,
        }));

        plugin.updateMediaState.mockClear();
        usePlaybackStore.setState({
            playerState: PlayerState.PLAYING,
            isLoadingToPlay: false,
        });
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PLAYING }));
            await Promise.resolve();
        });

        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: true,
            isBuffering: false,
            requiresNetwork: true,
        }));
    });

    it('resolves requiresNetwork accurately for local SAF/blob/offline tracks vs online streams', async () => {
        expect(resolveTrackRequiresNetwork(sampleSong, 'https://cdn.example/song.mp3')).toBe(true);
        expect(resolveTrackRequiresNetwork(sampleSong, '/__folia_local_media?treeUri=a&documentUri=b')).toBe(false);
        expect(resolveTrackRequiresNetwork(sampleSong, 'blob:https://localhost/1234-5678')).toBe(false);
        expect(resolveTrackRequiresNetwork({
            ...sampleSong,
            sourceRef: { kind: 'local', mediaId: '/storage/emulated/0/Music/a.flac' },
        }, '')).toBe(false);

        const { plugin } = installNativePlugin();
        const timeSignal = motionValue(0);
        usePlaybackStore.setState({
            audioSrc: '/__folia_local_media?treeUri=tree&documentUri=doc',
            playerState: PlayerState.PLAYING,
            isLoadingToPlay: false,
        });

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: true,
            isBuffering: false,
            requiresNetwork: false,
        }));
    });

    it('syncs duration on audio metadata readiness and pushes position immediately on in-app seek while playing or paused', async () => {
        const { plugin } = installNativePlugin();
        const timeSignal = motionValue(0);
        const audioListeners = new Map<string, Set<() => void>>();
        const mockAudio = {
            currentTime: 0,
            duration: Number.NaN,
            addEventListener: (event: string, fn: () => void) => {
                if (!audioListeners.has(event)) audioListeners.set(event, new Set());
                audioListeners.get(event)!.add(fn);
            },
            removeEventListener: (event: string, fn: () => void) => {
                audioListeners.get(event)?.delete(fn);
            },
        };
        const audioRef = { current: mockAudio as unknown as HTMLAudioElement };
        const songWithoutDuration: SongResult = {
            ...sampleSong,
            durationMs: 0,
        };

        function Probe({ state, dur }: { state: PlayerState; dur: number }) {
            useAndroidNativeBridge({
                currentSong: songWithoutDuration,
                cachedCoverUrl: null,
                playerState: state,
                duration: dur,
                currentTime: timeSignal,
                audioRef,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PLAYING, dur: 0 }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            durationMs: 0,
            positionMs: 0,
        }));

        // Once <audio> emits loadedmetadata/durationchange, durationMs syncs immediately.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            mockAudio.duration = 240;
            for (const fn of audioListeners.get('loadedmetadata') ?? []) fn();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            durationMs: 240_000,
        }));

        // In-app seek while playing pushes exact position immediately without waiting 10s.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            mockAudio.currentTime = 95.2;
            timeSignal.set(95.2);
            for (const fn of audioListeners.get('seeked') ?? []) fn();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            durationMs: 240_000,
            positionMs: 95_200,
        }));

        // In-app seek while paused also updates notification scrubber immediately.
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PAUSED, dur: 240 }));
            await Promise.resolve();
        });
        plugin.updateMediaState.mockClear();
        await act(async () => {
            mockAudio.currentTime = 180.5;
            timeSignal.set(180.5);
            for (const fn of audioListeners.get('seeked') ?? []) fn();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: false,
            durationMs: 240_000,
            positionMs: 180_500,
        }));
    });

    it('pauses playback on close without resurrecting notification across pause, heartbeats, foreground resume, or seeks until resumed', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin, listeners } = installNativePlugin();
        const onPause = vi.fn();
        const timeSignal = motionValue(42);
        const audioListeners = new Map<string, Set<() => void>>();
        const mockAudio = {
            currentTime: 42,
            duration: 226,
            addEventListener: (event: string, fn: () => void) => {
                if (!audioListeners.has(event)) audioListeners.set(event, new Set());
                audioListeners.get(event)!.add(fn);
            },
            removeEventListener: (event: string, fn: () => void) => {
                audioListeners.get(event)?.delete(fn);
            },
        };
        const audioRef = { current: mockAudio as unknown as HTMLAudioElement };

        function Probe({ state }: { state: PlayerState }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: state,
                duration: 226,
                currentTime: timeSignal,
                audioRef,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause,
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PLAYING }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        plugin.updateMediaState.mockClear();

        // Dual-channel close action invokes onPause once and suppresses subsequent pause/heartbeat syncs.
        await act(async () => {
            const closeEvent: AndroidMediaActionEvent = { seq: 50, action: 'close', closeGeneration: 3 };
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, { detail: closeEvent }));
            for (const fn of listeners.mediaAction ?? []) fn(closeEvent);
            await Promise.resolve();
        });
        expect(onPause).toHaveBeenCalledTimes(1);

        // React commits PAUSED state from onPause(): must NOT call updateMediaState.
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PAUSED }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        // Advancing multiple 10s heartbeat windows must NOT resurrect the notification.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(35_000);
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        // Returning from background to foreground while paused must NOT resurrect the notification.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: true } }));
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: false } }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        // Seeking while paused and dismissed must NOT resurrect the notification.
        await act(async () => {
            mockAudio.currentTime = 100;
            for (const fn of audioListeners.get('seeked') ?? []) fn();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        // Explicit playback resume re-enables sync and acknowledges closeGeneration.
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PLAYING }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: true,
            closeAckGeneration: 3,
        }));
    });

    it('keeps notification dismissed when closed while already paused until playback resumes', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin } = installNativePlugin();
        const onPause = vi.fn();
        const timeSignal = motionValue(10);

        function Probe({ state }: { state: PlayerState }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: state,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause,
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PAUSED }));
            await Promise.resolve();
        });
        plugin.updateMediaState.mockClear();

        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
                detail: { seq: 61, action: 'close', closeGeneration: 4 },
            }));
            await Promise.resolve();
        });
        expect(onPause).toHaveBeenCalledTimes(1);

        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: true } }));
            window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: false } }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PLAYING }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: true,
            closeAckGeneration: 4,
        }));
    });

    it('passes content-addressed /__folia_cover/sha256 paths directly to native without WebView fetch or Base64 encoding', async () => {
        const { plugin } = installNativePlugin();
        const timeSignal = motionValue(0);
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const assetPath = '/__folia_cover/sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: `${assetPath}?size=1024`,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
        });

        await vi.waitFor(() => {
            expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
                coverUrl: assetPath,
            }));
        });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('keeps inline base64 fallback for /__folia_local_media artwork', async () => {
        const { plugin } = installNativePlugin();
        const timeSignal = motionValue(0);
        const fakeJpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
            ok: true,
            blob: async () => fakeJpeg,
        } as unknown as Response);

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: '/__folia_local_media?id=track-1&cover=1',
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
        });

        await vi.waitFor(() => {
            expect(fetchSpy).toHaveBeenCalledWith(
                expect.stringContaining('/__folia_local_media?id=track-1&cover=1'),
                expect.anything(),
            );
            expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
                coverUrl: expect.stringMatching(/^data:image\/jpeg;base64,/),
            }));
        });
    });

    it('recovers from closing state via timeout fallback when pause transition is lost and handles duplicate/re-entrant close', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin } = installNativePlugin();
        const onPause = vi.fn();
        const timeSignal = motionValue(30);

        function Probe({ state }: { state: PlayerState }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: state,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause,
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PLAYING }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        plugin.updateMediaState.mockClear();

        // First close arrives while PLAYING, but onPause never flips playerState to PAUSED (lost event).
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
                detail: { seq: 101, action: 'close', closeGeneration: 7 },
            }));
            await Promise.resolve();
        });
        expect(onPause).toHaveBeenCalledTimes(1);

        // Duplicate close mid-transition refreshes the fallback deadline instead of firing early.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ANDROID_CLOSING_FALLBACK_TIMEOUT_MS - 500);
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
                detail: { seq: 102, action: 'close', closeGeneration: 8 },
            }));
            await Promise.resolve();
        });
        expect(onPause).toHaveBeenCalledTimes(2);

        // Original timer window expires, but duplicate close extended the deadline cleanly.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(600);
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        // After the refreshed fallback timeout elapses with playback still active, state resets to 'none' and resyncs.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ANDROID_CLOSING_FALLBACK_TIMEOUT_MS);
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: true,
            closeAckGeneration: 8,
        }));

        // Re-entrant close after recovery enters 'closing' again and settles cleanly on normal PAUSED commit.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
                detail: { seq: 103, action: 'close', closeGeneration: 9 },
            }));
            await Promise.resolve();
        });
        await act(async () => {
            root!.render(React.createElement(Probe, { state: PlayerState.PAUSED }));
            await Promise.resolve();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(ANDROID_CLOSING_FALLBACK_TIMEOUT_MS * 2);
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();
    });

    it('breaks out of closing immediately when an explicit play mediaAction arrives before timeout', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin } = installNativePlugin();
        const onPlay = vi.fn(() => Promise.resolve());
        const onPause = vi.fn();
        const timeSignal = motionValue(15);

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay,
                onPause,
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });
        plugin.updateMediaState.mockClear();

        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
                detail: { seq: 201, action: 'close', closeGeneration: 10 },
            }));
            await Promise.resolve();
        });
        expect(onPause).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        // Explicit play arrives while still 'closing': cancels fallback timer and restores sync immediately.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, {
                detail: { seq: 202, action: 'play' },
            }));
            await Promise.resolve();
        });
        expect(onPlay).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            isPlaying: true,
            closeAckGeneration: 10,
        }));
    });
});

describe('createAndroidDismissalController state machine', () => {
    it('covers normal closing -> dismissed -> resumed, lost pause timeout recovery, duplicate close, re-entry, and idempotent dispose', () => {
        vi.useFakeTimers();
        const controller = createAndroidDismissalController(1500);
        const onTimeout = vi.fn();

        // 1) Normal close while playing -> pause settles -> dismissed -> resume -> none.
        expect(controller.getState()).toBe('none');
        expect(controller.onClose(true, onTimeout)).toBe('closing');
        expect(controller.syncWithPlayback({ hasSong: true, effectiveIsPlaying: true })).toEqual({
            allowSync: false,
            state: 'closing',
        });
        expect(controller.syncWithPlayback({ hasSong: true, effectiveIsPlaying: false })).toEqual({
            allowSync: false,
            state: 'dismissed',
        });
        vi.advanceTimersByTime(5000);
        expect(onTimeout).not.toHaveBeenCalled();
        expect(controller.syncWithPlayback({ hasSong: true, effectiveIsPlaying: true })).toEqual({
            allowSync: true,
            state: 'none',
        });

        // 2) Duplicate close while closing resets deadline and never fires stale timer.
        const firstTimeout = vi.fn();
        const secondTimeout = vi.fn(() => {
            expect(controller.onClosingTimeout(true)).toEqual({ recoveredToActive: true, state: 'none' });
        });
        expect(controller.onClose(true, firstTimeout)).toBe('closing');
        vi.advanceTimersByTime(1000);
        expect(controller.onClose(true, secondTimeout)).toBe('closing');
        vi.advanceTimersByTime(1000);
        expect(firstTimeout).not.toHaveBeenCalled();
        expect(secondTimeout).not.toHaveBeenCalled();
        expect(controller.getState()).toBe('closing');

        vi.advanceTimersByTime(500);
        expect(secondTimeout).toHaveBeenCalledTimes(1);
        expect(controller.getState()).toBe('none');
        // Calling onClosingTimeout again after recovery is an idempotent no-op.
        expect(controller.onClosingTimeout(true)).toEqual({ recoveredToActive: false, state: 'none' });

        // 3) Timeout when playback actually paused settles idempotently into dismissed.
        const pausedTimeout = vi.fn(() => {
            expect(controller.onClosingTimeout(false)).toEqual({ recoveredToActive: false, state: 'dismissed' });
        });
        expect(controller.onClose(true, pausedTimeout)).toBe('closing');
        vi.advanceTimersByTime(1500);
        expect(pausedTimeout).toHaveBeenCalledTimes(1);
        expect(controller.getState()).toBe('dismissed');

        // 4) Re-entry after dispose does not fire pending timers.
        const disposedTimeout = vi.fn();
        expect(controller.syncWithPlayback({ hasSong: false, effectiveIsPlaying: false })).toEqual({
            allowSync: false,
            state: 'none',
        });
        expect(controller.onClose(true, disposedTimeout)).toBe('closing');
        controller.dispose();
        vi.advanceTimersByTime(5000);
        expect(disposedTimeout).not.toHaveBeenCalled();
    });
});

describe('useMediaSessionBridge native Android coexistence', () => {
    it('does not bind competing navigator.mediaSession handlers on native Capacitor Android', () => {
        const setActionHandler = vi.fn();
        const setPositionState = vi.fn();
        const originalMediaSession = navigator.mediaSession;
        Object.defineProperty(navigator, 'mediaSession', {
            configurable: true,
            value: {
                metadata: null,
                playbackState: 'none',
                setActionHandler,
                setPositionState,
            },
        });
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };

        try {
            function Probe() {
                useMediaSessionBridge({
                    audioRef: { current: null },
                    audioSrc: 'https://cdn.example/song.mp3',
                    currentSong: sampleSong,
                    cachedCoverUrl: null,
                    playerState: PlayerState.PLAYING,
                    isNowPlayingStageActive: false,
                    unknownArtistLabel: 'Unknown',
                    mediaSessionPlayRef: { current: async () => undefined },
                    mediaSessionPauseRef: { current: () => undefined },
                    mediaSessionPrevRef: { current: () => undefined },
                    mediaSessionNextRef: { current: () => undefined },
                    isNowPlayingControlDisabledRef: { current: false },
                });
                return null;
            }
            root = createRoot(document.createElement('div'));
            act(() => root!.render(React.createElement(Probe)));

            expect(setActionHandler).not.toHaveBeenCalled();
            expect(setPositionState).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(navigator, 'mediaSession', {
                configurable: true,
                value: originalMediaSession,
            });
        }
    });
});

describe('Android background audio transport and autoplay continuity', () => {
    it('pauses immediately without fade timer and resumes without deadlocking on suspended AudioContext when hidden on Android', async () => {
        vi.useFakeTimers();
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
        setDocumentVisibility('hidden');

        const graph = createFakeFadeGraph();
        registerPlaybackFadeGraph(graph);
        playbackFade.cancel();

        const audio = {
            currentSrc: 'https://cdn.example/song.mp3',
            currentTime: 25,
            paused: false,
            ended: false,
            getAttribute: (name: string) => (name === 'src' ? 'https://cdn.example/song.mp3' : null),
            play: vi.fn(async () => { audio.paused = false; }),
            pause: vi.fn(() => { audio.paused = true; }),
        };
        // Simulate a suspended AudioContext whose resume() stalls while backgrounded.
        const neverResolvingResume = new Promise<void>(() => undefined);
        const suspendedContext = {
            state: 'suspended',
            resume: vi.fn(() => neverResolvingResume),
        } as unknown as AudioContext;

        let actions!: ReturnType<typeof usePlaybackTransportController>;
        function Probe() {
            actions = usePlaybackTransportController({
                stageActiveEntryKind: null,
                isNowPlayingStageActive: false,
                audioRef: { current: audio as unknown as HTMLAudioElement },
                audioContextRef: { current: suspendedContext },
                stageLyricsClockRef: { current: { startTimeSec: 0, endTimeSec: 226, baseTimeSec: 0, startedAtMs: null } },
                setupAudioAnalyzer: vi.fn(),
                syncOutputGain: vi.fn(),
                getTargetPlaybackVolume: () => 1,
                shouldRefreshCurrentOnlineAudioSource: () => false,
                recoverOnlinePlaybackSource: vi.fn(async () => ({ recovered: false as const })),
                getSyntheticStageLyricsTime: () => 0,
                syncStageLyricsClock: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        act(() => root!.render(React.createElement(Probe)));

        // Background pause must pause the <audio> element immediately without waiting on fade timers.
        act(() => actions.pausePlayback());
        expect(audio.pause).toHaveBeenCalledTimes(1);
        expect(audio.paused).toBe(true);
        expect(playbackFade.isFadingOut()).toBe(false);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);

        // Background resume must not deadlock when AudioContext.resume() stalls; it proceeds to audio.play().
        let resumePromise!: Promise<void>;
        act(() => {
            resumePromise = actions.resumePlayback();
        });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(300);
            await resumePromise;
        });
        expect(suspendedContext.resume).toHaveBeenCalled();
        expect(audio.play).toHaveBeenCalledTimes(1);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        expect(graph.param.value).toBe(1);
    });

    it('resumes a suspended AudioContext during background autoplay track transitions', async () => {
        const resume = vi.fn(() => Promise.resolve());
        const audioContext = { state: 'suspended', resume } as unknown as AudioContext;
        const deck = {
            paused: true,
            ended: false,
            readyState: 2,
            networkState: 1,
            currentTime: 0,
            error: null,
            currentSrc: 'https://cdn.example/next.mp3',
            getAttribute: (name: string) => (name === 'src' ? 'https://cdn.example/next.mp3' : null),
            play: vi.fn(async () => { deck.paused = false; }),
            pause: vi.fn(),
            load: vi.fn(),
        };
        usePlaybackStore.setState({
            currentSong: sampleSong,
            audioSrc: 'https://cdn.example/next.mp3',
            playerState: PlayerState.IDLE,
        });
        const shouldAutoPlayRef = { current: true };

        function Probe() {
            usePlaybackAudioBridge({
                audioRef: { current: deck as unknown as HTMLAudioElement },
                localSongs: [],
                isLyricsLoading: false,
                shouldAutoPlayRef,
                audioContextRef: { current: audioContext },
                analyserRef: { current: null },
                gainNodeRef: { current: null },
                connectDecks: () => true,
                getActiveChain: () => null,
                suppressAutoplayRef: { current: false },
                isAutoplayHeld: false,
                syncOutputGain: vi.fn(),
                getTargetPlaybackVolume: () => 1,
                getCoverUrl: () => null,
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        expect(deck.play).toHaveBeenCalledTimes(1);
        expect(resume).toHaveBeenCalled();
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
    });

    it('starts hidden Android background track transition without waiting for lyrics and recovers one unexpected non-user pause', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
        setDocumentVisibility('hidden');
        noteExplicitPauseIntent(0);

        const listeners = new Map<string, Set<() => void>>();
        const deck = {
            paused: true,
            ended: false,
            readyState: 3,
            networkState: 1,
            currentTime: 1.4,
            error: null,
            currentSrc: 'https://cdn.example/next2.mp3',
            getAttribute: (name: string) => (name === 'src' ? 'https://cdn.example/next2.mp3' : null),
            play: vi.fn(async () => { deck.paused = false; }),
            pause: vi.fn(() => { deck.paused = true; }),
            load: vi.fn(),
            addEventListener: (event: string, fn: () => void) => {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event)!.add(fn);
            },
            removeEventListener: (event: string, fn: () => void) => {
                listeners.get(event)?.delete(fn);
            },
        };
        usePlaybackStore.setState({
            currentSong: sampleSong,
            audioSrc: 'https://cdn.example/next2.mp3',
            playerState: PlayerState.IDLE,
            isLoadingToPlay: true,
        });
        const shouldAutoPlayRef = { current: true };

        function Probe() {
            usePlaybackAudioBridge({
                audioRef: { current: deck as unknown as HTMLAudioElement },
                localSongs: [],
                isLyricsLoading: true,
                shouldAutoPlayRef,
                audioContextRef: { current: null },
                analyserRef: { current: null },
                gainNodeRef: { current: null },
                connectDecks: () => true,
                getActiveChain: () => null,
                suppressAutoplayRef: { current: false },
                isAutoplayHeld: false,
                syncOutputGain: vi.fn(),
                getTargetPlaybackVolume: () => 1,
                getCoverUrl: () => null,
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        // Started immediately even though isLyricsLoading was true while hidden on Android.
        expect(deck.play).toHaveBeenCalledTimes(1);
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);

        // Simulate OneUI/WebView firing an unexpected non-user pause 1.4s into the new track.
        await act(async () => {
            deck.paused = true;
            for (const fn of Array.from(listeners.get('pause') ?? [])) fn();
            await new Promise(resolve => window.setTimeout(resolve, 260));
            await Promise.resolve();
        });
        expect(deck.play).toHaveBeenCalledTimes(2);
        expect(deck.paused).toBe(false);
    });
});

describe('useAndroidNativeBridge display-deck alignment and unified seek delegation', () => {
    const createDeckElement = (currentTime: number, duration: number, src = '') => {
        const listeners = new Map<string, Set<() => void>>();
        return {
            currentTime,
            duration,
            src,
            currentSrc: src,
            addEventListener: vi.fn((event: string, fn: () => void) => {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event)!.add(fn);
            }),
            removeEventListener: vi.fn((event: string, fn: () => void) => {
                listeners.get(event)?.delete(fn);
            }),
            dispatch(event: string) {
                for (const fn of Array.from(listeners.get(event) ?? [])) fn();
            },
            listenerCount(event: string) {
                return listeners.get(event)?.size ?? 0;
            },
        };
    };

    const installPlugin = () => {
        const listeners: Record<string, ((event: unknown) => void)[]> = {};
        const plugin = {
            updateMediaState: vi.fn(() => Promise.resolve()),
            clearMediaState: vi.fn(() => Promise.resolve()),
            moveTaskToBack: vi.fn(() => Promise.resolve()),
            getSafeAreaInsets: vi.fn(() => Promise.resolve({
                top: 0, right: 0, bottom: 0, left: 0,
                immersive: false, statusBarVisible: true, navigationBarVisible: true,
            })),
            setImmersiveMode: vi.fn(() => Promise.resolve({
                top: 0, right: 0, bottom: 0, left: 0,
                immersive: false, statusBarVisible: true, navigationBarVisible: true,
            })),
            getImmersiveMode: vi.fn(() => Promise.resolve({
                immersive: false, statusBarVisible: true, navigationBarVisible: true,
            })),
            setKeepScreenOn: vi.fn(() => Promise.resolve()),
            setSystemBarAppearance: vi.fn(() => Promise.resolve()),
            addListener: vi.fn(async (eventName: string, listener: (event: unknown) => void) => {
                listeners[eventName] ??= [];
                listeners[eventName].push(listener);
                return { remove: vi.fn(() => Promise.resolve()) };
            }),
        };
        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: plugin },
        };
        return { plugin, listeners };
    };

    it('reads fallback duration and position from getDisplayAudioElement (tail deck) during Automix blend instead of activeDeck audioRef', async () => {
        const { plugin } = installPlugin();
        const tailDeck = createDeckElement(145, 240);
        const incomingDeck = createDeckElement(2, 190);
        const audioRef = { current: incomingDeck as unknown as HTMLAudioElement };
        const timeSignal = motionValue(0);

        function Probe() {
            useAndroidNativeBridge({
                currentSong: { ...sampleSong, durationMs: 0 },
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 0,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement: () => tailDeck as unknown as HTMLAudioElement,
                activeDeck: 'B',
                isShowingTail: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            durationMs: 240000,
            positionMs: 145000,
        }));
    });

    it('rebinds seeked/loadedmetadata/durationchange listeners to the new display deck when activeDeck or isShowingTail changes', async () => {
        const { plugin } = installPlugin();
        const deckA = createDeckElement(60, 200);
        const deckB = createDeckElement(10, 300);
        const audioRef = { current: deckA as unknown as HTMLAudioElement };
        const timeSignal = motionValue(0);

        let displayedDeck = deckA;
        const getDisplayAudioElement = () => displayedDeck as unknown as HTMLAudioElement;

        function Probe({ activeDeck, isShowingTail }: { activeDeck: 'A' | 'B'; isShowingTail: boolean }) {
            useAndroidNativeBridge({
                currentSong: { ...sampleSong, durationMs: 0 },
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 0,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement,
                activeDeck,
                isShowingTail,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { activeDeck: 'A', isShowingTail: false }));
            await Promise.resolve();
        });

        expect(deckA.listenerCount('seeked')).toBe(1);
        expect(deckA.listenerCount('loadedmetadata')).toBe(1);
        expect(deckA.listenerCount('durationchange')).toBe(1);
        expect(deckB.listenerCount('seeked')).toBe(0);

        // Switch display deck to deckB via activeDeck/isShowingTail change.
        displayedDeck = deckB;
        audioRef.current = deckB as unknown as HTMLAudioElement;
        await act(async () => {
            root!.render(React.createElement(Probe, { activeDeck: 'B', isShowingTail: false }));
            await Promise.resolve();
        });

        expect(deckA.listenerCount('seeked')).toBe(0);
        expect(deckA.listenerCount('loadedmetadata')).toBe(0);
        expect(deckA.listenerCount('durationchange')).toBe(0);
        expect(deckB.listenerCount('seeked')).toBe(1);
        expect(deckB.listenerCount('loadedmetadata')).toBe(1);
        expect(deckB.listenerCount('durationchange')).toBe(1);

        plugin.updateMediaState.mockClear();
        deckB.currentTime = 42;
        deckB.dispatch('seeked');
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            durationMs: 300000,
            positionMs: 42000,
        }));
    });

    it('delegates native seekTo to unified seek handler covering blend cancellation, pause-fade cancellation, and external route clamping', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin, listeners } = installPlugin();
        const tailDeck = createDeckElement(120, 226);
        const timeSignal = motionValue(120);
        const seekMainAudio = vi.fn((clampedSec: number) => {
            tailDeck.currentTime = clampedSec;
            timeSignal.set(clampedSec);
        });

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                getDisplayAudioElement: () => tailDeck as unknown as HTMLAudioElement,
                activeDeck: 'B',
                isShowingTail: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: timeSec => {
                    const clamped = Math.min(Math.max(0, timeSec), 226);
                    seekMainAudio(clamped);
                },
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        plugin.updateMediaState.mockClear();
        await act(async () => {
            listeners.mediaAction?.[0]?.({ action: 'seekTo', positionMs: 300000, seq: 99 });
            await Promise.resolve();
        });

        expect(seekMainAudio).toHaveBeenCalledWith(226);
        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            durationMs: 226000,
            positionMs: 226000,
        }));
    });

    it('resolves requiresNetwork from getDisplayAudioElement instead of audioRef during Automix dual-deck switch', async () => {
        const { plugin } = installPlugin();
        const localDisplayDeck = createDeckElement(12, 210, 'http://localhost/__folia_local_media/track.flac');
        const onlineOtherDeck = createDeckElement(190, 200, 'https://m8.music.126.net/stream.mp3');
        const audioRef = { current: onlineOtherDeck as unknown as HTMLAudioElement };
        const timeSignal = motionValue(12);

        function Probe() {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 210,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement: () => localDisplayDeck as unknown as HTMLAudioElement,
                activeDeck: 'B',
                isShowingTail: true,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
            requiresNetwork: false,
        }));
    });

    it('pushes throttled playback state on displayAudioEl timeupdate and cleans up listener on deck switch', async () => {
        const { plugin } = installPlugin();
        const deckA = createDeckElement(10, 200, 'https://m8.music.126.net/a.mp3');
        const deckB = createDeckElement(5, 240, 'https://m8.music.126.net/b.mp3');
        const audioRef = { current: deckA as unknown as HTMLAudioElement };
        const timeSignal = motionValue(10);

        let nowMs = 100_000;
        const dateNowSpy = vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
        let displayedDeck = deckA;
        const getDisplayAudioElement = () => displayedDeck as unknown as HTMLAudioElement;

        function Probe({ activeDeck, playerState }: { activeDeck: 'A' | 'B'; playerState: PlayerState }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState,
                duration: 200,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement,
                activeDeck,
                isShowingTail: false,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        try {
            root = createRoot(document.createElement('div'));
            await act(async () => {
                root!.render(React.createElement(Probe, { activeDeck: 'A', playerState: PlayerState.PLAYING }));
                await Promise.resolve();
            });

            expect(deckA.listenerCount('timeupdate')).toBe(1);
            plugin.updateMediaState.mockClear();

            // Within 10s throttle window -> timeupdate must NOT push.
            nowMs += 4_000;
            timeSignal.set(14);
            deckA.dispatch('timeupdate');
            expect(plugin.updateMediaState).not.toHaveBeenCalled();

            // Once 10s elapses -> timeupdate pushes updated position even if setInterval was throttled.
            nowMs += 6_500;
            timeSignal.set(20.5);
            deckA.dispatch('timeupdate');
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(plugin.updateMediaState).toHaveBeenCalledWith(expect.objectContaining({
                positionMs: 20500,
            }));

            // Subsequent immediate timeupdate within new 10s window is throttled again.
            plugin.updateMediaState.mockClear();
            nowMs += 2_000;
            deckA.dispatch('timeupdate');
            expect(plugin.updateMediaState).not.toHaveBeenCalled();

            // Deck switch unbinds timeupdate from deckA and binds to deckB.
            displayedDeck = deckB;
            audioRef.current = deckB as unknown as HTMLAudioElement;
            await act(async () => {
                root!.render(React.createElement(Probe, { activeDeck: 'B', playerState: PlayerState.PLAYING }));
                await Promise.resolve();
            });
            expect(deckA.listenerCount('timeupdate')).toBe(0);
            expect(deckB.listenerCount('timeupdate')).toBe(1);
        } finally {
            dateNowSpy.mockRestore();
        }
    });

    it('omits unchanged coverUrl and queue on pure-progress heartbeats and re-sends them on structural change', async () => {
        vi.useFakeTimers();
        const { plugin } = installPlugin();
        const deck = createDeckElement(5, 226, 'https://m8.music.126.net/song.mp3');
        const audioRef = { current: deck as unknown as HTMLAudioElement };
        const timeSignal = motionValue(5);
        const inlineCover = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
        const nextSong: SongResult = {
            id: 20099,
            name: '晴天',
            artists: [{ id: 1, name: '周杰伦' }],
            album: { id: 3, name: '叶惠美' },
            durationMs: 269000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '20099' },
        };

        usePlaybackStore.setState({
            playQueue: [sampleSong, nextSong],
        });

        function Probe({ song, cover }: { song: SongResult; cover: string | null }) {
            useAndroidNativeBridge({
                currentSong: song,
                cachedCoverUrl: cover,
                playerState: PlayerState.PLAYING,
                duration: (song.durationMs ?? 200_000) / 1000,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement: () => deck as unknown as HTMLAudioElement,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        const getLastPayload = (): Record<string, unknown> => {
            const calls = plugin.updateMediaState.mock.calls as unknown as [Record<string, unknown>][];
            return calls[calls.length - 1][0];
        };

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { song: sampleSong, cover: inlineCover }));
            await Promise.resolve();
        });

        // Initial structural push includes full inline coverUrl and queue.
        expect(plugin.updateMediaState).toHaveBeenCalled();
        const initialPayload = getLastPayload();
        expect(initialPayload.coverUrl).toBe(inlineCover);
        expect(Array.isArray(initialPayload.queue)).toBe(true);
        expect((initialPayload.queue as unknown[]).length).toBe(2);

        // 10s interval heartbeat omits unchanged coverUrl and queue while advancing positionMs.
        plugin.updateMediaState.mockClear();
        timeSignal.set(15);
        await act(async () => {
            vi.advanceTimersByTime(10_000);
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        const intervalPayload = getLastPayload();
        expect(intervalPayload.positionMs).toBe(15_000);
        expect(intervalPayload.coverUrl).toBeUndefined();
        expect(intervalPayload.queue).toBeUndefined();

        // Seeked event also omits unchanged coverUrl and queue.
        plugin.updateMediaState.mockClear();
        deck.currentTime = 42;
        timeSignal.set(42);
        deck.dispatch('seeked');
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        const seekedPayload = getLastPayload();
        expect(seekedPayload.positionMs).toBe(42_000);
        expect(seekedPayload.coverUrl).toBeUndefined();
        expect(seekedPayload.queue).toBeUndefined();

        // Track switch re-sends full coverUrl and queue.
        plugin.updateMediaState.mockClear();
        const nextCover = 'https://p1.music.126.net/next_cover.jpg';
        usePlaybackStore.setState({ currentSong: nextSong });
        await act(async () => {
            root!.render(React.createElement(Probe, { song: nextSong, cover: nextCover }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        const switchPayload = getLastPayload();
        expect(switchPayload.coverUrl).toBe(nextCover);
        expect(Array.isArray(switchPayload.queue)).toBe(true);
    });

    it('reconciles native state immediately when external play, toggle, or playFromMediaId fails or settles paused', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { plugin, listeners } = installPlugin();

        const nextSong: SongResult = {
            id: 20002,
            name: '稻香',
            artists: [{ id: 1, name: '周杰伦' }],
            album: { id: 3, name: '魔杰座' },
            durationMs: 223000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '20002' },
        };

        usePlaybackStore.setState({
            currentSong: sampleSong,
            playQueue: [sampleSong, nextSong],
            audioSrc: 'https://cdn.example/song.mp3',
            playerState: PlayerState.PAUSED,
            isLoadingToPlay: false,
        });

        let onPlayImpl: () => Promise<void> | void = () => Promise.reject(new Error('network expired'));
        let onPlaySongImpl: (song: SongResult) => Promise<void> | void = () => Promise.reject(new Error('load failed'));
        const timeSignal = motionValue(0);

        function Probe({ song, state }: { song: SongResult | null; state: PlayerState }) {
            useAndroidNativeBridge({
                currentSong: song,
                cachedCoverUrl: null,
                playerState: state,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: () => onPlayImpl(),
                onPlaySong: songArg => onPlaySongImpl(songArg),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        const emitAction = (event: AndroidMediaActionEvent) => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, { detail: event }));
            for (const fn of listeners.mediaAction ?? []) {
                fn(event);
            }
        };

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { song: sampleSong, state: PlayerState.PAUSED }));
            await Promise.resolve();
        });

        // 1. play rejects while store stays PAUSED -> forces paused updateMediaState back to native.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 401, action: 'play' });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            isPlaying: false,
            isBuffering: false,
        }));

        // 2. toggle resolves silently after setting PAUSED (AbortError / NotAllowedError pattern) -> forces paused push.
        onPlayImpl = async () => {
            usePlaybackStore.setState({ playerState: PlayerState.PAUSED, isLoadingToPlay: false });
        };
        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 402, action: 'toggle' });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            isPlaying: false,
            isBuffering: false,
        }));

        // 3. playFromMediaId resolves song from queue and onPlaySong rejects -> forces paused push.
        onPlaySongImpl = () => Promise.reject(new Error('stream unavailable'));
        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 403, action: 'playFromMediaId', mediaId: 'netease:20002' });
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            isPlaying: false,
            isBuffering: false,
        }));

        // 4. Normal play transitions store to PLAYING -> does NOT emit a spurious paused push.
        onPlayImpl = async () => {
            usePlaybackStore.setState({ playerState: PlayerState.PLAYING, isLoadingToPlay: false });
        };
        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 404, action: 'play' });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).not.toHaveBeenCalled();

        // 5. No currentSong when play fails -> calls plugin.clearMediaState().
        usePlaybackStore.setState({
            currentSong: null,
            playQueue: [],
            audioSrc: '',
            playerState: PlayerState.PAUSED,
            isLoadingToPlay: false,
        });
        onPlayImpl = () => Promise.reject(new Error('no track'));
        await act(async () => {
            root!.render(React.createElement(Probe, { song: null, state: PlayerState.PAUSED }));
            await Promise.resolve();
        });
        plugin.clearMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 405, action: 'play' });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(plugin.clearMediaState).toHaveBeenCalledTimes(1);
    });

    it('synchronizes repeatMode and shuffleMode bidirectionally, respects FM rules, and resets shuffle on queue replacement', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin, listeners } = installPlugin();

        const songB: SongResult = {
            id: 20010,
            name: '晴天',
            artists: [{ id: 1, name: '周杰伦' }],
            album: { id: 4, name: '叶惠美' },
            durationMs: 269000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '20010' },
        };
        const songC: SongResult = {
            id: 20011,
            name: '七里香',
            artists: [{ id: 1, name: '周杰伦' }],
            album: { id: 5, name: '七里香' },
            durationMs: 299000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '20011' },
        };

        usePlaybackStore.setState({
            currentSong: sampleSong,
            playQueue: [sampleSong, songB],
            audioSrc: 'https://cdn.example/song.mp3',
            playerState: PlayerState.PLAYING,
            isLoadingToPlay: false,
            isFmMode: false,
        });

        const onSetLoopMode = vi.fn();
        const onShuffleQueue = vi.fn();
        const onPause = vi.fn();
        const timeSignal = motionValue(0);

        function Probe({
            loopMode,
            isFmMode,
            canShuffleQueue,
        }: {
            loopMode: 'off' | 'all' | 'one';
            isFmMode: boolean;
            canShuffleQueue: boolean;
        }) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause,
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
                loopMode,
                isFmMode,
                canShuffleQueue,
                onSetLoopMode,
                onShuffleQueue,
            });
            return null;
        }

        const emitAction = (event: AndroidMediaActionEvent) => {
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, { detail: event }));
            for (const fn of listeners.mediaAction ?? []) {
                fn(event);
            }
        };

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe, { loopMode: 'all', isFmMode: false, canShuffleQueue: true }));
            await Promise.resolve();
        });

        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            repeatMode: 'all',
            shuffleMode: 'none',
        }));

        // External setRepeatMode -> updates frontend loopMode.
        await act(async () => {
            emitAction({ seq: 501, action: 'setRepeatMode', repeatMode: 'one' });
            await Promise.resolve();
        });
        expect(onSetLoopMode).toHaveBeenLastCalledWith('one');

        // External setShuffleMode('all') -> shuffles queue and pushes shuffleMode='all'.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 502, action: 'setShuffleMode', shuffleMode: 'all' });
            await Promise.resolve();
        });
        expect(onShuffleQueue).toHaveBeenCalledTimes(1);
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            shuffleMode: 'all',
        }));

        // Reordering the same queue members keeps shuffleMode='all'.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            usePlaybackStore.setState({ playQueue: [songB, sampleSong] });
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            shuffleMode: 'all',
        }));

        // Replacing queue with different tracks resets shuffleMode to 'none'.
        plugin.updateMediaState.mockClear();
        await act(async () => {
            usePlaybackStore.setState({ playQueue: [sampleSong, songC] });
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            shuffleMode: 'none',
        }));

        // Re-enable shuffle then turn off via setShuffleMode('none') -> clears flag without pausing.
        await act(async () => {
            emitAction({ seq: 503, action: 'setShuffleMode', shuffleMode: 'all' });
            await Promise.resolve();
        });
        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 504, action: 'setShuffleMode', shuffleMode: 'none' });
            await Promise.resolve();
        });
        expect(onPause).not.toHaveBeenCalled();
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            shuffleMode: 'none',
        }));

        // Personal FM mode: shownLoopMode hides 'all' as 'off', rejects 'all' repeat & shuffle requests.
        onSetLoopMode.mockClear();
        onShuffleQueue.mockClear();
        await act(async () => {
            root!.render(React.createElement(Probe, { loopMode: 'all', isFmMode: true, canShuffleQueue: false }));
            await Promise.resolve();
        });
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            repeatMode: 'off',
            shuffleMode: 'none',
        }));

        plugin.updateMediaState.mockClear();
        await act(async () => {
            emitAction({ seq: 505, action: 'setRepeatMode', repeatMode: 'all' });
            emitAction({ seq: 506, action: 'setShuffleMode', shuffleMode: 'all' });
            await Promise.resolve();
        });
        expect(onSetLoopMode).toHaveBeenCalledWith('off');
        expect(onShuffleQueue).not.toHaveBeenCalled();
        expect(plugin.updateMediaState).toHaveBeenLastCalledWith(expect.objectContaining({
            repeatMode: 'off',
            shuffleMode: 'none',
        }));
    });

    it('persists the shuffled queue when Android native setShuffleMode(all) triggers default shuffleQueue', async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        const { plugin, listeners } = installPlugin();

        const songB: SongResult = { ...sampleSong, id: 10087, name: '晴天', sourceRef: { kind: 'online', providerId: 'netease', mediaId: '10087' } };
        const songC: SongResult = { ...sampleSong, id: 10088, name: '稻香', sourceRef: { kind: 'online', providerId: 'netease', mediaId: '10088' } };
        useAudioSettingsStore.setState({ shuffleRoundNoRepeat: false });
        usePlaybackStore.setState({
            activePlaybackContext: 'main',
            currentSong: sampleSong,
            playQueue: [sampleSong, songB, songC],
            isFmMode: false,
            playerState: PlayerState.PLAYING,
        });
        vi.spyOn(Math, 'random').mockReturnValue(0);

        const persistLastPlaybackCache = vi.fn(async () => undefined);
        const timeSignal = motionValue(0);

        function Probe() {
            const playQueue = usePlaybackStore(state => state.playQueue);
            const currentSong = usePlaybackStore(state => state.currentSong);
            const { shuffleQueue } = usePlaybackQueueOperations({
                isNowPlayingStageActive: false,
                persistLastPlaybackCache,
                mainPlaybackSnapshotRef: { current: null },
                playSong: vi.fn(async () => undefined),
            });

            useAndroidNativeBridge({
                currentSong,
                cachedCoverUrl: null,
                playerState: PlayerState.PLAYING,
                duration: 226,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(() => Promise.resolve()),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(() => Promise.resolve()),
                onSeek: vi.fn(),
                loopMode: 'all',
                isFmMode: false,
                canShuffleQueue: playQueue.length > 1,
                onShuffleQueue: shuffleQueue,
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(Probe));
            await Promise.resolve();
        });

        plugin.updateMediaState.mockClear();
        await act(async () => {
            const event: AndroidMediaActionEvent = { seq: 601, action: 'setShuffleMode', shuffleMode: 'all' };
            window.dispatchEvent(new CustomEvent(ANDROID_MEDIA_ACTION_EVENT, { detail: event }));
            for (const fn of listeners.mediaAction ?? []) {
                fn(event);
            }
            await Promise.resolve();
        });

        const nextQueue = usePlaybackStore.getState().playQueue;
        expect(nextQueue[0]?.id).toBe(sampleSong.id);
        expect(nextQueue.map(item => item.id).slice().sort()).toEqual([10086, 10087, 10088]);
        expect(persistLastPlaybackCache).toHaveBeenCalledTimes(1);
        expect(persistLastPlaybackCache).toHaveBeenCalledWith(sampleSong, nextQueue);
    });

    it('omits unchanged coverUrl and queue across non-structural state changes and avoids rebuilding queue payload', async () => {
        const { plugin } = installPlugin();
        const queueSpy = vi.spyOn(mediaResolution, 'buildAndroidMediaQueuePayload');
        const deck = createDeckElement(12, 226, 'https://m8.music.126.net/song.mp3');
        const audioRef = { current: deck as unknown as HTMLAudioElement };
        const timeSignal = motionValue(12);
        const inlineCover = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
        const nextSong: SongResult = {
            id: 20101,
            name: '晴天',
            artists: [{ id: 1, name: '周杰伦' }],
            album: { id: 3, name: '叶惠美' },
            durationMs: 269000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '20101' },
        };

        usePlaybackStore.setState({
            currentSong: sampleSong,
            playQueue: [sampleSong, nextSong],
            isLoadingToPlay: false,
        });

        type ProbeProps = {
            playerState: PlayerState;
            duration: number;
            loopMode: StageLoopMode;
            canShuffleQueue?: boolean;
        };

        function Probe({ playerState, duration, loopMode, canShuffleQueue = true }: ProbeProps) {
            useAndroidNativeBridge({
                currentSong: sampleSong,
                cachedCoverUrl: inlineCover,
                playerState,
                duration,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement: () => deck as unknown as HTMLAudioElement,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                loopMode,
                isFmMode: false,
                canShuffleQueue,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
                onSetLoopMode: vi.fn(),
                onShuffleQueue: vi.fn(),
            });
            return null;
        }

        const getLastPayload = (): Record<string, unknown> => {
            const calls = plugin.updateMediaState.mock.calls as unknown as [Record<string, unknown>][];
            return calls[calls.length - 1][0];
        };

        try {
            root = createRoot(document.createElement('div'));
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    playerState: PlayerState.PLAYING,
                    duration: 226,
                    loopMode: 'all',
                }));
                await Promise.resolve();
            });

            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(queueSpy).toHaveBeenCalledTimes(1);
            const initialPayload = getLastPayload();
            expect(initialPayload.coverUrl).toBe(inlineCover);
            expect(Array.isArray(initialPayload.queue)).toBe(true);

            // Pause -> omits coverUrl and queue, no queue rebuild.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    playerState: PlayerState.PAUSED,
                    duration: 226,
                    loopMode: 'all',
                }));
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(getLastPayload().isPlaying).toBe(false);
            expect(getLastPayload().coverUrl).toBeUndefined();
            expect(getLastPayload().queue).toBeUndefined();
            expect(queueSpy).toHaveBeenCalledTimes(1);

            // Buffering (isLoadingToPlay=true while paused) -> omits coverUrl and queue, no queue rebuild.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                usePlaybackStore.setState({ isLoadingToPlay: true });
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(getLastPayload().isBuffering).toBe(true);
            expect(getLastPayload().coverUrl).toBeUndefined();
            expect(getLastPayload().queue).toBeUndefined();
            expect(queueSpy).toHaveBeenCalledTimes(1);

            // Resume playing + duration update + loopMode change -> omits coverUrl and queue, no queue rebuild.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                usePlaybackStore.setState({ isLoadingToPlay: false });
                root!.render(React.createElement(Probe, {
                    playerState: PlayerState.PLAYING,
                    duration: 228,
                    loopMode: 'one',
                }));
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalled();
            expect(getLastPayload().isPlaying).toBe(true);
            expect(getLastPayload().durationMs).toBe(228_000);
            expect(getLastPayload().repeatMode).toBe('one');
            expect(getLastPayload().coverUrl).toBeUndefined();
            expect(getLastPayload().queue).toBeUndefined();
            expect(queueSpy).toHaveBeenCalledTimes(1);

            // Shuffle mode toggle via native mediaAction -> omits coverUrl and queue, no queue rebuild.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                window.dispatchEvent(new CustomEvent<AndroidMediaActionEvent>(ANDROID_MEDIA_ACTION_EVENT, {
                    detail: { seq: 601, action: 'setShuffleMode', shuffleMode: 'all' },
                }));
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(getLastPayload().shuffleMode).toBe('all');
            expect(getLastPayload().coverUrl).toBeUndefined();
            expect(getLastPayload().queue).toBeUndefined();
            expect(queueSpy).toHaveBeenCalledTimes(1);
        } finally {
            queueSpy.mockRestore();
        }
    });

    it('re-sends coverUrl and queue on track/metadata/cover/queue changes, dismissal resume, foreground forceFullSync, and failed sync retry', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { plugin } = installPlugin();
        const deck = createDeckElement(5, 226, 'https://m8.music.126.net/song.mp3');
        const audioRef = { current: deck as unknown as HTMLAudioElement };
        const timeSignal = motionValue(5);
        const coverA = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/AAAA';
        const coverB = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/BBBB';
        const nextSong: SongResult = {
            id: 20102,
            name: '七里香',
            artists: [{ id: 1, name: '周杰伦' }],
            album: { id: 4, name: '七里香' },
            durationMs: 299000,
            sourceRef: { kind: 'online', providerId: 'netease', mediaId: '20102' },
        };

        usePlaybackStore.setState({
            currentSong: sampleSong,
            playQueue: [sampleSong, nextSong],
            isLoadingToPlay: false,
        });

        type ProbeProps = {
            song: SongResult;
            cover: string | null;
            playerState: PlayerState;
        };

        function Probe({ song, cover, playerState }: ProbeProps) {
            useAndroidNativeBridge({
                currentSong: song,
                cachedCoverUrl: cover,
                playerState,
                duration: (song.durationMs ?? 226_000) / 1000,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement: () => deck as unknown as HTMLAudioElement,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        const getLastPayload = (): Record<string, unknown> => {
            const calls = plugin.updateMediaState.mock.calls as unknown as [Record<string, unknown>][];
            return calls[calls.length - 1][0];
        };

        try {
            root = createRoot(document.createElement('div'));
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    song: sampleSong,
                    cover: coverA,
                    playerState: PlayerState.PLAYING,
                }));
                await Promise.resolve();
            });
            expect(getLastPayload().coverUrl).toBe(coverA);
            expect(Array.isArray(getLastPayload().queue)).toBe(true);

            // 1) Updating cachedCoverUrl re-sends coverUrl while omitting unchanged queue.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    song: sampleSong,
                    cover: coverB,
                    playerState: PlayerState.PLAYING,
                }));
                await Promise.resolve();
            });
            expect(getLastPayload().coverUrl).toBe(coverB);
            expect(getLastPayload().queue).toBeUndefined();

            // 2) Updating playQueue re-sends queue while omitting unchanged coverUrl.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                usePlaybackStore.setState({ playQueue: [nextSong, sampleSong] });
                await Promise.resolve();
            });
            expect(getLastPayload().coverUrl).toBeUndefined();
            expect(Array.isArray(getLastPayload().queue)).toBe(true);

            // 3) Same mediaId with hydrated title/artist/album metadata re-sends full coverUrl and queue.
            plugin.updateMediaState.mockClear();
            const hydratedSameIdSong: SongResult = {
                ...sampleSong,
                name: '夜曲 (Remastered)',
            };
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    song: hydratedSameIdSong,
                    cover: coverB,
                    playerState: PlayerState.PLAYING,
                }));
                await Promise.resolve();
            });
            expect(getLastPayload().coverUrl).toBe(coverB);
            expect(Array.isArray(getLastPayload().queue)).toBe(true);

            // 4) Background -> foreground resume triggers forceFullSync with full coverUrl and queue.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: true } }));
                window.dispatchEvent(new CustomEvent(ANDROID_BACKGROUND_EVENT, { detail: { background: false } }));
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(getLastPayload().coverUrl).toBe(coverB);
            expect(Array.isArray(getLastPayload().queue)).toBe(true);

            // 5) Notification close + resume re-sends full coverUrl and queue.
            plugin.updateMediaState.mockClear();
            await act(async () => {
                window.dispatchEvent(new CustomEvent<AndroidMediaActionEvent>(ANDROID_MEDIA_ACTION_EVENT, {
                    detail: { seq: 610, action: 'close', closeGeneration: 3 },
                }));
                root!.render(React.createElement(Probe, {
                    song: hydratedSameIdSong,
                    cover: coverB,
                    playerState: PlayerState.PAUSED,
                }));
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).not.toHaveBeenCalled();

            await act(async () => {
                root!.render(React.createElement(Probe, {
                    song: hydratedSameIdSong,
                    cover: coverB,
                    playerState: PlayerState.PLAYING,
                }));
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(getLastPayload().coverUrl).toBe(coverB);
            expect(Array.isArray(getLastPayload().queue)).toBe(true);

            // 6) Failed updateMediaState rolls back synced structure snapshot so next sync resends full coverUrl and queue.
            plugin.updateMediaState.mockClear();
            plugin.updateMediaState.mockRejectedValueOnce(new Error('bridge unavailable'));
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    song: nextSong,
                    cover: coverA,
                    playerState: PlayerState.PLAYING,
                }));
                await Promise.resolve();
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);

            plugin.updateMediaState.mockClear();
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    song: nextSong,
                    cover: coverA,
                    playerState: PlayerState.PAUSED,
                }));
                await Promise.resolve();
            });
            expect(plugin.updateMediaState).toHaveBeenCalledTimes(1);
            expect(getLastPayload().coverUrl).toBe(coverA);
            expect(Array.isArray(getLastPayload().queue)).toBe(true);
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('reduces cross-bridge serialized payload bytes by >95% across 20 non-structural switches on a 20-track inline-cover queue', async () => {
        const { plugin } = installPlugin();
        const queueSpy = vi.spyOn(mediaResolution, 'buildAndroidMediaQueuePayload');
        const deck = createDeckElement(10, 240, '/__folia_local_media?id=1');
        const audioRef = { current: deck as unknown as HTMLAudioElement };
        const timeSignal = motionValue(10);
        const inlineCover100KiB = `data:image/jpeg;base64,${'A'.repeat(100 * 1024)}`;
        const localQueue: SongResult[] = Array.from({ length: 20 }, (_, index) => ({
            id: 30000 + index,
            name: `Local Track ${index + 1}`,
            artists: [{ id: index + 1, name: `Artist ${index + 1}` }],
            album: { id: index + 1, name: `Album ${index + 1}`, coverUrl: inlineCover100KiB },
            coverUrl: inlineCover100KiB,
            durationMs: 240_000,
            sourceRef: { kind: 'local', mediaId: `local-${index + 1}` },
        }));

        usePlaybackStore.setState({
            currentSong: localQueue[0],
            playQueue: localQueue,
            isLoadingToPlay: false,
        });

        type ProbeProps = {
            playerState: PlayerState;
            loopMode: StageLoopMode;
            duration: number;
        };

        function Probe({ playerState, loopMode, duration }: ProbeProps) {
            useAndroidNativeBridge({
                currentSong: localQueue[0],
                cachedCoverUrl: inlineCover100KiB,
                playerState,
                duration,
                currentTime: timeSignal,
                audioRef,
                getDisplayAudioElement: () => deck as unknown as HTMLAudioElement,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                loopMode,
                isFmMode: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay: vi.fn(),
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
                onSetLoopMode: vi.fn(),
                onShuffleQueue: vi.fn(),
            });
            return null;
        }

        try {
            root = createRoot(document.createElement('div'));
            await act(async () => {
                root!.render(React.createElement(Probe, {
                    playerState: PlayerState.PLAYING,
                    loopMode: 'all',
                    duration: 240,
                }));
                await Promise.resolve();
            });

            const initialPayload = (plugin.updateMediaState.mock.calls[0] as unknown as [Record<string, unknown>])[0];
            const fullPayloadBytes = JSON.stringify(initialPayload).length;
            expect(fullPayloadBytes).toBeGreaterThan(400_000);
            expect(queueSpy).toHaveBeenCalledTimes(1);

            plugin.updateMediaState.mockClear();
            queueSpy.mockClear();

            const loopModes: StageLoopMode[] = ['all', 'one', 'off'];
            for (let step = 0; step < 20; step += 1) {
                const nextState = step % 2 === 0 ? PlayerState.PAUSED : PlayerState.PLAYING;
                const nextLoop = loopModes[step % loopModes.length];
                await act(async () => {
                    root!.render(React.createElement(Probe, {
                        playerState: nextState,
                        loopMode: nextLoop,
                        duration: 240 + (step % 3),
                    }));
                    await Promise.resolve();
                });
            }

            const calls = plugin.updateMediaState.mock.calls as unknown as [Record<string, unknown>][];
            expect(calls.length).toBe(20);
            const optimizedTotalBytes = calls.reduce((sum, [payload]) => sum + JSON.stringify(payload).length, 0);
            const baselineTotalBytes = fullPayloadBytes * 20;
            const reductionRatio = 1 - (optimizedTotalBytes / baselineTotalBytes);

            expect(queueSpy).toHaveBeenCalledTimes(0);
            expect(reductionRatio).toBeGreaterThan(0.95);
        } finally {
            queueSpy.mockRestore();
        }
    });
});
