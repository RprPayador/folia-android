import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceErrorCode } from '../../../src/mods/folium/sources/contract';
import { describeAuthContract, expectFoliumSourceError } from './sourceContractHelpers';
import {
    SOUNDCLOUD_LIKES_COLLECTION_ID,
    buildSoundCloudSystemPlaylistId,
    createSource,
    curateSoundCloudSelectionSections,
    disposeSource,
    extractSoundCloudBundleUrls,
    extractSoundCloudClientIdFromJs,
    extractSoundCloudNumericId,
    extractSoundCloudSystemPlaylistUrn,
    parseSoundCloudMixedSelections,
    parseSoundCloudSystemPlaylist,
    peekCachedSoundCloudClientId,
    rankSoundCloudSelectionSections,
    rankSoundCloudTranscodings,
    resetSoundCloudClientIdCache,
    selectSoundCloudTranscoding,
    soundcloudCovers,
    type SoundCloudProxyRequest,
    type SoundCloudProxyResponse,
    type SoundCloudSourceEnv,
    type SoundCloudTransport,
} from '../../../sources/soundcloud/core';

// Unit tests for SoundCloud Folium 2 source: runtime client_id extraction/cache/401 refresh,
// progressive + HLS + Go+ SNIP transcoding selection, Likes/Playlists/Albums/Stream parsing, and covers.

const createMockEnv = (transport: SoundCloudTransport): SoundCloudSourceEnv => ({
    modId: 'soundcloud',
    text: (key, params) => ({ i18nKey: `folium-mod/soundcloud:${key}`, ...(params ? { params } : {}) }),
    translate: (key, params) => {
        if (key === 'library.likes') return '喜欢的曲目';
        if (key === 'library.likesDesc') return '你在 SoundCloud 收藏的曲目';
        if (key === 'explore.repost') return `${params?.user ?? ''} 转发`;
        if (key === 'explore.posted') return `${params?.user ?? ''} 发布`;
        return key;
    },
    error: (code: FoliumSourceErrorCode, message: string, details?: { httpStatus?: number }) => {
        const err = new Error(message) as Error & { code: FoliumSourceErrorCode; httpStatus?: number };
        err.code = code;
        err.httpStatus = details?.httpStatus;
        return err;
    },
    isPureMusicText: () => false,
    pageStore: () => ({
        get: () => null,
        set: () => undefined,
        keys: () => [],
    }),
    transport,
});

const okJson = (body: unknown): SoundCloudProxyResponse => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    bodyText: JSON.stringify(body),
    contentType: 'application/json',
});

const okText = (bodyText: string, contentType = 'text/html'): SoundCloudProxyResponse => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    bodyText,
    contentType,
});

const makeTrack = (overrides: Record<string, unknown> = {}) => ({
    id: 100001,
    title: 'Midnight Echo',
    duration: 210_000,
    full_duration: 210_000,
    policy: 'ALLOW',
    permalink_url: 'https://soundcloud.com/nocturne/midnight-echo',
    artwork_url: 'https://i1.sndcdn.com/artworks-000100001-abcdef-large.jpg',
    track_authorization: 'ta_mock_valid_1',
    user: { id: 7001, username: 'Nocturne Lab', avatar_url: 'https://i1.sndcdn.com/avatars-7001-large.jpg' },
    media: {
        transcodings: [
            {
                url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:100001/prog/progressive',
                format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                snipped: false,
            },
            {
                url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:100001/hls-mp3/hls',
                format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                snipped: false,
            },
        ],
    },
    ...overrides,
});

describe('SoundCloud client_id extraction, caching, and 401 refresh', () => {
    beforeEach(() => {
        resetSoundCloudClientIdCache();
    });

    afterEach(() => {
        disposeSource();
    });

    it('extracts bundle URLs in reverse order and discovers client_id from JS bundle text', () => {
        const html = `
            <html><body>
            <script src="https://a-v2.sndcdn.com/assets/0-boot.js"></script>
            <script src="https://a-v2.sndcdn.com/assets/49-app.js"></script>
            </body></html>
        `;
        const urls = extractSoundCloudBundleUrls(html);
        expect(urls).toEqual([
            'https://a-v2.sndcdn.com/assets/49-app.js',
            'https://a-v2.sndcdn.com/assets/0-boot.js',
        ]);

        const bundle = 'window.__cfg={client_id:"MockRuntimeClientId1234567890ab",locale:"en"};';
        expect(extractSoundCloudClientIdFromJs(bundle)).toBe('MockRuntimeClientId1234567890ab');
    });

    it('caches discovered client_id, refreshes once on 401/403, and never loops infinitely', async () => {
        let bundleVersion = 1;
        let searchCalls = 0;

        const request = vi.fn(async (input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse> => {
            if (input.url === 'https://soundcloud.com/') {
                return okText(`<script src="https://a-v2.sndcdn.com/assets/app-v${bundleVersion}.js"></script>`);
            }
            if (input.url.includes('a-v2.sndcdn.com/assets/app-v1.js')) {
                return okText('const cfg={client_id:"ExpiredClientIdValue111111111111"};', 'application/javascript');
            }
            if (input.url.includes('a-v2.sndcdn.com/assets/app-v2.js')) {
                return okText('const cfg={client_id:"RefreshedClientIdVal222222222222"};', 'application/javascript');
            }
            if (input.url.includes('/search/tracks')) {
                searchCalls += 1;
                const parsed = new URL(input.url);
                const cid = parsed.searchParams.get('client_id');
                if (cid === 'ExpiredClientIdValue111111111111') {
                    bundleVersion = 2;
                    return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                }
                return okJson({ collection: [makeTrack()], total_results: 1, next_href: null });
            }
            if (input.url.includes('/search/albums')) {
                // Always return 403 to verify retry cap (max 1 refresh retry = 2 total calls).
                return { ok: false, status: 403, statusText: 'Forbidden', bodyText: '' };
            }
            return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
        });

        const transport: SoundCloudTransport = {
            request,
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const res = await source.capabilities['search@1']!.searchSongs('midnight', 20, 0);
        expect(res.items).toHaveLength(1);
        expect(searchCalls).toBe(2);
        expect(peekCachedSoundCloudClientId()).toBe('RefreshedClientIdVal222222222222');

        // Second search reuses cached client_id without re-fetching homepage HTML.
        const htmlFetchesBefore = request.mock.calls.filter(([arg]) => arg.url === 'https://soundcloud.com/').length;
        await source.capabilities['search@1']!.searchSongs('midnight', 20, 0);
        const htmlFetchesAfter = request.mock.calls.filter(([arg]) => arg.url === 'https://soundcloud.com/').length;
        expect(htmlFetchesAfter).toBe(htmlFetchesBefore);

        // Persistent 403 stops after exactly 1 retry instead of looping infinitely.
        const albumCallsBefore = request.mock.calls.filter(([arg]) => arg.url.includes('/search/albums')).length;
        await expect(source.capabilities['search@1']!.searchAlbums!('locked', 10, 0)).rejects.toThrow();
        const albumCallsAfter = request.mock.calls.filter(([arg]) => arg.url.includes('/search/albums')).length;
        expect(albumCallsAfter - albumCallsBefore).toBe(2);
    });

    it('probes JS bundles with bounded concurrency (<=3), explicit timeoutMs, and stops scheduling after first hit', async () => {
        vi.useFakeTimers();
        try {
            // HTML order is reversed by extractSoundCloudBundleUrls, so bundle-1 is probed first and bundle-10 last.
            const html = Array.from({ length: 10 }, (_, idx) => (
                `<script src="https://a-v2.sndcdn.com/assets/bundle-${10 - idx}.js"></script>`
            )).join('\n');

            let activeBundles = 0;
            let maxConcurrentBundles = 0;
            const requestedBundles: string[] = [];
            const observedTimeouts: Array<{ url: string; timeoutMs: number | undefined }> = [];

            const request = vi.fn(async (input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse> => {
                if (input.url === 'https://soundcloud.com/') {
                    observedTimeouts.push({ url: input.url, timeoutMs: input.timeoutMs });
                    return okText(html);
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/bundle-')) {
                    observedTimeouts.push({ url: input.url, timeoutMs: input.timeoutMs });
                    requestedBundles.push(input.url);
                    activeBundles += 1;
                    maxConcurrentBundles = Math.max(maxConcurrentBundles, activeBundles);
                    await new Promise<void>(resolve => {
                        setTimeout(resolve, 100);
                    });
                    activeBundles -= 1;
                    if (input.url.endsWith('/bundle-7.js')) {
                        return okText('const cfg={client_id:"ConcurrentProbeClientId777777777"};', 'application/javascript');
                    }
                    return okText('console.log("no token here");', 'application/javascript');
                }
                if (input.url.includes('/search/tracks')) {
                    return okJson({ collection: [makeTrack()], total_results: 1, next_href: null });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            });

            const transport: SoundCloudTransport = {
                request,
                getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
                saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            };

            const source = createSource(createMockEnv(transport));
            const startedAt = Date.now();
            const searchPromise = source.capabilities['search@1']!.searchSongs('midnight', 10, 0);

            // 7th bundle resolves in wave 3 (300ms) instead of 700ms serial.
            await vi.advanceTimersByTimeAsync(350);
            const res = await searchPromise;
            const elapsedMs = Date.now() - startedAt;

            expect(res.items).toHaveLength(1);
            expect(peekCachedSoundCloudClientId()).toBe('ConcurrentProbeClientId777777777');
            expect(maxConcurrentBundles).toBeGreaterThan(1);
            expect(maxConcurrentBundles).toBeLessThanOrEqual(3);
            expect(elapsedMs).toBeLessThan(500);
            // Early stop: trailing unstarted bundle-10 is never requested after bundle-7 hits.
            expect(requestedBundles).not.toContain('https://a-v2.sndcdn.com/assets/bundle-10.js');
            // Homepage and every probed bundle explicitly specify bounded timeoutMs (< 30000ms default).
            expect(observedTimeouts.length).toBeGreaterThanOrEqual(8);
            for (const entry of observedTimeouts) {
                expect(entry.timeoutMs).toBeTypeOf('number');
                expect(entry.timeoutMs!).toBeGreaterThan(0);
                expect(entry.timeoutMs!).toBeLessThan(30_000);
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('tolerates hung/failed bundles without blocking discovery and times out if all bundles hang', async () => {
        vi.useFakeTimers();
        try {
            const html = [
                '<script src="https://a-v2.sndcdn.com/assets/bundle-6.js"></script>',
                '<script src="https://a-v2.sndcdn.com/assets/bundle-5.js"></script>',
                '<script src="https://a-v2.sndcdn.com/assets/bundle-4.js"></script>',
                '<script src="https://a-v2.sndcdn.com/assets/bundle-3.js"></script>',
                '<script src="https://a-v2.sndcdn.com/assets/bundle-2.js"></script>',
                '<script src="https://a-v2.sndcdn.com/assets/bundle-1.js"></script>',
            ].join('\n');

            const requestedBundles: string[] = [];
            const request = vi.fn(async (input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse> => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText(html);
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/bundle-')) {
                    requestedBundles.push(input.url);
                    if (input.url.endsWith('/bundle-1.js')) {
                        // Simulate a hung CDN script that never resolves on its own.
                        return await new Promise<SoundCloudProxyResponse>(() => undefined);
                    }
                    if (input.url.endsWith('/bundle-2.js')) {
                        return { ok: false, status: 500, statusText: 'Internal Server Error', bodyText: '' };
                    }
                    if (input.url.endsWith('/bundle-3.js')) {
                        throw new Error('ECONNRESET');
                    }
                    if (input.url.endsWith('/bundle-4.js')) {
                        await new Promise<void>(resolve => {
                            setTimeout(resolve, 40);
                        });
                        return okText('window.__sc={client_id:"RecoveredAfterTimeoutId44444444"};', 'application/javascript');
                    }
                    await new Promise<void>(resolve => {
                        setTimeout(resolve, 60);
                    });
                    return okText('console.log("unused");', 'application/javascript');
                }
                if (input.url.includes('/search/tracks')) {
                    return okJson({ collection: [makeTrack()], total_results: 1, next_href: null });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            });

            const transport: SoundCloudTransport = {
                request,
                getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
                saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            };

            const source = createSource(createMockEnv(transport));
            const searchPromise = source.capabilities['search@1']!.searchSongs('midnight', 10, 0);

            // Resolves promptly once bundle-4 succeeds, without waiting for hung bundle-1's 8000ms timeout.
            await vi.advanceTimersByTimeAsync(100);
            const res = await searchPromise;
            expect(res.items).toHaveLength(1);
            expect(peekCachedSoundCloudClientId()).toBe('RecoveredAfterTimeoutId44444444');
            expect(requestedBundles).not.toContain('https://a-v2.sndcdn.com/assets/bundle-6.js');

            // Advance past hung bundle-1 timeout so timers drain cleanly.
            await vi.advanceTimersByTimeAsync(8_500);

            // When all bundles hang, discovery fails after bounded timeout instead of hanging indefinitely.
            resetSoundCloudClientIdCache();
            const hungTransport: SoundCloudTransport = {
                request: vi.fn(async (input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse> => {
                    if (input.url === 'https://soundcloud.com/') {
                        return okText('<script src="https://a-v2.sndcdn.com/assets/hung-1.js"></script>');
                    }
                    return await new Promise<SoundCloudProxyResponse>(() => undefined);
                }),
                getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
                saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            };

            const hungSource = createSource(createMockEnv(hungTransport));
            const failedSearch = hungSource.capabilities['search@1']!.searchSongs('midnight', 10, 0);
            const rejectionAssertion = expect(failedSearch).rejects.toThrow();
            await vi.advanceTimersByTimeAsync(8_500);
            await rejectionAssertion;
        } finally {
            vi.useRealTimers();
        }
    });

    it('coalesces concurrent 401/403 refresh requests into a single homepage and bundle scan', async () => {
        let bundleVersion = 1;
        let homepageFetches = 0;
        let bundleFetches = 0;
        let rejectStale = false;
        let markRefreshStarted!: () => void;
        const refreshStarted = new Promise<void>(resolve => {
            markRefreshStarted = resolve;
        });
        let releaseRefreshHomepage!: () => void;
        const refreshHomepageGate = new Promise<void>(resolve => {
            releaseRefreshHomepage = resolve;
        });

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse> => {
                if (input.url === 'https://soundcloud.com/') {
                    homepageFetches += 1;
                    if (bundleVersion === 2) {
                        markRefreshStarted();
                        await refreshHomepageGate;
                    }
                    return okText(`<script src="https://a-v2.sndcdn.com/assets/app-v${bundleVersion}.js"></script>`);
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/app-v1.js')) {
                    bundleFetches += 1;
                    return okText('const cfg={client_id:"StaleConcurrentClientId11111111"};', 'application/javascript');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/app-v2.js')) {
                    bundleFetches += 1;
                    return okText('const cfg={client_id:"FreshConcurrentClientId22222222"};', 'application/javascript');
                }
                if (input.url.includes('/search/tracks') || input.url.includes('/search/albums')) {
                    const cid = new URL(input.url).searchParams.get('client_id');
                    if (rejectStale && cid === 'StaleConcurrentClientId11111111') {
                        bundleVersion = 2;
                        return { ok: false, status: 403, statusText: 'Forbidden', bodyText: '' };
                    }
                    if (input.url.includes('/search/tracks')) {
                        return okJson({ collection: [makeTrack()], total_results: 1, next_href: null });
                    }
                    return okJson({ collection: [], total_results: 0, next_href: null });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        // Warm cache with v1 token.
        await source.capabilities['search@1']!.searchSongs('warm', 5, 0);
        expect(homepageFetches).toBe(1);
        expect(bundleFetches).toBe(1);

        // Rotate token on server and trigger two concurrent API calls that both fail with 403.
        rejectStale = true;
        const concurrentPromise = Promise.all([
            source.capabilities['search@1']!.searchSongs('midnight', 10, 0),
            source.capabilities['search@1']!.searchAlbums!('midnight', 10, 0),
        ]);
        await refreshStarted;
        releaseRefreshHomepage();

        const [songsRes, albumsRes] = await concurrentPromise;
        expect(songsRes.items).toHaveLength(1);
        expect(albumsRes.items).toEqual([]);
        // Only ONE additional homepage fetch + ONE additional bundle scan across both concurrent 403s.
        expect(homepageFetches).toBe(2);
        expect(bundleFetches).toBe(2);
        expect(peekCachedSoundCloudClientId()).toBe('FreshConcurrentClientId22222222');
    });
});

describe('SoundCloud transcoding selection & Go+ preview detection', () => {
    it('prefers full progressive MP3, falls back to HLS MP3 before Opus, and marks SNIP tracks as preview', () => {
        const both = selectSoundCloudTranscoding([
            { url: 'https://api-v2.soundcloud.com/media/1/hls-opus', protocol: 'hls', mimeType: 'audio/ogg; codecs="opus"', snipped: false },
            { url: 'https://api-v2.soundcloud.com/media/1/hls-mp3', protocol: 'hls', mimeType: 'audio/mpeg', snipped: false },
            { url: 'https://api-v2.soundcloud.com/media/1/prog', protocol: 'progressive', mimeType: 'audio/mpeg', snipped: false },
        ], 'ALLOW');
        expect(both?.transcoding.protocol).toBe('progressive');
        expect(both?.preview).toBe(false);

        const hlsOnly = selectSoundCloudTranscoding([
            { url: 'https://api-v2.soundcloud.com/media/2/hls-opus', protocol: 'hls', mimeType: 'audio/ogg; codecs="opus"', snipped: false },
            { url: 'https://api-v2.soundcloud.com/media/2/hls-mp3', protocol: 'hls', mimeType: 'audio/mpeg', snipped: false },
        ], 'ALLOW');
        expect(hlsOnly?.transcoding.protocol).toBe('hls');
        expect(hlsOnly?.transcoding.mimeType).toBe('audio/mpeg');
        expect(hlsOnly?.preview).toBe(false);

        const goPlusSnip = selectSoundCloudTranscoding([
            { url: 'https://api-v2.soundcloud.com/media/3/preview/hls', protocol: 'hls', mimeType: 'audio/mpeg', snipped: true },
        ], 'SNIP');
        expect(goPlusSnip?.transcoding.protocol).toBe('hls');
        expect(goPlusSnip?.preview).toBe(true);

        const blocked = selectSoundCloudTranscoding([
            { url: 'https://api-v2.soundcloud.com/media/4/prog', protocol: 'progressive', mimeType: 'audio/mpeg', snipped: false },
        ], 'BLOCK');
        expect(blocked).toBeNull();
    });

    it('resolves progressive, HLS .m3u8, and Go+ preview playback streams cleanly', async () => {
        const hlsOnlyTrack = makeTrack({
            id: 200002,
            title: 'HLS Horizon',
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:200002/hls-mp3/hls',
                        format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                        snipped: false,
                    },
                ],
            },
        });
        const goPlusTrack = makeTrack({
            id: 200003,
            title: 'Go+ Exclusive Cut',
            policy: 'SNIP',
            duration: 30_000,
            full_duration: 245_000,
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:200003/preview/hls',
                        format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                        snipped: true,
                    },
                ],
            },
        });

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"ValidMockClientId9876543210abcd"');
                }
                if (input.url.includes('/tracks/200002')) return okJson(hlsOnlyTrack);
                if (input.url.includes('/tracks/200003')) return okJson(goPlusTrack);
                if (input.url.includes('/media/soundcloud:tracks:200002/hls-mp3/hls')) {
                    return okJson({ url: 'https://cf-hls-media.sndcdn.com/playlist/200002/playlist.m3u8?Policy=abc' });
                }
                if (input.url.includes('/media/soundcloud:tracks:200003/preview/hls')) {
                    return okJson({ url: 'https://cf-hls-media.sndcdn.com/playlist/200003/preview.m3u8?Policy=def' });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const parsedHls = (await source.capabilities['songs@1']!.getSong('sc:t:200002'))!;
        const hlsAudio = await source.capabilities['playback.audio@1']!.getAudioSource(parsedHls, 'standard');
        expect(hlsAudio?.url).toBe('https://cf-hls-media.sndcdn.com/playlist/200002/playlist.m3u8?Policy=abc');
        expect(hlsAudio?.preview).toBe(false);

        const parsedGoPlus = (await source.capabilities['songs@1']!.getSong('sc:t:200003'))!;
        expect(source.capabilities['songs@1']!.getAvailability!(parsedGoPlus)).toMatchObject({
            state: 'unknown',
            reason: 'restricted',
        });
        const goPlusAudio = await source.capabilities['playback.audio@1']!.getAudioSource(parsedGoPlus, 'standard');
        expect(goPlusAudio?.url).toContain('preview.m3u8');
        expect(goPlusAudio?.preview).toBe(true);

        // Lyrics safely return null.
        expect(await source.capabilities['lyrics@1']!.getLyrics(parsedHls)).toBeNull();
    });
});

describe('SoundCloud authenticated library (Likes / Playlists / Albums) & Stream feed', () => {
    afterEach(() => {
        disposeSource();
    });

    it('loads /me, Likes virtual playlist, user playlists, albums, stub track hydration, and Stream feed', async () => {
        const likedTrack = makeTrack({ id: 300001, title: 'Liked Neon Drift' });
        const stubHydratedTrack = makeTrack({ id: 300002, title: 'Hydrated Second Track' });
        let authed = true;

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"AuthMockClientId1234567890abcdef"');
                }
                if (input.url.includes('/me/library/all')) {
                    return okJson({
                        collection: [
                            {
                                type: 'playlist',
                                playlist: {
                                    id: 5001,
                                    title: 'Late Night Dubs',
                                    is_album: false,
                                    track_count: 2,
                                    artwork_url: 'https://i1.sndcdn.com/artworks-5001-large.jpg',
                                    user: { id: 88, username: 'FoliaSC' },
                                },
                            },
                            {
                                type: 'playlist-like',
                                playlist: {
                                    id: 5002,
                                    title: 'Analog Horizons LP',
                                    is_album: true,
                                    track_count: 8,
                                    artwork_url: 'https://i1.sndcdn.com/artworks-5002-large.jpg',
                                    user: { id: 91, username: 'Synth Collective' },
                                },
                            },
                        ],
                    });
                }
                if (input.url.includes('/me')) {
                    return okJson({
                        id: 88,
                        username: 'FoliaSC',
                        full_name: 'Folia Listener',
                        avatar_url: 'https://i1.sndcdn.com/avatars-88-large.jpg',
                        likes_count: 14,
                        playlist_count: 2,
                    });
                }
                if (input.url.includes('/users/88/track_likes')) {
                    return okJson({
                        collection: [{ created_at: '2026-12-01T00:00:00Z', track: likedTrack }],
                        next_href: null,
                    });
                }
                if (input.url.includes('/playlists/5001')) {
                    return okJson({
                        id: 5001,
                        title: 'Late Night Dubs',
                        is_album: false,
                        track_count: 2,
                        user: { id: 88, username: 'FoliaSC' },
                        tracks: [likedTrack, { id: 300002 }],
                    });
                }
                if (input.url.includes('/tracks?ids=300002')) {
                    return okJson([stubHydratedTrack]);
                }
                if (input.url.includes('/stream')) {
                    return okJson({
                        collection: [
                            {
                                type: 'track-repost',
                                user: { id: 92, username: 'DJ Koto' },
                                track: likedTrack,
                            },
                            {
                                type: 'playlist',
                                user: { id: 91, username: 'Synth Collective' },
                                playlist: {
                                    id: 5002,
                                    title: 'Analog Horizons LP',
                                    tracks: [likedTrack, { id: 12345 }, stubHydratedTrack],
                                    is_album: true,
                                    track_count: 8,
                                    artwork_url: 'https://i1.sndcdn.com/artworks-5002-large.jpg',
                                    user: { id: 91, username: 'Synth Collective' },
                                },
                            },
                        ],
                        next_href: null,
                    });
                }
                if (input.url.includes('/mixed-selections')) {
                    return okJson({
                        collection: [
                            {
                                id: 'mix-1',
                                title: 'Daily Mixes',
                                items: {
                                    collection: [
                                        {
                                            id: 5099,
                                            title: 'Ambient Focus Mix',
                                            is_album: false,
                                            track_count: 20,
                                            user: { id: 1, username: 'SoundCloud' },
                                        },
                                    ],
                                },
                            },
                        ],
                    });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: authed, updatedAt: authed ? Date.now() : null })),
            saveCookie: vi.fn(async () => {
                authed = true;
                return { hasCookie: true, updatedAt: Date.now() };
            }),
            clearAuth: vi.fn(async () => {
                authed = false;
                return { hasCookie: false, updatedAt: null };
            }),
            openWebLogin: vi.fn(async () => {
                authed = true;
                return { status: 'authenticated' as const, hasCookie: true, updatedAt: Date.now() };
            }),
        };

        const source = createSource(createMockEnv(transport));
        const user = await source.capabilities['auth@1']!.getLoginStatus();
        expect(user).toMatchObject({ id: '88', nickname: 'Folia Listener' });

        // User playlists start with aggregated Likes card, followed by non-album playlists.
        const playlists = await source.capabilities['library@1']!.getUserPlaylists('88', 50, 0);
        expect(playlists.items.map(item => item.id)).toEqual([SOUNDCLOUD_LIKES_COLLECTION_ID, 'sc:p:5001']);
        expect(playlists.items[0].name).toBe('喜欢的曲目');
        expect(playlists.items[0].data?.collectionKind).toBe('likes');

        // User albums contain only `is_album: true` entries.
        const albums = await source.capabilities['library@1']!.getUserAlbums!('88', 50, 0);
        expect(albums.items.map(item => item.id)).toEqual(['sc:a:5002']);

        // Opening Likes returns liked tracks.
        const likesTracks = await source.capabilities['catalog@1']!.getPlaylistTracks!(SOUNDCLOUD_LIKES_COLLECTION_ID, 50, 0, playlists.items[0]);
        expect(likesTracks.items.map(track => track.title)).toEqual(['Liked Neon Drift']);

        // Opening a playlist hydrates stub tracks (`{ id: 300002 }`) via `/tracks?ids=...`.
        const plTracks = await source.capabilities['catalog@1']!.getPlaylistTracks!('sc:p:5001', 50, 0, playlists.items[1]);
        expect(plTracks.items.map(track => track.title)).toEqual(['Liked Neon Drift', 'Hydrated Second Track']);

        // Both authenticated endpoints contribute independently.
        const feed = await source.capabilities['explore@1']!.getFeed();
        expect(feed.sections.map(sec => sec.id)).toEqual(['sc-sel-mix', 'soundcloud-feed']);
        expect(feed.sections[1].items.map(item => item.kind)).toEqual(['song', 'song']);
        const item = feed.sections[1].items[0];
        if (item.kind !== 'song') throw new Error('expected activity song');
        expect(await source.capabilities['songs@1']!.getSong(item.song.id)).toEqual(item.song);
        expect(item.song).toMatchObject({ coverUrl: expect.any(String), artists: expect.any(Array), durationMs: expect.any(Number),
            data: { trackAuthorization: 'ta_mock_valid_1', transcodings: expect.any(Array) } });
        expect(feed.sections[0].title).toBe('Mix');
        expect(feed.sections[0].items).toHaveLength(1);
    });

    it('resizes SoundCloud artwork URLs and produces consistent cache identities', () => {
        const raw = new URL('https://i1.sndcdn.com/artworks-000123456-abcdef-large.jpg');
        expect(soundcloudCovers.sized(new URL(raw.href), 500)).toBe('https://i1.sndcdn.com/artworks-000123456-abcdef-t500x500.jpg');
        expect(soundcloudCovers.sized(new URL(raw.href), 240)).toBe('https://i1.sndcdn.com/artworks-000123456-abcdef-t300x300.jpg');
        expect(soundcloudCovers.identity(new URL(raw.href))).toBe(
            soundcloudCovers.identity(new URL('https://i1.sndcdn.com/artworks-000123456-abcdef-t500x500.jpg')),
        );
    });

    it('ranks audio/mp4 HLS above audio/mpegurl and falls back when a transcoding resolver returns 404', async () => {
        const ranked = rankSoundCloudTranscodings([
            { url: 'https://api-v2.soundcloud.com/media/1/abr/stream/hls', protocol: 'hls', mimeType: 'audio/mpegurl', snipped: false },
            { url: 'https://api-v2.soundcloud.com/media/1/aac/stream/hls', protocol: 'hls', mimeType: 'audio/mp4; codecs="mp4a.40.2"', snipped: false },
        ], 'ALLOW');
        expect(ranked.map(item => item.transcoding.mimeType)).toEqual([
            'audio/mp4; codecs="mp4a.40.2"',
            'audio/mpegurl',
        ]);

        const fallbackTrack = makeTrack({
            id: 2274228401,
            title: 'Fallback HLS Cut',
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:2274228401/dead/stream/hls',
                        format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                        snipped: false,
                    },
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:2274228401/aac/stream/hls',
                        format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' },
                        snipped: false,
                    },
                ],
            },
        });

        let requestedHomeUa = '';
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    requestedHomeUa = input.headers?.['User-Agent'] ?? '';
                    return okText('<script src="https://a-v2.sndcdn.com/assets/55-main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/55-main.js')) {
                    return okText('client_id:"DesktopClientId9876543210abcdef12"');
                }
                if (input.url.includes('/tracks/2274228401')) return okJson(fallbackTrack);
                if (input.url.includes('/dead/stream/hls')) {
                    return { ok: false, status: 404, statusText: 'Not Found', bodyText: '{}' };
                }
                if (input.url.includes('/aac/stream/hls')) {
                    return okJson({ url: 'https://playback.media-streaming.soundcloud.cloud/abc/aac_160k/playlist.m3u8?Policy=ok' });
                }
                if (input.url.includes('/charts?kind=trending')) {
                    return okJson({ collection: [{ track: fallbackTrack }] });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const feed = await source.capabilities['explore@1']!.getFeed();
        expect(requestedHomeUa).toContain('Windows NT');
        expect(feed.sections[0].id).toBe('soundcloud-discover');
        expect(feed.sections[0].items).toHaveLength(1);

        const audio = await source.capabilities['playback.audio@1']!.getAudioSource(
            { id: 'sc:t:2274228401', title: 'Fallback HLS Cut', artists: [{ id: '1', name: 'DJ', ref: false }] },
            'standard',
        );
        expect(audio?.url).toContain('https://playback.media-streaming.soundcloud.cloud/');
    });

    it('persists discovered client_id in pageStore with 6h TTL across cold starts and clears it on 401/403', async () => {
        const persisted = new Map<string, string>();
        let homeFetches = 0;
        let rejectFirstPersistedId = false;

        const makeEnv = (transport: SoundCloudTransport): SoundCloudSourceEnv => ({
            ...createMockEnv(transport),
            pageStore: () => ({
                get: (key: string) => persisted.get(key) ?? null,
                set: (key: string, value: string | null) => {
                    if (value === null) persisted.delete(key);
                    else persisted.set(key, value);
                },
                keys: () => Array.from(persisted.keys()),
            }),
        });

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    homeFetches += 1;
                    return okText('<script src="https://a-v2.sndcdn.com/assets/99-main.js"></script>');
                }
                if (input.url.includes('99-main.js')) {
                    const id = homeFetches === 1
                        ? 'PersistedClientIdValue1111111111'
                        : 'RefreshedClientIdValue2222222222';
                    return okText(`client_id:"${id}"`);
                }
                if (input.url.includes('/search/tracks')) {
                    const cid = new URL(input.url).searchParams.get('client_id');
                    if (rejectFirstPersistedId && cid === 'PersistedClientIdValue1111111111') {
                        return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                    }
                    return okJson({ collection: [makeTrack()], total_results: 1, next_href: null });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        // First cold start discovers and persists client_id.
        const firstSource = createSource(makeEnv(transport));
        await firstSource.capabilities['search@1']!.searchSongs('ambient', 10, 0);
        expect(homeFetches).toBe(1);
        expect(persisted.get('client_id_cache')).toContain('PersistedClientIdValue1111111111');

        // Simulated cold start (dispose + createSource) reuses persisted client_id without fetching homepage HTML.
        disposeSource();
        const secondSource = createSource(makeEnv(transport));
        await secondSource.capabilities['search@1']!.searchSongs('ambient', 10, 0);
        expect(homeFetches).toBe(1);

        // When SoundCloud returns 401, persisted cache is invalidated and replaced with the fresh client_id.
        rejectFirstPersistedId = true;
        await secondSource.capabilities['search@1']!.searchSongs('ambient', 10, 0);
        expect(homeFetches).toBe(2);
        expect(persisted.get('client_id_cache')).toContain('RefreshedClientIdValue2222222222');
    });

    it('declares standard + high audio quality levels and ranks AAC/HQ streams first when high quality is requested', () => {
        const transcodings = [
            { url: 'https://api-v2.soundcloud.com/media/1/mp3/progressive', protocol: 'progressive' as const, mimeType: 'audio/mpeg', snipped: false },
            { url: 'https://api-v2.soundcloud.com/media/1/aac_160k/hls', protocol: 'hls' as const, mimeType: 'audio/mp4; codecs="mp4a.40.2"', snipped: false },
        ];
        expect(rankSoundCloudTranscodings(transcodings, 'ALLOW', 'standard')[0].transcoding.protocol).toBe('progressive');
        expect(rankSoundCloudTranscodings(transcodings, 'ALLOW', 'high')[0].transcoding.mimeType).toContain('mp4');

        const dummyTransport: SoundCloudTransport = {
            request: vi.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found', bodyText: '' })),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };
        const source = createSource(createMockEnv(dummyTransport));
        expect(source.capabilities['playback.audio@1']?.audioQualityLevels).toEqual(['standard', 'high']);
    });

    it('falls back to anonymous client_id playback when a saved oauth_token is expired (HTTP 401)', async () => {
        const track = makeTrack({ id: 555777, title: 'Public Track With Expired Auth' });
        const request = vi.fn(async (input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse> => {
            if (input.url === 'https://soundcloud.com/') {
                return okText('<script src="https://a-v2.sndcdn.com/assets/app.js"></script>');
            }
            if (input.url.includes('a-v2.sndcdn.com/assets/app.js')) {
                return okText('client_id:"HealthyAnonClientId1234567890abc"');
            }
            // Simulate an expired oauth_token: any request with includeAuth=true fails with 401,
            // while anonymous requests with the same healthy client_id succeed.
            if (input.includeAuth) {
                return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
            }
            if (input.url.includes('/tracks/555777')) {
                return okJson(track);
            }
            if (input.url.includes('/prog/progressive')) {
                return okJson({ url: 'https://cf-media.sndcdn.com/public-stream.mp3?Policy=ok' });
            }
            return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
        });

        const transport: SoundCloudTransport = {
            request,
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() - 86_400_000 })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const audio = await source.capabilities['playback.audio@1']!.getAudioSource(
            { id: 'sc:t:555777', title: 'Public Track With Expired Auth', artists: [{ id: '1', name: 'DJ', ref: false }] },
            'standard',
        );
        expect(audio?.url).toBe('https://cf-media.sndcdn.com/public-stream.mp3?Policy=ok');
        // Should not have discarded the healthy client_id just because oauth_token expired.
        expect(request.mock.calls.filter(([arg]) => arg.url === 'https://soundcloud.com/')).toHaveLength(1);
    });
});

describe('SoundCloud system-playlists & multi-page mixed-selections recommendations', () => {
    afterEach(() => {
        disposeSource();
    });

    it('parses system-playlists (calculated_artwork_url, string URN), albums, playlists, tracks, and next_href without dropping items', () => {
        const embeddedFullTrack = makeTrack({
            id: 700001,
            title: 'Embedded Opener',
            artwork_url: 'https://i1.sndcdn.com/artworks-700001-large.jpg',
        });
        const standaloneTrack = makeTrack({
            id: 700099,
            title: 'Spotlight Single',
            user: { id: 7099, username: 'Solo Producer' },
        });

        const payload = {
            collection: [
                {
                    urn: 'soundcloud:selections:daily-drops',
                    id: 'soundcloud:selections:daily-drops',
                    title: 'Daily Drops',
                    items: {
                        collection: [
                            {
                                kind: 'system-playlist',
                                id: 'soundcloud:system-playlists:daily-drops:88',
                                urn: 'soundcloud:system-playlists:daily-drops:88',
                                title: '',
                                short_title: 'Daily Drops',
                                description: '',
                                short_description: 'Updated daily for you',
                                artwork_url: null,
                                calculated_artwork_url: 'https://i1.sndcdn.com/artworks-daily88-large.jpg',
                                is_public: false,
                                permalink_url: 'https://soundcloud.com/discover/sets/daily-drops:88',
                                query_urn: 'soundcloud:selections:q-daily',
                                made_for: { id: 88, username: 'FoliaSC' },
                                user: { id: 193, username: 'SoundCloud' },
                                tracks: [embeddedFullTrack, { id: 700002 }],
                            },
                        ],
                    },
                },
                {
                    urn: 'soundcloud:selections:albums-for-you',
                    title: 'Albums for you',
                    items: {
                        collection: [
                            {
                                kind: 'playlist',
                                id: 91001,
                                title: 'Midnight Tape LP',
                                is_album: true,
                                set_type: 'album',
                                track_count: 11,
                                artwork_url: 'https://i1.sndcdn.com/artworks-91001-large.jpg',
                                user: { id: 910, username: 'Tape Artist' },
                            },
                        ],
                    },
                },
                {
                    urn: 'soundcloud:selections:more-of-what-you-like',
                    title: 'More of what you like',
                    items: {
                        collection: [
                            {
                                kind: 'playlist',
                                id: 92002,
                                title: 'Deep Cuts Set',
                                is_album: false,
                                track_count: 18,
                                artwork_url: 'https://i1.sndcdn.com/artworks-92002-large.jpg',
                                user: { id: 920, username: 'Crate Digger' },
                            },
                            {
                                ...standaloneTrack,
                                kind: 'track',
                            },
                        ],
                    },
                },
            ],
            next_href: 'https://api-v2.soundcloud.com/mixed-selections?offset=20&limit=20&linked_partitioning=1',
        };

        const parsed = parseSoundCloudMixedSelections(JSON.stringify(payload));
        expect(parsed.nextHref).toBe('https://api-v2.soundcloud.com/mixed-selections?offset=20&limit=20&linked_partitioning=1');
        expect(parsed.sections).toHaveLength(3);

        // Daily Drops system-playlist parsed with sc:sp: ID, calculated_artwork_url upgraded to t500x500, and stub track tracked.
        const dailyItem = parsed.sections[0].items[0];
        expect(dailyItem.kind).toBe('collection');
        if (dailyItem.kind === 'collection') {
            expect(dailyItem.collection.id).toBe(buildSoundCloudSystemPlaylistId('soundcloud:system-playlists:daily-drops:88'));
            expect(dailyItem.collection.name).toBe('Daily Drops');
            expect(dailyItem.collection.description).toBe('Updated daily for you');
            expect(dailyItem.collection.coverUrl).toBe('https://i1.sndcdn.com/artworks-daily88-t500x500.jpg');
            expect(dailyItem.collection.trackCount).toBe(2);
            expect(dailyItem.collection.data).toMatchObject({
                isSystemPlaylist: true,
                systemPlaylistUrn: 'soundcloud:system-playlists:daily-drops:88',
                madeFor: 'FoliaSC',
                isPublic: false,
                queryUrn: 'soundcloud:selections:q-daily',
            });
            expect(dailyItem.subtitle).toBe('Updated daily for you');
            expect(extractSoundCloudNumericId(dailyItem.collection.id)).toBe('');
            expect(extractSoundCloudSystemPlaylistUrn(dailyItem.collection.id)).toBe('soundcloud:system-playlists:daily-drops:88');
        }

        const dailyDetail = parsed.playlistDetails.find(d => d.collection.id.includes('daily-drops:88'));
        expect(dailyDetail?.orderedTrackIds).toEqual(['700001', '700002']);
        expect(dailyDetail?.missingTrackIds).toEqual(['700002']);
        expect(dailyDetail?.tracks.map(t => t.id)).toEqual(['sc:t:700001']);

        // Albums for you preserves type: 'album' and artist subtitle.
        const albumItem = parsed.sections[1].items[0];
        expect(albumItem.kind).toBe('collection');
        if (albumItem.kind === 'collection') {
            expect(albumItem.collection.id).toBe('sc:a:91001');
            expect(albumItem.collection.type).toBe('album');
            expect(albumItem.subtitle).toBe('Tape Artist');
        }

        // More of what you like retains both regular playlist and wrapped single track.
        expect(parsed.sections[2].items).toHaveLength(2);
        const trackCard = parsed.sections[2].items[1];
        expect(trackCard.kind).toBe('collection');
        if (trackCard.kind === 'collection') {
            expect(trackCard.collection.id).toBe('sc:t:700099');
            expect(trackCard.collection.data?.itemType).toBe('track');
            expect(trackCard.subtitle).toBe('Solo Producer');
        }

        // Direct system-playlist cover fallback chain: first track cover -> user avatar when artwork_url & calculated_artwork_url are null.
        const fallbackCoverSp = parseSoundCloudSystemPlaylist({
            kind: 'system-playlist',
            urn: 'soundcloud:system-playlists:weekly:88',
            title: 'Weekly Wave',
            artwork_url: null,
            calculated_artwork_url: null,
            tracks: [embeddedFullTrack],
            user: { id: 193, username: 'SoundCloud', avatar_url: 'https://i1.sndcdn.com/avatars-193-large.jpg' },
        });
        expect(fallbackCoverSp?.collection.coverUrl).toBe('https://i1.sndcdn.com/artworks-700001-t500x500.jpg');
    });

    it('groups five curated categories and exposes the paginated authenticated song feed', async () => {
        const makeSysPl = (urn: string, title: string, trackIds: number[]) => ({
            kind: 'system-playlist',
            id: urn,
            urn,
            title,
            description: `${title} description`,
            artwork_url: null,
            calculated_artwork_url: `https://i1.sndcdn.com/artworks-${title.toLowerCase().replace(/\s+/g, '-')}-large.jpg`,
            user: { id: 193, username: 'SoundCloud' },
            tracks: trackIds.map(id => ({ id })),
        });

        let authed = true;
        const requestedUrls: string[] = [];
        let failedPath = '';

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                requestedUrls.push(input.url);
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"MixesMockClientId1234567890abcdef"');
                }
                const pathname = new URL(input.url).pathname;
                if (pathname === failedPath) return { ok: false, status: 503, statusText: 'Unavailable', bodyText: '' };
                if (pathname === '/me') {
                    return authed
                        ? okJson({ id: 88, username: 'ThisisOuroboros', full_name: 'Folia Listener', likes_count: 10, playlist_count: 3 })
                        : { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                }
                if (pathname === '/stream' && input.url.includes('page=2')) {
                    return okJson({ collection: [{ track: makeTrack({ id: 800003 }) }] });
                }
                if (input.url.includes('/stream')) {
                    return okJson({
                        collection: [{ type: 'track', user: { id: 10, username: 'DJ Stream' }, track: makeTrack({ id: 800001, title: 'Stream Drop' }) }],
                        next_href: 'https://api-v2.soundcloud.com/stream?page=2',
                    });
                }
                if (input.url.includes('/charts')) {
                    return okJson({
                        collection: [{ track: makeTrack({ id: 800002, title: 'Chart Hit' }) }],
                        next_href: null,
                    });
                }
                if (input.url.includes('/mixed-selections') && !input.url.includes('page=2')) {
                    if (!authed) {
                        return okJson({
                            collection: [
                                { urn: 'soundcloud:selections:buzzing', title: 'Artists to watch out for', items: { collection: [{ id: 601, title: 'Buzzing Set', is_album: false, user: { id: 1, username: 'SC' } }] } },
                                { urn: 'soundcloud:selections:curated', title: 'Curated by SoundCloud', items: { collection: [{ id: 602, title: 'Indie Gems', is_album: false, user: { id: 2, username: 'SC' } }] } },
                                { urn: 'soundcloud:selections:discover-with-stations', title: 'Discover with Stations', items: { collection: [{ id: 609, title: 'Ambient Station', is_album: false, user: { id: 9, username: 'SC' } }] } },
                                { urn: 'soundcloud:selections:mixed-public', title: 'Mix', items: { collection: [makeSysPl('soundcloud:system-playlists:personalized-tracks::public-mix', 'Public Ambient Mix', [810099])] } },
                            ],
                            next_href: null,
                        });
                    }
                    // Full 10 real-device sections across page 1 & page 2 (including duplicate Daily Drops in Mixed for ...).
                    return okJson({
                        collection: [
                            {
                                urn: 'soundcloud:selections:made-for-you',
                                title: 'Made for you',
                                items: {
                                    collection: [
                                        makeSysPl('soundcloud:system-playlists:weekly:88', 'Weekly Wave', [810030]),
                                        makeSysPl('soundcloud:system-playlists:daily-drops:88', 'Daily Drops', [810040]),
                                    ],
                                },
                            },
                            { urn: 'soundcloud:selections:recently-played', title: 'Recently Played', items: { collection: [{ id: 611, title: 'Recent Album', is_album: true, user: { id: 11, username: 'Recent' } }] } },
                            { urn: 'soundcloud:selections:more-of-what-you-like', title: 'More of what you like', items: { collection: [{ id: 604, title: 'Similar Vibes', is_album: false, user: { id: 4, username: 'Curator' } }] } },
                            { urn: 'soundcloud:selections:albums-for-you', title: 'Albums for you', items: { collection: [{ id: 603, title: 'Recommended LP', is_album: true, user: { id: 3, username: 'LP Artist' } }] } },
                            {
                                urn: 'soundcloud:selections:mixed-for-thisisouroboros',
                                title: 'Mixed for ThisisOuroboros',
                                items: {
                                    collection: [
                                        makeSysPl('soundcloud:system-playlists:daily-drops:88', 'Daily Drops', [810040]),
                                        makeSysPl('soundcloud:system-playlists:personalized-tracks::mix-1', 'Mix 1', [810010]),
                                        makeSysPl('soundcloud:system-playlists:personalized-tracks::mix-2', 'Mix 2', [810011]),
                                    ],
                                },
                            },
                        ],
                        next_href: 'https://api-v2.soundcloud.com/mixed-selections?limit=20&linked_partitioning=1&page=2',
                    });
                }
                if (input.url.includes('/mixed-selections') && input.url.includes('page=2')) {
                    return okJson({
                        collection: [
                            { urn: 'soundcloud:selections:liked-by', title: 'Liked By', items: { collection: [{ id: 612, title: 'Friend Likes', is_album: false, user: { id: 12, username: 'Friend' } }] } },
                            { urn: 'soundcloud:selections:discover-with-stations', title: 'Discover with Stations', items: { collection: [{ id: 613, title: 'Station Alpha', is_album: false, user: { id: 13, username: 'SC' } }] } },
                            { urn: 'soundcloud:selections:curated', title: 'Curated by SoundCloud', items: { collection: [{ id: 602, title: 'Indie Gems', is_album: false, user: { id: 2, username: 'SC' } }] } },
                            { urn: 'soundcloud:selections:play-it-back', title: 'Play it back', items: { collection: [{ id: 614, title: 'Throwback', is_album: false, user: { id: 14, username: 'SC' } }] } },
                            { urn: 'soundcloud:selections:your-discoveries', title: 'Your discoveries', items: { collection: [makeSysPl('soundcloud:system-playlists:discoveries:88', 'Discovery Mix', [810020])] } },
                        ],
                        next_href: null,
                    });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: authed, updatedAt: authed ? Date.now() : null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => {
                authed = false;
                return { hasCookie: false, updatedAt: null };
            }),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const authFeed = await source.capabilities['explore@1']!.getFeed();

        expect(requestedUrls.some(url => url.includes('/mixed-selections?limit=20&linked_partitioning=1'))).toBe(true);
        expect(requestedUrls.some(url => url.includes('page=2'))).toBe(true);
        expect(requestedUrls.some(url => url.includes('/stream?limit=25&linked_partitioning=1'))).toBe(true);

        expect(authFeed.sections.map(sec => ({ id: sec.id, title: sec.title }))).toEqual([
            { id: 'sc-sel-mix', title: 'Mix' },
            { id: 'sc-sel-albums-for-you', title: 'Albums for you' },
            { id: 'sc-sel-more-of-what-you-like', title: 'More of what you like' },
            { id: 'sc-sel-liked-by', title: 'Liked by' },
            { id: 'sc-sel-your-discoveries', title: 'Your discoveries' },
            { id: 'soundcloud-feed', title: { i18nKey: 'folium-mod/soundcloud:explore.streamFeed' } },
        ]);

        const cursor = authFeed.sections.find(section => section.id === 'soundcloud-feed')?.moreCursor;
        expect(cursor).toMatch(/^stream:/);
        const second = await source.capabilities['explore@1']!.getSectionItems!(cursor!);
        expect(second.items).toMatchObject([{ kind: 'song', song: { id: 'sc:t:800003' } }]);
        // Merged Mix puts Daily Drops & Weekly Wave FIRST, followed by Mixed for ... items, deduplicated by collection id.
        const mixNames = authFeed.sections[0].items.map(item => (item.kind === 'collection' ? item.collection.name : ''));
        expect(mixNames).toEqual(['Daily Drops', 'Weekly Wave', 'Mix 1', 'Mix 2']);

        // Explicitly assert "Discover with Stations" is NEVER misclassified as "Your discoveries".
        const stationsOnly = curateSoundCloudSelectionSections([
            {
                id: 'sc-sel-discover-with-stations',
                title: 'Discover with Stations',
                items: [{ kind: 'collection', collection: { id: 'sc:p:613', type: 'playlist', name: 'Station Alpha' } }],
            },
            {
                id: 'sc-sel-recently-played',
                title: 'Recently Played',
                items: [{ kind: 'collection', collection: { id: 'sc:sp:soundcloud:system-playlists:daily-drops:88', type: 'playlist', name: 'Daily Drops' } }],
            },
            {
                id: 'sc-sel-liked-by',
                title: 'Liked By',
                items: [{ kind: 'collection', collection: { id: 'sc:p:612', type: 'playlist', name: 'Friend Likes' } }],
            },
            {
                id: 'sc-sel-curated',
                title: 'Curated by SoundCloud',
                items: [{ kind: 'collection', collection: { id: 'sc:p:602', type: 'playlist', name: 'Indie Gems' } }],
            },
            {
                id: 'sc-sel-play-it-back',
                title: 'Play it back',
                items: [{ kind: 'collection', collection: { id: 'sc:p:614', type: 'playlist', name: 'Throwback' } }],
            },
        ]);
        expect(stationsOnly.map(section => section.id)).toEqual(['sc-sel-liked-by']);

        // Verify rankSoundCloudSelectionSections backwards-compatible alias merges Made for you into Mix.
        const containerRanked = rankSoundCloudSelectionSections([
            { id: 'sc-sel-other', title: 'Curated by SoundCloud', items: [{ kind: 'collection', collection: { id: 'sc:p:1', type: 'playlist', name: 'Ignored' } }] },
            {
                id: 'sc-sel-made',
                title: 'Made for you',
                items: [{
                    kind: 'collection',
                    collection: { id: 'sc:sp:soundcloud:system-playlists:daily-drops:88', type: 'playlist', name: 'Daily Drops' },
                }],
            },
        ]);
        expect(containerRanked.map(s => s.id)).toEqual(['sc-sel-mix']);

        failedPath = '/stream';
        const selectionsOnly = await source.capabilities['explore@1']!.getFeed();
        expect(selectionsOnly.sections.map(section => section.id)).toEqual(authFeed.sections.slice(0, -1).map(section => section.id));
        failedPath = '/mixed-selections';
        const feedOnly = await source.capabilities['explore@1']!.getFeed();
        expect(feedOnly.sections.map(section => section.id)).toEqual(['soundcloud-feed']);
        failedPath = '';
        // Anonymous feed keeps public Charts + whitelisted public Mix only, dropping unrelated misc sections.
        await source.capabilities['auth@1']!.logout!();
        const anonFeed = await source.capabilities['explore@1']!.getFeed();
        expect(anonFeed.sections.map(sec => sec.id)).toEqual([
            'soundcloud-discover',
            'sc-sel-mix',
        ]);
    });

    it('hydrates system-playlist tracks from cached selection stubs and from remote /system-playlists/:urn on cache miss, with playable audio', async () => {
        const trackA = makeTrack({
            id: 900001,
            title: 'Cached Embedded Cut',
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:900001/prog/progressive',
                        format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                        snipped: false,
                    },
                ],
            },
        });
        const trackB = makeTrack({
            id: 900002,
            title: 'Hydrated Stub Cut',
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:900002/prog/progressive',
                        format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                        snipped: false,
                    },
                ],
            },
        });
        const trackC = makeTrack({
            id: 900003,
            title: 'Remote Weekly Wave Cut',
            media: {
                transcodings: [
                    {
                        url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:900003/prog/progressive',
                        format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                        snipped: false,
                    },
                ],
            },
        });
        const trackD = makeTrack({
            id: 900004,
            title: 'Fallback Playlist Cut',
        });

        let systemPlaylistRemoteCalls = 0;
        let batchCalls = 0;

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"SysPlMockClientId1234567890abcdef"');
                }
                const pathname = new URL(input.url).pathname;
                if (pathname === '/me') {
                    return okJson({ id: 88, username: 'FoliaSC', full_name: 'Folia Listener', likes_count: 1, playlist_count: 1 });
                }
                if (input.url.includes('/stream')) {
                    return okJson({ collection: [], next_href: null });
                }
                if (input.url.includes('/mixed-selections')) {
                    return okJson({
                        collection: [
                            {
                                urn: 'soundcloud:selections:daily-drops',
                                title: 'Daily Drops',
                                items: {
                                    collection: [
                                        {
                                            kind: 'system-playlist',
                                            urn: 'soundcloud:system-playlists:daily-drops:88',
                                            id: 'soundcloud:system-playlists:daily-drops:88',
                                            title: 'Daily Drops',
                                            calculated_artwork_url: 'https://i1.sndcdn.com/artworks-daily-large.jpg',
                                            tracks: [trackA, { id: 900002 }],
                                            user: { id: 193, username: 'SoundCloud' },
                                        },
                                    ],
                                },
                            },
                        ],
                        next_href: null,
                    });
                }
                if (input.url.includes('/system-playlists/soundcloud%3Asystem-playlists%3Aweekly%3A88')) {
                    systemPlaylistRemoteCalls += 1;
                    return okJson({
                        kind: 'system-playlist',
                        urn: 'soundcloud:system-playlists:weekly:88',
                        id: 'soundcloud:system-playlists:weekly:88',
                        title: 'Weekly Wave',
                        short_description: 'Fresh picks every week',
                        artwork_url: null,
                        calculated_artwork_url: 'https://i1.sndcdn.com/artworks-weekly-large.jpg',
                        tracks: [{ id: 900003 }],
                        user: { id: 193, username: 'SoundCloud' },
                    });
                }
                if (input.url.includes('/system-playlists/soundcloud%3Asystem-playlists%3Alegacy-fallback')) {
                    return { ok: false, status: 404, statusText: 'Not Found', bodyText: '{}' };
                }
                if (input.url.includes('/playlists/soundcloud%3Asystem-playlists%3Alegacy-fallback?representation=full')) {
                    return okJson({
                        kind: 'system-playlist',
                        urn: 'soundcloud:system-playlists:legacy-fallback',
                        id: 'soundcloud:system-playlists:legacy-fallback',
                        title: 'Legacy Fallback Mix',
                        tracks: [trackD],
                        user: { id: 193, username: 'SoundCloud' },
                    });
                }
                if (input.url.includes('/tracks?ids=900002')) {
                    batchCalls += 1;
                    return okJson([trackB]);
                }
                if (input.url.includes('/tracks?ids=900003')) {
                    batchCalls += 1;
                    return okJson([trackC]);
                }
                if (input.url.includes('/tracks/900002')) {
                    return okJson(trackB);
                }
                if (input.url.includes('/media/soundcloud:tracks:900002/prog/progressive')) {
                    return okJson({ url: 'https://cf-media.sndcdn.com/hydrated-900002.mp3?Policy=ok' });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));

        // Load feed to populate cached selection details.
        const feed = await source.capabilities['explore@1']!.getFeed();
        const dailyCard = feed.sections[0].items[0];
        expect(dailyCard.kind).toBe('collection');
        const dailyCollection = dailyCard.kind === 'collection' ? dailyCard.collection : undefined;

        // Path A: Cached selection entry hydrates missing stub (900002) via /tracks?ids= without hitting /system-playlists/:urn.
        const [detailRes, tracksRes] = await Promise.all([
            source.capabilities['catalog@1']!.getPlaylistDetail!(dailyCollection!.id, dailyCollection),
            source.capabilities['catalog@1']!.getPlaylistTracks!(dailyCollection!.id, 50, 0, dailyCollection),
        ]);
        expect(detailRes?.name).toBe('Daily Drops');
        expect(detailRes?.trackCount).toBe(2);
        expect(tracksRes.items.map(t => t.title)).toEqual(['Cached Embedded Cut', 'Hydrated Stub Cut']);
        expect(systemPlaylistRemoteCalls).toBe(0);
        // Concurrent getPlaylistDetail + getPlaylistTracks coalesced into 1 batch call.
        expect(batchCalls).toBe(1);

        // Hydrated system-playlist track plays cleanly through playback.audio@1.
        const audio = await source.capabilities['playback.audio@1']!.getAudioSource(tracksRes.items[1], 'standard');
        expect(audio?.url).toBe('https://cf-media.sndcdn.com/hydrated-900002.mp3?Policy=ok');

        // Path B: Cache miss fetches /system-playlists/:urn remotely and hydrates stubs.
        const weeklyId = buildSoundCloudSystemPlaylistId('soundcloud:system-playlists:weekly:88');
        const weeklyDetail = await source.capabilities['catalog@1']!.getPlaylistDetail!(weeklyId);
        const weeklyTracks = await source.capabilities['catalog@1']!.getPlaylistTracks!(weeklyId, 50, 0);
        expect(weeklyDetail?.name).toBe('Weekly Wave');
        expect(weeklyDetail?.coverUrl).toBe('https://i1.sndcdn.com/artworks-weekly-t500x500.jpg');
        expect(weeklyTracks.items.map(t => t.title)).toEqual(['Remote Weekly Wave Cut']);
        expect(systemPlaylistRemoteCalls).toBe(1);

        // Fallback path when /system-playlists/:urn returns 404 -> falls back to /playlists/:urn?representation=full.
        const fallbackId = buildSoundCloudSystemPlaylistId('soundcloud:system-playlists:legacy-fallback');
        const fallbackTracks = await source.capabilities['catalog@1']!.getAlbumTracks!(fallbackId, 50, 0);
        expect(fallbackTracks.items.map(t => t.title)).toEqual(['Fallback Playlist Cut']);
    });
});

describe('SoundCloud playlist caching, inflight coalescing, and parallel batch hydration', () => {
    beforeEach(() => {
        resetSoundCloudClientIdCache();
    });

    afterEach(() => {
        vi.useRealTimers();
        disposeSource();
    });

    const createDeferred = <T>() => {
        let resolve!: (value: T) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    it('coalesces concurrent playlist/album detail and track requests and serves subsequent pages from TTL cache', async () => {
        vi.useFakeTimers();
        let playlistRequests = 0;
        let trackBatchRequests = 0;
        const playlistGate = createDeferred<void>();

        const fullTracks = Array.from({ length: 5 }, (_, index) => makeTrack({
            id: 500001 + index,
            title: `Track ${index + 1}`,
        }));
        const stubIds = [500006, 500007, 500008];
        const hydratedStubs = stubIds.map((id, index) => makeTrack({
            id,
            title: `Stub Track ${index + 1}`,
        }));

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"ValidMockClientId9876543210abcd"');
                }
                if (input.url.includes('/playlists/77001?representation=full')) {
                    playlistRequests += 1;
                    if (playlistRequests === 1) {
                        await playlistGate.promise;
                    }
                    return okJson({
                        id: 77001,
                        title: 'Deep Cuts',
                        track_count: fullTracks.length + stubIds.length,
                        tracks: [...fullTracks, ...stubIds.map(id => ({ id }))],
                        user: { id: 7001, username: 'Curator' },
                    });
                }
                if (input.url.includes('/tracks?ids=')) {
                    trackBatchRequests += 1;
                    return okJson(hydratedStubs);
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const catalog = source.capabilities['catalog@1']!;

        const concurrent = Promise.all([
            catalog.getPlaylistTracks!('sc:p:77001', 3, 0),
            catalog.getPlaylistDetail!('sc:p:77001'),
            catalog.getAlbumTracks!('sc:a:77001', 3, 0),
            catalog.getAlbumDetail!('sc:a:77001'),
        ]);
        await vi.waitFor(() => expect(playlistRequests).toBe(1));
        playlistGate.resolve();

        const [pTracks, pDetail, aTracks, aDetail] = await concurrent;
        expect(playlistRequests).toBe(1);
        expect(trackBatchRequests).toBe(1);
        expect(pDetail?.name).toBe('Deep Cuts');
        expect(aDetail?.name).toBe('Deep Cuts');
        expect(pTracks.items.map(t => t.title)).toEqual(['Track 1', 'Track 2', 'Track 3']);
        expect(aTracks.items.map(t => t.title)).toEqual(['Track 1', 'Track 2', 'Track 3']);

        // Subsequent paging within TTL issues 0 playlist or hydration requests.
        const page2 = await catalog.getPlaylistTracks!('sc:p:77001', 3, 3);
        const page3 = await catalog.getAlbumTracks!('sc:a:77001', 3, 6);
        expect(page2.items.map(t => t.title)).toEqual(['Track 4', 'Track 5', 'Stub Track 1']);
        expect(page3.items.map(t => t.title)).toEqual(['Stub Track 2', 'Stub Track 3']);
        expect(playlistRequests).toBe(1);
        expect(trackBatchRequests).toBe(1);

        // After TTL expires, playlist is refetched, but tracks already in songCache are reused without re-hydrating.
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
        const afterExpiry = await catalog.getPlaylistTracks!('sc:p:77001', 3, 0);
        expect(afterExpiry.items).toHaveLength(3);
        expect(playlistRequests).toBe(2);
        expect(trackBatchRequests).toBe(1);
    });

    it('skips songCache hits and hydrates 50-track chunks in parallel with bounded concurrency while preserving order', async () => {
        const totalTracks = 260;
        const cachedTrackId = 600001;
        const cachedTrack = makeTrack({ id: cachedTrackId, title: 'Already Cached Track' });
        const requestedChunkIds: string[][] = [];
        let activeChunks = 0;
        let maxConcurrentChunks = 0;
        const chunkGates = Array.from({ length: 6 }, () => createDeferred<void>());
        let chunkCallIndex = 0;

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"ValidMockClientId9876543210abcd"');
                }
                if (input.url.includes(`/tracks/${cachedTrackId}`)) {
                    return okJson(cachedTrack);
                }
                if (input.url.includes('/playlists/88001?representation=full')) {
                    return okJson({
                        id: 88001,
                        title: 'Huge Playlist',
                        track_count: totalTracks,
                        tracks: Array.from({ length: totalTracks }, (_, index) => ({ id: 600001 + index })),
                        user: { id: 7001, username: 'Curator' },
                    });
                }
                if (input.url.includes('/tracks?ids=')) {
                    const parsedUrl = new URL(input.url);
                    const ids = (parsedUrl.searchParams.get('ids') || '').split(',').filter(Boolean);
                    const callIdx = chunkCallIndex;
                    chunkCallIndex += 1;
                    requestedChunkIds.push(ids);
                    activeChunks += 1;
                    maxConcurrentChunks = Math.max(maxConcurrentChunks, activeChunks);
                    await chunkGates[callIdx].promise;
                    activeChunks -= 1;
                    return okJson(ids.map(id => makeTrack({ id: Number(id), title: `Hydrated ${id}` })));
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        // Pre-populate songCache with track 600001.
        const preloaded = await source.capabilities['songs@1']!.getSong(`sc:t:${cachedTrackId}`);
        expect(preloaded?.title).toBe('Already Cached Track');

        // 259 missing tracks -> 6 chunks of 50 (last chunk 9), concurrency capped at 4.
        const loadPromise = source.capabilities['catalog@1']!.getPlaylistTracks!('sc:p:88001', 300, 0);
        await vi.waitFor(() => expect(requestedChunkIds).toHaveLength(4));
        expect(maxConcurrentChunks).toBe(4);

        // Resolve chunks out of order to verify track order preservation.
        chunkGates[3].resolve();
        chunkGates[1].resolve();
        await vi.waitFor(() => expect(requestedChunkIds).toHaveLength(6));
        chunkGates[5].resolve();
        chunkGates[4].resolve();
        chunkGates[2].resolve();
        chunkGates[0].resolve();

        const page = await loadPromise;
        expect(maxConcurrentChunks).toBe(4);
        expect(requestedChunkIds.flat()).not.toContain(String(cachedTrackId));
        expect(requestedChunkIds.flat()).toHaveLength(totalTracks - 1);
        expect(page.items).toHaveLength(totalTracks);
        expect(page.items[0].title).toBe('Already Cached Track');
        expect(page.items[1].title).toBe('Hydrated 600002');
        expect(page.items[totalTracks - 1].title).toBe(`Hydrated ${600000 + totalTracks}`);
    });

    it('clears cached playlists on auth transitions and prevents stale inflight responses from populating cache', async () => {
        let authenticated = true;
        let playlistRequests = 0;
        let inflightGate = createDeferred<void>();

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"ValidMockClientId9876543210abcd"');
                }
                if (input.url.includes('/me')) {
                    return okJson({ id: 7001, username: 'Listener' });
                }
                if (input.url.includes('/playlists/99001?representation=full')) {
                    playlistRequests += 1;
                    const callNo = playlistRequests;
                    if (callNo === 1) {
                        await inflightGate.promise;
                    }
                    return okJson({
                        id: 99001,
                        title: `Playlist v${callNo}`,
                        track_count: 1,
                        tracks: [makeTrack({ id: 990100 + callNo, title: `Track v${callNo}` })],
                        user: { id: 7001, username: 'Listener' },
                    });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: authenticated, updatedAt: authenticated ? Date.now() : null })),
            saveCookie: vi.fn(async () => {
                authenticated = true;
                return { hasCookie: true, updatedAt: Date.now() };
            }),
            clearAuth: vi.fn(async () => {
                authenticated = false;
                return { hasCookie: false, updatedAt: null };
            }),
            openWebLogin: vi.fn(async () => {
                authenticated = true;
                return { status: 'authenticated' as const, hasCookie: true, updatedAt: Date.now() };
            }),
        };

        const source = createSource(createMockEnv(transport));
        const catalog = source.capabilities['catalog@1']!;
        const auth = source.capabilities['auth@1']!;

        // Stale inflight response during signInRanOut must not populate the cache.
        const stalePromise = catalog.getPlaylistDetail!('sc:p:99001');
        await vi.waitFor(() => expect(playlistRequests).toBe(1));
        auth.signInRanOut!();
        inflightGate.resolve();
        await stalePromise;

        const freshAfterSignInRanOut = await catalog.getPlaylistDetail!('sc:p:99001');
        expect(playlistRequests).toBe(2);
        expect(freshAfterSignInRanOut?.name).toBe('Playlist v2');

        // logout clears cache.
        await auth.logout!();
        const afterLogout = await catalog.getPlaylistDetail!('sc:p:99001');
        expect(playlistRequests).toBe(3);
        expect(afterLogout?.name).toBe('Playlist v3');

        // submitLoginForm clears cache.
        await auth.submitLoginForm!({ cookie: 'oauth_token=fresh' });
        const afterSubmit = await catalog.getPlaylistDetail!('sc:p:99001');
        expect(playlistRequests).toBe(4);
        expect(afterSubmit?.name).toBe('Playlist v4');

        // openLoginPage clears cache.
        const key = await auth.startLogin!();
        await auth.openLoginPage!(key);
        const afterWebLogin = await catalog.getPlaylistDetail!('sc:p:99001');
        expect(playlistRequests).toBe(5);
        expect(afterWebLogin?.name).toBe('Playlist v5');
    });

    it('declares showsKeptAccountAtStart and clears persisted credentials via transport.clearAuth() on signInRanOut', async () => {
        let hasCookie = true;
        const initialUpdatedAt = 1_760_000_000_000;
        const clearAuth = vi.fn(async () => {
            hasCookie = false;
            return { hasCookie: false, updatedAt: null };
        });
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"ValidMockClientId9876543210abcd"');
                }
                if (input.url.includes('/me')) {
                    return okJson({ id: 7001, username: 'Listener' });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? initialUpdatedAt : null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const auth = source.capabilities['auth@1'];
        expect(auth?.showsKeptAccountAtStart).toBe(true);

        const userBefore = await auth?.getLoginStatus();
        expect(userBefore?.id).toBe('7001');

        await auth?.signInRanOut?.();
        expect(clearAuth).toHaveBeenCalledTimes(1);
        expect(hasCookie).toBe(false);
        expect(await auth?.getLoginStatus()).toBeNull();
    });

    it('skips transport.clearAuth() in signInRanOut when a concurrent re-login updated credentials during getLoginStatus', async () => {
        let updatedAt: number | null = 1_760_000_000_000;
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    return okText('<script src="https://a-v2.sndcdn.com/assets/main.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/main.js')) {
                    return okText('client_id:"ValidMockClientId9876543210abcd"');
                }
                if (input.url.includes('/me')) {
                    // Concurrent re-login replaces credentials while /me check is in flight.
                    updatedAt = 1_760_000_009_000;
                    return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt })),
        };

        const source = createSource(createMockEnv(transport));
        const auth = source.capabilities['auth@1'];
        expect(await auth?.getLoginStatus()).toBeNull();

        await auth?.signInRanOut?.();
        expect(clearAuth).not.toHaveBeenCalled();
    });

    it('handles signInRanOut safely when transport is absent or clearAuth rejects', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const envWithoutTransport: SoundCloudSourceEnv = {
                ...createMockEnv({
                    request: vi.fn(),
                    getAuthStatus: vi.fn(),
                    saveCookie: vi.fn(),
                    clearAuth: vi.fn(),
                    openWebLogin: vi.fn(),
                }),
                transport: undefined,
            };
            const webSource = createSource(envWithoutTransport);
            await expect(webSource.capabilities['auth@1']?.signInRanOut?.()).resolves.toBeUndefined();
            disposeSource();

            const failingClearAuth = vi.fn(async () => {
                throw new Error('keystore unavailable');
            });
            const nativeSource = createSource(createMockEnv({
                request: vi.fn(),
                getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                clearAuth: failingClearAuth,
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            }));
            await expect(nativeSource.capabilities['auth@1']?.signInRanOut?.()).resolves.toBeUndefined();
            expect(failingClearAuth).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalledWith(
                '[SoundCloud] Failed to clear persisted auth after sign-in expired',
                expect.any(Error),
            );
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('distinguishes /me 401 caused by stale client_id from expired oauth_token and failed client_id refresh', async () => {
        let bundleClientId = 'StaleMeClientIdValue111111111111';
        let homepageAvailable = true;
        let userTokenValid = true;
        let meCalls = 0;

        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                if (input.url === 'https://soundcloud.com/') {
                    if (!homepageAvailable) {
                        return { ok: false, status: 503, statusText: 'Service Unavailable', bodyText: '' };
                    }
                    return okText('<script src="https://a-v2.sndcdn.com/assets/me-check.js"></script>');
                }
                if (input.url.includes('a-v2.sndcdn.com/assets/me-check.js')) {
                    return okText(`client_id:"${bundleClientId}"`);
                }
                if (input.url.includes('/me')) {
                    meCalls += 1;
                    const cid = new URL(input.url).searchParams.get('client_id');
                    if (cid === 'StaleMeClientIdValue111111111111') {
                        bundleClientId = 'FreshMeClientIdValue222222222222';
                        return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                    }
                    if (!userTokenValid) {
                        return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                    }
                    return okJson({ id: 7001, username: 'Listener' });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt: Date.now() })),
        };

        const source = createSource(createMockEnv(transport));
        const auth = source.capabilities['auth@1'];

        // 1. Stale client_id on /me 401 -> refreshes client_id, retries once, preserves valid user session.
        const recovered = await auth?.getLoginStatus();
        expect(recovered?.id).toBe('7001');
        expect(meCalls).toBe(2);
        expect(peekCachedSoundCloudClientId()).toBe('FreshMeClientIdValue222222222222');
        expect(clearAuth).not.toHaveBeenCalled();

        // 2. Expired user oauth_token with healthy client_id -> bounded retry (2 calls), returns null (no infinite loop).
        userTokenValid = false;
        const meCallsBeforeExpired = meCalls;
        const expired = await auth?.getLoginStatus();
        expect(expired).toBeNull();
        expect(meCalls - meCallsBeforeExpired).toBe(2);

        // 3. /me returns 401 and client_id refresh fails -> throws network error instead of misclassifying as expired user token.
        homepageAvailable = false;
        userTokenValid = false;
        const err = await auth?.getLoginStatus().catch((e: unknown) => e) as { code?: string };
        expect(err?.code).toBe('network');
        expect(clearAuth).not.toHaveBeenCalled();
    });
});

describeAuthContract('SoundCloud', ({ verifyCookie = true, webLoginResult }) => {
    resetSoundCloudClientIdCache();
    const saveCookie = vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() }));
    const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
    const transport: SoundCloudTransport = {
        request: vi.fn(async (input: SoundCloudProxyRequest): Promise<SoundCloudProxyResponse> => {
            if (input.url === 'https://soundcloud.com/') {
                return okText('<script src="https://a-v2.sndcdn.com/assets/auth-contract.js"></script>');
            }
            if (input.url.includes('a-v2.sndcdn.com/assets/auth-contract.js')) {
                return okText('client_id:"AuthContractClientId1234567890ab"');
            }
            if (input.url.includes('/me')) {
                return verifyCookie
                    ? okJson({ id: 7001, username: 'Listener' })
                    : { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
            }
            return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
        }),
        getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
        saveCookie,
        clearAuth,
        openWebLogin: vi.fn(async () => webLoginResult ?? { status: 'cancelled' as const, hasCookie: false, updatedAt: null }),
    };

    const source = createSource(createMockEnv(transport));
    const auth = source.capabilities['auth@1'];
    if (!auth) {
        throw new Error('SoundCloud source must expose auth@1 capability');
    }

    return {
        auth,
        saveCookie,
        clearAuth,
        cleanup: () => {
            disposeSource();
            resetSoundCloudClientIdCache();
        },
    };
});

describe('SoundCloud playback error grading, HLS fragment marker, and library/likes pagination boundaries', () => {
    beforeEach(() => {
        resetSoundCloudClientIdCache();
    });

    afterEach(() => {
        disposeSource();
        resetSoundCloudClientIdCache();
    });

    const createClientIdResponder = () => (input: SoundCloudProxyRequest): SoundCloudProxyResponse | null => {
        if (input.url === 'https://soundcloud.com/') {
            return okText('<script src="https://a-v2.sndcdn.com/assets/edge-test.js"></script>');
        }
        if (input.url.includes('a-v2.sndcdn.com/assets/edge-test.js')) {
            return okText('client_id:"EdgeBoundaryClientId1234567890ab"');
        }
        return null;
    };

    it('throws region-restricted for BLOCK policy and not-playable for other policies when no candidate transcodings exist', async () => {
        const respondClientId = createClientIdResponder();
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/tracks/300001')) {
                    return okJson(makeTrack({ id: 300001, policy: 'BLOCK', media: { transcodings: [] } }));
                }
                if (input.url.includes('/tracks/300002')) {
                    return okJson(makeTrack({ id: 300002, policy: 'ALLOW', media: { transcodings: [] } }));
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const playback = source.capabilities['playback.audio@1'];
        expect(playback).toBeDefined();
        if (!playback) return;

        await expectFoliumSourceError(
            () => playback.getAudioSource({ id: 'sc:t:300001', title: 'Blocked Track', artists: [], data: { trackId: '300001' } }, 'standard'),
            'region-restricted',
        );
        await expectFoliumSourceError(
            () => playback.getAudioSource({ id: 'sc:t:300002', title: 'Empty Media Track', artists: [], data: { trackId: '300002' } }, 'standard'),
            'not-playable',
        );
    });

    it('grades transcoding resolution failures in priority order: auth-required > network > invalid-response', async () => {
        const respondClientId = createClientIdResponder();
        let mode: 'auth-over-network' | 'network-over-invalid' | 'invalid-only' = 'auth-over-network';

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/tracks/300010')) {
                    return okJson(makeTrack({ id: 300010 }));
                }
                if (input.url.includes('/prog/progressive')) {
                    if (mode === 'auth-over-network') {
                        return { ok: false, status: 403, statusText: 'Forbidden', bodyText: '' };
                    }
                    if (mode === 'network-over-invalid') {
                        return { ok: false, status: 503, statusText: 'Service Unavailable', bodyText: '' };
                    }
                    return okJson({ url: '' });
                }
                if (input.url.includes('/hls-mp3/hls')) {
                    if (mode === 'auth-over-network') {
                        return { ok: false, status: 502, statusText: 'Bad Gateway', bodyText: '' };
                    }
                    return okJson({ no_url: true });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const playback = source.capabilities['playback.audio@1'];
        expect(playback).toBeDefined();
        if (!playback) return;

        const song = { id: 'sc:t:300010', title: 'Priority Test', artists: [], data: { trackId: '300010' } };

        mode = 'auth-over-network';
        await expectFoliumSourceError(() => playback.getAudioSource(song, 'standard'), 'auth-required', 403);

        mode = 'network-over-invalid';
        await expectFoliumSourceError(() => playback.getAudioSource(song, 'standard'), 'network', 503);

        mode = 'invalid-only';
        await expectFoliumSourceError(() => playback.getAudioSource(song, 'standard'), 'invalid-response');
    });

    it('appends #folia_hls=1 to HLS playback URLs omitting .m3u8 and preserves existing .m3u8 URLs', async () => {
        const respondClientId = createClientIdResponder();
        let returnM3u8Suffix = false;

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/tracks/300020')) {
                    return okJson(makeTrack({
                        id: 300020,
                        media: {
                            transcodings: [
                                {
                                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:300020/hls-only/hls',
                                    format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                                    snipped: false,
                                },
                            ],
                        },
                    }));
                }
                if (input.url.includes('/hls-only/hls')) {
                    return okJson({
                        url: returnM3u8Suffix
                            ? 'https://cf-hls-media.sndcdn.com/playlist/300020.m3u8?Policy=abc'
                            : 'https://cf-hls-media.sndcdn.com/media/300020/stream?Policy=abc',
                    });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const playback = source.capabilities['playback.audio@1'];
        expect(playback).toBeDefined();
        if (!playback) return;

        const song = { id: 'sc:t:300020', title: 'HLS Marker Track', artists: [], data: { trackId: '300020' } };

        returnM3u8Suffix = false;
        const unmarked = await playback.getAudioSource(song, 'standard');
        expect(unmarked?.url).toBe('https://cf-hls-media.sndcdn.com/media/300020/stream?Policy=abc#folia_hls=1');

        returnM3u8Suffix = true;
        const alreadyM3u8 = await playback.getAudioSource(song, 'standard');
        expect(alreadyM3u8?.url).toBe('https://cf-hls-media.sndcdn.com/playlist/300020.m3u8?Policy=abc');
    });

    it('handles /me/library/all and track_likes 401/403 as auth-required, throws network on 500/non-JSON without caching empty lists, and supports real empty libraries', async () => {
        const respondClientId = createClientIdResponder();
        let libraryResponse: SoundCloudProxyResponse = { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
        let likesResponse: SoundCloudProxyResponse = { ok: false, status: 403, statusText: 'Forbidden', bodyText: '' };

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/me/library/all')) {
                    return libraryResponse;
                }
                if (input.url.includes('/users/7001/track_likes')) {
                    return likesResponse;
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const library = source.capabilities['library@1'];
        const catalog = source.capabilities['catalog@1'];
        expect(library?.getUserPlaylists).toBeDefined();
        expect(library?.getUserAlbums).toBeDefined();
        expect(catalog?.getPlaylistTracks).toBeDefined();
        if (!library?.getUserPlaylists || !library?.getUserAlbums || !catalog?.getPlaylistTracks) return;

        const likesCollection = {
            id: SOUNDCLOUD_LIKES_COLLECTION_ID,
            type: 'playlist' as const,
            name: 'Likes',
            data: { collectionKind: 'likes', userId: '7001' },
        };

        // 401/403 throws auth-required
        libraryResponse = { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
        await expectFoliumSourceError(() => library.getUserAlbums?.('7001', 20, 0) ?? Promise.resolve(), 'auth-required', 401);

        likesResponse = { ok: false, status: 403, statusText: 'Forbidden', bodyText: '' };
        await expectFoliumSourceError(
            () => catalog.getPlaylistTracks?.(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0, likesCollection) ?? Promise.resolve(),
            'auth-required',
            403,
        );

        // Non-auth 500 throws network and does not write cachedLibrary or cachedLikes
        libraryResponse = { ok: false, status: 500, statusText: 'Server Error', bodyText: '' };
        await expectFoliumSourceError(() => library.getUserAlbums?.('7001', 20, 0) ?? Promise.resolve(), 'network', 500);
        await expectFoliumSourceError(() => library.getUserPlaylists?.('7001', 20, 0) ?? Promise.resolve(), 'network', 500);

        likesResponse = { ok: false, status: 500, statusText: 'Server Error', bodyText: '' };
        await expectFoliumSourceError(
            () => catalog.getPlaylistTracks?.(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0, likesCollection) ?? Promise.resolve(),
            'network',
            500,
        );

        // HTTP 200 non-JSON / HTML also throws network
        libraryResponse = okText('<html><body>Captive Portal</body></html>', 'text/html');
        await expectFoliumSourceError(() => library.getUserAlbums?.('7001', 20, 0) ?? Promise.resolve(), 'network', 200);

        likesResponse = { ok: true, status: 200, statusText: 'OK', bodyText: '{"collection":[', contentType: 'application/json' };
        await expectFoliumSourceError(
            () => catalog.getPlaylistTracks?.(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0, likesCollection) ?? Promise.resolve(),
            'network',
            200,
        );

        // Real empty library (HTTP 200 valid JSON with empty collection) returns empty list without throwing
        libraryResponse = okJson({ collection: [] });
        likesResponse = okJson({ collection: [], next_href: null });
        const emptyAlbums = await library.getUserAlbums('7001', 20, 0);
        expect(emptyAlbums.items).toEqual([]);
        const emptyLikes = await catalog.getPlaylistTracks(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0, likesCollection);
        expect(emptyLikes.items).toEqual([]);
        expect(emptyLikes.hasMore).toBe(false);
    });

    it('caps track_likes next_href pagination at 4 follow-up pages and clears nextHref while preserving loaded tracks on mid-pagination failure', async () => {
        const respondClientId = createClientIdResponder();
        let likesRequests = 0;
        let failAtPage: number | null = null;

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/users/7001/track_likes')) {
                    likesRequests += 1;
                    const pageNo = likesRequests;
                    if (failAtPage !== null && pageNo === failAtPage) {
                        return { ok: false, status: 500, statusText: 'Internal Server Error', bodyText: '' };
                    }
                    return okJson({
                        collection: [
                            { track: makeTrack({ id: 400000 + pageNo * 2 - 1, title: `Like P${pageNo}-A` }) },
                            { track: makeTrack({ id: 400000 + pageNo * 2, title: `Like P${pageNo}-B` }) },
                        ],
                        next_href: `https://api-v2.soundcloud.com/users/7001/track_likes?offset=page-${pageNo + 1}&linked_partitioning=1`,
                    });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => ({ hasCookie: false, updatedAt: null })),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const likesCollection = {
            id: SOUNDCLOUD_LIKES_COLLECTION_ID,
            type: 'playlist' as const,
            name: 'Likes',
            data: { collectionKind: 'likes', userId: '7001' },
        };

        // Case 1: initial page + at most 4 nextHref follow-up pages = 5 requests total (10 tracks) even when requesting 50.
        const source1 = createSource(createMockEnv(transport));
        const catalog1 = source1.capabilities['catalog@1'];
        expect(catalog1?.getPlaylistTracks).toBeDefined();
        if (!catalog1?.getPlaylistTracks) return;

        const cappedPage = await catalog1.getPlaylistTracks(SOUNDCLOUD_LIKES_COLLECTION_ID, 50, 0, likesCollection);
        expect(likesRequests).toBe(5);
        expect(cappedPage.items).toHaveLength(10);
        expect(cappedPage.hasMore).toBe(true);

        // Case 2: mid-pagination failure on page 3 clears nextHref and keeps the 4 tracks from pages 1-2.
        disposeSource();
        resetSoundCloudClientIdCache();
        likesRequests = 0;
        failAtPage = 3;

        const source2 = createSource(createMockEnv(transport));
        const catalog2 = source2.capabilities['catalog@1'];
        expect(catalog2?.getPlaylistTracks).toBeDefined();
        if (!catalog2?.getPlaylistTracks) return;

        const partialPage = await catalog2.getPlaylistTracks(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0, likesCollection);
        expect(likesRequests).toBe(3);
        expect(partialPage.items).toHaveLength(4);
        expect(partialPage.hasMore).toBe(false);

        // Because nextHref was cleared, a follow-up call hits cache with zero extra requests.
        const cachedAfterPartial = await catalog2.getPlaylistTracks(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0, likesCollection);
        expect(likesRequests).toBe(3);
        expect(cachedAfterPartial.items).toHaveLength(4);
    });

    it('classifies /me non-JSON/HTML 200 and non-JSON 403 as network errors while treating explicit JSON 403 as logged out', async () => {
        const respondClientId = createClientIdResponder();
        let meResponse: SoundCloudProxyResponse = okText('<html><body>Portal</body></html>', 'text/html');
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/me')) {
                    return meResponse;
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        const auth = source.capabilities['auth@1']!;

        // HTTP 200 HTML -> network; getLoginStatus preserves cookie, while submitLoginForm rolls back unverified cookie.
        await expectFoliumSourceError(() => auth.getLoginStatus(), 'network', 200);
        expect(clearAuth).not.toHaveBeenCalled();
        await expectFoliumSourceError(() => auth.submitLoginForm!({ cookie: 'oauth_token=abc' }), 'network', 200);
        expect(clearAuth).toHaveBeenCalledTimes(1);

        // HTTP 403 HTML -> network, getLoginStatus does not clear existing cookie.
        meResponse = { ok: false, status: 403, statusText: 'Forbidden', bodyText: '<html>WAF</html>', contentType: 'text/html' };
        await expectFoliumSourceError(() => auth.getLoginStatus(), 'network', 403);
        expect(clearAuth).toHaveBeenCalledTimes(1);

        // HTTP 403 explicit JSON -> null (logged out)
        meResponse = {
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            bodyText: JSON.stringify({ errors: [{ error_message: '403 - Forbidden' }] }),
            contentType: 'application/json',
        };
        expect(await auth.getLoginStatus()).toBeNull();
    });

    it('propagates auth-required on 401/403 from stream feed, getUserPlaylists likes, and explore feed, and clears stale cachedProfile', async () => {
        const respondClientId = createClientIdResponder();
        let hasCookie = true;
        let meStatus = 200;
        let likesStatus = 200;
        let streamStatus = 200;
        let mixedStatus = 200;

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/me/library/all')) {
                    return okJson({ collection: [] });
                }
                if (input.url.includes('/me')) {
                    if (meStatus !== 200) {
                        return { ok: false, status: meStatus, statusText: 'Unauthorized', bodyText: '{"error":"unauthorized"}', contentType: 'application/json' };
                    }
                    return okJson({ id: 7001, username: 'SC User' });
                }
                if (input.url.includes('/track_likes')) {
                    if (likesStatus !== 200) {
                        return { ok: false, status: likesStatus, statusText: 'Unauthorized', bodyText: '{}', contentType: 'application/json' };
                    }
                    return okJson({ collection: [] });
                }
                if (input.url.includes('/stream')) {
                    if (streamStatus !== 200) {
                        return { ok: false, status: streamStatus, statusText: 'Unauthorized', bodyText: '{}', contentType: 'application/json' };
                    }
                    return okJson({ collection: [] });
                }
                if (input.url.includes('/mixed-selections')) {
                    if (mixedStatus !== 200) {
                        return { ok: false, status: mixedStatus, statusText: 'Forbidden', bodyText: '{}', contentType: 'application/json' };
                    }
                    return okJson({ collection: [] });
                }
                if (input.url.includes('/charts')) {
                    return okJson({ collection: [{ track: makeTrack({ id: 7777 }) }] });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? Date.now() : null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth: vi.fn(async () => {
                hasCookie = false;
                return { hasCookie: false, updatedAt: null };
            }),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };

        const source = createSource(createMockEnv(transport));
        // Warm cachedProfile
        expect(await source.capabilities['auth@1']!.getLoginStatus()).toMatchObject({ id: '7001' });

        // 1) getUserPlaylists propagates 401 from fetchUserLikesPage instead of swallowing to empty likes.
        likesStatus = 401;
        await expectFoliumSourceError(() => source.capabilities['library@1']!.getUserPlaylists('7001', 20, 0), 'auth-required', 401);

        // Non-auth 500 on likes still degrades cleanly to empty likes list.
        likesStatus = 500;
        const playlistsOn500 = await source.capabilities['library@1']!.getUserPlaylists('7001', 20, 0);
        expect(playlistsOn500.items).toHaveLength(1);

        // 2) Explore getFeed propagates auth-required when /stream returns 401 and /me recheck confirms logged out.
        likesStatus = 200;
        expect(await source.capabilities['auth@1']!.getLoginStatus()).toMatchObject({ id: '7001' });
        streamStatus = 401;
        mixedStatus = 403;
        meStatus = 401;
        await expectFoliumSourceError(() => source.capabilities['explore@1']!.getFeed(), 'auth-required');

        // 3) When native cleared cookie (hasCookie: false), getFeed ignores stale cachedProfile and serves anonymous discovery.
        meStatus = 200;
        streamStatus = 200;
        mixedStatus = 200;
        expect(await source.capabilities['auth@1']!.getLoginStatus()).toMatchObject({ id: '7001' });
        hasCookie = false;
        const anonFeed = await source.capabilities['explore@1']!.getFeed();
        expect(anonFeed.sections.some(sec => sec.id === 'soundcloud-discover')).toBe(true);
    });

    it('rolls back unverified SoundCloud cookie in submitLoginForm on client_id discovery failure, HTTP 500, and HTML response while preserving valid login', async () => {
        const respondClientId = createClientIdResponder();
        const cases: Array<{
            name: string;
            failClientId?: boolean;
            meResponse?: SoundCloudProxyResponse;
            expectedStatus?: number;
        }> = [
            { name: 'client_id discovery failure', failClientId: true },
            {
                name: 'HTTP 500',
                meResponse: { ok: false, status: 500, statusText: 'Internal Server Error', bodyText: 'err' },
                expectedStatus: 500,
            },
            {
                name: 'HTML response',
                meResponse: okText('<html><body>Captive Portal</body></html>', 'text/html'),
                expectedStatus: 200,
            },
        ];

        for (const testCase of cases) {
            resetSoundCloudClientIdCache();
            let hasCookie = false;
            const clearAuth = vi.fn(async () => {
                hasCookie = false;
                return { hasCookie: false, updatedAt: null };
            });
            const transport: SoundCloudTransport = {
                request: vi.fn(async (input) => {
                    if (testCase.failClientId && input.url === 'https://soundcloud.com/') {
                        return { ok: false, status: 503, statusText: 'Service Unavailable', bodyText: '' };
                    }
                    const cidRes = respondClientId(input);
                    if (cidRes) return cidRes;
                    if (input.url.includes('/me') && testCase.meResponse) {
                        return testCase.meResponse;
                    }
                    return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
                }),
                getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? Date.now() : null })),
                saveCookie: vi.fn(async () => {
                    hasCookie = true;
                    return { hasCookie: true, updatedAt: Date.now() };
                }),
                clearAuth,
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            };

            const source = createSource(createMockEnv(transport));
            await expectFoliumSourceError(
                () => source.capabilities['auth@1']!.submitLoginForm!({ cookie: 'oauth_token=bad' }),
                'network',
                testCase.expectedStatus,
            );
            expect(clearAuth, `clearAuth must run for ${testCase.name}`).toHaveBeenCalledTimes(1);
            expect(hasCookie).toBe(false);
            disposeSource();
        }

        // Valid cookie still succeeds and returns normalized FoliumSourceUser.
        resetSoundCloudClientIdCache();
        let hasCookie = false;
        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                if (input.url.includes('/me')) {
                    return okJson({ id: 9009, username: 'Valid SC User' });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? Date.now() : null })),
            saveCookie: vi.fn(async () => {
                hasCookie = true;
                return { hasCookie: true, updatedAt: Date.now() };
            }),
            clearAuth: vi.fn(async () => {
                hasCookie = false;
                return { hasCookie: false, updatedAt: null };
            }),
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
        };
        const source = createSource(createMockEnv(transport));
        const user = await source.capabilities['auth@1']!.submitLoginForm!({ cookie: 'oauth_token=valid-token' });
        expect(user).toEqual({ id: '9009', nickname: 'Valid SC User' });
    });

    it('invalidates account caches in getLoginStatus on credential change or account switch, preserves caches on stable polling, and clears exploreCursorUrls in openLoginPage', async () => {
        const respondClientId = createClientIdResponder();
        let hasCookie = true;
        let updatedAt: number | null = 1_760_000_001_000;
        let currentUserId = 7001;
        let currentUsername = 'Account A';
        let meCalls = 0;
        let libraryCalls = 0;
        let likesCalls = 0;
        let playlistCalls = 0;
        let systemPlaylistCalls = 0;
        let streamPage2Calls = 0;

        const systemUrn = 'soundcloud:system-playlists:daily-drops:shared';
        const systemPlaylistId = buildSoundCloudSystemPlaylistId(systemUrn);

        const transport: SoundCloudTransport = {
            request: vi.fn(async (input) => {
                const cidRes = respondClientId(input);
                if (cidRes) return cidRes;
                const parsed = new URL(input.url);
                if (parsed.pathname === '/me') {
                    meCalls += 1;
                    return okJson({ id: currentUserId, username: currentUsername });
                }
                if (parsed.pathname === '/me/library/all') {
                    libraryCalls += 1;
                    return okJson({
                        collection: [
                            {
                                type: 'playlist',
                                playlist: {
                                    id: currentUserId === 7001 ? 81001 : 82001,
                                    title: currentUserId === 7001 ? 'Account A Playlist' : 'Account B Playlist',
                                    is_album: false,
                                    track_count: 1,
                                    user: { id: currentUserId, username: currentUsername },
                                },
                            },
                        ],
                    });
                }
                if (parsed.pathname === `/users/${currentUserId}/track_likes`) {
                    likesCalls += 1;
                    return okJson({
                        collection: [
                            {
                                track: makeTrack({
                                    id: currentUserId === 7001 ? 910001 : 920001,
                                    title: currentUserId === 7001 ? 'Account A Like' : 'Account B Like',
                                }),
                            },
                        ],
                        next_href: null,
                    });
                }
                if (parsed.pathname === '/playlists/77001') {
                    playlistCalls += 1;
                    return okJson({
                        id: 77001,
                        title: `Playlist for ${currentUsername}`,
                        track_count: 1,
                        tracks: [makeTrack({ id: 770001 + playlistCalls, title: `Playlist Track v${playlistCalls}` })],
                        user: { id: currentUserId, username: currentUsername },
                    });
                }
                if (parsed.pathname.startsWith('/system-playlists/')) {
                    systemPlaylistCalls += 1;
                    return okJson({
                        kind: 'system-playlist',
                        urn: systemUrn,
                        id: systemUrn,
                        title: `Daily Drops v${systemPlaylistCalls}`,
                        tracks: [makeTrack({ id: 780001 + systemPlaylistCalls, title: `System Track v${systemPlaylistCalls}` })],
                        user: { id: 193, username: 'SoundCloud' },
                    });
                }
                if (parsed.pathname === '/mixed-selections') {
                    return okJson({ collection: [], next_href: null });
                }
                if (parsed.pathname === '/stream' && parsed.searchParams.get('page') === '2') {
                    streamPage2Calls += 1;
                    return okJson({
                        collection: [{ track: makeTrack({ id: 800002, title: 'Stream Page 2' }) }],
                        next_href: null,
                    });
                }
                if (parsed.pathname === '/stream') {
                    return okJson({
                        collection: [{ track: makeTrack({ id: 800001, title: 'Stream Page 1' }) }],
                        next_href: 'https://api-v2.soundcloud.com/stream?page=2',
                    });
                }
                if (parsed.pathname === '/charts') {
                    return okJson({
                        collection: [{ track: makeTrack({ id: 800010, title: 'Chart Track' }) }],
                        next_href: null,
                    });
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt })),
            clearAuth: vi.fn(async () => {
                hasCookie = false;
                updatedAt = null;
                return { hasCookie: false, updatedAt: null };
            }),
            openWebLogin: vi.fn(async () => {
                hasCookie = true;
                updatedAt = 1_760_000_005_000;
                return { status: 'authenticated' as const, hasCookie: true, updatedAt };
            }),
        };

        const source = createSource(createMockEnv(transport));
        const auth = source.capabilities['auth@1']!;
        const library = source.capabilities['library@1']!;
        const catalog = source.capabilities['catalog@1']!;
        const explore = source.capabilities['explore@1']!;

        // 1. Account A populates cachedLibrary, cachedLikes, playlistDetailCache, systemPlaylistDetailCache, and exploreCursorUrls.
        expect(await auth.getLoginStatus()).toMatchObject({ id: '7001', nickname: 'Account A' });
        const playlistsA = await library.getUserPlaylists('7001', 20, 0);
        expect(playlistsA.items.some(item => item.name === 'Account A Playlist')).toBe(true);
        const likesA = await catalog.getPlaylistTracks!(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0);
        expect(likesA.items.map(track => track.title)).toEqual(['Account A Like']);
        const detailA = await catalog.getPlaylistTracks!('sc:p:77001', 20, 0);
        expect(detailA.items.map(track => track.title)).toEqual(['Playlist Track v1']);
        const sysA = await catalog.getPlaylistTracks!(systemPlaylistId, 20, 0);
        expect(sysA.items.map(track => track.title)).toEqual(['System Track v1']);
        const feedA = await explore.getFeed();
        const streamCursorA = feedA.sections.find(section => section.id === 'soundcloud-feed')?.moreCursor;
        expect(streamCursorA).toMatch(/^stream:/);
        expect(libraryCalls).toBe(1);
        expect(likesCalls).toBe(1);
        expect(playlistCalls).toBe(1);
        expect(systemPlaylistCalls).toBe(1);

        // 2. Repeated getLoginStatus with unchanged credentials does NOT clear any runtime caches.
        expect(await auth.getLoginStatus()).toMatchObject({ id: '7001', nickname: 'Account A' });
        await library.getUserPlaylists('7001', 20, 0);
        await catalog.getPlaylistTracks!(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0);
        await catalog.getPlaylistTracks!('sc:p:77001', 20, 0);
        await catalog.getPlaylistTracks!(systemPlaylistId, 20, 0);
        const cursorHitBeforeSwitch = await explore.getSectionItems!(streamCursorA!);
        expect(cursorHitBeforeSwitch.items).toHaveLength(1);
        expect(libraryCalls).toBe(1);
        expect(likesCalls).toBe(1);
        expect(playlistCalls).toBe(1);
        expect(systemPlaylistCalls).toBe(1);
        expect(streamPage2Calls).toBe(1);

        // 3. Bypass openLoginPage: update transport credentials to Account B (new updatedAt) and call getLoginStatus.
        currentUserId = 8002;
        currentUsername = 'Account B';
        updatedAt = 1_760_000_002_000;
        expect(await auth.getLoginStatus()).toMatchObject({ id: '8002', nickname: 'Account B' });

        // All 5 caches must be invalidated and refetched for Account B.
        const staleCursorAfterSwitch = await explore.getSectionItems!(streamCursorA!);
        expect(staleCursorAfterSwitch.items).toEqual([]);
        expect(streamPage2Calls).toBe(1);

        const playlistsB = await library.getUserPlaylists('8002', 20, 0);
        expect(playlistsB.items.some(item => item.name === 'Account B Playlist')).toBe(true);
        const likesB = await catalog.getPlaylistTracks!(SOUNDCLOUD_LIKES_COLLECTION_ID, 20, 0);
        expect(likesB.items.map(track => track.title)).toEqual(['Account B Like']);
        const detailB = await catalog.getPlaylistTracks!('sc:p:77001', 20, 0);
        expect(detailB.items.map(track => track.title)).toEqual(['Playlist Track v2']);
        const sysB = await catalog.getPlaylistTracks!(systemPlaylistId, 20, 0);
        expect(sysB.items.map(track => track.title)).toEqual(['System Track v2']);
        expect(libraryCalls).toBe(2);
        expect(likesCalls).toBe(2);
        expect(playlistCalls).toBe(2);
        expect(systemPlaylistCalls).toBe(2);

        // 4. Account switch when updatedAt is null (fingerprint unchanged, profile.id changed) clears caches while keeping fresh cachedProfile.
        updatedAt = null;
        expect(await auth.getLoginStatus()).toMatchObject({ id: '8002', nickname: 'Account B' });
        await catalog.getPlaylistTracks!('sc:p:77001', 20, 0);
        const playlistCallsBeforeIdSwitch = playlistCalls;
        currentUserId = 7001;
        currentUsername = 'Account A';
        const meCallsBeforeIdSwitch = meCalls;
        expect(await auth.getLoginStatus()).toMatchObject({ id: '7001', nickname: 'Account A' });
        expect(meCalls).toBe(meCallsBeforeIdSwitch + 1);
        // cachedProfile must be retained so library.getUserPlaylists('') does not trigger an extra /me call.
        await library.getUserPlaylists('', 20, 0);
        expect(meCalls).toBe(meCallsBeforeIdSwitch + 1);
        // Playlist detail cache must have been invalidated by the account ID change.
        await catalog.getPlaylistTracks!('sc:p:77001', 20, 0);
        expect(playlistCalls).toBe(playlistCallsBeforeIdSwitch + 1);

        // 5. Native logout (hasCookie: true -> false) detected via getLoginStatus clears caches.
        const playlistCallsBeforeLogout = playlistCalls;
        hasCookie = false;
        updatedAt = null;
        expect(await auth.getLoginStatus()).toBeNull();
        await catalog.getPlaylistTracks!('sc:p:77001', 20, 0);
        expect(playlistCalls).toBe(playlistCallsBeforeLogout + 1);

        // 6. openLoginPage success path clears exploreCursorUrls along with other account caches.
        hasCookie = true;
        updatedAt = 1_760_000_004_000;
        expect(await auth.getLoginStatus()).toMatchObject({ id: '7001' });
        const feedBeforeOpenLogin = await explore.getFeed();
        const cursorBeforeOpenLogin = feedBeforeOpenLogin.sections.find(section => section.id === 'soundcloud-feed')?.moreCursor;
        expect(cursorBeforeOpenLogin).toMatch(/^stream:/);
        const loginKey = await auth.startLogin!();
        await auth.openLoginPage!(loginKey);
        expect(await auth.checkLogin!(loginKey)).toEqual({ state: 'confirmed' });
        const cursorAfterOpenLogin = await explore.getSectionItems!(cursorBeforeOpenLogin!);
        expect(cursorAfterOpenLogin.items).toEqual([]);
    });
});
