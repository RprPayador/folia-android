import { describe, expect, it, vi } from 'vitest';
import {
    bandcampArtUrl,
    bandcampCovers,
    createSource,
    parseBandcampFuzzySearchJson,
    parseBandcampSearchHtml,
    parseCollectionSummary,
    parseDiscoverResponse,
    parseFanCollectionItems,
    parseMusicFeedHtml,
    parseMusicFeedUpdates,
    parseTralbumHtml,
    type BandcampProxyRequest,
    type BandcampProxyResponse,
    type BandcampSourceEnv,
    type BandcampTransport,
} from '../../../sources/bandcamp/core';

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
    error: (code, message) => Object.assign(new Error(message), { code }),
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
            avatarUrl: 'https://f4.bcbits.com/img/a8080_9.jpg',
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
        expect(audio1?.url).not.toBe(audio2?.url);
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
        expect(authedExplore.sections[0].id).toBe('bandcamp-music-feed');
        expect(authedExplore.sections[0].items).toHaveLength(2);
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
});
