import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';

// Playwright dual-viewport visual & functional verification for Folia Android v0.0.8 polish:
// 1. Tab S8U landscape (1480x924@2x): collapsible Left Rail Streaming submenu (collapsed & expanded) + minimal top bar
// 2. Phone portrait (390x844@2x): top-bar collapsible Streaming (N) trigger + dropdown drawer
// 3. Bandcamp & SoundCloud unified login dialogs (in-app WebView, external browser, verification link, Cookie fallback)
// Screenshots saved to android-artifacts/auth-home-polish/.

const OUT_DIR = path.resolve(process.cwd(), 'android-artifacts/auth-home-polish');
mkdirSync(OUT_DIR, { recursive: true });
const PORT = Number(process.env.FOLIA_PROBE_PORT || 4194);
const BASE = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${PORT}`;

const encodeAttr = (obj: unknown): string => (
    JSON.stringify(obj).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
);

const NETEASE_PLAYLISTS = [
    { id: 88001, name: '深夜书房 · 纯音乐', coverImgUrl: `${BASE}/__polish_cover__/ne_0.svg`, trackCount: 42, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '一个人的夜晚' },
    { id: 88002, name: '通勤路上的华语独立', coverImgUrl: `${BASE}/__polish_cover__/ne_1.svg`, trackCount: 128, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '地铁上听' },
    { id: 88003, name: '雨天黑胶爵士', coverImgUrl: `${BASE}/__polish_cover__/ne_2.svg`, trackCount: 64, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '温暖模拟声' },
];

const NETEASE_RECOMMENDED = [
    { id: 99001, name: '根据你常听 · 钢琴与氛围', picUrl: `${BASE}/__polish_cover__/ne_0.svg`, playCount: 120000, trackCount: 30, creator: { userId: 99001, nickname: '网易云雷达' } },
    { id: 99002, name: '深夜独立唱片铺', picUrl: `${BASE}/__polish_cover__/ne_1.svg`, playCount: 98000, trackCount: 25, creator: { userId: 99001, nickname: '网易云雷达' } },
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
            art_url: `${BASE}/__polish_cover__/bc_0.svg`,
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
            art_url: `${BASE}/__polish_cover__/bc_1.svg`,
            track_count: 7,
        },
        {
            id: 55005,
            result_type: 'a',
            title: '早朝放送',
            album_artist: 'Meteorology Club',
            band_genre_name: 'post-rock',
            band_location: 'Kyoto',
            item_url: 'https://meteorologyclub.bandcamp.com/album/morning-broadcast',
            art_url: `${BASE}/__polish_cover__/bc_2.svg`,
            track_count: 8,
        },
    ],
});

const BANDCAMP_MUSIC_FEED_HTML = `
<html><body>
<div id="js-crumbs-data" data-crumbs="${encodeAttr({ fan_dash_feed_updates: '|crumb-polish' })}"></div>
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
                    item_art_url: `${BASE}/__polish_cover__/bc_0.svg`,
                    num_streamable_tracks: 4,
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
        artwork_url: `${BASE}/__polish_cover__/sc_0.svg`,
        permalink_url: 'https://soundcloud.com/kurodubs/neon-overpass',
        policy: 'ALLOW',
        user: { id: 901, username: 'Kuro Dubs', avatar_url: `${BASE}/__polish_cover__/sc_0.svg` },
        media: { transcodings: [{ url: 'https://api-v2.soundcloud.com/media/1/stream/hls', format: { protocol: 'hls', mime_type: 'audio/mpeg' }, quality: 'sq' }] },
    },
    {
        id: 801002,
        title: 'Harbor Mist',
        duration: 196_000,
        artwork_url: `${BASE}/__polish_cover__/sc_1.svg`,
        permalink_url: 'https://soundcloud.com/mizutape/harbor-mist',
        policy: 'ALLOW',
        user: { id: 902, username: 'Mizu Tape', avatar_url: `${BASE}/__polish_cover__/sc_1.svg` },
        media: { transcodings: [{ url: 'https://api-v2.soundcloud.com/media/2/stream/progressive', format: { protocol: 'progressive', mime_type: 'audio/mpeg' }, quality: 'sq' }] },
    },
];

const SC_PLAYLISTS = [
    {
        id: 95001,
        title: 'Late Night Tape Club',
        is_album: false,
        track_count: 2,
        artwork_url: `${BASE}/__polish_cover__/sc_0.svg`,
        user: { id: 8801, username: 'FoliaSC' },
        tracks: SC_TRACKS,
    },
    {
        id: 95002,
        title: 'Ambient Rain Study',
        is_album: false,
        track_count: 2,
        artwork_url: `${BASE}/__polish_cover__/sc_1.svg`,
        user: { id: 8801, username: 'FoliaSC' },
        tracks: SC_TRACKS,
    },
];

async function setupRoutes(page: Page, options: { bandcampSignedIn: boolean; soundcloudSignedIn: boolean }) {
    let bcAuthed = options.bandcampSignedIn;
    let scAuthed = options.soundcloudSignedIn;

    await page.addInitScript(([version, guideKey, bcIn, scIn]) => {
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
        if (bcIn) previewAuth.bandcamp = { cookie: 'identity=probe_bc_session', updatedAt: Date.now() };
        if (scIn) previewAuth.soundcloud = { cookie: 'oauth_token=2-probe-mock-sc-token', updatedAt: Date.now() };
        if (Object.keys(previewAuth).length > 0) {
            sessionStorage.setItem('folia_preview_source_auth', JSON.stringify(previewAuth));
        }
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, options.bandcampSignedIn, options.soundcloudSignedIn] as const);

    const renderCover = (seed: string) => {
        const isSc = seed.includes('sc_') || seed.includes('sndcdn');
        const isBc = !isSc && (seed.includes('bc_') || seed.includes('bcbits'));
        const digits = seed.replace(/[^0-9]/g, '');
        const idx = Number(digits.slice(-1) || '0');
        const hue = isSc ? (20 + idx * 18) % 360 : isBc ? (194 + idx * 24) % 360 : (348 + idx * 26) % 360;
        const badge = isSc ? 'SC' : isBc ? 'BC' : 'NE';
        return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 76% 52%)"/><stop offset="1" stop-color="hsl(${(hue + 38) % 360} 62% 18%)"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="200" r="106" fill="none" stroke="rgba(255,255,255,.32)" stroke-width="8"/><text x="200" y="226" font-size="90" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.92)" text-anchor="middle">${badge}${idx + 1}</text></svg>`;
    };

    await page.route('**/__polish_cover__/**', route => {
        const name = route.request().url().split('/').pop() ?? 'ne_0.svg';
        return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: renderCover(name) });
    });
    await page.route('**/api/lyric-proxy**', route => {
        const target = new URL(route.request().url()).searchParams.get('url') ?? 'bc_0';
        return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: renderCover(target) });
    });

    await page.route('**/__folia_source_api/netease/**', route => {
        const ep = new URL(route.request().url()).pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (ep === '/login/status') {
            return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${BASE}/__polish_cover__/ne_0.svg` } } });
        }
        if (ep === '/user/account') {
            return json({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${BASE}/__polish_cover__/ne_0.svg` } });
        }
        if (ep === '/user/playlist') return json({ code: 200, more: false, playlist: NETEASE_PLAYLISTS });
        if (ep === '/album/sublist') return json({ code: 200, data: [], count: 0 });
        if (ep === '/recommend/resource') return json({ code: 200, recommend: NETEASE_RECOMMENDED });
        if (ep === '/recommend/songs') return json({ code: 200, data: { dailySongs: [], recommendReasons: [] } });
        if (ep === '/likelist') return json({ code: 200, ids: [] });
        return json({ code: 200, data: {} });
    });

    await page.route('**/__folia_source_proxy/bandcamp', async route => {
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
        if (body?.hasPreviewAuth) bcAuthed = true;
        if (targetUrl.includes('/api/fan/2/collection_summary')) {
            if (!bcAuthed) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ collection_summary: { fan_id: 4242, username: 'foliafan', name: 'Folia BC Fan', tralbum_lookup: {} } }),
            });
        }
        if (targetUrl.includes('/foliafan/feed')) {
            return route.fulfill({ status: 200, contentType: 'text/html', body: BANDCAMP_MUSIC_FEED_HTML });
        }
        if (targetUrl.includes('/api/discover/1/discover_web')) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: BANDCAMP_DISCOVER_JSON });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"more_available":false}' });
    });

    await page.route('**/__folia_source_proxy/soundcloud', async route => {
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
        if (body?.hasPreviewAuth) scAuthed = true;
        const json = (payload: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });

        if (targetUrl === 'https://soundcloud.com/' || targetUrl === 'https://soundcloud.com') {
            return route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body><script src="https://a-v2.sndcdn.com/assets/49-probe.js"></script></body></html>' });
        }
        if (targetUrl.includes('a-v2.sndcdn.com/assets/49-probe.js')) {
            return route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.__sc={client_id:"ProbeRuntimeClientId1234567890ab"};' });
        }
        if (/\/me(?:\?|$)/.test(targetUrl)) {
            if (!scAuthed) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return json({ id: 8801, username: 'FoliaSC', full_name: 'Folia SC', likes_count: SC_TRACKS.length, playlist_count: SC_PLAYLISTS.length });
        }
        if (targetUrl.includes('/me/library/all')) {
            if (!scAuthed) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return json({ collection: SC_PLAYLISTS.map(playlist => ({ type: 'playlist', playlist })) });
        }
        if (targetUrl.includes('/track_likes')) {
            return json({ collection: SC_TRACKS.map(track => ({ created_at: '2026-12-08T00:00:00Z', track })), next_href: null });
        }
        if (targetUrl.includes('/charts')) {
            return json({ collection: SC_TRACKS.map(track => ({ track, score: 100 })), next_href: null });
        }
        return json({ collection: [] });
    });
}

test.describe('Folia Android v0.0.8 Auth & Home Polish (Tab S8U + Phone Portrait)', () => {
    test('Tab S8U landscape (1480x924@2x): collapsed & expanded Streaming submenu + Bandcamp/SoundCloud login dialogs', async ({ page }) => {
        await page.setViewportSize({ width: 1480, height: 924 });
        await setupRoutes(page, { bandcampSignedIn: false, soundcloudSignedIn: false });
        await page.goto(BASE, { waitUntil: 'networkidle' });

        await expect(page.getByTestId('android-home-surface')).toBeVisible({ timeout: 20_000 });
        await expect(page.getByTestId('android-streaming-subtabs')).toBeVisible({ timeout: 15_000 });

        // Confirm legacy cluttered header bars and duplicate footer cookie button are completely gone.
        await expect(page.getByTestId('android-streaming-source-pills')).toHaveCount(0);
        await expect(page.getByTestId('android-streaming-accounts-bar')).toHaveCount(0);
        await expect(page.getByTestId('android-rail-cookie-btn')).toHaveCount(0);

        // Switch to Recommended so all 3 sources render colorful cards cleanly in the minimal header view.
        await page.getByTestId('android-tab-recommended').click();
        await expect(page.getByTestId('android-source-section-bandcamp').first()).toBeVisible({ timeout: 15_000 });

        // 1. Collapsed state screenshot (ultra-clean single-line header + collapsed Left Rail Streaming).
        await expect(page.getByTestId('android-streaming-submenu')).toHaveCount(0);
        await page.screenshot({ path: path.join(OUT_DIR, '01-tablet-collapsed.png') });

        // 2. Expand Left Rail collapsible Streaming submenu.
        await page.getByTestId('android-streaming-submenu-toggle').click();
        await expect(page.getByTestId('android-streaming-submenu')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-netease')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-bandcamp')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-soundcloud')).toBeVisible();
        await page.screenshot({ path: path.join(OUT_DIR, '02-tablet-expanded.png') });

        // 3. Open Bandcamp unified login dialog directly from the submenu row.
        await page.getByTestId('android-submenu-login-bandcamp').click();
        await expect(page.getByTestId('android-cookie-login-dialog')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('android-dialog-weblogin-btn-bandcamp')).toBeVisible();
        await expect(page.getByTestId('android-dialog-external-browser-btn-bandcamp')).toBeVisible();
        await expect(page.getByTestId('android-dialog-verify-link-section')).toBeVisible();
        await page.screenshot({ path: path.join(OUT_DIR, '05-bandcamp-login-dialog.png') });

        // Close Bandcamp dialog and open SoundCloud unified login dialog.
        await page.getByTestId('android-cookie-login-dialog').getByRole('button', { name: '关闭' }).first().click();
        await expect(page.getByTestId('android-cookie-login-dialog')).toHaveCount(0);

        await page.getByTestId('android-submenu-login-soundcloud').click();
        await expect(page.getByTestId('android-cookie-login-dialog')).toBeVisible({ timeout: 10_000 });
        await expect(page.getByTestId('android-dialog-weblogin-btn-soundcloud')).toBeVisible();
        await expect(page.getByTestId('android-dialog-external-browser-btn-soundcloud')).toBeVisible();
        await expect(page.getByTestId('android-dialog-verify-link-section')).toBeVisible();
        await page.screenshot({ path: path.join(OUT_DIR, '06-soundcloud-login-dialog.png') });
    });

    test('Phone portrait (390x844@2x): compact Streaming (N) trigger collapsed & expanded dropdown panel', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await setupRoutes(page, { bandcampSignedIn: true, soundcloudSignedIn: false });
        await page.goto(BASE, { waitUntil: 'networkidle' });

        await expect(page.getByTestId('android-home-surface')).toBeVisible({ timeout: 20_000 });
        await expect(page.getByTestId('android-mobile-streaming-menu-trigger')).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('android-streaming-source-pills')).toHaveCount(0);
        await expect(page.getByTestId('android-streaming-accounts-bar')).toHaveCount(0);

        await page.getByTestId('android-tab-recommended').click();
        await expect(page.getByTestId('android-source-section-bandcamp').first()).toBeVisible({ timeout: 15_000 });

        // 3. Phone portrait collapsed state.
        await expect(page.getByTestId('android-mobile-streaming-panel')).toHaveCount(0);
        await page.screenshot({ path: path.join(OUT_DIR, '03-phone-collapsed.png') });

        // 4. Phone portrait expanded collapsible Streaming dropdown panel.
        await page.getByTestId('android-mobile-streaming-menu-trigger').click();
        await expect(page.getByTestId('android-mobile-streaming-panel')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-netease')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-bandcamp')).toBeVisible();
        await expect(page.getByTestId('android-submenu-toggle-soundcloud')).toBeVisible();
        await page.screenshot({ path: path.join(OUT_DIR, '04-phone-expanded.png') });
    });
});
