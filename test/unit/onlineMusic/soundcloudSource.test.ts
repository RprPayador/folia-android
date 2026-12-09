import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceErrorCode } from '../../../src/mods/folium/sources/contract';
import {
    SOUNDCLOUD_LIKES_COLLECTION_ID,
    createSource,
    disposeSource,
    extractSoundCloudBundleUrls,
    extractSoundCloudClientIdFromJs,
    peekCachedSoundCloudClientId,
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

        // Explore feed returns Stream + Mixed Selections sections.
        const feed = await source.capabilities['explore@1']!.getFeed();
        expect(feed.sections.map(sec => sec.id)).toEqual(['soundcloud-stream', 'sc-sel-mix-1']);
        expect(feed.sections[0].items).toHaveLength(2);
        expect(feed.sections[0].items[0]).toMatchObject({
            kind: 'collection',
            subtitle: 'DJ Koto 转发',
        });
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
