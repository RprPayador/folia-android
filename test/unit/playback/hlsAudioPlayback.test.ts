// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useHlsPlaybackDecks } from '@/components/app/playback/bridges/useHlsPlaybackDecks';
import * as hlsService from '@/services/hlsAudioPlayback';
import {
    HLS_DECK_SRC_ATTR,
    PROXY_DECK_SRC_ATTR,
    buildAndroidSourceMediaProxyUrl,
    deckMatchesAudioSrc,
    destroyHlsDeckElement,
    getEffectiveDeckSource,
    hasActiveHlsBinding,
    isHlsAudioUrl,
    resolveAndroidProgressiveAudioSrc,
    shouldProxyAndroidMediaUrl,
    shouldProxyHlsMediaUrl,
    stripHlsMarkerFragment,
    syncHlsDeckElement,
    type HlsAdapterConstructor,
    type HlsAdapterInstance,
} from '../../../src/services/hlsAudioPlayback';
import { isMediaSessionSourceReady } from '../../../src/utils/mediaSessionSync';

// Unit tests for the hls.js audio adapter: URL detection, zero-overhead native bypass,
// strict teardown on track switch/stop, Android native proxy fallback, and MediaSession compatibility.

interface FakeAudioElement {
    attrs: Map<string, string>;
    src: string;
    currentSrc: string;
    currentTime: number;
    readyState: number;
    duration: number;
    pause: ReturnType<typeof vi.fn>;
    canPlayType: ReturnType<typeof vi.fn>;
    getAttribute: (name: string) => string | null;
    setAttribute: (name: string, value: string) => void;
    removeAttribute: (name: string) => void;
}

const createFakeAudioElement = (nativeHls = false): FakeAudioElement => {
    const attrs = new Map<string, string>();
    const el: FakeAudioElement = {
        attrs,
        src: '',
        currentSrc: '',
        currentTime: 0,
        readyState: 2,
        duration: 180,
        pause: vi.fn(),
        canPlayType: vi.fn((type: string) => (nativeHls && type.includes('mpegurl') ? 'maybe' : '')),
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => {
            attrs.set(name, value);
            if (name === 'src') {
                el.src = value;
                el.currentSrc = value;
            }
        },
        removeAttribute: (name: string) => {
            attrs.delete(name);
            if (name === 'src') {
                el.src = '';
                el.currentSrc = '';
                el.currentTime = 0;
            }
        },
    };
    return el;
};

interface MockHlsRecord {
    config: Record<string, unknown> | undefined;
    listeners: Map<string, Array<(...args: any[]) => void>>;
    attachMedia: ReturnType<typeof vi.fn<(media: HTMLMediaElement) => void>>;
    detachMedia: ReturnType<typeof vi.fn<() => void>>;
    loadSource: ReturnType<typeof vi.fn<(url: string) => void>>;
    stopLoad: ReturnType<typeof vi.fn<() => void>>;
    recoverMediaError: ReturnType<typeof vi.fn<() => void>>;
    destroy: ReturnType<typeof vi.fn<() => void>>;
    emit: (event: string, ...args: any[]) => void;
}

const createMockHlsClass = (supported = true) => {
    const instances: MockHlsRecord[] = [];
    class MockHls implements HlsAdapterInstance {
        static isSupported = () => supported;
        static Events = {
            MEDIA_ATTACHED: 'hlsMediaAttached',
            MANIFEST_PARSED: 'hlsManifestParsed',
            ERROR: 'hlsError',
        };
        static ErrorTypes = {
            NETWORK_ERROR: 'networkError',
            MEDIA_ERROR: 'mediaError',
        };

        private record: MockHlsRecord;

        constructor(config?: Record<string, unknown>) {
            const listeners = new Map<string, Array<(...args: any[]) => void>>();
            const record: MockHlsRecord = {
                config,
                listeners,
                attachMedia: vi.fn<(media: HTMLMediaElement) => void>((media) => {
                    media.setAttribute('src', 'blob:https://localhost/fake-mse-stream');
                    record.emit(MockHls.Events.MEDIA_ATTACHED);
                }),
                detachMedia: vi.fn<() => void>(),
                loadSource: vi.fn<(url: string) => void>(),
                stopLoad: vi.fn<() => void>(),
                recoverMediaError: vi.fn<() => void>(),
                destroy: vi.fn<() => void>(),
                emit: (event: string, ...args: any[]) => {
                    for (const fn of listeners.get(event) ?? []) {
                        fn(event, ...args);
                    }
                },
            };
            this.record = record;
            instances.push(record);
        }

        attachMedia(media: HTMLMediaElement) { this.record.attachMedia(media); }
        detachMedia() { this.record.detachMedia(); }
        loadSource(url: string) { this.record.loadSource(url); }
        stopLoad() { this.record.stopLoad(); }
        recoverMediaError() { this.record.recoverMediaError(); }
        destroy() { this.record.destroy(); }
        on(event: string, listener: (...args: any[]) => void) {
            const list = this.record.listeners.get(event) ?? [];
            list.push(listener);
            this.record.listeners.set(event, list);
        }
    }

    return {
        HlsClass: MockHls as unknown as HlsAdapterConstructor,
        instances,
    };
};

describe('hlsAudioPlayback adapter', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('detects HLS URLs accurately while bypassing normal MP3/FLAC/blob streams', () => {
        expect(isHlsAudioUrl('https://cf-hls-media.sndcdn.com/playlist/1/playlist.m3u8?Policy=abc')).toBe(true);
        expect(isHlsAudioUrl('https://cf-hls-media.sndcdn.com/stream/abc?sig=1#folia_hls=1')).toBe(true);
        expect(isHlsAudioUrl('https://example.com/audio?format=hls')).toBe(true);

        expect(isHlsAudioUrl('https://cf-media.sndcdn.com/track.mp3?Policy=abc')).toBe(false);
        expect(isHlsAudioUrl('https://t4.bcbits.com/stream/abc/mp3-128/123')).toBe(false);
        expect(isHlsAudioUrl('blob:https://localhost/12345')).toBe(false);
        expect(isHlsAudioUrl(null)).toBe(false);

        expect(stripHlsMarkerFragment('https://cf-hls-media.sndcdn.com/stream/abc?sig=1#folia_hls=1')).toBe(
            'https://cf-hls-media.sndcdn.com/stream/abc?sig=1',
        );
        expect(shouldProxyHlsMediaUrl('https://cf-hls-media.sndcdn.com/playlist/1/playlist.m3u8')).toBe(true);
        expect(shouldProxyHlsMediaUrl('https://evil.example.com/playlist.m3u8')).toBe(false);
    });

    it('leaves normal MP3 streams untouched on native path and destroys hls.js cleanly on track switch or stop', () => {
        const audio = createFakeAudioElement();
        const { HlsClass, instances } = createMockHlsClass(true);
        const onManifestParsed = vi.fn();

        // 1. Plain MP3 never instantiates Hls.
        const nativeRes = syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            'https://t4.bcbits.com/stream/track.mp3',
            { onManifestParsed },
            { HlsClass, preferProxy: false },
        );
        expect(nativeRes).toEqual({ active: false, mode: 'native', proxied: false });
        expect(instances).toHaveLength(0);

        // 2. Switching to SoundCloud HLS mounts hls.js, loads clean manifest, and matches MediaSession & deck guards.
        const hlsUrl = 'https://cf-hls-media.sndcdn.com/playlist/77/playlist.m3u8?Policy=xyz';
        const hlsRes = syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            hlsUrl,
            { onManifestParsed },
            { HlsClass, preferProxy: false },
        );
        expect(hlsRes).toEqual({ active: true, mode: 'hls-mse', proxied: false });
        expect(instances).toHaveLength(1);
        expect(instances[0].loadSource).toHaveBeenCalledWith(hlsUrl);
        expect(audio.getAttribute(HLS_DECK_SRC_ATTR)).toBe(hlsUrl);
        expect(hasActiveHlsBinding(audio as unknown as HTMLAudioElement)).toBe(true);
        expect(deckMatchesAudioSrc(audio, hlsUrl)).toBe(true);
        expect(getEffectiveDeckSource(audio)).toBe(hlsUrl);
        expect(isMediaSessionSourceReady(audio, hlsUrl, 'https://localhost')).toBe(true);

        instances[0].emit(HlsClass.Events.MANIFEST_PARSED);
        expect(onManifestParsed).toHaveBeenCalledTimes(1);

        // 3. Switching back to a NetEase/Bandcamp MP3 immediately destroys the Hls instance and clears blob MediaSource.
        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            'https://m7.music.126.net/song.mp3',
            {},
            { HlsClass, preferProxy: false },
        );
        expect(instances[0].stopLoad).toHaveBeenCalledTimes(1);
        expect(instances[0].detachMedia).toHaveBeenCalledTimes(1);
        expect(instances[0].destroy).toHaveBeenCalledTimes(1);
        expect(hasActiveHlsBinding(audio as unknown as HTMLAudioElement)).toBe(false);
        expect(audio.getAttribute(HLS_DECK_SRC_ATTR)).toBeNull();
        expect(audio.getAttribute('src')).toBeNull();
    });

    it('rewrites SoundCloud CDN XHR requests via native proxy and falls back once on fatal CORS/network error', () => {
        const audio = createFakeAudioElement();
        const { HlsClass, instances } = createMockHlsClass(true);
        const onFatalError = vi.fn();
        const hlsUrl = 'https://cf-hls-media.sndcdn.com/playlist/88/playlist.m3u8?Policy=abc';

        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            hlsUrl,
            { onFatalError },
            { HlsClass, preferProxy: false, allowProxyFallback: true },
        );
        expect(instances).toHaveLength(1);

        // Trigger a fatal network/CORS error -> should tear down direct instance and retry once with native proxy!
        instances[0].emit(HlsClass.Events.ERROR, {
            type: HlsClass.ErrorTypes.NETWORK_ERROR,
            details: 'manifestLoadError',
            fatal: true,
        });
        expect(instances[0].destroy).toHaveBeenCalledTimes(1);
        expect(instances).toHaveLength(2);
        expect(onFatalError).not.toHaveBeenCalled();

        // Verify second instance's xhrSetup rewrites SoundCloud segment requests onto /__folia_source_media.
        const xhrSetup = instances[1].config?.xhrSetup as ((xhr: XMLHttpRequest, url: string) => void) | undefined;
        expect(typeof xhrSetup).toBe('function');
        const fakeXhr = { open: vi.fn() } as unknown as XMLHttpRequest;
        const segmentUrl = 'https://cf-hls-media.sndcdn.com/media/88/seg0.mp3?Policy=abc';
        xhrSetup!(fakeXhr, segmentUrl);
        expect(fakeXhr.open).toHaveBeenCalledWith('GET', buildAndroidSourceMediaProxyUrl(segmentUrl), true);

        // If the proxied stream also hits a fatal error, it tears down and reports onFatalError cleanly.
        instances[1].emit(HlsClass.Events.ERROR, {
            type: HlsClass.ErrorTypes.NETWORK_ERROR,
            details: 'fragLoadError',
            fatal: true,
        });
        expect(instances[1].destroy).toHaveBeenCalledTimes(1);
        expect(onFatalError).toHaveBeenCalledTimes(1);
        expect(hasActiveHlsBinding(audio as unknown as HTMLAudioElement)).toBe(false);
    });

    it('attempts a single recoverMediaError on fatal MEDIA_ERROR and cleans up via destroyHlsDeckElement', () => {
        const audio = createFakeAudioElement();
        const { HlsClass, instances } = createMockHlsClass(true);
        const onFatalError = vi.fn();

        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            'https://cf-hls-media.sndcdn.com/playlist/99/playlist.m3u8',
            { onFatalError },
            { HlsClass, preferProxy: true },
        );

        instances[0].emit(HlsClass.Events.ERROR, {
            type: HlsClass.ErrorTypes.MEDIA_ERROR,
            details: 'bufferStalledError',
            fatal: true,
        });
        expect(instances[0].recoverMediaError).toHaveBeenCalledTimes(1);
        expect(onFatalError).not.toHaveBeenCalled();

        // Second fatal MEDIA_ERROR does not loop; it tears down and calls onFatalError.
        instances[0].emit(HlsClass.Events.ERROR, {
            type: HlsClass.ErrorTypes.MEDIA_ERROR,
            details: 'bufferStalledError',
            fatal: true,
        });
        expect(instances[0].destroy).toHaveBeenCalledTimes(1);
        expect(onFatalError).toHaveBeenCalledTimes(1);

        destroyHlsDeckElement(audio as unknown as HTMLAudioElement);
        expect(hasActiveHlsBinding(audio as unknown as HTMLAudioElement)).toBe(false);
    });

    it('proxies Bandcamp and SoundCloud progressive MP3 audio URLs on native Android while preserving logical deck matching', () => {
        const bandcampMp3 = 'https://t4.bcbits.com/stream/ab12cd/mp3-128/3988070114?p=0&ts=1730000000&t=sig';
        const bandcampRedirectMp3 = 'https://popplers5.bandcamp.com/download/track/mp3-128/3988070114?sig=ok';
        const soundcloudMp3 = 'https://cf-media.sndcdn.com/track-123.128.mp3?Policy=abc';
        const soundcloudHls = 'https://cf-hls-media.sndcdn.com/playlist/1/playlist.m3u8';

        expect(shouldProxyAndroidMediaUrl(bandcampMp3)).toBe(true);
        expect(shouldProxyAndroidMediaUrl(bandcampRedirectMp3)).toBe(true);
        expect(shouldProxyAndroidMediaUrl(soundcloudMp3)).toBe(true);
        expect(shouldProxyAndroidMediaUrl('https://evil.example.com/song.mp3')).toBe(false);

        // Native Android rewrites progressive Bandcamp & SoundCloud MP3 URLs through /__folia_source_media.
        const proxiedBc = resolveAndroidProgressiveAudioSrc(bandcampMp3, true);
        expect(proxiedBc).toBe(buildAndroidSourceMediaProxyUrl(bandcampMp3));
        expect(resolveAndroidProgressiveAudioSrc(soundcloudMp3, true)).toBe(buildAndroidSourceMediaProxyUrl(soundcloudMp3));

        // Idempotent on already-proxied URLs, leaves HLS to hls.js, and leaves non-Android untouched.
        expect(resolveAndroidProgressiveAudioSrc(proxiedBc, true)).toBe(proxiedBc);
        expect(resolveAndroidProgressiveAudioSrc(soundcloudHls, true)).toBe(soundcloudHls);
        expect(resolveAndroidProgressiveAudioSrc(bandcampMp3, false)).toBe(bandcampMp3);

        // Deck logical source matching works seamlessly with data-folia-proxy-src and proxied src attribute.
        const audio = createFakeAudioElement();
        audio.setAttribute('src', proxiedBc);
        audio.setAttribute(PROXY_DECK_SRC_ATTR, bandcampMp3);
        expect(getEffectiveDeckSource(audio)).toBe(bandcampMp3);
        expect(deckMatchesAudioSrc(audio, bandcampMp3)).toBe(true);

        // Even without the data attribute, comparing against the proxied src attribute still matches.
        audio.removeAttribute(PROXY_DECK_SRC_ATTR);
        expect(deckMatchesAudioSrc(audio, bandcampMp3)).toBe(true);
    });

    it('bypasses same-URL reuse short-circuit when syncHlsDeckElement receives forceReload: true', () => {
        const audio = createFakeAudioElement();
        const { HlsClass, instances } = createMockHlsClass(true);
        const onManifestParsed = vi.fn();
        const hlsUrl = 'https://cf-hls-media.sndcdn.com/playlist/77/playlist.m3u8';

        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            hlsUrl,
            { onManifestParsed },
            { HlsClass, preferProxy: false },
        );
        expect(instances).toHaveLength(1);

        // Same URL without forceReload reuses the existing instance.
        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            hlsUrl,
            { onManifestParsed },
            { HlsClass, preferProxy: false },
        );
        expect(instances).toHaveLength(1);

        // Same URL with forceReload: true tears down the old instance and mounts a fresh one.
        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            hlsUrl,
            { onManifestParsed },
            { HlsClass, preferProxy: false, forceReload: true },
        );
        expect(instances[0].destroy).toHaveBeenCalledTimes(1);
        expect(instances).toHaveLength(2);

        instances[1].emit(HlsClass.Events.MANIFEST_PARSED);
        expect(onManifestParsed).toHaveBeenCalledTimes(1);
    });

    it('propagates reloadToken forceReload only to the active HLS deck without touching the inactive tail deck', async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        const deckA = createFakeAudioElement() as unknown as HTMLAudioElement;
        const deckB = createFakeAudioElement() as unknown as HTMLAudioElement;
        const syncSpy = vi.spyOn(hlsService, 'syncHlsDeckElement').mockImplementation((_el, _url, callbacks) => {
            callbacks?.onManifestParsed?.();
            return { active: true, mode: 'hls-mse', proxied: false };
        });
        const destroySpy = vi.spyOn(hlsService, 'destroyHlsDeckElement').mockImplementation(() => undefined);

        const urlA = 'https://cf-hls-media.sndcdn.com/playlist/tail/playlist.m3u8';
        const urlB = 'https://cf-hls-media.sndcdn.com/playlist/active/playlist.m3u8';

        let lastRevision = -1;
        function Probe({ activeDeck, reloadToken }: { activeDeck: 'A' | 'B'; reloadToken: number }) {
            const { hlsReadyRevision } = useHlsPlaybackDecks({
                deckAElement: deckA,
                deckBElement: deckB,
                deckASrc: urlA,
                deckBSrc: urlB,
                activeDeck,
                reloadToken,
            });
            lastRevision = hlsReadyRevision;
            return null;
        }

        const root: Root = createRoot(document.createElement('div'));
        try {
            await act(async () => {
                root.render(React.createElement(Probe, { activeDeck: 'B', reloadToken: 0 }));
            });
            expect(syncSpy).toHaveBeenCalledTimes(2);
            const revisionAfterMount = lastRevision;

            syncSpy.mockClear();
            // Bumping reloadToken while deck B is active must force-reload ONLY deck B and leave tail deck A untouched.
            await act(async () => {
                root.render(React.createElement(Probe, { activeDeck: 'B', reloadToken: 1 }));
            });
            expect(syncSpy).toHaveBeenCalledTimes(1);
            expect(syncSpy).toHaveBeenCalledWith(
                deckB,
                urlB,
                expect.any(Object),
                { forceReload: true },
            );
            expect(lastRevision).toBeGreaterThan(revisionAfterMount);

            syncSpy.mockClear();
            // Switching activeDeck without changing reloadToken must not spuriously reload either deck.
            await act(async () => {
                root.render(React.createElement(Probe, { activeDeck: 'A', reloadToken: 1 }));
            });
            expect(syncSpy).not.toHaveBeenCalled();
        } finally {
            act(() => root.unmount());
            syncSpy.mockRestore();
            destroySpy.mockRestore();
        }
    });

    it('captures currentTime and httpStatus before destroyHlsDeckElement resets the audio element on fatal error', () => {
        const audio = createFakeAudioElement();
        const { HlsClass, instances } = createMockHlsClass(true);
        const onFatalError = vi.fn();
        const hlsUrl = 'https://cf-hls-media.sndcdn.com/playlist/101/playlist.m3u8';

        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            hlsUrl,
            { onFatalError },
            { HlsClass, preferProxy: true, allowProxyFallback: false },
        );

        audio.currentTime = 87.25;
        instances[0].emit(HlsClass.Events.ERROR, {
            type: HlsClass.ErrorTypes.NETWORK_ERROR,
            details: 'fragLoadError',
            fatal: true,
            response: { code: 503, text: 'Service Unavailable' },
        });

        // destroyHlsDeckElement cleared src and reset currentTime to 0, but callback got pre-teardown breakpoint and HTTP status.
        expect(audio.currentTime).toBe(0);
        expect(audio.getAttribute('src')).toBeNull();
        expect(onFatalError).toHaveBeenCalledWith({
            type: 'networkError',
            details: 'fragLoadError',
            fatal: true,
            resumeTimeSec: 87.25,
            httpStatus: 503,
        });
    });

    it('omits non-positive/non-finite currentTime and zero/invalid httpStatus from fatal error detail', () => {
        const audio = createFakeAudioElement();
        const { HlsClass, instances } = createMockHlsClass(true);
        const onFatalError = vi.fn();

        syncHlsDeckElement(
            audio as unknown as HTMLAudioElement,
            'https://cf-hls-media.sndcdn.com/playlist/102/playlist.m3u8',
            { onFatalError },
            { HlsClass, preferProxy: true, allowProxyFallback: false },
        );

        audio.currentTime = Number.NaN;
        instances[0].emit(HlsClass.Events.ERROR, {
            type: HlsClass.ErrorTypes.NETWORK_ERROR,
            details: 'fragLoadError',
            fatal: true,
            response: { code: 0, text: '' },
        });

        expect(onFatalError).toHaveBeenCalledWith({
            type: 'networkError',
            details: 'fragLoadError',
            fatal: true,
        });
    });

    it('forwards structured HlsFatalErrorDetail from both decks to onActiveDeckFatalError in useHlsPlaybackDecks', async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        const deckA = createFakeAudioElement() as unknown as HTMLAudioElement;
        const deckB = createFakeAudioElement() as unknown as HTMLAudioElement;
        const capturedCallbacks = new Map<HTMLAudioElement, hlsService.HlsPlaybackCallbacks>();
        const syncSpy = vi.spyOn(hlsService, 'syncHlsDeckElement').mockImplementation((el, _url, callbacks) => {
            if (el && callbacks) capturedCallbacks.set(el, callbacks);
            return { active: true, mode: 'hls-mse', proxied: true };
        });
        const destroySpy = vi.spyOn(hlsService, 'destroyHlsDeckElement').mockImplementation(() => undefined);
        const onActiveDeckFatalError = vi.fn();

        const urlA = 'https://cf-hls-media.sndcdn.com/playlist/a/playlist.m3u8';
        const urlB = 'https://cf-hls-media.sndcdn.com/playlist/b/playlist.m3u8';

        function Probe() {
            useHlsPlaybackDecks({
                deckAElement: deckA,
                deckBElement: deckB,
                deckASrc: urlA,
                deckBSrc: urlB,
                activeDeck: 'A',
                onActiveDeckFatalError,
            });
            return null;
        }

        const root: Root = createRoot(document.createElement('div'));
        try {
            await act(async () => {
                root.render(React.createElement(Probe));
            });

            const detailA: hlsService.HlsFatalErrorDetail = {
                type: 'networkError',
                details: 'fragLoadError',
                fatal: true,
                resumeTimeSec: 63.5,
            };
            const detailB: hlsService.HlsFatalErrorDetail = {
                type: 'networkError',
                details: 'manifestLoadError',
                fatal: true,
                resumeTimeSec: 12.2,
                httpStatus: 502,
            };

            capturedCallbacks.get(deckA)?.onFatalError?.(detailA);
            capturedCallbacks.get(deckB)?.onFatalError?.(detailB);

            expect(onActiveDeckFatalError).toHaveBeenNthCalledWith(1, deckA, urlA, detailA);
            expect(onActiveDeckFatalError).toHaveBeenNthCalledWith(2, deckB, urlB, detailB);
        } finally {
            act(() => root.unmount());
            syncSpy.mockRestore();
            destroySpy.mockRestore();
        }
    });
});
