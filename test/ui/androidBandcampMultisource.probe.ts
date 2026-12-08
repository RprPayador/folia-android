import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';

// Playwright 1480x924@2x (Galaxy Tab S8 Ultra) visual & functional verification for Phase 1:
// Folia / Local / Multi-source Streaming (NetEase + Bandcamp), Bandcamp Collection/Wishlist/Music Feed/Discover,
// split detail pane, and Bandcamp login UX. Screenshots saved to android-artifacts/bandcamp-multisource/.

const OUT_DIR = path.resolve(process.cwd(), 'android-artifacts/bandcamp-multisource');
mkdirSync(OUT_DIR, { recursive: true });
const PORT = Number(process.env.FOLIA_PROBE_PORT || 4190);
const BASE = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${PORT}`;

const encodeAttr = (obj: unknown): string => (
    JSON.stringify(obj).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
);

const NETEASE_TRACKS = Array.from({ length: 6 }, (_, idx) => ({
    id: 2001 + idx,
    name: ['月光奏鸣曲 第三乐章', 'Nocturne No. 9', '晚风', 'Clair de Lune', '海潮', '雨后街角'][idx],
    ar: [{ id: 700 + idx, name: ['林深见鹿', 'Clara Vance', '鲸鱼马戏团', 'Erik Satie', '落日飞车', '陈粒'][idx] }],
    al: { id: 3000 + idx, name: `网易专辑 ${idx + 1}`, picUrl: `${BASE}/__bc_probe_cover__/ne_${idx}.svg` },
    dt: 215_000 + idx * 7_000,
    fee: 0,
    privilege: { id: 2001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
}));

const NETEASE_PLAYLISTS = [
    { id: 88001, name: '深夜书房 · 纯音乐', coverImgUrl: `${BASE}/__bc_probe_cover__/ne_0.svg`, trackCount: 42, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '一个人的夜晚' },
    { id: 88002, name: '通勤路上的华语独立', coverImgUrl: `${BASE}/__bc_probe_cover__/ne_1.svg`, trackCount: 128, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '地铁上听' },
    { id: 88003, name: 'Lo-fi 雨天', coverImgUrl: `${BASE}/__bc_probe_cover__/ne_2.svg`, trackCount: 66, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '雨声与电钢琴' },
    { id: 88004, name: '写代码时听的电子', coverImgUrl: `${BASE}/__bc_probe_cover__/ne_3.svg`, trackCount: 73, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '极简合成器' },
];

const NETEASE_ALBUMS = [
    { id: 77001, name: '月光 · 钢琴独奏集', picUrl: `${BASE}/__bc_probe_cover__/ne_4.svg`, size: 12, artists: [{ id: 501, name: '林深见鹿' }] },
    { id: 77002, name: '城市夜行', picUrl: `${BASE}/__bc_probe_cover__/ne_5.svg`, size: 10, artists: [{ id: 502, name: '落日飞车' }] },
    { id: 77003, name: '雨季来信', picUrl: `${BASE}/__bc_probe_cover__/ne_0.svg`, size: 9, artists: [{ id: 503, name: '鲸鱼马戏团' }] },
];

const NETEASE_RECOMMENDED = [
    { id: 99001, name: '根据你常听 · 钢琴与氛围', picUrl: `${BASE}/__bc_probe_cover__/ne_1.svg`, playCount: 120000, trackCount: 30, creator: { userId: 99001, nickname: '网易云雷达' } },
    { id: 99002, name: '深夜独立唱片铺', picUrl: `${BASE}/__bc_probe_cover__/ne_2.svg`, playCount: 98000, trackCount: 25, creator: { userId: 99001, nickname: '网易云雷达' } },
    { id: 99003, name: '华语独立新声', picUrl: `${BASE}/__bc_probe_cover__/ne_3.svg`, playCount: 84000, trackCount: 28, creator: { userId: 99001, nickname: '网易云雷达' } },
];

const BANDCAMP_ALBUM_TRALBUM = {
    item_type: 'album',
    id: 55001,
    band_id: 9001,
    artist: 'Clara Vance',
    art_id: 101010,
    url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
    current: {
        id: 55001,
        title: 'Glass Harbor',
        about: 'Recorded live in Reykjavik on analog tape.',
        release_date: '12 Oct 2025 00:00:00 GMT',
    },
    trackinfo: [
        { track_id: 66001, title: 'Harbor Lights', duration: 214.5, title_link: '/track/harbor-lights', file: { 'mp3-128': `${BASE}/__bc_probe_audio__/66001.mp3` } },
        { track_id: 66002, title: 'Foghorn Prelude', duration: 185.0, title_link: '/track/foghorn-prelude', file: { 'mp3-128': `${BASE}/__bc_probe_audio__/66002.mp3` } },
        { track_id: 66003, title: 'North Pier Tape', duration: 242.0, title_link: '/track/north-pier-tape', file: { 'mp3-128': `${BASE}/__bc_probe_audio__/66003.mp3` } },
        { track_id: 66004, title: 'Salt & Glass', duration: 198.0, title_link: '/track/salt-and-glass', file: { 'mp3-128': `${BASE}/__bc_probe_audio__/66004.mp3` } },
    ],
};

const BANDCAMP_MUSIC_FEED_HTML = `
<html><body>
<div id="js-crumbs-data" data-crumbs="${encodeAttr({ fan_dash_feed_updates: '|crumb-probe-1' })}"></div>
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
                    item_art_url: `${BASE}/__bc_probe_cover__/bc_0.svg`,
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
                    item_art_url: `${BASE}/__bc_probe_cover__/bc_1.svg`,
                    num_streamable_tracks: 1,
                    fan_name: 'Mina',
                    fan_username: 'mina_tape',
                    why: '温暖的磁带合成器质感，雨夜循环必备！',
                },
                {
                    story_type: 'nr',
                    story_date: 1730000300,
                    item_type: 'a',
                    tralbum_id: 55003,
                    band_id: 9003,
                    band_name: 'Kino Polar',
                    item_title: 'Slow Tramways',
                    item_url: 'https://kinopolar.bandcamp.com/album/slow-tramways',
                    item_art_url: `${BASE}/__bc_probe_cover__/bc_2.svg`,
                    num_streamable_tracks: 9,
                },
            ],
        },
    },
})}"></div>
</body></html>
`;

const BANDCAMP_DISCOVER_JSON = JSON.stringify({
    cursor: 'disc-next-2',
    result_count: 24,
    results: [
        {
            id: 55001,
            result_type: 'a',
            title: 'Glass Harbor',
            album_artist: 'Clara Vance',
            band_genre_name: 'ambient',
            band_location: 'Reykjavik',
            item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
            art_url: `${BASE}/__bc_probe_cover__/bc_0.svg`,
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
            art_url: `${BASE}/__bc_probe_cover__/bc_3.svg`,
            track_count: 7,
        },
        {
            id: 55005,
            result_type: 't',
            title: 'Cloud Over Shinjuku',
            album_artist: 'Haruka Sato',
            band_genre_name: 'shoegaze',
            band_location: 'Osaka',
            item_url: 'https://harukasato.bandcamp.com/track/cloud-over-shinjuku',
            art_url: `${BASE}/__bc_probe_cover__/bc_4.svg`,
            track_count: 1,
        },
    ],
});

async function setupRoutes(page: Page, options: { bandcampSignedIn: boolean }) {
    let bandcampAuthed = options.bandcampSignedIn;

    await page.addInitScript(([version, guideKey, bcSignedIn]) => {
        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', 'zh-CN');
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);
        if (bcSignedIn) {
            sessionStorage.setItem(
                'folia_preview_source_auth',
                JSON.stringify({ bandcamp: { cookie: 'identity=probe_bc_session', updatedAt: Date.now() } }),
            );
        }
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, options.bandcampSignedIn] as const);

    // Synthetic crisp SVG covers (direct + same-origin /api/lyric-proxy cover proxy for *.bcbits.com)
    const renderSyntheticCover = (name: string) => {
        const isBc = name.startsWith('bc_') || name.includes('bcbits');
        const idx = Number(name.replace(/[^0-9]/g, '').slice(-1) || '0');
        const hue = isBc ? (185 + idx * 28) % 360 : (345 + idx * 32) % 360;
        const badge = isBc ? 'BC' : 'NE';
        return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 68% 54%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360} 62% 20%)"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="200" r="110" fill="none" stroke="rgba(255,255,255,.32)" stroke-width="8"/><text x="200" y="228" font-size="96" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.9)" text-anchor="middle">${badge}${idx + 1}</text></svg>`;
    };
    await page.route('**/__bc_probe_cover__/**', route => {
        const name = route.request().url().split('/').pop() ?? '0.svg';
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: renderSyntheticCover(name),
        });
    });
    await page.route('**/api/lyric-proxy**', route => {
        const reqUrl = new URL(route.request().url());
        const target = reqUrl.searchParams.get('url') ?? 'bc_0';
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: renderSyntheticCover(target.includes('bcbits') ? 'bc_0' : target),
        });
    });
    await page.route('https://*.bcbits.com/**', route => route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: renderSyntheticCover('bc_0'),
    }));

    // NetEase mock endpoints
    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (ep === '/login/status') {
            return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${BASE}/__bc_probe_cover__/ne_0.svg` } } });
        }
        if (ep === '/user/account') {
            return json({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${BASE}/__bc_probe_cover__/ne_0.svg` } });
        }
        if (ep === '/user/playlist') {
            return json({ code: 200, more: false, playlist: NETEASE_PLAYLISTS });
        }
        if (ep === '/playlist/track/all') {
            return json({ code: 200, songs: NETEASE_TRACKS, privileges: NETEASE_TRACKS.map(t => t.privilege) });
        }
        if (ep === '/album/sublist') {
            return json({ code: 200, data: NETEASE_ALBUMS, count: NETEASE_ALBUMS.length });
        }
        if (ep === '/recommend/resource') {
            return json({ code: 200, recommend: NETEASE_RECOMMENDED });
        }
        if (ep === '/recommend/songs') {
            return json({ code: 200, data: { dailySongs: NETEASE_TRACKS, recommendReasons: [] } });
        }
        if (ep === '/likelist') {
            return json({ code: 200, ids: [2001, 2002] });
        }
        if (ep === '/cloudsearch') {
            const type = Number(url.searchParams.get('type') || '1');
            if (type === 10) {
                return json({ code: 200, result: { albums: NETEASE_ALBUMS, albumCount: NETEASE_ALBUMS.length } });
            }
            if (type === 1000) {
                return json({ code: 200, result: { playlists: NETEASE_PLAYLISTS, playlistCount: NETEASE_PLAYLISTS.length } });
            }
            return json({ code: 200, result: { songs: NETEASE_TRACKS, songCount: NETEASE_TRACKS.length } });
        }
        return json({ code: 200, data: {} });
    });

    // Bandcamp generic proxy mock endpoint (`/__folia_source_proxy/bandcamp`)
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
                body: JSON.stringify({
                    collection_summary: {
                        fan_id: 4242,
                        username: 'foliafan',
                        name: 'Folia BC Fan',
                        tralbum_lookup: { a55001: {}, a55002: {} },
                    },
                }),
            });
        }
        if (targetUrl.includes('/api/fancollection/1/collection_items')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    more_available: false,
                    items: [
                        {
                            tralbum_id: 55001,
                            tralbum_type: 'a',
                            band_id: 9001,
                            band_name: 'Clara Vance',
                            item_title: 'Glass Harbor',
                            item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
                            item_art_url: `${BASE}/__bc_probe_cover__/bc_0.svg`,
                            num_streamable_tracks: 4,
                        },
                        {
                            tralbum_id: 55003,
                            tralbum_type: 'a',
                            band_id: 9003,
                            band_name: 'Kino Polar',
                            item_title: 'Slow Tramways',
                            item_url: 'https://kinopolar.bandcamp.com/album/slow-tramways',
                            item_art_url: `${BASE}/__bc_probe_cover__/bc_2.svg`,
                            num_streamable_tracks: 9,
                        },
                    ],
                }),
            });
        }
        if (targetUrl.includes('/api/fancollection/1/wishlist_items')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    more_available: false,
                    items: [
                        {
                            tralbum_id: 55002,
                            tralbum_type: 't',
                            band_id: 9002,
                            band_name: 'Solstice Tape',
                            item_title: 'Autumn Static',
                            item_url: 'https://solsticetape.bandcamp.com/track/autumn-static',
                            item_art_url: `${BASE}/__bc_probe_cover__/bc_1.svg`,
                            num_streamable_tracks: 1,
                        },
                    ],
                }),
            });
        }
        if (targetUrl.includes('/foliafan/feed')) {
            return route.fulfill({ status: 200, contentType: 'text/html', body: BANDCAMP_MUSIC_FEED_HTML });
        }
        if (targetUrl.includes('/api/discover/1/discover_web')) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: BANDCAMP_DISCOVER_JSON });
        }
        if (targetUrl.includes('/album/glass-harbor') || targetUrl.includes('/track/autumn-static') || targetUrl.includes('/album/slow-tramways')) {
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<html><body><script data-tralbum="${encodeAttr(BANDCAMP_ALBUM_TRALBUM)}"></script></body></html>`,
            });
        }
        if (targetUrl.includes('/search?')) {
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<html><body><ul class="result-items">
                  <li class="searchresult data-search">
                    <div class="art"><img src="${BASE}/__bc_probe_cover__/bc_0.svg" /></div>
                    <div class="result-info">
                      <div class="itemtype">TRACK</div>
                      <div class="heading"><a href="https://midnightlabel.bandcamp.com/track/harbor-lights?search_item_id=66001">Harbor Lights (Bandcamp)</a></div>
                      <div class="subhead">from Glass Harbor by Clara Vance</div>
                    </div>
                  </li>
                  <li class="searchresult data-search">
                    <div class="art"><img src="${BASE}/__bc_probe_cover__/bc_1.svg" /></div>
                    <div class="result-info">
                      <div class="itemtype">TRACK</div>
                      <div class="heading"><a href="https://solsticetape.bandcamp.com/track/autumn-static?search_item_id=66002">Autumn Static</a></div>
                      <div class="subhead">from Tape Sessions by Solstice Tape</div>
                    </div>
                  </li>
                  <li class="searchresult data-search">
                    <div class="art"><img src="${BASE}/__bc_probe_cover__/bc_0.svg" /></div>
                    <div class="result-info">
                      <div class="itemtype">ALBUM</div>
                      <div class="heading"><a href="https://midnightlabel.bandcamp.com/album/glass-harbor?search_item_id=55001">Glass Harbor</a></div>
                      <div class="subhead">by Clara Vance</div>
                      <div class="length">4 tracks</div>
                    </div>
                  </li>
                </ul></body></html>`,
            });
        }
        return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not mocked' });
    });
}

test.describe('Phase 1 Android Multi-source & Bandcamp (Tab S8U 1480x924@2x)', () => {
    test('captures Folia, Local, NetEase-only, Bandcamp-only, Multi-source sections, and Bandcamp split detail', async ({ page }) => {
        await setupRoutes(page, { bandcampSignedIn: true });
        await page.goto(BASE, { waitUntil: 'networkidle' });

        await expect(page.getByTestId('android-home-surface')).toBeVisible({ timeout: 20_000 });
        await expect(page.getByTestId('android-source-pill-netease')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-source-pill-bandcamp')).toBeVisible({ timeout: 15_000 });

        // 1. Folia cross-source playlists view
        await page.getByTestId('android-nav-folia').click();
        await expect(page.getByTestId('android-folia-view')).toBeVisible();
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(OUT_DIR, '01-folia-cross-source.png') });

        // 2. Local music library view
        await page.getByTestId('android-nav-local').click();
        await expect(page.getByTestId('android-local-view')).toBeVisible();
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(OUT_DIR, '02-local-library.png') });

        // 3. Streaming: Multi-source (NetEase + Bandcamp) — Recommended / Feed per-source sections
        await page.getByTestId('android-nav-streaming').click();
        await expect(page.getByTestId('android-streaming-source-pills')).toBeVisible();
        await page.getByTestId('android-tab-recommended').click();
        await expect(page.getByTestId('android-source-section-netease')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-source-section-bandcamp')).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(OUT_DIR, '03-multisource-recommended-sections.png') });

        // 4. Streaming: Multi-source (NetEase + Bandcamp) — Albums / Collection + Wishlist
        await page.getByTestId('android-tab-albums').click();
        await expect(page.locator('[data-section-id="albums:bandcamp:collection"]')).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('[data-section-id="albums:bandcamp:wishlist"]')).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(OUT_DIR, '04-multisource-albums-collection.png') });

        // 5. Streaming: NetEase-only (uncheck Bandcamp)
        await page.getByTestId('android-source-pill-bandcamp').click();
        await expect(page.getByTestId('android-tab-playlists')).toBeVisible();
        await page.getByTestId('android-tab-playlists').click();
        await expect(page.getByTestId('android-source-section-netease')).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(450);
        await page.screenshot({ path: path.join(OUT_DIR, '05-streaming-netease-only.png') });

        // 6. Streaming: Bandcamp-only (check Bandcamp, uncheck NetEase) -> Playlists tab MUST hide automatically!
        await page.getByTestId('android-source-pill-bandcamp').click();
        await page.getByTestId('android-source-pill-netease').click();
        await expect(page.getByTestId('android-tab-playlists')).toHaveCount(0);
        await expect(page.locator('[data-section-id="albums:bandcamp:collection"]')).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(450);
        await page.screenshot({ path: path.join(OUT_DIR, '06-streaming-bandcamp-only-collection.png') });

        // 7. Click Bandcamp album card -> opens right split detail pane (AndroidCollectionDetail) with track list
        await page.locator('[data-source-id="bandcamp"]').first().click();
        await expect(page.getByTestId('android-collection-detail')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-track-row').first()).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(450);
        await page.screenshot({ path: path.join(OUT_DIR, '07-bandcamp-album-detail-split.png') });
    });

    test('captures Bandcamp signed-out Discover + WebView/Cookie login entry and Cookie dialog', async ({ page }) => {
        await setupRoutes(page, { bandcampSignedIn: false });
        await page.goto(BASE, { waitUntil: 'networkidle' });

        await expect(page.getByTestId('android-source-pill-bandcamp')).toBeVisible({ timeout: 20_000 });
        // Switch to Bandcamp-only while signed out -> Playlists tab hides, auto-lands on Discover!
        await page.getByTestId('android-source-pill-netease').click();
        await expect(page.getByTestId('android-tab-playlists')).toHaveCount(0);
        await expect(page.getByTestId('android-source-section-bandcamp')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-source-weblogin-bandcamp')).toBeVisible();
        await page.waitForTimeout(500);
        await page.screenshot({ path: path.join(OUT_DIR, '08-bandcamp-discover-signed-out.png') });

        // Open Bandcamp Cookie fallback login dialog
        await page.getByTestId('android-source-cookie-bandcamp').click();
        await expect(page.getByTestId('android-cookie-login-dialog')).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(OUT_DIR, '09-bandcamp-login-dialog.png') });
    });

    test('captures multi-source search workflow (NetEase + Bandcamp results)', async ({ page }) => {
        await setupRoutes(page, { bandcampSignedIn: false });
        await page.goto(BASE, { waitUntil: 'networkidle' });

        await expect(page.getByTestId('android-header-search-btn')).toBeVisible({ timeout: 20_000 });
        await page.getByTestId('android-header-search-btn').click();
        await expect(page.getByTestId('search-workspace')).toBeVisible();

        // 1. Search Chinese keyword on NetEase (/cloudsearch)
        await page.getByTestId('search-input').fill('月光');
        await page.getByTestId('search-submit-btn').click();
        await expect(page.getByText('月光奏鸣曲 第三乐章')).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(OUT_DIR, '10-multisource-search-netease.png') });

        // 2. Switch to Bandcamp tab in Search (anonymous search works without sign-in!)
        await page.getByTestId('search-source-tab-bandcamp').click();
        await expect(page.getByText('Harbor Lights (Bandcamp)')).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(OUT_DIR, '11-multisource-search-bandcamp.png') });
    });
});
