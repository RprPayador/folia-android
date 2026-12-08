import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';

// Playwright 1480x924@2x (Galaxy Tab S8 Ultra) visual & functional verification for Phase 2:
// Three-source multi-select (NetEase + Bandcamp + SoundCloud), SoundCloud Likes / Playlists / Albums / Stream,
// split detail pane with Go+ preview badge, SoundCloud WebView + Cookie login dialog, and multi-source search.
// Screenshots saved to android-artifacts/soundcloud-hls/.

const OUT_DIR = path.resolve(process.cwd(), 'android-artifacts/soundcloud-hls');
mkdirSync(OUT_DIR, { recursive: true });
const PORT = Number(process.env.FOLIA_PROBE_PORT || 4192);
const BASE = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${PORT}`;

const encodeAttr = (obj: unknown): string => (
    JSON.stringify(obj).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
);

const NETEASE_TRACKS = Array.from({ length: 4 }, (_, idx) => ({
    id: 2001 + idx,
    name: ['月光奏鸣曲 第三乐章', 'Nocturne No. 9', '晚风', 'Clair de Lune'][idx],
    ar: [{ id: 700 + idx, name: ['林深见鹿', 'Clara Vance', '鲸鱼马戏团', 'Erik Satie'][idx] }],
    al: { id: 3000 + idx, name: `网易专辑 ${idx + 1}`, picUrl: `${BASE}/__sc_probe_cover__/ne_${idx}.svg` },
    dt: 215_000 + idx * 7_000,
    fee: 0,
    privilege: { id: 2001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
}));

const NETEASE_PLAYLISTS = [
    { id: 88001, name: '深夜书房 · 纯音乐', coverImgUrl: `${BASE}/__sc_probe_cover__/ne_0.svg`, trackCount: 42, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '一个人的夜晚' },
    { id: 88002, name: '通勤路上的华语独立', coverImgUrl: `${BASE}/__sc_probe_cover__/ne_1.svg`, trackCount: 128, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '地铁上听' },
];

const NETEASE_ALBUMS = [
    { id: 77001, name: '月光 · 钢琴独奏集', picUrl: `${BASE}/__sc_probe_cover__/ne_2.svg`, size: 12, artists: [{ id: 501, name: '林深见鹿' }] },
    { id: 77002, name: '城市夜行', picUrl: `${BASE}/__sc_probe_cover__/ne_3.svg`, size: 10, artists: [{ id: 502, name: '落日飞车' }] },
];

const NETEASE_RECOMMENDED = [
    { id: 99001, name: '根据你常听 · 钢琴与氛围', picUrl: `${BASE}/__sc_probe_cover__/ne_0.svg`, playCount: 120000, trackCount: 30, creator: { userId: 99001, nickname: '网易云雷达' } },
    { id: 99002, name: '深夜独立唱片铺', picUrl: `${BASE}/__sc_probe_cover__/ne_1.svg`, playCount: 98000, trackCount: 25, creator: { userId: 99001, nickname: '网易云雷达' } },
];

const BANDCAMP_DISCOVER_JSON = JSON.stringify({
    cursor: 'disc-next-2',
    result_count: 12,
    results: [
        {
            id: 55001,
            result_type: 'a',
            title: 'Glass Harbor',
            album_artist: 'Clara Vance',
            band_genre_name: 'ambient',
            band_location: 'Reykjavik',
            item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
            art_url: `${BASE}/__sc_probe_cover__/bc_0.svg`,
            track_count: 4,
        },
        {
            id: 55004,
            result_type: 'a',
            title: 'Midnight Tram',
            album_artist: 'Koto Circuit',
            band_genre_name: 'electronic',
            band_location: 'Tokyo',
            item_url: 'https://kotocircuit.bandcamp.com/album/midnight-tram',
            art_url: `${BASE}/__sc_probe_cover__/bc_1.svg`,
            track_count: 7,
        },
    ],
});

const BANDCAMP_MUSIC_FEED_HTML = `
<html><body>
<div id="js-crumbs-data" data-crumbs="${encodeAttr({ fan_dash_feed_updates: '|crumb-probe-2' })}"></div>
<div id="pagedata" data-blob="${encodeAttr({
    fan_data: { fan_id: 4242, username: 'foliafan', name: 'Folia BC Fan' },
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
                    item_art_url: `${BASE}/__sc_probe_cover__/bc_0.svg`,
                    num_streamable_tracks: 4,
                },
                {
                    story_type: 'np',
                    story_date: 1730000600,
                    item_type: 't',
                    tralbum_id: 55002,
                    band_id: 9002,
                    band_name: 'Solstice Tape',
                    item_title: 'Autumn Static',
                    item_url: 'https://solsticetape.bandcamp.com/track/autumn-static',
                    item_art_url: `${BASE}/__sc_probe_cover__/bc_1.svg`,
                    num_streamable_tracks: 1,
                    fan_name: 'Mina',
                    why: '磁带合成器氛围，深夜单曲循环',
                },
            ],
        },
    },
})}"></div>
</body></html>
`;

const SC_TRACKS = [
    {
        id: 801001,
        title: 'Neon Overpass (HLS Mix)',
        duration: 224_000,
        full_duration: 224_000,
        policy: 'ALLOW',
        permalink_url: 'https://soundcloud.com/kuro-dubs/neon-overpass',
        artwork_url: 'https://i1.sndcdn.com/artworks-801001-probe-large.jpg',
        track_authorization: 'ta_probe_1',
        user: { id: 901, username: 'Kuro Dubs', avatar_url: 'https://i1.sndcdn.com/avatars-901-large.jpg' },
        media: {
            transcodings: [
                {
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801001/hls-mp3/hls',
                    format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                    snipped: false,
                },
            ],
        },
    },
    {
        id: 801002,
        title: 'Velvet Horizon (Go+ Edition)',
        duration: 30_000,
        full_duration: 256_000,
        policy: 'SNIP',
        permalink_url: 'https://soundcloud.com/sable-fm/velvet-horizon',
        artwork_url: 'https://i1.sndcdn.com/artworks-801002-probe-large.jpg',
        track_authorization: 'ta_probe_2',
        user: { id: 902, username: 'Sable FM', avatar_url: 'https://i1.sndcdn.com/avatars-902-large.jpg' },
        media: {
            transcodings: [
                {
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801002/preview/hls',
                    format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                    snipped: true,
                },
            ],
        },
    },
    {
        id: 801003,
        title: 'Rain On Shibuya Crossing',
        duration: 198_000,
        full_duration: 198_000,
        policy: 'ALLOW',
        permalink_url: 'https://soundcloud.com/mizu-tape/rain-on-shibuya',
        artwork_url: 'https://i1.sndcdn.com/artworks-801003-probe-large.jpg',
        track_authorization: 'ta_probe_3',
        user: { id: 903, username: 'Mizu Tape', avatar_url: 'https://i1.sndcdn.com/avatars-903-large.jpg' },
        media: {
            transcodings: [
                {
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801003/prog/progressive',
                    format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                    snipped: false,
                },
            ],
        },
    },
    {
        id: 801004,
        title: 'Subway Drift Tape #04',
        duration: 241_000,
        full_duration: 241_000,
        policy: 'ALLOW',
        permalink_url: 'https://soundcloud.com/kuro-dubs/subway-drift-04',
        artwork_url: 'https://i1.sndcdn.com/artworks-801004-probe-large.jpg',
        track_authorization: 'ta_probe_4',
        user: { id: 901, username: 'Kuro Dubs', avatar_url: 'https://i1.sndcdn.com/avatars-901-large.jpg' },
        media: {
            transcodings: [
                {
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801004/hls-mp3/hls',
                    format: { protocol: 'hls', mime_type: 'audio/mpeg' },
                    snipped: false,
                },
            ],
        },
    },
];

const SC_PLAYLISTS = [
    {
        id: 95001,
        title: 'Tokyo Late Night Breaks',
        is_album: false,
        track_count: 4,
        description: 'Breakbeat, UKG & dub techno from underground Tokyo sets.',
        artwork_url: 'https://i1.sndcdn.com/artworks-95001-probe-large.jpg',
        user: { id: 8801, username: 'Folia SC' },
        tracks: [SC_TRACKS[0], SC_TRACKS[1], { id: 801003 }, { id: 801004 }],
    },
    {
        id: 95002,
        title: 'Ambient Club Mixes',
        is_album: false,
        track_count: 16,
        description: 'Warm tape loops and deep pads.',
        artwork_url: 'https://i1.sndcdn.com/artworks-95002-probe-large.jpg',
        user: { id: 8801, username: 'Folia SC' },
        tracks: [SC_TRACKS[2], SC_TRACKS[3]],
    },
];

const SC_ALBUMS = [
    {
        id: 96001,
        title: 'Nocturne Circuits LP',
        is_album: true,
        track_count: 4,
        description: 'Full-length modular synth & dub album.',
        artwork_url: 'https://i1.sndcdn.com/artworks-96001-probe-large.jpg',
        user: { id: 901, username: 'Kuro Dubs' },
        tracks: SC_TRACKS,
    },
    {
        id: 96002,
        title: 'Glass Corridor EP',
        is_album: true,
        track_count: 5,
        description: 'Recorded on 4-track cassette in Osaka.',
        artwork_url: 'https://i1.sndcdn.com/artworks-96002-probe-large.jpg',
        user: { id: 903, username: 'Mizu Tape' },
        tracks: [SC_TRACKS[2], SC_TRACKS[0]],
    },
];

async function setupProbeRoutes(page: Page, options: { bandcampSignedIn: boolean; soundcloudSignedIn: boolean }) {
    let bandcampAuthed = options.bandcampSignedIn;
    let soundcloudAuthed = options.soundcloudSignedIn;

    await page.addInitScript(([version, guideKey, bcSignedIn, scSignedIn]) => {
        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);
        const previewAuth: Record<string, { cookie: string; updatedAt: number }> = {};
        if (bcSignedIn) {
            previewAuth.bandcamp = { cookie: 'identity=probe_bc_session', updatedAt: Date.now() };
        }
        if (scSignedIn) {
            previewAuth.soundcloud = { cookie: 'oauth_token=2-probe-mock-sc-token', updatedAt: Date.now() };
        }
        if (Object.keys(previewAuth).length > 0) {
            sessionStorage.setItem('folia_preview_source_auth', JSON.stringify(previewAuth));
        }
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, options.bandcampSignedIn, options.soundcloudSignedIn] as const);

    const renderSyntheticCover = (seed: string) => {
        const isSc = seed.includes('sndcdn') || seed.includes('sc_') || seed.includes('8010') || seed.includes('9500') || seed.includes('9600');
        const isBc = !isSc && (seed.includes('bcbits') || seed.includes('bc_'));
        const digits = seed.replace(/[^0-9]/g, '');
        const idx = Number(digits.slice(-1) || '0');
        const hue = isSc ? (18 + idx * 14) % 360 : isBc ? (190 + idx * 24) % 360 : (345 + idx * 28) % 360;
        const badge = isSc ? 'SC' : isBc ? 'BC' : 'NE';
        return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 78% 52%)"/><stop offset="1" stop-color="hsl(${(hue + 38) % 360} 64% 18%)"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="200" r="108" fill="none" stroke="rgba(255,255,255,.32)" stroke-width="8"/><text x="200" y="228" font-size="92" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.92)" text-anchor="middle">${badge}${idx + 1}</text></svg>`;
    };

    await page.route('**/__sc_probe_cover__/**', route => {
        const name = route.request().url().split('/').pop() ?? 'ne_0.svg';
        return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: renderSyntheticCover(name) });
    });
    await page.route('**/api/lyric-proxy**', route => {
        const target = new URL(route.request().url()).searchParams.get('url') ?? 'sc_0';
        return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: renderSyntheticCover(target) });
    });
    await page.route('https://*.sndcdn.com/**', route => (
        route.fulfill({ status: 200, contentType: 'image/svg+xml', body: renderSyntheticCover(route.request().url()) })
    ));
    await page.route('https://*.bcbits.com/**', route => (
        route.fulfill({ status: 200, contentType: 'image/svg+xml', body: renderSyntheticCover('bc_0') })
    ));

    // NetEase mock endpoints
    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (ep === '/login/status') {
            return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${BASE}/__sc_probe_cover__/ne_0.svg` } } });
        }
        if (ep === '/user/account') {
            return json({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${BASE}/__sc_probe_cover__/ne_0.svg` } });
        }
        if (ep === '/user/playlist') return json({ code: 200, more: false, playlist: NETEASE_PLAYLISTS });
        if (ep === '/playlist/track/all') return json({ code: 200, songs: NETEASE_TRACKS, privileges: NETEASE_TRACKS.map(t => t.privilege) });
        if (ep === '/album/sublist') return json({ code: 200, data: NETEASE_ALBUMS, count: NETEASE_ALBUMS.length });
        if (ep === '/recommend/resource') return json({ code: 200, recommend: NETEASE_RECOMMENDED });
        if (ep === '/recommend/songs') return json({ code: 200, data: { dailySongs: NETEASE_TRACKS, recommendReasons: [] } });
        if (ep === '/likelist') return json({ code: 200, ids: [2001] });
        if (ep === '/cloudsearch') return json({ code: 200, result: { songs: NETEASE_TRACKS, songCount: NETEASE_TRACKS.length } });
        return json({ code: 200, data: {} });
    });

    // Bandcamp proxy mock
    await page.route('**/__folia_source_proxy/bandcamp', async route => {
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
        if (body?.hasPreviewAuth) bandcampAuthed = true;
        if (targetUrl.includes('/api/fan/2/collection_summary')) {
            if (!bandcampAuthed) {
                return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: true }) });
            }
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia BC Fan', tralbum_lookup: {} } }),
            });
        }
        if (targetUrl.includes('/api/fancollection/1/collection_items')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    more_available: false,
                    items: [{
                        tralbum_id: 55001, tralbum_type: 'a', band_id: 9001, band_name: 'Clara Vance',
                        item_title: 'Glass Harbor', item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                        item_art_url: `${BASE}/__sc_probe_cover__/bc_0.svg`, num_streamable_tracks: 4,
                    }],
                }),
            });
        }
        if (targetUrl.includes('/api/fancollection/1/wishlist_items')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    more_available: false,
                    items: [{
                        tralbum_id: 55002, tralbum_type: 't', band_id: 9002, band_name: 'Solstice Tape',
                        item_title: 'Autumn Static', item_url: 'https://solsticetape.bandcamp.com/track/autumn-static',
                        item_art_url: `${BASE}/__sc_probe_cover__/bc_1.svg`, num_streamable_tracks: 1,
                    }],
                }),
            });
        }
        if (targetUrl.includes('/foliafan/feed')) {
            return route.fulfill({ status: 200, contentType: 'text/html', body: BANDCAMP_MUSIC_FEED_HTML });
        }
        if (targetUrl.includes('/api/discover/1/discover_web')) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: BANDCAMP_DISCOVER_JSON });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    // SoundCloud proxy mock (`/__folia_source_proxy/soundcloud`)
    await page.route('**/__folia_source_proxy/soundcloud', async route => {
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
        if (body?.hasPreviewAuth) soundcloudAuthed = true;
        const json = (payload: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });

        if (targetUrl === 'https://soundcloud.com/' || targetUrl === 'https://soundcloud.com') {
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: '<html><body><script src="https://a-v2.sndcdn.com/assets/49-probe.js"></script></body></html>',
            });
        }
        if (targetUrl.includes('a-v2.sndcdn.com/assets/49-probe.js')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/javascript',
                body: 'window.__sc={client_id:"ProbeRuntimeClientId1234567890ab"};',
            });
        }
        if (targetUrl.includes('/me/library/all')) {
            if (!soundcloudAuthed) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return json({
                collection: [
                    ...SC_PLAYLISTS.map(playlist => ({ type: 'playlist', playlist })),
                    ...SC_ALBUMS.map(playlist => ({ type: 'playlist-like', playlist })),
                ],
            });
        }
        if (/\/me(?:\?|$)/.test(targetUrl)) {
            if (!soundcloudAuthed) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return json({
                id: 8801,
                username: 'FoliaSC',
                full_name: 'Folia SC',
                avatar_url: 'https://i1.sndcdn.com/avatars-8801-large.jpg',
                likes_count: SC_TRACKS.length,
                playlist_count: SC_PLAYLISTS.length,
            });
        }
        if (targetUrl.includes('/track_likes')) {
            return json({
                collection: SC_TRACKS.map(track => ({ created_at: '2026-12-08T00:00:00Z', track })),
                next_href: null,
            });
        }
        if (targetUrl.includes('/playlists/95001')) return json(SC_PLAYLISTS[0]);
        if (targetUrl.includes('/playlists/95002')) return json(SC_PLAYLISTS[1]);
        if (targetUrl.includes('/playlists/96001')) return json(SC_ALBUMS[0]);
        if (targetUrl.includes('/playlists/96002')) return json(SC_ALBUMS[1]);
        if (targetUrl.includes('/tracks?ids=')) {
            const parsed = new URL(targetUrl);
            const ids = (parsed.searchParams.get('ids') ?? '').split(',');
            return json(SC_TRACKS.filter(track => ids.includes(String(track.id))));
        }
        if (targetUrl.includes('/stream')) {
            return json({
                collection: [
                    { type: 'track-repost', user: { id: 901, username: 'Kuro Dubs' }, track: SC_TRACKS[0] },
                    { type: 'playlist', user: { id: 901, username: 'Kuro Dubs' }, playlist: SC_ALBUMS[0] },
                    { type: 'track', user: { id: 903, username: 'Mizu Tape' }, track: SC_TRACKS[2] },
                ],
                next_href: null,
            });
        }
        if (targetUrl.includes('/mixed-selections')) {
            return json({
                collection: [
                    {
                        id: 'daily-mix',
                        title: 'SoundCloud Mixes',
                        items: { collection: [SC_PLAYLISTS[0], SC_PLAYLISTS[1]] },
                    },
                ],
            });
        }
        if (targetUrl.includes('/charts')) {
            return json({
                collection: SC_TRACKS.map(track => ({ track, score: 100 })),
                next_href: null,
            });
        }
        if (targetUrl.includes('/search/tracks')) {
            return json({ collection: SC_TRACKS, total_results: SC_TRACKS.length, next_href: null });
        }
        if (targetUrl.includes('/search/albums')) {
            return json({ collection: SC_ALBUMS, total_results: SC_ALBUMS.length, next_href: null });
        }
        if (targetUrl.includes('/search/playlists')) {
            return json({ collection: SC_PLAYLISTS, total_results: SC_PLAYLISTS.length, next_href: null });
        }
        return json({});
    });
}

test.describe('Folia Android Phase 2: SoundCloud + HLS + Three-Source Multi-Select (Tab S8U 1480x924@2x)', () => {
    test.use({ viewport: { width: 1480, height: 924 }, deviceScaleFactor: 2 });

    test('captures three-source views, SoundCloud Likes/Playlists/Stream, split detail, login dialog, and search', async ({ page }) => {
        await setupProbeRoutes(page, { bandcampSignedIn: true, soundcloudSignedIn: true });
        await page.goto(BASE, { waitUntil: 'networkidle' });

        await expect(page.getByTestId('android-home-surface')).toBeVisible({ timeout: 20_000 });
        await expect(page.getByTestId('android-source-pill-netease')).toBeVisible();
        await expect(page.getByTestId('android-source-pill-bandcamp')).toBeVisible();
        await expect(page.getByTestId('android-source-pill-soundcloud')).toBeVisible();

        // 1. Three sources selected -> Playlists view (NetEase playlists + SoundCloud Likes & playlists)
        await expect(page.getByTestId('android-source-section-netease')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-source-section-soundcloud')).toBeVisible({ timeout: 15_000 });
        await page.screenshot({ path: path.join(OUT_DIR, '02a-three-sources-playlists.png') });

        // 2. Three sources selected -> Albums / Collection view
        await page.getByTestId('android-tab-albums').click();
        await expect(page.getByTestId('android-source-section-bandcamp').first()).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-source-section-soundcloud').first()).toBeVisible({ timeout: 15_000 });
        await page.screenshot({ path: path.join(OUT_DIR, '02b-three-sources-albums.png') });

        // 3. Three sources selected -> Recommended / Feed view (grouped cleanly by source)
        await page.getByTestId('android-tab-recommended').click();
        await expect(page.getByTestId('android-source-section-netease').first()).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-source-section-bandcamp').first()).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-source-section-soundcloud').first()).toBeVisible({ timeout: 15_000 });
        await page.screenshot({ path: path.join(OUT_DIR, '01-three-sources-recommended.png') });

        // 4. SoundCloud-only mode: deselect NetEase & Bandcamp -> inspect Stream & Likes/Playlists
        await page.getByTestId('android-source-pill-netease').click();
        await page.getByTestId('android-source-pill-bandcamp').click();
        await expect(page.getByTestId('android-source-section-soundcloud').first()).toBeVisible({ timeout: 10_000 });
        await page.screenshot({ path: path.join(OUT_DIR, '03b-soundcloud-only-stream.png') });

        await page.getByTestId('android-tab-playlists').click();
        await expect(page.getByTestId('android-source-section-soundcloud').first()).toBeVisible({ timeout: 10_000 });
        await page.screenshot({ path: path.join(OUT_DIR, '03a-soundcloud-only-playlists-likes.png') });

        // 5. Click SoundCloud playlist to open right split detail pane (showing hydrated tracks + Go+ preview tag)
        await page.locator('[data-testid="android-collection-card"][data-source-id="soundcloud"]').nth(1).click();
        await expect(page.getByTestId('android-collection-detail')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('android-track-row').first()).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('android-track-status-tag').first()).toBeVisible({ timeout: 10_000 });
        await page.screenshot({ path: path.join(OUT_DIR, '04-soundcloud-detail-split.png') });

        // 6. Multi-source Search -> switch to SoundCloud tab & verify results with Go+ preview badge
        await page.getByTestId('android-header-search-btn').click();
        await expect(page.getByTestId('search-workspace')).toBeVisible({ timeout: 10_000 });
        await page.getByTestId('search-source-tab-soundcloud').click();
        await page.getByTestId('search-input').fill('neon');
        await page.getByTestId('search-submit-btn').click();
        await expect(page.getByText('Neon Overpass (HLS Mix)')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByText('Go+ 试听').first()).toBeVisible({ timeout: 10_000 });
        await page.screenshot({ path: path.join(OUT_DIR, '06-search-soundcloud-preview.png') });
    });

    test('verifies Bandcamp anonymous heading dedup and SoundCloud login dialog (WebView + Cookie fallback)', async ({ page }) => {
        await setupProbeRoutes(page, { bandcampSignedIn: false, soundcloudSignedIn: false });
        await page.goto(BASE, { waitUntil: 'networkidle' });

        await expect(page.getByTestId('android-home-surface')).toBeVisible({ timeout: 20_000 });
        await page.getByTestId('android-tab-recommended').click();
        const bandcampHeading = page.getByTestId('android-source-section-bandcamp').first().locator('h2');
        await expect(bandcampHeading).toHaveText('Bandcamp · Discover', { timeout: 15_000 });

        // Open SoundCloud login dialog (unified WebView login + manual oauth_token Cookie fallback)
        await page.getByTestId('android-source-cookie-soundcloud').click();
        await expect(page.getByTestId('android-cookie-login-dialog')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('android-dialog-weblogin-btn-soundcloud')).toBeVisible();
        await page.screenshot({ path: path.join(OUT_DIR, '05-soundcloud-login-dialog.png') });
    });
});
