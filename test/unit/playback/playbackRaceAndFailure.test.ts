// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import type * as ReactI18next from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlaybackAudioBridge } from '@/components/app/playback/bridges/usePlaybackAudioBridge';
import { playAudioElementAfterSeek } from '@/components/app/playback/playAudioElementSafely';
import { useAndroidNativeBridge } from '@/hooks/useAndroidNativeBridge';
import { handleOnlineMediaFailure } from '@/components/app/playback/handleOnlineMediaFailure';
import { reloadAudioSrc, selectDisplayPlayerState, setAudioSrc, usePlaybackStore } from '@/stores/usePlaybackStore';
import { useStatusMessageStore } from '@/stores/useStatusMessageStore';
import { PlayerState, type SongResult } from '@/types';

// test/unit/playback/playbackRaceAndFailure.test.ts
// Regression tests for issue #5: play/pause AbortError races, missing URL playback attempts,
// structured `[PlaybackFailure]` diagnostics, and native Android mediaAction rejection containment.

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

const songA: SongResult = {
    id: 25884677,
    name: '仰望',
    artists: [{ id: 1, name: '杨丞琳' }],
    album: { id: 10, name: '仰望' },
    durationMs: 214157,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '25884677' },
};

const songB: SongResult = {
    id: 167655,
    name: '幻听',
    artists: [{ id: 2, name: '许嵩' }],
    album: { id: 20, name: '梦游计' },
    durationMs: 273266,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: '167655' },
};

const deferred = () => {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

let root: Root | null = null;

beforeEach(() => {
    usePlaybackStore.setState({
        currentSong: songA,
        audioSrc: 'https://cdn.example/a.mp3',
        playerState: PlayerState.IDLE,
        isLoadingToPlay: true,
        replayGainMode: 'off',
    });
    useStatusMessageStore.setState({ message: null });
});

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    vi.restoreAllMocks();
});

describe('usePlaybackAudioBridge play/pause race and failure handling', () => {
    const createMockDeck = (initialSrc: string | null) => {
        let attrSrc = initialSrc;
        return {
            paused: true,
            ended: false,
            readyState: 2,
            networkState: 1,
            currentTime: 0,
            error: null as { code: number; message: string } | null,
            get currentSrc() {
                return attrSrc ?? '';
            },
            setAttrSrc(next: string | null) {
                attrSrc = next;
            },
            getAttribute: (name: string) => (name === 'src' ? attrSrc : null),
            play: vi.fn<() => Promise<void>>(() => Promise.resolve()),
            pause: vi.fn(),
            load: vi.fn(),
        };
    };

    const mountBridge = (deck: ReturnType<typeof createMockDeck>, shouldAutoPlayRef: { current: boolean }) => {
        const audioRef = { current: deck as unknown as HTMLAudioElement };
        function Probe() {
            usePlaybackAudioBridge({
                audioRef,
                localSongs: [],
                isLyricsLoading: false,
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
        act(() => root!.render(React.createElement(Probe)));
        return {
            rerender: () => act(() => root!.render(React.createElement(Probe))),
        };
    };

    it('clears isLoadingToPlay, sets PAUSED, and logs [PlaybackFailure] on browser-requested AbortError for the active source', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const firstPlay = deferred();
        const deck = createMockDeck('https://cdn.example/a.mp3');
        deck.play.mockReturnValueOnce(firstPlay.promise);
        const shouldAutoPlayRef = { current: true };

        mountBridge(deck, shouldAutoPlayRef);
        expect(deck.play).toHaveBeenCalledTimes(1);
        expect(selectDisplayPlayerState(usePlaybackStore.getState())).toBe(PlayerState.PLAYING);

        const browserPauseError = new DOMException(
            'The play() request was interrupted because a pause was requested by the browser.',
            'AbortError',
        );
        await act(async () => {
            firstPlay.reject(browserPauseError);
            await Promise.resolve();
        });

        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(usePlaybackStore.getState().isLoadingToPlay).toBe(false);
        expect(selectDisplayPlayerState(usePlaybackStore.getState())).toBe(PlayerState.PAUSED);
        expect(shouldAutoPlayRef.current).toBe(false);
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('[PlaybackFailure] stage=autoplay songId=25884677 code=AbortError'),
            expect.objectContaining({ stage: 'autoplay', songId: '25884677', code: 'AbortError' }),
            browserPauseError,
        );
    });

    it('ignores stale AbortError when switching tracks while a previous play() is still pending', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const firstPlay = deferred();
        const secondPlay = deferred();
        const deck = createMockDeck('https://cdn.example/a.mp3');
        deck.play.mockReturnValueOnce(firstPlay.promise).mockReturnValueOnce(secondPlay.promise);
        const shouldAutoPlayRef = { current: true };

        mountBridge(deck, shouldAutoPlayRef);
        expect(deck.play).toHaveBeenCalledTimes(1);

        // Switch to song B before song A's play() settles.
        act(() => {
            deck.setAttrSrc('https://cdn.example/b.mp3');
            shouldAutoPlayRef.current = true;
            usePlaybackStore.setState({ currentSong: songB, audioSrc: 'https://cdn.example/b.mp3' });
        });
        expect(deck.pause).toHaveBeenCalledTimes(1);
        expect(deck.load).toHaveBeenCalledTimes(1);
        expect(deck.play).toHaveBeenCalledTimes(2);
        expect(shouldAutoPlayRef.current).toBe(false);

        // Song B resolves to PLAYING, then song A's old play() rejects with AbortError.
        await act(async () => {
            deck.paused = false;
            secondPlay.resolve();
            await Promise.resolve();
        });
        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);

        await act(async () => {
            firstPlay.reject(new DOMException('The play() request was interrupted by a new load request.', 'AbortError'));
            await Promise.resolve();
        });

        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PLAYING);
        expect(shouldAutoPlayRef.current).toBe(false);
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('exits PLAYING and shows an error toast when autoplay rejects with a non-AbortError', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const failedPlay = deferred();
        const deck = createMockDeck('https://cdn.example/a.mp3');
        deck.play.mockReturnValueOnce(failedPlay.promise);
        const shouldAutoPlayRef = { current: true };

        mountBridge(deck, shouldAutoPlayRef);

        const notSupported = new DOMException('The element has no supported sources.', 'NotSupportedError');
        await act(async () => {
            failedPlay.reject(notSupported);
            await Promise.resolve();
        });

        expect(usePlaybackStore.getState().playerState).toBe(PlayerState.PAUSED);
        expect(usePlaybackStore.getState().isLoadingToPlay).toBe(false);
        expect(useStatusMessageStore.getState().message).toEqual({ type: 'error', text: 'status.playbackError' });
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('[PlaybackFailure] stage=autoplay songId=25884677 code=NotSupportedError'),
            expect.objectContaining({ stage: 'autoplay', songId: '25884677', code: 'NotSupportedError' }),
            notSupported,
        );
    });

    it('reloads and autoplays native <audio> on same-URL reloadAudioSrc, skips on second failure, and leaves plain setAudioSrc deduplicated', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const sameUrl = 'https://cdn.example/same-url-recovery.mp3';
        const deck = createMockDeck(sameUrl);
        deck.load.mockImplementation(() => {
            deck.error = null;
        });

        usePlaybackStore.setState({
            currentSong: songA,
            audioSrc: sameUrl,
            reloadToken: 0,
            playerState: PlayerState.IDLE,
            isLoadingToPlay: true,
        });
        const shouldAutoPlayRef = { current: false };
        mountBridge(deck, shouldAutoPlayRef);

        // Plain setAudioSrc with the same URL does NOT bump reloadToken or call load().
        await act(async () => {
            setAudioSrc(sameUrl);
            await Promise.resolve();
        });
        expect(usePlaybackStore.getState().reloadToken).toBe(0);
        expect(deck.load).not.toHaveBeenCalled();

        // Simulate media error + first recovery returning the exact same URL via reloadAudioSrc.
        deck.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
        let recoveredOnce = false;
        const recoverOnlinePlaybackSource = vi.fn(async () => {
            if (!recoveredOnce) {
                recoveredOnce = true;
                shouldAutoPlayRef.current = true;
                reloadAudioSrc(sameUrl);
                return { recovered: true as const };
            }
            return { recovered: false as const };
        });
        const skipAfterPlaybackFailure = vi.fn();

        await act(async () => {
            await handleOnlineMediaFailure({
                audioElement: deck as unknown as HTMLAudioElement,
                failedSrc: sameUrl,
                song: songA,
                autoplay: true,
                recoverOnlinePlaybackSource,
                skipAfterPlaybackFailure,
            });
            await Promise.resolve();
        });

        expect(usePlaybackStore.getState().reloadToken).toBe(1);
        expect(deck.load).toHaveBeenCalledTimes(1);
        expect(deck.error).toBeNull();
        expect(deck.play).toHaveBeenCalledTimes(1);
        expect(skipAfterPlaybackFailure).not.toHaveBeenCalled();

        // Second media error on the same URL hits dedup -> must invoke skipAfterPlaybackFailure.
        deck.error = { code: 2, message: 'MEDIA_ERR_NETWORK' };
        await act(async () => {
            await handleOnlineMediaFailure({
                audioElement: deck as unknown as HTMLAudioElement,
                failedSrc: sameUrl,
                song: songA,
                autoplay: true,
                recoverOnlinePlaybackSource,
                skipAfterPlaybackFailure,
            });
            await Promise.resolve();
        });
        expect(skipAfterPlaybackFailure).toHaveBeenCalledTimes(1);
        warnSpy.mockRestore();
    });
});

describe('playAudioElementAfterSeek', () => {
    it('does not call play() or enter PLAYING when no audio source is present', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const setState = vi.fn();
        const setMsg = vi.fn();
        const audio = {
            paused: true,
            ended: false,
            currentSrc: '',
            getAttribute: () => null,
            play: vi.fn(() => Promise.resolve()),
        } as unknown as HTMLAudioElement;

        const started = await playAudioElementAfterSeek({
            audioElement: audio,
            audioRef: { current: audio },
            audioSrc: null,
            song: songA,
            setPlayerState: setState,
            setStatusMessage: setMsg,
            t: key => key,
        });

        expect(started).toBe(false);
        expect(audio.play).not.toHaveBeenCalled();
        expect(setState).toHaveBeenCalledWith(PlayerState.PAUSED);
        expect(setState).not.toHaveBeenCalledWith(PlayerState.PLAYING);
        expect(setMsg).toHaveBeenCalledTimes(1);
        const resolvedToast = (setMsg.mock.calls[0][0] as (prev: null) => unknown)(null);
        expect(resolvedToast).toEqual({ type: 'error', text: 'status.noAudioSourceAvailable' });
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('[PlaybackFailure] stage=seek-play songId=25884677 code=NO_SOURCE'),
            expect.objectContaining({ stage: 'seek-play', songId: '25884677', code: 'NO_SOURCE' }),
        );
    });

    it('catches immediate browser-pause AbortError without unhandled rejection and keeps PAUSED', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const setState = vi.fn();
        const setMsg = vi.fn();
        const abortError = new DOMException(
            'The play() request was interrupted because a pause was requested by the browser.',
            'AbortError',
        );
        const audio = {
            paused: true,
            ended: false,
            currentSrc: 'https://cdn.example/a.mp3',
            getAttribute: (name: string) => (name === 'src' ? 'https://cdn.example/a.mp3' : null),
            play: vi.fn(() => Promise.reject(abortError)),
        } as unknown as HTMLAudioElement;

        const started = await playAudioElementAfterSeek({
            audioElement: audio,
            audioRef: { current: audio },
            audioSrc: 'https://cdn.example/a.mp3',
            song: songA,
            setPlayerState: setState,
            setStatusMessage: setMsg,
            t: key => key,
        });

        expect(started).toBe(false);
        expect(setState).toHaveBeenCalledWith(PlayerState.PAUSED);
        expect(setState).not.toHaveBeenCalledWith(PlayerState.PLAYING);
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('[PlaybackFailure] stage=seek-play songId=25884677 code=AbortError'),
            expect.objectContaining({ stage: 'seek-play', songId: '25884677', code: 'AbortError' }),
            abortError,
        );
    });
});

describe('useAndroidNativeBridge mediaAction containment', () => {
    const originalCapacitor = (window as unknown as { Capacitor?: unknown }).Capacitor;

    afterEach(() => {
        (window as unknown as { Capacitor?: unknown }).Capacitor = originalCapacitor;
    });

    it('catches rejections from native mediaAction play events and logs [PlaybackFailure]', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
        let mediaActionCallback: ((event: { action: string; positionMs?: number }) => void) | null = null;

        const plugin = {
            updateMediaState: vi.fn(() => Promise.resolve()),
            clearMediaState: vi.fn(() => Promise.resolve()),
            moveTaskToBack: vi.fn(() => Promise.resolve()),
            getSafeAreaInsets: vi.fn(() => Promise.resolve({ top: 0, right: 0, bottom: 0, left: 0 })),
            setImmersiveMode: vi.fn(() => Promise.resolve({ top: 0, right: 0, bottom: 0, left: 0, immersive: false })),
            getImmersiveMode: vi.fn(() => Promise.resolve({ immersive: false, statusBarVisible: true, navigationBarVisible: true })),
            setKeepScreenOn: vi.fn(() => Promise.resolve()),
            setSystemBarAppearance: vi.fn(() => Promise.resolve()),
            addListener: vi.fn(async (eventName: string, listener: (event: { action: string; positionMs?: number }) => void) => {
                if (eventName === 'mediaAction') {
                    mediaActionCallback = listener;
                }
                return { remove: vi.fn(() => Promise.resolve()) };
            }),
        };

        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: plugin },
        };

        const nativePlayFailure = new Error('play failed from lockscreen');
        const onPlay = vi.fn(() => Promise.reject(nativePlayFailure));
        const timeSignal = motionValue(0);

        function BridgeProbe() {
            useAndroidNativeBridge({
                currentSong: songA,
                cachedCoverUrl: null,
                playerState: PlayerState.PAUSED,
                duration: 214,
                currentTime: timeSignal,
                unknownArtistLabel: 'Unknown',
                currentView: 'player',
                isDaylight: false,
                onNavigateHome: vi.fn(),
                onCloseOverlay: () => false,
                onPlay,
                onPause: vi.fn(),
                onPrev: vi.fn(),
                onNext: vi.fn(),
                onSeek: vi.fn(),
            });
            return null;
        }

        root = createRoot(document.createElement('div'));
        await act(async () => {
            root!.render(React.createElement(BridgeProbe));
            await Promise.resolve();
        });

        expect(mediaActionCallback).not.toBeNull();
        await act(async () => {
            mediaActionCallback!({ action: 'play' });
            await Promise.resolve();
        });

        expect(onPlay).toHaveBeenCalledTimes(1);
        expect(infoSpy).toHaveBeenCalledWith('[AndroidBridge] Native mediaAction:', 'play');
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining('[PlaybackFailure] stage=native-action songId=25884677'),
            expect.objectContaining({ stage: 'native-action', songId: '25884677', reason: 'play failed from lockscreen' }),
            nativePlayFailure,
        );
    });
});
