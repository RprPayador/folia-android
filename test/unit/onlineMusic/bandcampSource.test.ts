import { describe, expect, it, vi } from 'vitest';
import { describeAuthContract, expectFoliumSourceError } from './sourceContractHelpers';
import {
    bandcampArtUrl,
    bandcampCovers,
    bandcampPhotoUrl,
    createSource,
    disposeSource,
    isBandcampFastlyChallengeHtml,
    parseBandcampElasticSearchJson,
    parseBandcampFuzzySearchJson,
    parseBandcampSearchHtml,
    parseCollectionSummary,
    parseDiscoverResponse,
    parseDiscoverV3Response,
    parseFanCollectionItems,
    parseFanProfileAvatar,
    parseMusicFeedHtml,
    parseMusicFeedUpdates,
    parseTralbumHtml,
    type BandcampProxyRequest,
    type BandcampProxyResponse,
    type BandcampSourceEnv,
    type BandcampTransport,
} from '../../../sources/bandcamp/core';
import { resetBandcampRuntimeCache } from '../../../sources/bandcamp/core/bandcampProvider';

// Unit tests for Bandcamp HTML/JSON parsers and Folium 2 source behavior (mocked local fixtures, no live network).

const encodeAttr = (obj: unknown): string => (
    JSON.stringify(obj).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
);

const SAMPLE_SEARCH_HTML = `
<html><body>
<ul class="result-items">
  <li class="searchresult data-search">
    <div class="art"><img src="https://f4.bcbits.com/img/a101010_7.jpg" /></div>
    <div class="result-info">
      <div class="itemtype">ALBUM</div>
      <div class="heading"><a href="https://midnightlabel.bandcamp.com/album/glass-harbor?from=search&amp;search_item_id=55001">Glass Harbor</a></div>
      <div class="subhead">by Clara Vance</div>
      <div class="length">8 tracks, 34 minutes</div>
      <div class="released">released 12 October 2025</div>
    </div>
  </li>
  <li class="searchresult data-search">
    <div class="art"><img src="https://f4.bcbits.com/img/a202020_7.jpg" /></div>
    <div class="result-info">
      <div class="itemtype">TRACK</div>
      <div class="heading"><a href="https://midnightlabel.bandcamp.com/track/harbor-lights?from=search&amp;search_item_id=66001">Harbor Lights</a></div>
      <div class="subhead">from Glass Harbor by Clara Vance</div>
    </div>
  </li>
</ul>
<a class="nextprev next" href="/search?q=harbor&amp;page=2">next</a>
</body></html>
`;

const SAMPLE_TRALBUM_OBJECT = {
    item_type: 'album',
    id: 55001,
    band_id: 9001,
    artist: 'Clara Vance',
    art_id: 101010,
    url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
    current: {
        id: 55001,
        title: 'Glass Harbor',
        about: 'Recorded in Reykjavik.',
        release_date: '12 Oct 2025 00:00:00 GMT',
    },
    trackinfo: [
        {
            track_id: 66001,
            title: 'Harbor Lights',
            duration: 214.5,
            title_link: '/track/harbor-lights',
            file: { 'mp3-128': 'https://t4.bcbits.com/stream/fresh-token-1/mp3-128/66001' },
            lyrics: 'Lanterns drift across the bay\nQuiet waves until the day',
        },
        {
            track_id: 66002,
            title: 'Foghorn Prelude',
            duration: 185.0,
            title_link: '/track/foghorn-prelude',
            file: { 'mp3-128': 'https://t4.bcbits.com/stream/fresh-token-1/mp3-128/66002' },
        },
    ],
};

const SAMPLE_TRALBUM_HTML = `
<html><body>
<script data-tralbum="${encodeAttr(SAMPLE_TRALBUM_OBJECT)}"></script>
</body></html>
`;

const SAMPLE_FEED_HTML = `
<html><body>
<div id="js-crumbs-data" data-crumbs="${encodeAttr({ fan_dash_feed_updates: '|crumb-token-123' })}"></div>
<div id="pagedata" data-blob="${encodeAttr({
    fan_data: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
    feed_data: {
        stories: {
            oldest_story_date: 1730000100,
            entries: [
                {
                    story_type: 'nr',
                    story_date: 1730000900,
                    item_type: 'a',
                    tralbum_id: 55001,
                    band_id: 9001,
                    band_name: 'Clara Vance',
                    item_title: 'Glass Harbor',
                    item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                    item_art_id: 101010,
                    featured_track_id: 66002,
                    featured_track_title: 'Foghorn Prelude',
                    featured_track_duration: 185,
                    featured_track_number: 2,
                    streaming_url: 'https://t4.bcbits.com/stream/feed/mp3-128/66002',
                    num_streamable_tracks: 8,
                },
                {
                    story_type: 'np',
                    story_date: 1730000500,
                    item_type: 't',
                    tralbum_id: 77001,
                    band_id: 9002,
                    band_name: 'Solstice Tape',
                    item_title: 'Autumn Static',
                    item_url: 'https://solsticetape.bandcamp.com/track/autumn-static',
                    item_art_id: 303030,
                    num_streamable_tracks: 1,
                    fan_name: 'Mina',
                    fan_username: 'mina_tape',
                    why: 'Warm analog synth textures for rainy nights!',
                },
            ],
        },
    },
})}"></div>
</body></html>
`;

const createTestEnv = (transport: BandcampTransport): BandcampSourceEnv => ({
    modId: 'bandcamp',
    text: (key, params) => ({ i18nKey: key, ...(params ? { params } : {}) }),
    translate: (key, params) => {
        if (key === 'explore.newRelease') return '新发行';
        if (key === 'explore.fanPurchase') return `${params?.fan} 购买并推荐`;
        if (key === 'explore.fanPurchaseWithComment') return `${params?.fan} 购买并推荐：“${params?.comment}”`;
        if (key === 'explore.featured') return '精选推荐';
        return key;
    },
    error: (code, message, details) => Object.assign(
        new Error(message),
        { code, ...(details?.httpStatus !== undefined ? { httpStatus: details.httpStatus } : {}) },
    ),
    isPureMusicText: () => false,
    pageStore: () => ({
        get: () => null,
        set: () => {},
        keys: () => [],
    }),
    transport,
});

describe('Bandcamp HTML & JSON parsers', () => {
    it('parses search HTML for albums and tracks with pagination flag', () => {
        const res = parseBandcampSearchHtml(SAMPLE_SEARCH_HTML);
        expect(res.hasMore).toBe(true);
        expect(res.albums).toHaveLength(1);
        expect(res.albums[0].name).toBe('Glass Harbor');
        expect(res.albums[0].artists?.[0].name).toBe('Clara Vance');
        expect(res.albums[0].trackCount).toBe(8);
        expect(res.albums[0].data?.itemUrl).toBe('https://midnightlabel.bandcamp.com/album/glass-harbor');

        expect(res.songs).toHaveLength(1);
        expect(res.songs[0].title).toBe('Harbor Lights');
        expect(res.songs[0].album?.name).toBe('Glass Harbor');
        expect(res.songs[0].artists[0].name).toBe('Clara Vance');
        expect(res.songs[0].id).toBe('bc:t:66001');
    });

    it('parses album data-tralbum HTML including mp3-128 stream links and static lyrics', () => {
        const parsed = parseTralbumHtml(SAMPLE_TRALBUM_HTML, 'https://midnightlabel.bandcamp.com/album/glass-harbor');
        expect(parsed).not.toBeNull();
        expect(parsed?.tracks).toHaveLength(2);
        expect(parsed?.tracks[0].durationMs).toBe(214_500);
        expect(parsed?.streamUrlByTrackId['bc:t:66001']).toBe('https://t4.bcbits.com/stream/fresh-token-1/mp3-128/66001');
        expect(parsed?.lyricsByTrackId['bc:t:66001']).toContain('Lanterns drift across the bay');
        expect(parsed?.lyricsByTrackId['bc:t:66002']).toBeUndefined();
    });

    it('parses collection summary, purchased collection, and wishlist JSON payloads', () => {
        const summary = parseCollectionSummary(JSON.stringify({
            fan_id: 4242,
            collection_summary: {
                fan_id: 4242,
                username: 'foliafan',
                name: 'Folia Fan',
                photo_id: 8080,
                tralbum_lookup: { a55001: {}, a55002: {} },
            },
        }));
        expect(summary).toEqual({
            fanId: '4242',
            username: 'foliafan',
            name: 'Folia Fan',
            avatarUrl: 'https://f4.bcbits.com/img/0000008080_41.jpg',
            itemCount: 2,
        });

        const purchased = parseFanCollectionItems(JSON.stringify({
            more_available: false,
            items: [{
                tralbum_id: 55001,
                tralbum_type: 'a',
                band_id: 9001,
                band_name: 'Clara Vance',
                item_title: 'Glass Harbor',
                item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                item_art_id: 101010,
                num_streamable_tracks: 8,
            }],
        }), 'collection');
        expect(purchased.items).toHaveLength(1);
        expect(purchased.items[0].data?.collectionGroup).toBe('collection');
        expect(purchased.items[0].isOwned).toBe(true);

        const wishlist = parseFanCollectionItems(JSON.stringify({
            more_available: true,
            last_token: '173000:1:a::',
            items: [{
                tralbum_id: 77001,
                tralbum_type: 't',
                band_id: 9002,
                band_name: 'Solstice Tape',
                item_title: 'Autumn Static',
                item_url: 'https://solsticetape.bandcamp.com/track/autumn-static',
                item_art_id: 303030,
                num_streamable_tracks: 1,
            }],
        }), 'wishlist');
        expect(wishlist.hasMore).toBe(true);
        expect(wishlist.items[0].data?.collectionGroup).toBe('wishlist');
        expect(wishlist.items[0].data?.itemType).toBe('track');
    });

    it('joins story_list to tralbum metadata and resolves feed URL hints on both endpoints', () => {
        const payload = { stories: { story_list: [{ tralbum_id: 91, item_type: 'a' }], tralbums: {
            a91: { title: 'Glass Harbor', url_hints: { subdomain: 'midnightlabel', slug: 'glass-harbor' },
                featured_track: { id: 42, title: 'Harbor Lights', duration: 30.25, title_link: '/track/lights' } },
        } } };
        const subtitles = { newRelease: (x: string) => x, fanPurchase: (x: string) => x, featured: (x: string) => x };
        const html = `<div data-blob="${encodeAttr({ feed_data: payload })}"></div>`;
        const page = parseMusicFeedUpdates(JSON.stringify(payload), subtitles);
        expect(parseMusicFeedHtml(html, subtitles).items).toEqual(page.items);
        expect(page.items[0].collection.data).toMatchObject({ tralbumId: '91',
            itemUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor', featuredTrack: {
                id: 'bc:t:42', durationMs: 30250, pageUrl: 'https://midnightlabel.bandcamp.com/track/lights',
            } });
        expect(parseCollectionSummary(JSON.stringify({ fan_id: 5, url: 'https://bandcamp.com/foliafan/' })))
            .toMatchObject({ username: 'foliafan', profileUrl: 'https://bandcamp.com/foliafan' });
    });

    it('parses Music Feed HTML & updates while preserving new-release and supporter recommendation context', () => {
        const subtitles = {
            newRelease: (artist: string) => `新发行 · ${artist}`,
            fanPurchase: (fan: string, comment?: string) => (comment ? `${fan} 购买并推荐：“${comment}”` : `${fan} 购买并推荐`),
            featured: (artist: string) => `精选推荐 · ${artist}`,
        };
        const feed = parseMusicFeedHtml(SAMPLE_FEED_HTML, subtitles);
        expect(feed.crumb).toBe('|crumb-token-123');
        expect(feed.oldestStoryDate).toBe(1730000100);
        expect(feed.hasMore).toBe(true);
        expect(feed.items).toHaveLength(2);
        expect(feed.items[0].subtitle).toBe('新发行 · Clara Vance');
        expect(feed.items[1].subtitle).toContain('Mina 购买并推荐');
        expect(feed.items[1].subtitle).toContain('Warm analog synth textures');

        const next = parseMusicFeedUpdates(JSON.stringify({
            stories: {
                oldest_story_date: 1729990000,
                entries: [{
                    story_type: 'nr',
                    story_date: 1729995000,
                    item_type: 'a',
                    tralbum_id: 88001,
                    band_name: 'Night Ferry',
                    item_title: 'Blue Signal',
                    item_url: 'https://nightferry.bandcamp.com/album/blue-signal',
                    item_art_id: 404040,
                }],
            },
        }), subtitles);
        expect(next.items).toHaveLength(1);
        expect(next.items[0].collection.name).toBe('Blue Signal');
        expect(() => parseMusicFeedUpdates('<html>offline</html>', subtitles)).toThrow();
        expect(() => parseMusicFeedUpdates('{"error":"unavailable"}', subtitles)).toThrow();
    });

    it('parses Bandcamp Discover JSON and handles bcbits cover sizing', () => {
        const discover = parseDiscoverResponse(JSON.stringify({
            cursor: 'next-cursor-99',
            result_count: 100,
            results: [{
                id: 55001,
                result_type: 'a',
                title: 'Glass Harbor',
                album_artist: 'Clara Vance',
                band_genre_name: 'ambient',
                band_location: 'Reykjavik',
                item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                primary_image: { image_id: 101010 },
                track_count: 8,
            }],
        }));
        expect(discover.hasMore).toBe(true);
        expect(discover.nextCursor).toBe('next-cursor-99');
        expect(discover.items[0].subtitle).toBe('Clara Vance · ambient · Reykjavik');
        expect(discover.items[0].collection.coverUrl).toBe(bandcampArtUrl(101010, 10));

        const sized = bandcampCovers.sized(new URL('https://f4.bcbits.com/img/a101010_10.jpg'), 256);
        expect(sized).toBe('https://f4.bcbits.com/img/a101010_2.jpg');
        expect(bandcampCovers.identity(new URL('https://f4.bcbits.com/img/a101010_2.jpg'))).toBe('bandcamp:/img/a101010');

        // Bandcamp fan/artist `00`-prefixed photos must NEVER be rewritten to album-art format codes.
        expect(bandcampPhotoUrl(24936616)).toBe('https://f4.bcbits.com/img/0024936616_41.jpg');
        expect(bandcampPhotoUrl(4745804)).toBe('https://f4.bcbits.com/img/0004745804_41.jpg');
        const avatarUrl = new URL('https://f4.bcbits.com/img/0024936616_41.jpg');
        expect(bandcampCovers.sized(new URL(avatarUrl.href), 96)).toBeNull();
        expect(bandcampCovers.original?.(new URL(avatarUrl.href))).toBeNull();
        expect(bandcampCovers.identity(new URL(avatarUrl.href))).toBe('bandcamp:/img/0024936616');
    });

    it('parses fan profile HTML fan_data.photo.image_id and populates cached avatarUrl in auth@1.getLoginStatus', async () => {
        const fanProfileHtml = `<html><body><div id="pagedata" data-blob="${encodeAttr({
            fan_data: {
                fan_id: 4242,
                username: 'pitchfork',
                name: 'Pitchfork',
                photo: { image_id: 24936616, width: 640, height: 640 },
            },
        })}"></div></body></html>`;
        expect(parseFanProfileAvatar(fanProfileHtml)).toBe('https://f4.bcbits.com/img/0024936616_41.jpg');

        let profileFetches = 0;
        const stableUpdatedAt = 1_760_000_000_000;
        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/api/fan/2/collection_summary')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            collection_summary: { fan_id: 4242, username: 'pitchfork', name: 'Pitchfork' },
                        }),
                    };
                }
                if (req.url === 'https://bandcamp.com/pitchfork') {
                    profileFetches += 1;
                    return { ok: true, status: 200, statusText: 'OK', bodyText: fanProfileHtml };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: stableUpdatedAt }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: stableUpdatedAt }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'authenticated', hasCookie: true, updatedAt: stableUpdatedAt }),
        };

        const def = createSource(createTestEnv(transport));
        const user1 = await def.capabilities['auth@1']!.getLoginStatus();
        expect(user1).toEqual({
            id: '4242',
            nickname: 'Pitchfork',
            avatarUrl: 'https://f4.bcbits.com/img/0024936616_41.jpg',
        });
        expect(profileFetches).toBe(1);

        // Second getLoginStatus reuses the cached fan avatar without refetching the fan page HTML.
        const user2 = await def.capabilities['auth@1']!.getLoginStatus();
        expect(user2?.avatarUrl).toBe('https://f4.bcbits.com/img/0024936616_41.jpg');
        expect(profileFetches).toBe(1);
    });
});

describe('Bandcamp Folium 2 source lifecycle', () => {
    it('supports anonymous Discover, fresh stream resolution on playback, WebView login, Collection/Wishlist, and Music Feed', async () => {
        let authenticated = false;
        let streamFetchCount = 0;

        const requestMock = vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
            if (req.url.includes('/api/discover/1/discover_web')) {
                return {
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    bodyText: JSON.stringify({
                        cursor: 'disc-2',
                        result_count: 50,
                        results: [{
                            id: 55001,
                            result_type: 'a',
                            title: 'Glass Harbor',
                            album_artist: 'Clara Vance',
                            band_genre_name: 'ambient',
                            item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                            primary_image: { image_id: 101010 },
                        }],
                    }),
                };
            }
            if (req.url.includes('/album/glass-harbor') || req.url.includes('/track/harbor-lights')) {
                streamFetchCount += 1;
                const dynamic = {
                    ...SAMPLE_TRALBUM_OBJECT,
                    trackinfo: SAMPLE_TRALBUM_OBJECT.trackinfo.map((t, i) => ({
                        ...t,
                        file: { 'mp3-128': `https://t4.bcbits.com/stream/sig-${streamFetchCount}/mp3-128/${66001 + i}` },
                    })),
                };
                return {
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    bodyText: `<script data-tralbum="${encodeAttr(dynamic)}"></script>`,
                };
            }
            if (req.url.includes('/api/fan/2/collection_summary')) {
                return {
                    ok: authenticated,
                    status: authenticated ? 200 : 401,
                    statusText: authenticated ? 'OK' : 'Unauthorized',
                    bodyText: authenticated
                        ? JSON.stringify({ collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' } })
                        : JSON.stringify({ error: true }),
                };
            }
            if (req.url.includes('/api/fancollection/1/collection_items')) {
                return {
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    bodyText: JSON.stringify({
                        more_available: false,
                        items: [{
                            tralbum_id: 55001,
                            tralbum_type: 'a',
                            band_name: 'Clara Vance',
                            item_title: 'Glass Harbor',
                            item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                            item_art_id: 101010,
                            num_streamable_tracks: 2,
                        }],
                    }),
                };
            }
            if (req.url.includes('/api/fancollection/1/wishlist_items')) {
                return {
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    bodyText: JSON.stringify({
                        more_available: false,
                        items: [{
                            tralbum_id: 77001,
                            tralbum_type: 't',
                            band_name: 'Solstice Tape',
                            item_title: 'Autumn Static',
                            item_url: 'https://solsticetape.bandcamp.com/track/autumn-static',
                            item_art_id: 303030,
                            num_streamable_tracks: 1,
                        }],
                    }),
                };
            }
            if (req.url.includes('/foliafan/feed')) {
                return { ok: true, status: 200, statusText: 'OK', bodyText: SAMPLE_FEED_HTML };
            }
            return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
        });

        const transport: BandcampTransport = {
            request: requestMock,
            getAuthStatus: async () => ({ hasCookie: authenticated, updatedAt: authenticated ? Date.now() : null }),
            saveCookie: async () => {
                authenticated = true;
                return { hasCookie: true, updatedAt: Date.now() };
            },
            clearAuth: async () => {
                authenticated = false;
                return { hasCookie: false, updatedAt: null };
            },
            openWebLogin: async () => {
                authenticated = true;
                return { status: 'authenticated', hasCookie: true, updatedAt: Date.now() };
            },
        };

        const def = createSource(createTestEnv(transport));
        // Anonymous explore falls back to Discover
        const anonExplore = await def.capabilities['explore@1']!.getFeed();
        expect(anonExplore.sections[0].id).toBe('bandcamp-discover');
        expect(anonExplore.sections[0].items).toHaveLength(1);

        // Opening album & playing resolves fresh mp3-128 URL every time
        const firstCol = anonExplore.sections[0].items[0];
        expect(firstCol.kind).toBe('collection');
        const albumTracks = await def.capabilities['catalog@1']!.getAlbumTracks!(
            firstCol.kind === 'collection' ? firstCol.collection.id : '',
            50,
            0,
            firstCol.kind === 'collection' ? firstCol.collection : undefined,
        );
        expect(albumTracks.items).toHaveLength(2);

        const audio1 = await def.capabilities['playback.audio@1']!.getAudioSource(albumTracks.items[0], 'standard');
        const audio2 = await def.capabilities['playback.audio@1']!.getAudioSource(albumTracks.items[0], 'standard');
        expect(audio1?.url).toBe(audio2?.url);
        expect(audio2?.url).toContain('/mp3-128/66001');

        // Lyrics return static text for track 1 and safe null for track 2
        const lyr1 = await def.capabilities['lyrics@1']!.getLyrics(albumTracks.items[0]);
        const lyr2 = await def.capabilities['lyrics@1']!.getLyrics(albumTracks.items[1]);
        expect(lyr1?.main?.text).toContain('Lanterns drift across the bay');
        expect(lyr2).toBeNull();

        // WebView login switches explore to Music Feed and unlocks Collection + Wishlist
        const loginKey = await def.capabilities['auth@1']!.startLogin!();
        await def.capabilities['auth@1']!.openLoginPage!(loginKey);
        expect(await def.capabilities['auth@1']!.checkLogin!(loginKey)).toEqual({ state: 'confirmed' });

        const user = await def.capabilities['auth@1']!.getLoginStatus();
        expect(user?.nickname).toBe('Folia Fan');

        const userAlbums = await def.capabilities['library@1']!.getUserAlbums!(user!.id, 50, 0);
        expect(userAlbums.items.map(item => item.data?.collectionGroup)).toEqual(['collection', 'wishlist']);

        const authedExplore = await def.capabilities['explore@1']!.getFeed();
        expect(authedExplore.sections.map(section => section.id)).toEqual(['bandcamp-music-feed', 'bandcamp-discover']);
        const card = authedExplore.sections[0].items[0];
        if (card.kind !== 'collection') throw new Error('expected album');
        expect(card.collection.data?.featuredTrack).toMatchObject({ id: 'bc:t:66002', durationMs: 185000, trackNumber: 2 });
        const featured = await def.capabilities['songs@1']!.getSong('bc:t:66002');
        expect(featured?.title).toBe('Foghorn Prelude');
        expect((await def.capabilities['playback.audio@1']!.getAudioSource(featured!, 'standard'))?.url).toContain('/feed/mp3-128/66002');
        const catalog = def.capabilities['catalog@1']!;
        const detail = await catalog.getAlbumDetail!(card.collection.id, card.collection);
        expect(detail?.data?.featuredTrack).toMatchObject({ id: 'bc:t:66002' });
        const fallback = await catalog.getAlbumDetail!(card.collection.id, { ...card.collection, data: { itemUrl: card.collection.data!.itemUrl } });
        expect(fallback?.data?.featuredTrack).toMatchObject({ id: 'bc:t:66001' });
        expect(authedExplore.sections[0].items).toHaveLength(2);
    });

    it.each([
        { mode: 'feed stream', hasStream: true },
        { mode: 'album page', hasStream: false },
    ])('plays the featured second track using the $mode', async ({ hasStream }) => {
        const albumUrl = SAMPLE_TRALBUM_OBJECT.url;
        const track = SAMPLE_TRALBUM_OBJECT.trackinfo[1];
        const feedStream = 'https://t4.bcbits.com/stream/featured/mp3-128/66002';
        const entry = {
            item_url: albumUrl,
            item_title: SAMPLE_TRALBUM_OBJECT.current.title,
            tralbum_id: SAMPLE_TRALBUM_OBJECT.id,
            featured_track_id: track.track_id,
            featured_track_title: track.title,
            ...(hasStream ? { streaming_url: feedStream } : {}),
        };
        const pages = new Map([
            ['https://bandcamp.com/api/fan/2/collection_summary', JSON.stringify({ fan_id: 42, username: 'listener', photo_id: 7 })],
            ['https://bandcamp.com/listener/feed', `<div data-blob="${encodeAttr({ feed_data: { stories: { entries: [entry] } } })}"></div>`],
            ['https://bandcamp.com/api/discover/1/discover_web', JSON.stringify({ results: [] })],
            [albumUrl, SAMPLE_TRALBUM_HTML],
        ]);
        const request = vi.fn(async ({ url }: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
            const bodyText = pages.get(url);
            return bodyText === undefined
                ? { ok: false, status: 404, statusText: 'Not Found', bodyText: '' }
                : { ok: true, status: 200, statusText: 'OK', bodyText };
        });
        const source = createSource(createTestEnv({
            request,
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: null }),
            saveCookie: vi.fn(),
            clearAuth: vi.fn(),
            openWebLogin: vi.fn(),
        }));
        const feed = await source.capabilities['explore@1']!.getFeed();
        const card = feed.sections.find(section => section.id === 'bandcamp-music-feed')?.items[0];
        const hint = card?.kind === 'collection' && card.collection.data?.featuredTrack;
        if (!hint || typeof hint !== 'object' || Array.isArray(hint) || typeof hint.id !== 'string') {
            throw new Error('Expected a featured track ID on the feed card');
        }
        const song = await source.capabilities['songs@1']!.getSong(hint.id);
        if (!song) throw new Error('Expected the feed to register its featured track');
        expect(song.id).toBe('bc:t:66002');
        request.mockClear();
        const audio = await source.capabilities['playback.audio@1']!.getAudioSource(song, 'standard');
        expect(audio?.url).toBe(hasStream ? feedStream : track.file['mp3-128']);
        expect(request.mock.calls.map(([req]) => [req.method, req.url])).toEqual(hasStream ? [] : [['GET', albumUrl]]);
    });

    it('parses camelCase discover_web payloads and falls back to fuzzysearch JSON when HTML search is empty', async () => {
        const camelDiscover = parseDiscoverResponse(JSON.stringify({
            resultCount: 120,
            cursor: 'next-cursor-1',
            results: [
                {
                    itemId: 3039092472,
                    itemType: 'a',
                    resultType: 'a',
                    title: 'Entropy',
                    itemUrl: 'https://kinggizzard.bandcamp.com/album/entropy?from=discover_page',
                    primaryImage: { imageId: 743692592, isArt: true },
                    bandId: 2632533392,
                    bandName: 'King Gizzard & The Lizard Wizard',
                    bandLocation: 'Melbourne',
                },
            ],
        }));
        expect(camelDiscover.hasMore).toBe(true);
        expect(camelDiscover.nextCursor).toBe('next-cursor-1');
        expect(camelDiscover.items).toHaveLength(1);
        expect(camelDiscover.items[0].collection.id).toBe('bc:a:3039092472');
        expect(camelDiscover.items[0].collection.coverUrl).toBe('https://f4.bcbits.com/img/a743692592_10.jpg');
        expect(camelDiscover.items[0].collection.data?.itemUrl).toBe('https://kinggizzard.bandcamp.com/album/entropy');

        const fuzzy = parseBandcampFuzzySearchJson(JSON.stringify({
            results: [
                {
                    type: 'a',
                    id: 4061576051,
                    art_id: 3954217503,
                    name: 'Ambient Breakbeat Sample Pack',
                    band_id: 851846867,
                    band_name: 'Om Unit',
                    url: 'https://omunit.bandcamp.comhttps://omunit.bandcamp.com/album/ambient-breakbeat-sample-pack',
                },
                {
                    type: 't',
                    id: 778899,
                    art_id: 123456,
                    name: 'Drift Signal',
                    band_id: 851846867,
                    band_name: 'Om Unit',
                    album_name: 'Ambient Breakbeat Sample Pack',
                    url: 'https://omunit.bandcamp.com/track/drift-signal',
                },
            ],
        }));
        expect(fuzzy.albums).toHaveLength(1);
        expect(fuzzy.albums[0].data?.itemUrl).toBe('https://omunit.bandcamp.com/album/ambient-breakbeat-sample-pack');
        expect(fuzzy.songs).toHaveLength(1);
        expect(fuzzy.songs[0].id).toBe('bc:t:778899');
        expect(fuzzy.songs[0].album?.name).toBe('Ambient Breakbeat Sample Pack');

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/search?')) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: '<html><body>no list</body></html>' };
                }
                if (req.url.includes('/api/fuzzysearch/2/app_autocomplete')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            results: [
                                {
                                    type: 'a',
                                    id: 4061576051,
                                    art_id: 3954217503,
                                    name: 'Ambient Breakbeat Sample Pack',
                                    band_id: 851846867,
                                    band_name: 'Om Unit',
                                    url: 'https://omunit.bandcamp.com/album/ambient-breakbeat-sample-pack',
                                },
                            ],
                        }),
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        const def = createSource(createTestEnv(transport));
        const albums = await def.capabilities['search@1']!.searchAlbums!('ambient', 20, 0);
        expect(albums.items).toHaveLength(1);
        expect(albums.items[0].name).toBe('Ambient Breakbeat Sample Pack');
    });

    it('detects Fastly challenge HTML, falls back to Discover v3 get_web, and hydrates Music Feed lazily when crumb is present', async () => {
        const fastlyHtml = '<!DOCTYPE html><html lang="en"><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"/><script src="/_fs-ch-123/script.js"></script></head><body></body></html>';
        expect(isBandcampFastlyChallengeHtml(fastlyHtml)).toBe(true);
        expect(isBandcampFastlyChallengeHtml(SAMPLE_SEARCH_HTML)).toBe(false);

        const v3Payload = JSON.stringify({
            items: [
                {
                    type: 'a',
                    id: 909090,
                    band_id: 7070,
                    primary_text: 'Solar Drift',
                    secondary_text: 'Kuro',
                    genre_text: 'ambient',
                    publish_date: '05 Dec 2026 00:00:00 GMT',
                    art_id: 445566,
                    url_hints: {
                        subdomain: 'kurolab',
                        custom_domain: null,
                        custom_domain_verified: null,
                        slug: 'solar-drift',
                        item_type: 'a',
                    },
                },
            ],
        });
        const parsedV3 = parseDiscoverV3Response(v3Payload, 0);
        expect(parsedV3.items).toHaveLength(1);
        expect(parsedV3.items[0].collection.id).toBe('bc:a:909090');
        expect(parsedV3.items[0].collection.data?.itemUrl).toBe('https://kurolab.bandcamp.com/album/solar-drift');
        expect(parsedV3.items[0].collection.coverUrl).toBe('https://f4.bcbits.com/img/a445566_10.jpg');
        expect(parsedV3.nextCursor).toBe('1');

        let feedUserAgent = '';
        let blocked = false;
        let profileCrumb = false;
        let lastParams = new URLSearchParams();
        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/api/discover/1/discover_web')) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: fastlyHtml };
                }
                if (req.url.includes('/api/discover/3/get_web')) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: v3Payload };
                }
                if (req.url.includes('/api/fan/2/collection_summary')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
                        }),
                    };
                }
                if (req.url.endsWith('/foliafan') && profileCrumb) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText:
                        `<div data-crumbs="${encodeAttr({ fan_dash_feed_updates: '|profile-crumb' })}"></div>` };
                }
                if (req.url.endsWith('/foliafan/feed')) {
                    feedUserAgent = req.headers?.['User-Agent'] ?? '';
                    if (profileCrumb) return { ok: true, status: 200, statusText: 'OK', bodyText: '<html></html>' };
                    if (blocked) return { ok: false, status: 403, statusText: 'Forbidden', bodyText: fastlyHtml };
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: `<div id="js-crumbs-data" data-crumbs="${encodeAttr({ fan_dash_feed_updates: '|lazy-crumb' })}"></div><div id="pagedata" data-blob="${encodeAttr({ fan_data: { fan_id: 4242 }, feed_data: { stories: { entries: [] } } })}"></div>`,
                    };
                }
                if (req.url.endsWith('/fan_dash_feed_updates')) {
                    lastParams = new URLSearchParams(req.body);
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            stories: {
                                oldest_story_date: 1730000100,
                                entries: [
                                    {
                                        story_type: 'nr',
                                        story_date: 1730000900,
                                        item_type: 'a',
                                        tralbum_id: 55001,
                                        band_id: 9001,
                                        band_name: 'Clara Vance',
                                        item_title: 'Glass Harbor',
                                        item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                                        item_art_id: 101010,
                                    },
                                ],
                            },
                        }),
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        // Anonymous Discover falls back cleanly from Fastly-challenged v1 to v3 get_web.
        const anonDef = createSource(createTestEnv(transport));
        const discoverFeed = await anonDef.capabilities['explore@1']!.getFeed();
        expect(discoverFeed.sections[0].items).toHaveLength(1);
        expect(discoverFeed.sections[0].moreCursor).toBe('disc3:top:1');

        // Authenticated Music Feed sends Desktop UA and hydrates lazily via /fan_dash_feed_updates when crumb is present.
        const authedTransport: BandcampTransport = {
            ...transport,
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
        };
        const authedDef = createSource(createTestEnv(authedTransport));
        const feedRes = await authedDef.capabilities['explore@1']!.getFeed();
        expect(feedUserAgent).toContain('Windows NT');
        expect(feedRes.sections[0].id).toBe('bandcamp-music-feed');
        expect(feedRes.sections[0].items).toHaveLength(1);
        blocked = true;
        const blockedAt = Math.floor(Date.now() / 1000);
        const challenged = await authedDef.capabilities['explore@1']!.getFeed();
        // The HTML page is challenged, but the JSON endpoint still answers: the feed asks it once from "now".
        expect(challenged.sections.map(section => [section.id, section.items.length])).toEqual([
            ['bandcamp-music-feed', 1], ['bandcamp-discover', 1],
        ]);
        expect(Number(lastParams.get('older_than'))).toBeGreaterThanOrEqual(blockedAt);
        blocked = false;
        profileCrumb = true;
        expect((await authedDef.capabilities['explore@1']!.getFeed()).sections[0].items).toHaveLength(1);
        expect(lastParams.get('fan_id')).toBe('4242');
        expect(lastParams.get('crumb')).toBe('|profile-crumb');
    });

    it('resolves anonymous Bandcamp track search via autocomplete_elastic and falls back to matched album tralbum hydration when elastic is Fastly-blocked', async () => {
        const fastlyHtml = '<!DOCTYPE html><html lang="en"><head><script src="/_fs-ch-abc/script.js"></script></head><body></body></html>';
        const elasticJson = JSON.stringify({
            auto: {
                results: [
                    {
                        type: 't',
                        id: 2062499969,
                        art_id: 1925021873,
                        name: 'RESONANCE - Sharpened Floor',
                        band_id: 1804125928,
                        band_name: 'RESONANCE',
                        album_id: 2984089479,
                        album_name: 'DUSK EP 05',
                        item_url_root: 'https://duskrecords.bandcamp.com',
                        item_url_path: 'https://duskrecords.bandcamp.com/track/resonance-sharpened-floor-2',
                    },
                ],
            },
        });
        const parsedElastic = parseBandcampElasticSearchJson(elasticJson);
        expect(parsedElastic.songs).toHaveLength(1);
        expect(parsedElastic.songs[0].id).toBe('bc:t:2062499969');
        expect(parsedElastic.songs[0].data?.pageUrl).toBe('https://duskrecords.bandcamp.com/track/resonance-sharpened-floor-2');

        let elasticBlocked = false;
        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/search?')) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: fastlyHtml };
                }
                if (req.url.includes('/api/bcsearch_public_api/1/autocomplete_elastic')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: elasticBlocked ? fastlyHtml : elasticJson,
                    };
                }
                if (req.url.includes('/api/fuzzysearch/2/app_autocomplete')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            results: [
                                {
                                    type: 'a',
                                    id: 55001,
                                    art_id: 101010,
                                    name: 'Glass Harbor',
                                    band_id: 9001,
                                    band_name: 'Clara Vance',
                                    url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                                },
                            ],
                        }),
                    };
                }
                if (req.url === 'https://midnightlabel.bandcamp.com/album/glass-harbor') {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: SAMPLE_TRALBUM_HTML };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        const def = createSource(createTestEnv(transport));
        // Primary fallback: autocomplete_elastic returns playable tracks.
        const elasticTracks = await def.capabilities['search@1']!.searchSongs('resonance', 20, 0);
        expect(elasticTracks.items).toHaveLength(1);
        expect(elasticTracks.items[0].title).toBe('RESONANCE - Sharpened Floor');

        // Secondary fallback: even when both HTML search and elastic are Fastly-blocked, fuzzy album hydration returns real playable tracks.
        elasticBlocked = true;
        const hydratedTracks = await def.capabilities['search@1']!.searchSongs('glass harbor', 20, 0);
        expect(hydratedTracks.items).toHaveLength(2);
        expect(hydratedTracks.items[0].id).toBe('bc:t:66001');
    });

    it('resolves album drawer tracks when clicking an album ref from Bandcamp track search (upgrading via album_url and falling back on standalone singles)', async () => {
        const fastlyHtml = '<!DOCTYPE html><html lang="en"><head><script src="/_fs-ch-abc/script.js"></script></head><body></body></html>';
        const trackWithParentAlbumHtml = `<html><body><script data-tralbum="${encodeAttr({
            item_type: 'track',
            id: 66001,
            band_id: 9001,
            artist: 'Clara Vance',
            art_id: 101010,
            url: 'https://midnightlabel.bandcamp.com/track/harbor-lights',
            album_url: '/album/glass-harbor',
            current: { id: 66001, album_id: 55001, title: 'Harbor Lights' },
            trackinfo: [
                {
                    track_id: 66001,
                    title: 'Harbor Lights',
                    duration: 214.5,
                    title_link: '/track/harbor-lights',
                    file: { 'mp3-128': 'https://t4.bcbits.com/stream/t1/mp3-128/66001' },
                },
            ],
        })}"></script></body></html>`;
        const standaloneSingleHtml = `<html><body><script data-tralbum="${encodeAttr({
            item_type: 'track',
            id: 88001,
            band_id: 9002,
            artist: 'Solo Act',
            art_id: 202020,
            url: 'https://soloact.bandcamp.com/track/night-signal',
            album_url: null,
            current: { id: 88001, title: 'Night Signal' },
            trackinfo: [
                {
                    track_id: 88001,
                    title: 'Night Signal',
                    duration: 180,
                    title_link: '/track/night-signal',
                    file: { 'mp3-128': 'https://t4.bcbits.com/stream/t2/mp3-128/88001' },
                },
            ],
        })}"></script></body></html>`;

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/search?')) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: fastlyHtml };
                }
                if (req.url.includes('/api/bcsearch_public_api/1/autocomplete_elastic')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            auto: {
                                results: [
                                    {
                                        type: 't',
                                        id: 66001,
                                        art_id: 101010,
                                        name: 'Harbor Lights',
                                        band_id: 9001,
                                        band_name: 'Clara Vance',
                                        album_id: 55001,
                                        album_name: 'Glass Harbor',
                                        item_url_root: 'https://midnightlabel.bandcamp.com',
                                        item_url_path: 'https://midnightlabel.bandcamp.com/track/harbor-lights',
                                    },
                                    {
                                        type: 't',
                                        id: 88001,
                                        art_id: 202020,
                                        name: 'Night Signal',
                                        band_id: 9002,
                                        band_name: 'Solo Act',
                                        album_id: 88009,
                                        album_name: 'Night Signal Single',
                                        item_url_root: 'https://soloact.bandcamp.com',
                                        item_url_path: 'https://soloact.bandcamp.com/track/night-signal',
                                    },
                                ],
                            },
                        }),
                    };
                }
                if (req.url === 'https://midnightlabel.bandcamp.com/track/harbor-lights') {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: trackWithParentAlbumHtml };
                }
                if (req.url === 'https://midnightlabel.bandcamp.com/album/glass-harbor') {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: SAMPLE_TRALBUM_HTML };
                }
                if (req.url === 'https://soloact.bandcamp.com/track/night-signal') {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: standaloneSingleHtml };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        const def = createSource(createTestEnv(transport));
        const searchPage = await def.capabilities['search@1']!.searchSongs('harbor', 20, 0);
        expect(searchPage.items).toHaveLength(2);

        // Clicking album subtitle on a track belonging to a full album resolves its full multi-track album via album_url.
        const fullAlbumId = searchPage.items[0].album!.id;
        const fullAlbumTracks = await def.capabilities['catalog@1']!.getAlbumTracks!(fullAlbumId, 50, 0);
        expect(fullAlbumTracks.items).toHaveLength(2);
        expect(fullAlbumTracks.items.map(t => t.title)).toEqual(['Harbor Lights', 'Foghorn Prelude']);
        const fullAlbumDetail = await def.capabilities['catalog@1']!.getAlbumDetail!(fullAlbumId);
        expect(fullAlbumDetail?.name).toBe('Glass Harbor');
        expect(fullAlbumDetail?.trackCount).toBe(2);

        // Clicking album subtitle on a standalone single without album_url still surfaces the single track (never empty).
        const singleAlbumId = searchPage.items[1].album!.id;
        const singleTracks = await def.capabilities['catalog@1']!.getAlbumTracks!(singleAlbumId, 50, 0);
        expect(singleTracks.items).toHaveLength(1);
        expect(singleTracks.items[0].title).toBe('Night Signal');
    });

    it('paginates collection_items and wishlist_items independently past 100 without starving either group', async () => {
        const makeItems = (prefix: string, start: number, count: number, type: 'a' | 't') => (
            Array.from({ length: count }, (_, idx) => {
                const n = start + idx;
                return {
                    tralbum_id: n,
                    tralbum_type: type,
                    band_name: `${prefix} Artist ${n}`,
                    item_title: `${prefix} Release ${n}`,
                    item_url: `https://label.bandcamp.com/${type === 't' ? 'track' : 'album'}/${prefix.toLowerCase()}-${n}`,
                    item_art_id: 500000 + n,
                    num_streamable_tracks: 5,
                };
            })
        );

        const collectionPage1 = makeItems('Col', 1, 100, 'a');
        const collectionPage2 = [collectionPage1[99], ...makeItems('Col', 101, 25, 'a')]; // includes 1 overlap to verify dedup
        const wishlistPage1 = makeItems('Wish', 1001, 100, 'a');
        const wishlistPage2 = makeItems('Wish', 1101, 15, 't');

        const collectionTokens: string[] = [];
        const wishlistTokens: string[] = [];

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                const body = req.body ? JSON.parse(req.body) as { older_than_token?: string } : {};
                if (req.url.includes('/api/fancollection/1/collection_items')) {
                    const token = String(body.older_than_token ?? '');
                    collectionTokens.push(token);
                    if (collectionTokens.length === 1) {
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                more_available: true,
                                last_token: '1700000100:100:a::',
                                collection_count: 125,
                                items: collectionPage1,
                            }),
                        };
                    }
                    // Repeat last_token with more_available: true to also verify infinite-loop protection
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: true,
                            last_token: '1700000100:100:a::',
                            collection_count: 125,
                            items: collectionPage2,
                        }),
                    };
                }
                if (req.url.includes('/api/fancollection/1/wishlist_items')) {
                    const token = String(body.older_than_token ?? '');
                    wishlistTokens.push(token);
                    if (wishlistTokens.length === 1) {
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                more_available: true,
                                last_token: '1700000200:1100:a::',
                                wishlist_count: 115,
                                items: wishlistPage1,
                            }),
                        };
                    }
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: false,
                            last_token: '1700000215:1115:t::',
                            wishlist_count: 115,
                            items: wishlistPage2,
                        }),
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'authenticated', hasCookie: true, updatedAt: Date.now() }),
        };

        const def = createSource(createTestEnv(transport));
        const page1 = await def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0);
        // On-demand cursor pagination: first page (60 items) fetches only 1 page per stream (2 POSTs total).
        expect(collectionTokens).toHaveLength(1);
        expect(wishlistTokens).toHaveLength(1);

        // First page (60 items) surfaces BOTH Collection (30) and Wishlist (30) with authoritative group totals.
        expect(page1.total).toBe(240);
        expect(page1.hasMore).toBe(true);
        const p1Collections = page1.items.filter(item => item.data?.collectionGroup === 'collection');
        const p1Wishlists = page1.items.filter(item => item.data?.collectionGroup === 'wishlist');
        expect(p1Collections).toHaveLength(30);
        expect(p1Wishlists).toHaveLength(30);
        expect(p1Collections[0].data?.collectionGroupTotal).toBe(125);
        expect(p1Wishlists[0].data?.collectionGroupTotal).toBe(115);

        // Pages 2 & 3 (offsets 60 and 120) are served from the 200-item local buffer with 0 extra HTTP calls.
        const page2 = await def.capabilities['library@1']!.getUserAlbums!('4242', 60, page1.nextOffset ?? 0);
        expect(page2.items).toHaveLength(60);
        expect(page2.hasMore).toBe(true);
        expect(collectionTokens).toHaveLength(1);
        expect(wishlistTokens).toHaveLength(1);

        const page3 = await def.capabilities['library@1']!.getUserAlbums!('4242', 60, page2.nextOffset ?? 0);
        expect(page3.items).toHaveLength(60);
        expect(page3.hasMore).toBe(true);
        expect(collectionTokens).toHaveLength(1);
        expect(wishlistTokens).toHaveLength(1);

        // Page 4 (offset 180) exhausts the local buffer and fetches page 2 for both streams along lastToken.
        const all = [...page1.items, ...page2.items, ...page3.items];
        let cursor = page3.nextOffset ?? 0;
        let hasMore = page3.hasMore;
        while (hasMore) {
            const next = await def.capabilities['library@1']!.getUserAlbums!('4242', 60, cursor);
            all.push(...next.items);
            cursor = next.nextOffset ?? cursor;
            hasMore = next.hasMore;
        }
        expect(all).toHaveLength(240);
        expect(new Set(all.map(item => item.id)).size).toBe(240);
        expect(all.filter(item => item.data?.collectionGroup === 'collection')).toHaveLength(125);
        expect(all.filter(item => item.data?.collectionGroup === 'wishlist')).toHaveLength(115);
        expect(collectionTokens).toHaveLength(2);
        expect(collectionTokens[1]).toBe('1700000100:100:a::');
        expect(wishlistTokens).toHaveLength(2);
        expect(wishlistTokens[1]).toBe('1700000200:1100:a::');
    });

    it('reuses first-page TTL cache, coalesces concurrent offset=0 calls, and invalidates on TTL/reset/login/fan switch', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

            const makePage = (prefix: string, start: number, count: number) => (
                Array.from({ length: count }, (_, idx) => {
                    const n = start + idx;
                    return {
                        tralbum_id: n,
                        tralbum_type: 'a',
                        band_name: `${prefix} Artist ${n}`,
                        item_title: `${prefix} Album ${n}`,
                        item_url: `https://label.bandcamp.com/album/${prefix.toLowerCase()}-${n}`,
                        item_art_id: 600000 + n,
                        num_streamable_tracks: 4,
                    };
                })
            );

            let collectionCalls = 0;
            let wishlistCalls = 0;
            let blockFirstCollection = true;
            let markFirstCollectionStarted!: () => void;
            const firstCollectionStarted = new Promise<void>(resolve => {
                markFirstCollectionStarted = resolve;
            });
            let releaseFirstCollection!: () => void;
            const firstCollectionGate = new Promise<void>(resolve => {
                releaseFirstCollection = resolve;
            });
            let currentFanId = '4242';

            const transport: BandcampTransport = {
                request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                    if (req.url.includes('/api/fan/2/collection_summary')) {
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                fan_id: Number(currentFanId),
                                collection_summary: {
                                    fan_id: Number(currentFanId),
                                    username: `fan${currentFanId}`,
                                    name: `Fan ${currentFanId}`,
                                },
                            }),
                        };
                    }
                    if (req.url.includes('/api/fancollection/1/collection_items')) {
                        collectionCalls += 1;
                        if (blockFirstCollection) {
                            blockFirstCollection = false;
                            markFirstCollectionStarted();
                            await firstCollectionGate;
                        }
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                more_available: true,
                                last_token: `tok-col-${collectionCalls}`,
                                collection_count: 150,
                                items: makePage('Col', 1, 100),
                            }),
                        };
                    }
                    if (req.url.includes('/api/fancollection/1/wishlist_items')) {
                        wishlistCalls += 1;
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                more_available: true,
                                last_token: `tok-wish-${wishlistCalls}`,
                                wishlist_count: 150,
                                items: makePage('Wish', 1001, 100),
                            }),
                        };
                    }
                    return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
                }),
                getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
                saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
                clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
                openWebLogin: async () => ({ status: 'authenticated', hasCookie: true, updatedAt: Date.now() }),
            };

            const def = createSource(createTestEnv(transport));

            // 1. Concurrent offset=0 calls coalesce into a single pair of POST requests (2 total).
            const firstConcurrent = Promise.all([
                def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0),
                def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0),
            ]);
            await firstCollectionStarted;
            releaseFirstCollection();
            const [resA, resB] = await firstConcurrent;
            expect(resA.items).toHaveLength(60);
            expect(resB.items).toHaveLength(60);
            expect(collectionCalls).toBe(1);
            expect(wishlistCalls).toBe(1);

            // 2. Repeated offset=0 call within 5-minute TTL hits cache with 0 extra HTTP calls.
            vi.advanceTimersByTime(4 * 60 * 1000);
            const cachedPage = await def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0);
            expect(cachedPage.items).toHaveLength(60);
            expect(collectionCalls).toBe(1);
            expect(wishlistCalls).toBe(1);

            // 3. TTL expiration (> 5 min) invalidates session and re-fetches from initial cursor.
            vi.advanceTimersByTime(2 * 60 * 1000);
            await def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0);
            expect(collectionCalls).toBe(2);
            expect(wishlistCalls).toBe(2);

            // 4. resetBandcampRuntimeCache invalidates session.
            resetBandcampRuntimeCache();
            await def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0);
            expect(collectionCalls).toBe(3);
            expect(wishlistCalls).toBe(3);

            // 5. Re-login via submitLoginForm invalidates session.
            await def.capabilities['auth@1']!.submitLoginForm!({ cookie: 'identity=fresh-cookie' });
            await def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0);
            expect(collectionCalls).toBe(4);
            expect(wishlistCalls).toBe(4);

            // 6. Switching fanId invalidates previous fan's session.
            currentFanId = '9999';
            await def.capabilities['library@1']!.getUserAlbums!('9999', 60, 0);
            expect(collectionCalls).toBe(5);
            expect(wishlistCalls).toBe(5);
        } finally {
            vi.useRealTimers();
        }
    });

    it('reduces large-library (10 pages x 2 streams) first-page POST count from 20 to 2', async () => {
        const TOTAL_PAGES = 10;
        const PAGE_SIZE = 100;
        let collectionPosts = 0;
        let wishlistPosts = 0;

        const makePageItems = (prefix: string, pageNum: number) => (
            Array.from({ length: PAGE_SIZE }, (_, idx) => {
                const n = (pageNum - 1) * PAGE_SIZE + idx + 1;
                return {
                    tralbum_id: (prefix === 'Wish' ? 100_000 : 0) + n,
                    tralbum_type: 'a',
                    band_name: `${prefix} Artist ${n}`,
                    item_title: `${prefix} Album ${n}`,
                    item_url: `https://label.bandcamp.com/album/${prefix.toLowerCase()}-${n}`,
                    item_art_id: 700000 + n,
                    num_streamable_tracks: 3,
                };
            })
        );

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/api/fancollection/1/collection_items')) {
                    collectionPosts += 1;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: collectionPosts < TOTAL_PAGES,
                            last_token: `col-page-${collectionPosts}`,
                            collection_count: TOTAL_PAGES * PAGE_SIZE,
                            items: makePageItems('Col', collectionPosts),
                        }),
                    };
                }
                if (req.url.includes('/api/fancollection/1/wishlist_items')) {
                    wishlistPosts += 1;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: wishlistPosts < TOTAL_PAGES,
                            last_token: `wish-page-${wishlistPosts}`,
                            wishlist_count: TOTAL_PAGES * PAGE_SIZE,
                            items: makePageItems('Wish', wishlistPosts),
                        }),
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'authenticated', hasCookie: true, updatedAt: Date.now() }),
        };

        const def = createSource(createTestEnv(transport));
        const firstPage = await def.capabilities['library@1']!.getUserAlbums!('4242', 60, 0);

        // Before optimization: 20 POSTs (10 collection + 10 wishlist). After optimization: 2 POSTs total.
        expect(collectionPosts).toBe(1);
        expect(wishlistPosts).toBe(1);
        expect(collectionPosts + wishlistPosts).toBe(2);
        expect(firstPage.items).toHaveLength(60);
        expect(firstPage.total).toBe(2000);
        expect(firstPage.hasMore).toBe(true);
        expect(firstPage.items.filter(item => item.data?.collectionGroup === 'collection')).toHaveLength(30);
        expect(firstPage.items.filter(item => item.data?.collectionGroup === 'wishlist')).toHaveLength(30);
        expect(firstPage.items[0].data?.collectionGroupTotal).toBe(1000);
        expect(firstPage.items[1].data?.collectionGroupTotal).toBe(1000);
    });
});

describe('Bandcamp tralbum page caching and inflight coalescing', () => {
    const createDeferred = <T>() => {
        let resolve!: (value: T) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    it('coalesces concurrent audio, lyrics, album tracks, and album detail requests into one HTTP GET and one parse', async () => {
        const parsers = await import('../../../sources/bandcamp/core/bandcampParsers');
        const parseSpy = vi.spyOn(parsers, 'parseTralbumHtml');
        const gate = createDeferred<void>();
        let pageGets = 0;

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url === 'https://midnightlabel.bandcamp.com/album/glass-harbor') {
                    pageGets += 1;
                    await gate.promise;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        finalUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                        bodyText: SAMPLE_TRALBUM_HTML,
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            const def = createSource(createTestEnv(transport));
            const albumCollection = {
                id: 'bc:a:55001',
                type: 'album' as const,
                name: 'Glass Harbor',
                data: { itemUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor' },
            };
            const trackSong = {
                id: 'bc:t:66001',
                title: 'Harbor Lights',
                artists: [{ id: 'bc:b:9001', name: 'Clara Vance' }],
                data: {
                    trackId: '66001',
                    pageUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                },
            };

            const concurrent = Promise.all([
                def.capabilities['playback.audio@1']!.getAudioSource(trackSong, 'standard'),
                def.capabilities['lyrics@1']!.getLyrics(trackSong),
                def.capabilities['catalog@1']!.getAlbumTracks!('bc:a:55001', 50, 0, albumCollection),
                def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', albumCollection),
            ]);
            await vi.waitFor(() => expect(pageGets).toBe(1));
            gate.resolve();

            const [audio, lyrics, tracks, detail] = await concurrent;
            expect(pageGets).toBe(1);
            expect(parseSpy).toHaveBeenCalledTimes(1);
            expect(audio?.url).toBe('https://t4.bcbits.com/stream/fresh-token-1/mp3-128/66001');
            expect(lyrics?.main?.text).toContain('Lanterns drift across the bay');
            expect(tracks.items).toHaveLength(2);
            expect(detail?.name).toBe('Glass Harbor');

            // Subsequent call for another track on the same release page reuses the cached parsed tralbum.
            const track2Audio = await def.capabilities['playback.audio@1']!.getAudioSource({
                id: 'bc:t:66002',
                title: 'Foghorn Prelude',
                artists: [{ id: 'bc:b:9001', name: 'Clara Vance' }],
                data: {
                    trackId: '66002',
                    pageUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                },
            }, 'standard');
            expect(track2Audio?.url).toBe('https://t4.bcbits.com/stream/fresh-token-1/mp3-128/66002');
            expect(pageGets).toBe(1);
            expect(parseSpy).toHaveBeenCalledTimes(1);
        } finally {
            parseSpy.mockRestore();
            disposeSource();
        }
    });

    it('indexes redirected finalUrl, does not cache errors, and expires entries after TTL', async () => {
        vi.useFakeTimers();
        let pageGets = 0;
        let failNext = true;

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                pageGets += 1;
                if (failNext) {
                    failNext = false;
                    return { ok: false, status: 503, statusText: 'Service Unavailable', bodyText: '' };
                }
                return {
                    ok: true,
                    status: 200,
                    statusText: 'OK',
                    finalUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                    bodyText: SAMPLE_TRALBUM_HTML,
                };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            const def = createSource(createTestEnv(transport));
            const aliasCollection = {
                id: 'bc:a:55001',
                type: 'album' as const,
                name: 'Glass Harbor',
                data: { itemUrl: 'https://alias.bandcamp.com/album/glass-harbor?from=search' },
            };

            // First call fails and is NOT cached.
            await expect(def.capabilities['catalog@1']!.getAlbumTracks!('bc:a:55001', 50, 0, aliasCollection)).rejects.toThrow();
            expect(pageGets).toBe(1);

            // Retry succeeds and caches under both normalized request URL and redirected finalUrl.
            const retried = await def.capabilities['catalog@1']!.getAlbumTracks!('bc:a:55001', 50, 0, aliasCollection);
            expect(retried.items).toHaveLength(2);
            expect(pageGets).toBe(2);

            // Requesting by redirected finalUrl hits cache without another HTTP GET.
            const canonicalDetail = await def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', {
                id: 'bc:a:55001',
                type: 'album',
                name: 'Glass Harbor',
                data: { itemUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor' },
            });
            expect(canonicalDetail?.name).toBe('Glass Harbor');
            expect(pageGets).toBe(2);

            // Advancing past TTL triggers a fresh download.
            await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);
            await def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', {
                id: 'bc:a:55001',
                type: 'album',
                name: 'Glass Harbor',
                data: { itemUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor' },
            });
            expect(pageGets).toBe(3);
        } finally {
            vi.useRealTimers();
            disposeSource();
        }
    });

    it('evicts cached tralbum pages on auth transitions and prevents stale inflight responses from populating cache', async () => {
        let authenticated = true;
        let pageGets = 0;
        const staleGate = createDeferred<void>();

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/api/fan/2/collection_summary')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
                        }),
                    };
                }
                if (req.url.includes('/album/glass-harbor')) {
                    pageGets += 1;
                    if (pageGets === 1) {
                        await staleGate.promise;
                    }
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        finalUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                        bodyText: SAMPLE_TRALBUM_HTML,
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: authenticated, updatedAt: authenticated ? Date.now() : null }),
            saveCookie: async () => {
                authenticated = true;
                return { hasCookie: true, updatedAt: Date.now() };
            },
            clearAuth: async () => {
                authenticated = false;
                return { hasCookie: false, updatedAt: null };
            },
            openWebLogin: async () => {
                authenticated = true;
                return { status: 'authenticated', hasCookie: true, updatedAt: Date.now() };
            },
        };

        try {
            const def = createSource(createTestEnv(transport));
            const albumCol = {
                id: 'bc:a:55001',
                type: 'album' as const,
                name: 'Glass Harbor',
                data: { itemUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor' },
            };

            // Stale inflight request interrupted by signInRanOut must not populate cache.
            const stale = def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', albumCol);
            await vi.waitFor(() => expect(pageGets).toBe(1));
            def.capabilities['auth@1']!.signInRanOut!();
            staleGate.resolve();
            await stale;

            await def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', albumCol);
            expect(pageGets).toBe(2);

            await def.capabilities['auth@1']!.logout!();
            await def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', albumCol);
            expect(pageGets).toBe(3);

            await def.capabilities['auth@1']!.submitLoginForm!({ cookie: 'identity=fresh' });
            await def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', albumCol);
            expect(pageGets).toBe(4);

            const key = await def.capabilities['auth@1']!.startLogin!();
            await def.capabilities['auth@1']!.openLoginPage!(key);
            await def.capabilities['catalog@1']!.getAlbumDetail!('bc:a:55001', albumCol);
            expect(pageGets).toBe(5);
        } finally {
            disposeSource();
        }
    });

    it('declares showsKeptAccountAtStart and clears persisted credentials via transport.clearAuth() on signInRanOut', async () => {
        let hasCookie = true;
        const initialUpdatedAt = 1_760_000_000_000;
        const clearAuth = vi.fn(async () => {
            hasCookie = false;
            return { hasCookie: false, updatedAt: null };
        });
        const transport: BandcampTransport = {
            request: vi.fn(async () => ({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
                }),
            })),
            getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? initialUpdatedAt : null })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie, updatedAt: null })),
        };

        try {
            const def = createSource(createTestEnv(transport));
            const auth = def.capabilities['auth@1'];
            expect(auth?.showsKeptAccountAtStart).toBe(true);

            const userBefore = await auth?.getLoginStatus();
            expect(userBefore?.id).toBe('4242');

            await auth?.signInRanOut?.();
            expect(clearAuth).toHaveBeenCalledTimes(1);
            expect(hasCookie).toBe(false);
            expect(await auth?.getLoginStatus()).toBeNull();
        } finally {
            disposeSource();
        }
    });

    it('skips transport.clearAuth() in signInRanOut when a concurrent re-login updated credentials during getLoginStatus', async () => {
        let updatedAt: number | null = 1_760_000_000_000;
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
        const transport: BandcampTransport = {
            request: vi.fn(async () => {
                // Concurrent re-login replaces credentials while getLoginStatus is in flight.
                updatedAt = 1_760_000_005_000;
                return {
                    ok: false,
                    status: 401,
                    statusText: 'Unauthorized',
                    bodyText: '',
                };
            }),
            getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt })),
            saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt })),
            clearAuth,
            openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: true, updatedAt })),
        };

        try {
            const def = createSource(createTestEnv(transport));
            const auth = def.capabilities['auth@1'];
            expect(await auth?.getLoginStatus()).toBeNull();

            await auth?.signInRanOut?.();
            expect(clearAuth).not.toHaveBeenCalled();
        } finally {
            disposeSource();
        }
    });

    it('handles signInRanOut safely when transport is absent or clearAuth rejects', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const envWithoutTransport: BandcampSourceEnv = {
                ...createTestEnv({
                    request: vi.fn(),
                    getAuthStatus: vi.fn(),
                    saveCookie: vi.fn(),
                    clearAuth: vi.fn(),
                    openWebLogin: vi.fn(),
                }),
                transport: undefined,
            };
            const webDef = createSource(envWithoutTransport);
            await expect(webDef.capabilities['auth@1']?.signInRanOut?.()).resolves.toBeUndefined();
            disposeSource();

            const failingClearAuth = vi.fn(async () => {
                throw new Error('keystore unavailable');
            });
            const nativeDef = createSource(createTestEnv({
                request: vi.fn(),
                getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                saveCookie: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
                clearAuth: failingClearAuth,
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            }));
            await expect(nativeDef.capabilities['auth@1']?.signInRanOut?.()).resolves.toBeUndefined();
            expect(failingClearAuth).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalledWith(
                '[Bandcamp] Failed to clear persisted auth after sign-in expired',
                expect.any(Error),
            );
        } finally {
            warnSpy.mockRestore();
            disposeSource();
        }
    });
});

describeAuthContract('Bandcamp', ({ verifyCookie = true, webLoginResult }) => {
    resetBandcampRuntimeCache();
    const saveCookie = vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() }));
    const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));
    const transport: BandcampTransport = {
        request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
            if (req.url.includes('/api/fan/2/collection_summary')) {
                return verifyCookie
                    ? {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            fan_id: 4242,
                            collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
                        }),
                    }
                    : { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
            }
            return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
        }),
        getAuthStatus: vi.fn(async () => ({ hasCookie: true, updatedAt: Date.now() })),
        saveCookie,
        clearAuth,
        openWebLogin: vi.fn(async () => webLoginResult ?? { status: 'cancelled' as const, hasCookie: false, updatedAt: null }),
    };

    const def = createSource(createTestEnv(transport));
    const auth = def.capabilities['auth@1'];
    if (!auth) {
        throw new Error('Bandcamp source must expose auth@1 capability');
    }

    return {
        auth,
        saveCookie,
        clearAuth,
        cleanup: () => {
            disposeSource();
            resetBandcampRuntimeCache();
        },
    };
});

describe('Bandcamp pagination stop conditions, feed/playback error grading, and explore cursor routing', () => {
    const makeFanItem = (id: number, prefix: string) => ({
        tralbum_id: id,
        tralbum_type: 'a',
        band_name: `${prefix} Artist ${id}`,
        item_title: `${prefix} Album ${id}`,
        item_url: `https://label.bandcamp.com/album/${prefix.toLowerCase()}-${id}`,
        item_art_id: 500000 + id,
        num_streamable_tracks: 4,
    });

    it('handles fan items 401/403 as auth-required, throws network on 500/Fastly/non-JSON without poisoning session cache, and allows clean retry', async () => {
        let collectionCalls = 0;
        let mode: 'auth-401' | 'server-500' | 'fastly-html' | 'non-json' | 'throw-initial' | 'empty-ok' | 'ok' = 'auth-401';
        const fastlyHtml = '<!DOCTYPE html><html><head><script src="/_fs-ch-123/script.js"></script></head><body>client-challenge</body></html>';

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/api/fancollection/1/collection_items')) {
                    collectionCalls += 1;
                    if (mode === 'auth-401') {
                        return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                    }
                    if (mode === 'server-500') {
                        return { ok: false, status: 500, statusText: 'Server Error', bodyText: '' };
                    }
                    if (mode === 'fastly-html') {
                        return { ok: true, status: 200, statusText: 'OK', bodyText: fastlyHtml };
                    }
                    if (mode === 'non-json') {
                        return { ok: true, status: 200, statusText: 'OK', bodyText: '{"items": [' };
                    }
                    if (mode === 'throw-initial') {
                        throw new Error('Socket hang up');
                    }
                    if (mode === 'empty-ok') {
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({ more_available: false, collection_count: 0, items: [] }),
                        };
                    }
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: false,
                            last_token: 'col-final',
                            collection_count: 1,
                            items: [makeFanItem(101, 'Col')],
                        }),
                    };
                }
                if (req.url.includes('/api/fancollection/1/wishlist_items')) {
                    if (mode === 'empty-ok') {
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({ more_available: false, wishlist_count: 0, items: [] }),
                        };
                    }
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: false,
                            last_token: 'wish-final',
                            wishlist_count: 1,
                            items: [makeFanItem(201, 'Wish')],
                        }),
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            const library = def.capabilities['library@1'];
            expect(library?.getUserAlbums).toBeDefined();
            if (!library?.getUserAlbums) return;

            // 1. 401 throws auth-required and resets cachedAlbumSession.
            mode = 'auth-401';
            await expectFoliumSourceError(() => library.getUserAlbums?.('4242', 10, 0) ?? Promise.resolve(), 'auth-required', 401);

            // 2. Initial transport throw also resets cachedAlbumSession.
            mode = 'throw-initial';
            await expect(library.getUserAlbums('4242', 10, 0)).rejects.toThrow('Socket hang up');

            // 3. Initial 500, Fastly challenge HTML, and truncated JSON throw network and never poison cachedAlbumSession.
            mode = 'server-500';
            await expectFoliumSourceError(() => library.getUserAlbums?.('4242', 10, 0) ?? Promise.resolve(), 'network', 500);

            mode = 'fastly-html';
            await expectFoliumSourceError(() => library.getUserAlbums?.('4242', 10, 0) ?? Promise.resolve(), 'network', 200);

            mode = 'non-json';
            await expectFoliumSourceError(() => library.getUserAlbums?.('4242', 10, 0) ?? Promise.resolve(), 'network', 200);

            // 4. Subsequent healthy retry starts a fresh session and fetches both streams cleanly.
            mode = 'ok';
            const recovered = await library.getUserAlbums('4242', 10, 0);
            expect(recovered.items).toHaveLength(2);
            expect(collectionCalls).toBe(6);

            // 5. Real empty library (HTTP 200 valid JSON with empty items) returns empty list without throwing.
            resetBandcampRuntimeCache();
            mode = 'empty-ok';
            const emptyLibrary = await library.getUserAlbums('4242', 10, 0);
            expect(emptyLibrary.items).toEqual([]);
            expect(emptyLibrary.hasMore).toBe(false);
        } finally {
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });

    it('stops dual-stream pagination on repeated last_token, zero new deduplicated items, and BANDCAMP_FAN_ITEMS_MAX_PAGES (20)', async () => {
        const runScenario = async (scenario: 'repeat-token' | 'zero-new' | 'max-pages') => {
            resetBandcampRuntimeCache();
            let colPage = 0;

            const transport: BandcampTransport = {
                request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                    if (req.url.includes('/api/fancollection/1/collection_items')) {
                        colPage += 1;
                        if (scenario === 'repeat-token') {
                            return {
                                ok: true,
                                status: 200,
                                statusText: 'OK',
                                bodyText: JSON.stringify({
                                    more_available: true,
                                    last_token: 'stuck-token',
                                    items: [makeFanItem(1000 + colPage, 'Repeat')],
                                }),
                            };
                        }
                        if (scenario === 'zero-new') {
                            return {
                                ok: true,
                                status: 200,
                                statusText: 'OK',
                                bodyText: JSON.stringify({
                                    more_available: true,
                                    last_token: `tok-dup-${colPage}`,
                                    items: [makeFanItem(2001, 'Dup')],
                                }),
                            };
                        }
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                more_available: true,
                                last_token: `tok-max-${colPage}`,
                                items: [makeFanItem(3000 + colPage, 'Max')],
                            }),
                        };
                    }
                    if (req.url.includes('/api/fancollection/1/wishlist_items')) {
                        return {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                more_available: false,
                                last_token: 'wish-done',
                                items: [],
                            }),
                        };
                    }
                    return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
                }),
                getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
                saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
                clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
                openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
            };

            try {
                const def = createSource(createTestEnv(transport));
                const page = await def.capabilities['library@1']?.getUserAlbums?.('4242', 50, 0);
                return { colPage, page };
            } finally {
                disposeSource();
                resetBandcampRuntimeCache();
            }
        };

        const repeat = await runScenario('repeat-token');
        expect(repeat.colPage).toBe(2);
        expect(repeat.page?.items).toHaveLength(2);
        expect(repeat.page?.hasMore).toBe(false);

        const zeroNew = await runScenario('zero-new');
        expect(zeroNew.colPage).toBe(2);
        expect(zeroNew.page?.items).toHaveLength(1);
        expect(zeroNew.page?.hasMore).toBe(false);

        const maxPages = await runScenario('max-pages');
        expect(maxPages.colPage).toBe(20);
        expect(maxPages.page?.items).toHaveLength(20);
        expect(maxPages.page?.hasMore).toBe(false);
    });

    it('throws auth-required on Music Feed fanId mismatch and network on /fan_dash_feed_updates errors or Fastly challenge HTML', async () => {
        let feedMode: 'updates-502' | 'updates-fastly' = 'updates-502';
        const mismatchedFeedHtml = `
            <html><body>
            <div id="pagedata" data-blob="${encodeAttr({
                fan_data: { fan_id: 9999, username: 'otherfan', name: 'Other Fan' },
                feed_data: { stories: { oldest_story_date: 1730000100, entries: [] } },
            })}"></div>
            </body></html>
        `;
        const fastlyHtml = '<html><head><title>Client Challenge</title><script src="/_fs-ch-1234/script.js"></script></head><body>client-challenge</body></html>';

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/api/fan/2/collection_summary')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            fan_id: 4242,
                            collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
                        }),
                    };
                }
                if (req.url.endsWith('/foliafan/feed')) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: mismatchedFeedHtml };
                }
                if (req.url.includes('/fan_dash_feed_updates')) {
                    if (feedMode === 'updates-502') {
                        return { ok: false, status: 502, statusText: 'Bad Gateway', bodyText: '' };
                    }
                    return { ok: true, status: 200, statusText: 'OK', bodyText: fastlyHtml };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            const explore = def.capabilities['explore@1'];
            expect(explore?.getSectionItems).toBeDefined();
            if (!explore?.getSectionItems) return;

            // Calling getSectionItems('mf:') with empty olderThan triggers GET /foliafan/feed and hits fanId mismatch -> auth-required.
            await expectFoliumSourceError(() => explore.getSectionItems?.('mf:') ?? Promise.resolve(), 'auth-required');

            // /fan_dash_feed_updates returning 502 -> network with httpStatus 502.
            feedMode = 'updates-502';
            await expectFoliumSourceError(() => explore.getSectionItems?.('mf:1730000100') ?? Promise.resolve(), 'network', 502);

            // /fan_dash_feed_updates returning Fastly challenge HTML -> network.
            feedMode = 'updates-fastly';
            await expectFoliumSourceError(() => explore.getSectionItems?.('mf:1730000100') ?? Promise.resolve(), 'network');
        } finally {
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });

    it('grades playback.audio@1.getAudioSource errors (missing pageUrl, invalid HTML, missing mp3-128) and supports case-insensitive title fallback', async () => {
        const noStreamTralbumHtml = `
            <html><body>
            <script data-tralbum="${encodeAttr({
                ...SAMPLE_TRALBUM_OBJECT,
                trackinfo: [
                    { track_id: 66001, title: 'Harbor Lights', duration: 214.5, title_link: '/track/harbor-lights', file: null },
                    { track_id: 66002, title: 'Foghorn Prelude', duration: 185.0, title_link: '/track/foghorn-prelude', file: {} },
                ],
            })}"></script>
            </body></html>
        `;

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url === 'https://midnightlabel.bandcamp.com/album/broken-html') {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: '<html><body>No tralbum data</body></html>' };
                }
                if (req.url === 'https://midnightlabel.bandcamp.com/album/no-stream') {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: noStreamTralbumHtml };
                }
                if (req.url === 'https://midnightlabel.bandcamp.com/album/glass-harbor') {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: SAMPLE_TRALBUM_HTML };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            const playback = def.capabilities['playback.audio@1'];
            expect(playback).toBeDefined();
            if (!playback) return;

            // 1. Missing pageUrl -> not-playable.
            await expectFoliumSourceError(
                () => playback.getAudioSource({ id: 'bc:t:99901', title: 'No URL', artists: [] }, 'standard'),
                'not-playable',
            );

            // 2. Unparseable tralbum HTML -> invalid-response.
            await expectFoliumSourceError(
                () => playback.getAudioSource({
                    id: 'bc:t:99902',
                    title: 'Broken Page',
                    artists: [],
                    data: { pageUrl: 'https://midnightlabel.bandcamp.com/album/broken-html' },
                }, 'standard'),
                'invalid-response',
            );

            // 3. Track present in tralbum without mp3-128 stream -> not-playable.
            await expectFoliumSourceError(
                () => playback.getAudioSource({
                    id: 'bc:t:66001',
                    title: 'Harbor Lights',
                    artists: [],
                    data: { trackId: '66001', pageUrl: 'https://midnightlabel.bandcamp.com/album/no-stream' },
                }, 'standard'),
                'not-playable',
            );

            // 4. Case-insensitive title fallback when song.id and trackId do not match tralbum IDs.
            const resolved = await playback.getAudioSource({
                id: 'bc:t:unmatched-id',
                title: 'FOGHORN PRELUDE',
                artists: [],
                data: { pageUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor' },
            }, 'standard');
            expect(resolved?.url).toBe('https://t4.bcbits.com/stream/fresh-token-1/mp3-128/66002');
        } finally {
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });

    it('routes explore@1.getSectionItems across mf:, disc3:, and disc: cursors and rejects anonymous mf: with auth-required', async () => {
        let loggedIn = false;
        const requestedUrls: string[] = [];
        const discoverV1Cursors: string[] = [];

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                requestedUrls.push(req.url);
                if (req.url.includes('/api/fan/2/collection_summary')) {
                    if (!loggedIn) {
                        return { ok: false, status: 401, statusText: 'Unauthorized', bodyText: '' };
                    }
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            fan_id: 4242,
                            collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
                        }),
                    };
                }
                if (req.url.includes('/fan_dash_feed_updates')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            ok: true,
                            stories: {
                                oldest_story_date: 1729999000,
                                entries: [
                                    {
                                        story_type: 'nr',
                                        story_date: 1729999500,
                                        item_type: 'a',
                                        tralbum_id: 88001,
                                        band_id: 9001,
                                        band_name: 'Clara Vance',
                                        item_title: 'Feed Page Two',
                                        item_url: 'https://midnightlabel.bandcamp.com/album/feed-page-two',
                                        item_art_id: 101010,
                                        num_streamable_tracks: 5,
                                    },
                                ],
                            },
                        }),
                    };
                }
                if (req.url.includes('/api/discover/3/get_web')) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            items: [
                                {
                                    id: 88002,
                                    type: 'a',
                                    primary_text: 'Discover V3 Album',
                                    secondary_text: 'V3 Artist',
                                    url_hints: { subdomain: 'v3label', slug: 'discover-v3-album', item_type: 'a' },
                                    art_id: 202020,
                                },
                            ],
                            more_available: true,
                        }),
                    };
                }
                if (req.url.includes('/api/discover/1/discover_web')) {
                    const parsedBody = JSON.parse(req.body ?? '{}') as { cursor?: string };
                    if (parsedBody.cursor) discoverV1Cursors.push(parsedBody.cursor);
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            results: [
                                {
                                    id: 88003,
                                    result_type: 'a',
                                    title: 'Discover V1 Album',
                                    band_name: 'V1 Artist',
                                    item_url: 'https://v1label.bandcamp.com/album/discover-v1-album',
                                    art_id: 303030,
                                },
                            ],
                            cursor: 'next-v1-cursor',
                            result_count: 10,
                        }),
                    };
                }
                return { ok: false, status: 404, statusText: 'Not Found', bodyText: '' };
            }),
            getAuthStatus: async () => ({ hasCookie: loggedIn, updatedAt: loggedIn ? Date.now() : null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            const explore = def.capabilities['explore@1'];
            expect(explore?.getSectionItems).toBeDefined();
            if (!explore?.getSectionItems) return;

            // 1. Anonymous mf: throws auth-required.
            loggedIn = false;
            await expectFoliumSourceError(() => explore.getSectionItems?.('mf:1730000100') ?? Promise.resolve(), 'auth-required');

            // 2. Authenticated mf: routes to /fan_dash_feed_updates.
            loggedIn = true;
            const feedPage = await explore.getSectionItems('mf:1730000100');
            expect(feedPage.items).toHaveLength(1);
            expect(feedPage.moreCursor).toBe('mf:1729999000');
            expect(requestedUrls.some(url => url.includes('/fan_dash_feed_updates'))).toBe(true);

            // 3. disc3: routes to /api/discover/3/get_web with sort and page.
            const disc3Page = await explore.getSectionItems('disc3:new:2');
            expect(disc3Page.items).toHaveLength(1);
            expect(disc3Page.moreCursor).toBe('disc3:new:3');
            expect(requestedUrls.some(url => url.includes('/api/discover/3/get_web?g=all&s=new&p=2'))).toBe(true);

            // 4. disc: strips prefix and routes to /api/discover/1/discover_web with inner cursor.
            const disc1Page = await explore.getSectionItems('disc:cursor-abc-123');
            expect(disc1Page.items).toHaveLength(1);
            expect(disc1Page.moreCursor).toBe('disc:next-v1-cursor');
            expect(discoverV1Cursors).toEqual(['cursor-abc-123']);
        } finally {
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });

    it('throws network on Fastly challenge or truncated JSON during getLoginStatus without calling clearAuth, while rolling back unverified cookies in submitLoginForm', async () => {
        const fastlyHtml = '<!DOCTYPE html><html><head><script src="/_fs-ch-999/script.js"></script></head><body>client-challenge</body></html>';
        let response: BandcampProxyResponse = { ok: false, status: 403, statusText: 'Forbidden', bodyText: fastlyHtml };
        const clearAuth = vi.fn(async () => ({ hasCookie: false, updatedAt: null }));

        const transport: BandcampTransport = {
            request: vi.fn(async () => response),
            getAuthStatus: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth,
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            const auth = def.capabilities['auth@1']!;

            // HTTP 403 Fastly challenge during getLoginStatus -> network, never clears existing cookie.
            await expectFoliumSourceError(() => auth.getLoginStatus(), 'network', 403);
            expect(clearAuth).not.toHaveBeenCalled();

            // HTTP 403 Fastly challenge during submitLoginForm -> rolls back unverified cookie and rethrows network error.
            await expectFoliumSourceError(() => auth.submitLoginForm!({ cookie: 'identity=valid' }), 'network', 403);
            expect(clearAuth).toHaveBeenCalledTimes(1);

            // HTTP 200 truncated JSON during getLoginStatus -> network, does not clear existing cookie.
            response = { ok: true, status: 200, statusText: 'OK', bodyText: '{"collection_summary":{' };
            await expectFoliumSourceError(() => auth.getLoginStatus(), 'network', 200);
            expect(clearAuth).toHaveBeenCalledTimes(1);

            // Valid JSON with error: true -> null (explicitly logged out).
            response = { ok: true, status: 200, statusText: 'OK', bodyText: JSON.stringify({ error: true }) };
            expect(await auth.getLoginStatus()).toBeNull();
        } finally {
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });

    it('rolls back unverified Bandcamp cookie in submitLoginForm on Fastly challenge, HTTP 500, timeout, and invalid JSON while preserving valid login', async () => {
        const fastlyHtml = '<!DOCTYPE html><html><head><script src="/_fs-ch-777/script.js"></script></head><body>challenge</body></html>';
        const scenarios: Array<{
            name: string;
            runRequest: () => Promise<BandcampProxyResponse>;
            expectedCode: 'network';
            expectedStatus?: number;
        }> = [
            {
                name: 'Fastly challenge',
                runRequest: async () => ({ ok: false, status: 403, statusText: 'Forbidden', bodyText: fastlyHtml }),
                expectedCode: 'network',
                expectedStatus: 403,
            },
            {
                name: 'HTTP 500',
                runRequest: async () => ({ ok: false, status: 500, statusText: 'Internal Server Error', bodyText: 'boom' }),
                expectedCode: 'network',
                expectedStatus: 500,
            },
            {
                name: 'network timeout',
                runRequest: async () => ({ ok: false, status: 0, statusText: '', bodyText: '', errorCode: 'timeout', errorMessage: 'Timed out' }),
                expectedCode: 'network',
            },
            {
                name: 'invalid JSON',
                runRequest: async () => ({ ok: true, status: 200, statusText: 'OK', bodyText: '{broken' }),
                expectedCode: 'network',
                expectedStatus: 200,
            },
        ];

        for (const scenario of scenarios) {
            let hasCookie = false;
            const clearAuth = vi.fn(async () => {
                hasCookie = false;
                return { hasCookie: false, updatedAt: null };
            });
            const transport: BandcampTransport = {
                request: vi.fn(scenario.runRequest),
                getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? Date.now() : null })),
                saveCookie: vi.fn(async () => {
                    hasCookie = true;
                    return { hasCookie: true, updatedAt: Date.now() };
                }),
                clearAuth,
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            };
            try {
                resetBandcampRuntimeCache();
                const def = createSource(createTestEnv(transport));
                await expectFoliumSourceError(
                    () => def.capabilities['auth@1']!.submitLoginForm!({ cookie: `identity=test-${scenario.name}` }),
                    scenario.expectedCode,
                    scenario.expectedStatus,
                );
                expect(clearAuth, `clearAuth must run for ${scenario.name}`).toHaveBeenCalledTimes(1);
                expect(hasCookie).toBe(false);
            } finally {
                disposeSource();
                resetBandcampRuntimeCache();
            }
        }

        // Preserve original error even if clearAuth throws during rollback, and keep normal valid login working.
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            let hasCookie = false;
            let succeed = false;
            const failingClearAuth = vi.fn(async () => {
                throw new Error('keystore clear error');
            });
            const transport: BandcampTransport = {
                request: vi.fn(async () => (
                    succeed
                        ? {
                            ok: true,
                            status: 200,
                            statusText: 'OK',
                            bodyText: JSON.stringify({
                                fan_id: 4242,
                                collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia Fan' },
                            }),
                        }
                        : { ok: false, status: 500, statusText: 'Internal Server Error', bodyText: 'err' }
                )),
                getAuthStatus: vi.fn(async () => ({ hasCookie, updatedAt: hasCookie ? Date.now() : null })),
                saveCookie: vi.fn(async () => {
                    hasCookie = true;
                    return { hasCookie: true, updatedAt: Date.now() };
                }),
                clearAuth: failingClearAuth,
                openWebLogin: vi.fn(async () => ({ status: 'cancelled' as const, hasCookie: false, updatedAt: null })),
            };
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            await expectFoliumSourceError(
                () => def.capabilities['auth@1']!.submitLoginForm!({ cookie: 'identity=rollback-err' }),
                'network',
                500,
            );
            expect(failingClearAuth).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalled();

            succeed = true;
            const user = await def.capabilities['auth@1']!.submitLoginForm!({ cookie: 'identity=healthy' });
            expect(user).toEqual({ id: '4242', nickname: 'Folia Fan' });
        } finally {
            warnSpy.mockRestore();
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });

    it('advances searchSongs and searchAlbums nextOffset by full page size so consecutive pages increment pageNo cleanly', async () => {
        const makeSearchHtml = (kind: 'track' | 'album', pageNo: number, count: number, hasNextLink: boolean): string => {
            const items = Array.from({ length: count }, (_, idx) => {
                const n = (pageNo - 1) * 10 + idx + 1;
                const slug = `${kind}-${n}`;
                return `
                    <li class="searchresult data-search" data-search="{&quot;type&quot;:&quot;${kind === 'track' ? 't' : 'a'}&quot;,&quot;id&quot;:${1000 + n}}">
                        <div class="result-info">
                            <div class="itemtype">${kind.toUpperCase()}</div>
                            <div class="heading"><a href="https://demo.bandcamp.com/${kind}/${slug}">${kind} Title ${n}</a></div>
                            <div class="subhead">by Demo Artist</div>
                        </div>
                    </li>
                `;
            }).join('');
            const nextLink = hasNextLink
                ? `<a class="nextprev next" href="/search?q=ambient&amp;page=${pageNo + 1}">next</a>`
                : '';
            return `<html><body><ul class="result-items">${items}</ul>${nextLink}</body></html>`;
        };

        const requestedUrls: string[] = [];
        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                requestedUrls.push(req.url);
                const parsedUrl = new URL(req.url);
                const pageNo = Number(parsedUrl.searchParams.get('page') ?? '1');
                const itemType = parsedUrl.searchParams.get('item_type');
                const kind = itemType === 'a' ? 'album' : 'track';
                if (pageNo === 1) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: makeSearchHtml(kind, 1, 2, true) };
                }
                if (pageNo === 2) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: makeSearchHtml(kind, 2, 2, true) };
                }
                // Page 3 returns empty items even if next link is present -> must terminate cleanly.
                return { ok: true, status: 200, statusText: 'OK', bodyText: makeSearchHtml(kind, 3, 0, true) };
            }),
            getAuthStatus: async () => ({ hasCookie: false, updatedAt: null }),
            saveCookie: async () => ({ hasCookie: true, updatedAt: Date.now() }),
            clearAuth: async () => ({ hasCookie: false, updatedAt: null }),
            openWebLogin: async () => ({ status: 'cancelled', hasCookie: false, updatedAt: null }),
        };

        try {
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            const search = def.capabilities['search@1']!;

            // searchSongs with limit=30 and 2 items per page
            const songsP1 = await search.searchSongs('ambient', 30, 0);
            expect(songsP1.items).toHaveLength(2);
            expect(songsP1.hasMore).toBe(true);
            expect(songsP1.nextOffset).toBe(30);

            const songsP2 = await search.searchSongs('ambient', 30, songsP1.nextOffset!);
            expect(songsP2.items).toHaveLength(2);
            expect(songsP2.hasMore).toBe(true);
            expect(songsP2.nextOffset).toBe(60);
            expect(requestedUrls[1]).toContain('page=2');

            const songsP3 = await search.searchSongs('ambient', 30, songsP2.nextOffset!);
            expect(songsP3.items).toEqual([]);
            expect(songsP3.hasMore).toBe(false);
            expect(songsP3.nextOffset).toBe(60);
            expect(requestedUrls[2]).toContain('page=3');

            // searchAlbums with limit=30 and 2 items per page
            const albumsP1 = await search.searchAlbums!('ambient', 30, 0);
            expect(albumsP1.items).toHaveLength(2);
            expect(albumsP1.hasMore).toBe(true);
            expect(albumsP1.nextOffset).toBe(30);

            const albumsP2 = await search.searchAlbums!('ambient', 30, albumsP1.nextOffset!);
            expect(albumsP2.items).toHaveLength(2);
            expect(albumsP2.hasMore).toBe(true);
            expect(albumsP2.nextOffset).toBe(60);
            expect(requestedUrls[4]).toContain('page=2');

            const albumsP3 = await search.searchAlbums!('ambient', 30, albumsP2.nextOffset!);
            expect(albumsP3.items).toEqual([]);
            expect(albumsP3.hasMore).toBe(false);
            expect(albumsP3.nextOffset).toBe(60);
        } finally {
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });

    it('invalidates account caches in getLoginStatus on credential change or fanId switch, preserves caches on stable polling, and clears cachedSummary/cachedFeedCrumb in openLoginPage', async () => {
        let hasCookie = true;
        let updatedAt: number | null = 1_760_000_001_000;
        let currentFanId = 4242;
        let currentUsername = 'fan_a';
        let currentName = 'Fan A';
        let summaryCalls = 0;
        let avatarPageCalls = 0;
        let collectionCalls = 0;
        let wishlistCalls = 0;
        let tralbumCalls = 0;
        const feedUpdateBodies: string[] = [];

        const makeFanProfileHtml = (fanId: number, username: string, imageId: number) => (
            `<html><body><div id="pagedata" data-blob="${encodeAttr({
                fan_data: {
                    fan_id: fanId,
                    username,
                    name: currentName,
                    photo: { image_id: imageId, width: 640, height: 640 },
                },
            })}"></div></body></html>`
        );

        const makeFeedHtml = (fanId: number, username: string, crumb: string) => (
            `<html><body>
<div id="js-crumbs-data" data-crumbs="${encodeAttr({ fan_dash_feed_updates: crumb })}"></div>
<div id="pagedata" data-blob="${encodeAttr({
                fan_data: { fan_id: fanId, username, name: currentName },
                feed_data: {
                    stories: {
                        oldest_story_date: 1730000100,
                        entries: [
                            {
                                story_type: 'nr',
                                story_date: 1730000900,
                                item_type: 'a',
                                tralbum_id: 55001,
                                band_id: 9001,
                                band_name: 'Clara Vance',
                                item_title: `Feed Release for ${username}`,
                                item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                                item_art_id: 101010,
                                num_streamable_tracks: 2,
                            },
                        ],
                    },
                },
            })}"></div>
</body></html>`
        );

        const transport: BandcampTransport = {
            request: vi.fn(async (req: BandcampProxyRequest): Promise<BandcampProxyResponse> => {
                if (req.url.includes('/api/fan/2/collection_summary')) {
                    summaryCalls += 1;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            fan_id: currentFanId,
                            collection_summary: {
                                fan_id: currentFanId,
                                username: currentUsername,
                                name: currentName,
                            },
                        }),
                    };
                }
                if (req.url === `https://bandcamp.com/${currentUsername}`) {
                    avatarPageCalls += 1;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: makeFanProfileHtml(currentFanId, currentUsername, currentFanId === 4242 ? 11111111 : 22222222),
                    };
                }
                if (req.url === `https://bandcamp.com/${currentUsername}/feed`) {
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: makeFeedHtml(currentFanId, currentUsername, `|crumb-${currentUsername}`),
                    };
                }
                if (req.url.includes('/fan_dash_feed_updates')) {
                    feedUpdateBodies.push(req.body ?? '');
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            ok: true,
                            stories: {
                                oldest_story_date: 1730000000,
                                entries: [],
                            },
                        }),
                    };
                }
                if (req.url.includes('/api/fancollection/1/collection_items')) {
                    collectionCalls += 1;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: false,
                            collection_count: 1,
                            items: [
                                {
                                    tralbum_id: currentFanId === 4242 ? 55001 : 55002,
                                    tralbum_type: 'a',
                                    band_name: 'Clara Vance',
                                    item_title: currentFanId === 4242 ? 'Fan A Album' : 'Fan B Album',
                                    item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                                    item_art_id: 101010,
                                    num_streamable_tracks: 2,
                                },
                            ],
                        }),
                    };
                }
                if (req.url.includes('/api/fancollection/1/wishlist_items')) {
                    wishlistCalls += 1;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        bodyText: JSON.stringify({
                            more_available: false,
                            wishlist_count: 0,
                            items: [],
                        }),
                    };
                }
                if (req.url === 'https://midnightlabel.bandcamp.com/album/glass-harbor') {
                    tralbumCalls += 1;
                    return {
                        ok: true,
                        status: 200,
                        statusText: 'OK',
                        finalUrl: req.url,
                        bodyText: SAMPLE_TRALBUM_HTML,
                    };
                }
                if (req.url.includes('/api/discover/1/discover_web')) {
                    return { ok: true, status: 200, statusText: 'OK', bodyText: JSON.stringify({ results: [] }) };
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

        try {
            resetBandcampRuntimeCache();
            const def = createSource(createTestEnv(transport));
            const auth = def.capabilities['auth@1']!;
            const library = def.capabilities['library@1']!;
            const catalog = def.capabilities['catalog@1']!;
            const explore = def.capabilities['explore@1']!;
            const albumCollection = {
                id: 'bc:a:55001',
                type: 'album' as const,
                name: 'Glass Harbor',
                data: { itemUrl: 'https://midnightlabel.bandcamp.com/album/glass-harbor' },
            };

            // 1. Account A populates cachedSummary, cachedFeedCrumb, cachedAlbumSession, fanAvatarCache, and tralbumPageCache.
            const userA = await auth.getLoginStatus();
            expect(userA).toMatchObject({ id: '4242', nickname: 'Fan A' });
            expect(summaryCalls).toBe(1);
            expect(avatarPageCalls).toBe(1);

            const albumsA = await library.getUserAlbums!('4242', 20, 0);
            expect(albumsA.items.map(item => item.name)).toEqual(['Fan A Album']);
            await catalog.getAlbumTracks!('bc:a:55001', 20, 0, albumCollection);
            await explore.getFeed();
            expect(collectionCalls).toBe(1);
            expect(wishlistCalls).toBe(1);
            expect(tralbumCalls).toBe(1);

            // 2. Repeated getLoginStatus with unchanged credentials keeps all caches warm.
            expect(await auth.getLoginStatus()).toMatchObject({ id: '4242', nickname: 'Fan A' });
            expect(avatarPageCalls).toBe(1);
            await library.getUserAlbums!('4242', 20, 0);
            await catalog.getAlbumTracks!('bc:a:55001', 20, 0, albumCollection);
            await explore.getSectionItems!('mf:1730000100');
            expect(collectionCalls).toBe(1);
            expect(tralbumCalls).toBe(1);
            expect(feedUpdateBodies[0]).toContain('crumb=%7Ccrumb-fan_a');

            // 3. Bypass openLoginPage: switch credentials to Account B (same or new fanId, new updatedAt) and call getLoginStatus.
            currentFanId = 9009;
            currentUsername = 'fan_b';
            currentName = 'Fan B';
            updatedAt = 1_760_000_002_000;
            const userB = await auth.getLoginStatus();
            expect(userB).toMatchObject({ id: '9009', nickname: 'Fan B' });
            expect(avatarPageCalls).toBe(2);

            // All stale caches must be cleared: tralbum page, album session, and feed crumb.
            await catalog.getAlbumTracks!('bc:a:55001', 20, 0, albumCollection);
            expect(tralbumCalls).toBe(2);
            const albumsB = await library.getUserAlbums!('9009', 20, 0);
            expect(albumsB.items.map(item => item.name)).toEqual(['Fan B Album']);
            expect(collectionCalls).toBe(2);
            await explore.getSectionItems!('mf:1730000100');
            expect(feedUpdateBodies[1]).not.toContain('crumb=');

            // 4. Account switch when updatedAt is null (fingerprint unchanged, fanId changed) clears stale caches while keeping fresh cachedSummary.
            updatedAt = null;
            expect(await auth.getLoginStatus()).toMatchObject({ id: '9009', nickname: 'Fan B' });
            await catalog.getAlbumTracks!('bc:a:55001', 20, 0, albumCollection);
            const tralbumCallsBeforeFanSwitch = tralbumCalls;
            currentFanId = 4242;
            currentUsername = 'fan_a';
            currentName = 'Fan A';
            const summaryCallsBeforeFanSwitch = summaryCalls;
            expect(await auth.getLoginStatus()).toMatchObject({ id: '4242', nickname: 'Fan A' });
            expect(summaryCalls).toBe(summaryCallsBeforeFanSwitch + 1);
            // cachedSummary is preserved so getUserAlbums('') resolves fanId '4242' without refetching summary.
            const albumsAfterFanSwitch = await library.getUserAlbums!('', 20, 0);
            expect(albumsAfterFanSwitch.items.map(item => item.name)).toEqual(['Fan A Album']);
            expect(summaryCalls).toBe(summaryCallsBeforeFanSwitch + 1);
            // tralbumPageCache must have been cleared on fanId switch.
            await catalog.getAlbumTracks!('bc:a:55001', 20, 0, albumCollection);
            expect(tralbumCalls).toBe(tralbumCallsBeforeFanSwitch + 1);

            // 5. Native logout (hasCookie: true -> false) detected via getLoginStatus clears caches.
            const tralbumCallsBeforeLogout = tralbumCalls;
            hasCookie = false;
            updatedAt = null;
            expect(await auth.getLoginStatus()).toBeNull();
            await catalog.getAlbumTracks!('bc:a:55001', 20, 0, albumCollection);
            expect(tralbumCalls).toBe(tralbumCallsBeforeLogout + 1);

            // 6. openLoginPage success path clears cachedSummary, cachedFeedCrumb, cachedAlbumSession, fanAvatarCache, and tralbumPageCache.
            hasCookie = true;
            updatedAt = 1_760_000_004_000;
            expect(await auth.getLoginStatus()).toMatchObject({ id: '4242', nickname: 'Fan A' });
            await explore.getFeed();
            const summaryCallsBeforeOpenLogin = summaryCalls;
            const tralbumCallsBeforeOpenLogin = tralbumCalls;
            const loginKey = await auth.startLogin!();
            await auth.openLoginPage!(loginKey);
            expect(await auth.checkLogin!(loginKey)).toEqual({ state: 'confirmed' });

            // cachedSummary cleared -> getUserAlbums('') cannot fall back to stale cachedSummary.fanId.
            const emptyWithoutSummary = await library.getUserAlbums!('', 20, 0);
            expect(emptyWithoutSummary.items).toEqual([]);
            // cachedFeedCrumb & cachedSummary cleared -> getSectionItems refetches summary and sends no stale crumb.
            await explore.getSectionItems!('mf:1730000100');
            expect(summaryCalls).toBe(summaryCallsBeforeOpenLogin + 1);
            expect(feedUpdateBodies[feedUpdateBodies.length - 1]).not.toContain('crumb=');
            // tralbumPageCache cleared -> album tracks refetched.
            await catalog.getAlbumTracks!('bc:a:55001', 20, 0, albumCollection);
            expect(tralbumCalls).toBe(tralbumCallsBeforeOpenLogin + 1);
        } finally {
            disposeSource();
            resetBandcampRuntimeCache();
        }
    });
});
