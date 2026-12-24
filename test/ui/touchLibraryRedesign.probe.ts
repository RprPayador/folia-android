import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../helpers/appState';

// test/ui/touchLibraryRedesign.probe.ts
// 触控曲库视图改版的多视口自检：按任务要求的九种视口（手机竖屏三种、折叠屏 / 近方屏两种、手机横屏、
// 平板横屏两种、平板竖屏）× 深色 / 日光两种主题，把首页、Folia、本地、详情页、迷你播放条截一遍，
// 并在每个视口上量一遍横向溢出与触控目标尺寸。截图落在 android-artifacts/touch-library-redesign/（已被 .gitignore）。
// 跑法（预览服务已在 4190 上）：
//   FOLIA_PROBE_EXTERNAL_SERVER=true npx playwright test -c test/ui/playwright.android-probe.config.ts touchLibraryRedesign.probe.ts
// 只跑一个视口：FOLIA_TOUCH_VIEWPORT=phone-412。

const OUT = path.resolve(process.cwd(), 'android-artifacts/touch-library-redesign');
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.FOLIA_PROBE_PORT || 4190);
const BASE = process.env.FOLIA_PROBE_BASE_URL || `http://127.0.0.1:${PORT}`;
const ONLY = process.env.FOLIA_TOUCH_VIEWPORT || '';
const LANG = process.env.FOLIA_TOUCH_LANG || 'zh-CN';

const TRACKS = Array.from({ length: 14 }, (_, idx) => ({
    id: 2001 + idx,
    name: ['月光奏鸣曲 第三乐章', 'Nocturne No. 9', '晚风', 'Clair de Lune', '海潮', 'Gymnopédie No.1', '雨后街角', 'River Flows in You', '夜航', 'Comptine', '雾中列车', 'Arabesque No.1', '星屑', 'Pavane'][idx],
    ar: [{ id: 700 + idx, name: ['林深见鹿', 'Clara Vance', '鲸鱼马戏团', 'Erik Satie', '落日飞车', 'Yiruma', '万能青年旅店', 'Ólafur Arnalds', '陈粒', 'Yann Tiersen', '房东的猫', 'Debussy', 'Sakamoto', 'Fauré'][idx] }],
    al: { id: 3000 + idx, name: `专辑 ${idx + 1}`, picUrl: `${BASE}/__evidence_cover__/${idx}.svg` },
    dt: 215_000 + idx * 7_000,
    fee: 0,
    privilege: { id: 2001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
}));

const PLAYLISTS = [
    { id: 88001, name: '深夜书房 · 纯音乐', coverImgUrl: `${BASE}/__evidence_cover__/0.svg`, trackCount: 42, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'King Gizzard & The Lizard Wizard · Australia' }, description: '一个人的夜晚' },
    { id: 88002, name: '通勤路上的华语独立', coverImgUrl: `${BASE}/__evidence_cover__/1.svg`, trackCount: 128, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Godspeed You! Black Emperor · Montreal, Canada' }, description: '地铁上听' },
    { id: 88003, name: 'Lo-fi 雨天', coverImgUrl: `${BASE}/__evidence_cover__/2.svg`, trackCount: 66, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88004, name: '2026 年度听歌报告', coverImgUrl: `${BASE}/__evidence_cover__/3.svg`, trackCount: 30, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88005, name: '古典钢琴小品', coverImgUrl: `${BASE}/__evidence_cover__/4.svg`, trackCount: 54, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88006, name: '周末早晨的爵士', coverImgUrl: `${BASE}/__evidence_cover__/5.svg`, trackCount: 21, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88007, name: '电影原声', coverImgUrl: `${BASE}/__evidence_cover__/6.svg`, trackCount: 87, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
    { id: 88008, name: '写代码时听的电子', coverImgUrl: `${BASE}/__evidence_cover__/7.svg`, trackCount: 73, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 用户' }, description: '' },
];
const ALBUMS = PLAYLISTS.slice(0, 6).map((item, idx) => ({
    id: 77000 + idx,
    name: ['月光 · 钢琴独奏集', '城市夜行', '雨季来信', '北纬三十度', '时间的褶皱', '白日梦飞行'][idx],
    picUrl: item.coverImgUrl,
    size: 12,
    artists: [{ id: 500 + idx, name: ['林深见鹿', '鲸鱼马戏团', '落日飞车', '万能青年旅店', '陈粒', '房东的猫'][idx] }],
}));
const RECOMMENDED = PLAYLISTS.slice(2, 7).map((item, idx) => ({
    id: 99000 + idx,
    name: ['每日推荐', '根据你常听 · 钢琴', '深夜歌单', '华语独立新歌', '相似歌曲推荐'][idx],
    picUrl: item.coverImgUrl,
    playCount: 120000 + idx,
    trackCount: 30,
    creator: { userId: 99001, nickname: 'Folia 用户' },
}));

const log = (message: string) => console.log(`[touch-redesign] ${message}`);

const VIEWPORTS = [
    { key: 'phone-412', width: 412, height: 915 },
    { key: 'phone-390', width: 390, height: 844 },
    { key: 'phone-360', width: 360, height: 800 },
    { key: 'fold-1800x2000', width: 1800, height: 2000 },
    { key: 'fold-720x800', width: 720, height: 800 },
    { key: 'phone-landscape-915', width: 915, height: 412 },
    { key: 'tablet-1480', width: 1480, height: 924 },
    { key: 'tablet-1280', width: 1280, height: 800 },
    { key: 'tablet-portrait-924', width: 924, height: 1480 },
];

async function setup(page: Page, options: { daylight?: boolean; feedSources?: boolean; language?: string; guest?: boolean } = {}) {
    await page.addInitScript(([version, guideKey, daylight, lang, feedSources, guest]) => {
        localStorage.clear();
        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', lang);
        localStorage.setItem('open_player_on_launch', 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('lattice_auto_focus_on_song_change', 'true');
        localStorage.setItem('default_theme_daylight', daylight ? 'true' : 'false');
        localStorage.setItem('follow_system_theme', 'false');
        localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem('netease_cookie', 'MUSIC_U=probe_mock_session_only');
        localStorage.setItem(guideKey, version);
        if (feedSources) {
            // Bandcamp / SoundCloud 的预览登录态：探针里用假 cookie，真正的请求由下面 installFeedRoutes 接住。
            sessionStorage.setItem('folia_preview_source_auth', JSON.stringify({
                ...(!guest && { bandcamp: { cookie: 'identity=probe_bc_session', updatedAt: Date.now() } }),
                soundcloud: { cookie: 'oauth_token=2-probe-mock-sc-token', updatedAt: Date.now() },
            }));
        }
        // 这个脚本每次导航都会跑并清空 localStorage；横滑布局偏好要跨重载保留，就从 sessionStorage 里带回来。
        const layout = sessionStorage.getItem('probe_streaming_layout');
        if (layout) localStorage.setItem('android_streaming_multi_source_layout', layout);
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, Boolean(options.daylight), options.language ?? LANG, Boolean(options.feedSources), Boolean(options.guest)] as const);

    if (options.feedSources) {
        await installFeedRoutes(page);
    }

    await page.route('**/__evidence_cover__/**', route => {
        const idx = Number(route.request().url().split('/').pop()?.replace('.svg', '') || '0');
        const hue = (idx * 47 + 200) % 360;
        const label = String.fromCharCode(65 + (idx % 26));
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 62% 58%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 58% 22%)"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><circle cx="300" cy="300" r="150" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="10"/><text x="300" y="340" font-size="180" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.9)" text-anchor="middle">${label}</text></svg>`,
        });
    });
    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
        if (ep === '/login/status') {
            return json({ code: 200, data: { code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 用户', avatarUrl: `${BASE}/__evidence_cover__/9.svg` } } });
        }
        if (ep === '/user/account') {
            return json({ code: 200, account: { id: 99001 }, profile: { userId: 99001, nickname: 'Folia 用户', avatarUrl: `${BASE}/__evidence_cover__/9.svg` } });
        }
        if (ep === '/user/playlist') {
            return json({ code: 200, more: false, playlist: PLAYLISTS });
        }
        if (ep === '/playlist/track/all') {
            return json({ code: 200, songs: TRACKS, privileges: TRACKS.map(track => track.privilege) });
        }
        if (ep === '/playlist/detail') {
            const id = Number(url.searchParams.get('id') || '88001');
            const playlist = PLAYLISTS.find(item => item.id === id) ?? PLAYLISTS[0];
            return json({ code: 200, playlist: { ...playlist, tracks: TRACKS } });
        }
        if (ep === '/album/sublist') {
            return json({ code: 200, data: ALBUMS, count: ALBUMS.length });
        }
        if (ep === '/album') {
            const id = Number(url.searchParams.get('id') || '77000');
            const album = ALBUMS.find(item => item.id === id) ?? ALBUMS[0];
            return json({ code: 200, album: { ...album, description: '一张安静的专辑。', publishTime: 1700000000000 }, songs: TRACKS, privileges: TRACKS.map(track => track.privilege) });
        }
        if (ep === '/recommend/resource') {
            return json({ code: 200, recommend: RECOMMENDED });
        }
        if (ep === '/recommend/songs') {
            return json({ code: 200, data: { dailySongs: TRACKS, recommendReasons: [] } });
        }
        if (ep === '/song/url/v1') {
            const id = Number(url.searchParams.get('id') || '2001');
            return json({ code: 200, data: [{ id, url: `${BASE}/__evidence_audio__/${id}.wav`, code: 200, level: 'exhigh' }] });
        }
        if (ep === '/lyric' || ep === '/lyric/new') {
            const lines = ['月光落在琴键上', '风从窗外经过', '我把灯调暗一点', '让夜晚慢慢说话']
                .map((text, index) => ({ time: 1500 + index * 3200, text }));
            return json({ code: 200, lrc: { version: 1, lyric: lines.map(line => `[00:${String(Math.floor(line.time / 1000)).padStart(2, '0')}.${String(line.time % 1000).padStart(3, '0')}]${line.text}`).join('\n') }, tlyric: { version: 1, lyric: '' } });
        }
        return json({ code: 200, data: [] });
    });
    await page.route('**/__evidence_audio__/**', route => {
        const dataSize = 60 * 8000 * 2;
        const buf = Buffer.alloc(44 + dataSize);
        buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
        buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
        buf.writeUInt16LE(1, 22); buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(16000, 28);
        buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
        return route.fulfill({ status: 200, contentType: 'audio/wav', body: buf });
    });
}

const encodeAttr = (obj: unknown): string => (
    JSON.stringify(obj).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
);

const FEED_SC_TRACKS = [
    ['Feed Track One', 801001, 'Kuro Dubs'],
    ['Feed Track Two', 801002, 'Mizu Tape'],
    ['Feed Track Three', 801003, 'Koto Circuit'],
    ['Feed Track Four', 801004, 'Haruka Sato'],
].map(([title, id, user], index) => ({
    id: Number(id),
    title: String(title),
    duration: 180_000 + index * 5_000,
    artwork_url: `${BASE}/__feed_cover__/sc_${index}.svg`,
    permalink_url: `https://soundcloud.com/probe/feed-${index}`,
    policy: 'ALLOW',
    user: { id: 900 + index, username: user, avatar_url: `${BASE}/__feed_cover__/sc_${index}.svg` },
    media: {
        transcodings: [{
            url: `https://api-v2.soundcloud.com/media/${id}/stream/progressive`,
            format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
            quality: 'sq',
        }],
    },
}));

const FEED_BANDCAMP_FEED_HTML = `
<html><body>
<div id="js-crumbs-data" data-crumbs="${encodeAttr({ fan_dash_feed_updates: '|feed-probe-crumb' })}"></div>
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
                    item_art_url: `${BASE}/__feed_cover__/bc_0.svg`,
                    num_streamable_tracks: 4,
                    featured_track: {
                        track_id: 66002,
                        title: 'Foghorn Prelude',
                        duration: 185,
                        title_link: '/track/foghorn-prelude',
                        file: { 'mp3-128': 'https://f4.bcbits.com/__feed_audio__/66002.mp3' },
                    },
                },
                {
                    story_type: 'nr',
                    story_date: 1730000600,
                    item_type: 'a',
                    tralbum_id: 55003,
                    band_id: 9003,
                    band_name: 'Kino Polar',
                    item_title: 'Slow Tramways',
                    item_url: 'https://kinopolar.bandcamp.com/album/slow-tramways',
                    item_art_url: `${BASE}/__feed_cover__/bc_1.svg`,
                    num_streamable_tracks: 9,
                    featured_track: {
                        track_id: 66011,
                        title: 'Tram at Dusk',
                        duration: 201,
                        title_link: '/track/tram-at-dusk',
                        file: { 'mp3-128': 'https://f4.bcbits.com/__feed_audio__/66011.mp3' },
                    },
                },
                {
                    story_type: 'nr',
                    story_date: 1730000300,
                    item_type: 'a',
                    tralbum_id: 55004,
                    band_id: 9004,
                    band_name: 'Koto Circuit',
                    item_title: 'Midnight Tram',
                    item_url: 'https://kotocircuit.bandcamp.com/album/midnight-tram',
                    item_art_url: `${BASE}/__feed_cover__/bc_2.svg`,
                    num_streamable_tracks: 2,
                },
            ],
        },
    },
})}"></div>
</body></html>
`;

const FEED_BANDCAMP_ALBUM_TRALBUM = {
    item_type: 'album',
    id: 55004,
    band_id: 9004,
    artist: 'Koto Circuit',
    url: 'https://kotocircuit.bandcamp.com/album/midnight-tram',
    current: { id: 55004, title: 'Midnight Tram' },
    trackinfo: [
        {
            track_id: 67001,
            title: 'Last Tram Home',
            duration: 212,
            title_link: '/track/last-tram-home',
            file: { 'mp3-128': 'https://f4.bcbits.com/__feed_audio__/67001.mp3' },
        },
        {
            track_id: 67002,
            title: 'Depot Lights',
            duration: 198,
            title_link: '/track/depot-lights',
            file: { 'mp3-128': 'https://f4.bcbits.com/__feed_audio__/67002.mp3' },
        },
    ],
};

const FEED_BANDCAMP_DISCOVER_JSON = JSON.stringify({
    cursor: 'feed-disc-next',
    result_count: 2,
    results: [
        {
            id: 55001,
            result_type: 'a',
            title: 'Glass Harbor',
            album_artist: 'Clara Vance',
            band_genre_name: 'ambient',
            item_url: 'https://midnightlabel.bandcamp.com/album/glass-harbor',
            art_url: `${BASE}/__feed_cover__/bc_0.svg`,
            track_count: 4,
        },
        {
            id: 55004,
            result_type: 'a',
            title: 'Midnight Tram',
            album_artist: 'Koto Circuit',
            band_genre_name: 'electronic',
            item_url: 'https://kotocircuit.bandcamp.com/album/midnight-tram',
            art_url: `${BASE}/__feed_cover__/bc_2.svg`,
            track_count: 2,
        },
    ],
});

/** Bandcamp / SoundCloud 的推荐页与 Feed 假服务：Feed 单曲、每专代表曲、专辑页与音频都接住。 */
async function installFeedRoutes(page: Page) {
    await page.route('**/__feed_cover__/**', route => {
        const name = route.request().url().split('/').pop() ?? 'sc_0.svg';
        const index = Number(name.replace(/[^0-9]/g, '') || '0');
        const hue = name.startsWith('bc') ? (196 + index * 24) % 360 : (18 + index * 22) % 360;
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 52%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 60% 20%)"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><text x="200" y="230" font-size="96" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.9)" text-anchor="middle">${name.startsWith('bc') ? 'BC' : 'SC'}</text></svg>`,
        });
    });
    await page.route('**/__feed_audio__/**', route => {
        const dataSize = 40 * 8000 * 2;
        const buf = Buffer.alloc(44 + dataSize);
        buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
        buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
        buf.writeUInt16LE(1, 22); buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(16000, 28);
        buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
        // SoundCloud 的音频地址是跨域的，播放器带 crossOrigin="anonymous"，这里补 CORS 头。
        return route.fulfill({
            status: 200,
            contentType: 'audio/wav',
            headers: {
                'access-control-allow-origin': '*',
                'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
                'accept-ranges': 'bytes',
            },
            body: buf,
        });
    });

    await page.route('**/__folia_source_proxy/bandcamp', async route => {
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
        const html = (content: string) => route.fulfill({ status: 200, contentType: 'text/html', body: content });
        const json = (payload: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });

        if (targetUrl.includes('/api/fan/2/collection_summary')) {
            if (!body?.hasPreviewAuth) {
                return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            }
            return json({
                collection_summary: {
                    fan_id: 4242,
                    username: 'foliafan',
                    name: 'Folia Fan',
                    tralbum_lookup: {},
                },
            });
        }
        if (targetUrl.includes('/foliafan/feed')) {
            return html(FEED_BANDCAMP_FEED_HTML);
        }
        if (targetUrl.includes('/api/discover/1/discover_web')) {
            return json(JSON.parse(FEED_BANDCAMP_DISCOVER_JSON));
        }
        if (targetUrl.includes('/album/midnight-tram')) {
            return html(`<html><body><script data-tralbum="${encodeAttr(FEED_BANDCAMP_ALBUM_TRALBUM)}"></script></body></html>`);
        }
        return json({ items: [], more_available: false });
    });

    await page.route('**/__folia_source_proxy/soundcloud', async route => {
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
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
        if (/\/me(?:\?|$)/.test(targetUrl)) {
            if (!body?.hasPreviewAuth) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return json({ id: 8801, username: 'FoliaSC', full_name: 'Folia SC', likes_count: 4, playlist_count: 0 });
        }
        if (targetUrl.includes('/mixed-selections')) {
            // 精选分区留空：这一段只验 Feed 单曲本身，分类顺序由单测覆盖。
            return json({ collection: [], next_href: null });
        }
        if (targetUrl.includes('/media/')) {
            // SoundCloud 只接受 https 的媒体地址；用假域名走 Playwright 路由，音频元素仍能取到字节。
            return json({ url: 'https://api-v2.soundcloud.com/__feed_audio__/soundcloud.mp3' });
        }
        if (/\/stream(?:\?|$)/.test(targetUrl)) {
            return json({
                collection: FEED_SC_TRACKS.map(track => ({ type: 'track', user: track.user, track })),
                next_href: null,
            });
        }
        if (targetUrl.includes('/me/library/all')) {
            return json({ collection: [] });
        }
        return json({ collection: [] });
    });
}

const shot = async (page: Page, name: string) => {
    await page.screenshot({ path: path.join(OUT, `${name}.png`), timeout: 30_000 });
};

/** 量一遍：整页有没有横向溢出、触控目标有没有低于 40px 的、关键元素在不在视口里。 */
const measure = async (page: Page, label: string) => {
    const result = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>('[data-testid="android-home-surface"]');
        const box = (selector: string) => {
            const element = document.querySelector<HTMLElement>(selector);
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            return {
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                top: Math.round(rect.top),
                bottom: Math.round(rect.bottom),
                width: Math.round(rect.width),
                overflow: element.scrollWidth - element.clientWidth,
            };
        };
        const doc = document.documentElement;
        const hero = document.querySelector<HTMLElement>('[data-testid="android-collection-detail"] .android-detail-hero');
        const heroSlot = hero?.parentElement ?? null;
        const subTabsRow = document.querySelector<HTMLElement>('.android-home-subtabs, .android-mobile-subtabs-strip');
        const compactSubtab = document.querySelector<HTMLElement>('.android-subtabs.is-compact .android-subtab');
        const detailEl = document.querySelector<HTMLElement>('[data-testid="android-collection-detail"]');
        const detailBg = detailEl ? getComputedStyle(detailEl).backgroundColor : null;
        const cardOverflows: string[] = [];
        document.querySelectorAll<HTMLElement>('.android-gallery-grid').forEach(grid => {
            const cards = Array.from(grid.querySelectorAll<HTMLElement>('.android-gallery-card'));
            const rects = cards.map(card => ({ card, rect: card.getBoundingClientRect() }));
            for (const { card, rect } of rects) {
                if (rect.width === 0) continue;
                if (card.scrollWidth - card.clientWidth > 1) {
                    cardOverflows.push(`scroll:${Math.round(card.scrollWidth)}>${Math.round(card.clientWidth)}`);
                }
            }
            for (let i = 0; i < rects.length; i += 1) {
                for (let j = i + 1; j < rects.length; j += 1) {
                    const a = rects[i].rect;
                    const b = rects[j].rect;
                    const sameRow = a.top < b.bottom - 2 && b.top < a.bottom - 2;
                    if (sameRow && a.left < b.left && a.right > b.left + 1) {
                        cardOverflows.push(`overlap:${Math.round(a.right)}>${Math.round(b.left)}`);
                    }
                }
            }
        });
        // Check cross-row vertical non-overlap & row-gap clearance across virtualized `.android-gallery-grid` rows.
        const allCards = Array.from(document.querySelectorAll<HTMLElement>('.android-gallery-grid .android-gallery-card'))
            .map(card => ({ card, rect: card.getBoundingClientRect() }))
            .filter(({ rect }) => rect.width > 0 && rect.height > 0);
        for (let i = 0; i < allCards.length; i += 1) {
            const a = allCards[i].rect;
            for (let j = i + 1; j < allCards.length; j += 1) {
                const b = allCards[j].rect;
                const sameColumn = a.left < b.right - 2 && b.left < a.right - 2;
                if (!sameColumn) continue;
                const upper = a.top <= b.top ? a : b;
                const lower = a.top <= b.top ? b : a;
                if (lower.top - upper.top < 2) continue;
                if (lower.top < upper.bottom + 10) {
                    cardOverflows.push(`v-overlap:${Math.round(upper.bottom)}->${Math.round(lower.top)}`);
                }
            }
        }
        // Guard against stretched gallery rows pushing `.android-gallery-eyebrow` (order: 1; margin-top: auto)
        // far below `.android-gallery-sub` with an abnormal vertical blank gap.
        allCards.forEach(({ card }) => {
            const sub = card.querySelector<HTMLElement>('.android-gallery-sub');
            const eyebrow = card.querySelector<HTMLElement>('.android-gallery-eyebrow');
            if (!sub || !eyebrow) return;
            const subRect = sub.getBoundingClientRect();
            const eyebrowRect = eyebrow.getBoundingClientRect();
            if (subRect.height <= 0 || eyebrowRect.height <= 0) return;
            const verticalGap = eyebrowRect.top - subRect.bottom;
            if (verticalGap > 10) {
                cardOverflows.push(`eyebrow-gap:${Math.round(verticalGap)}`);
            }
        });
        const truncatedSubTabs: string[] = [];
        document.querySelectorAll<HTMLElement>('[data-testid="android-streaming-subtabs"] [role="tab"]').forEach(tab => {
            if (tab.scrollWidth - tab.clientWidth > 1) {
                truncatedSubTabs.push(`${tab.textContent?.trim() ?? ''} (${tab.scrollWidth}>${tab.clientWidth})`);
            }
        });
        const small: string[] = [];
        if (root) {
            root.querySelectorAll<HTMLElement>('button').forEach(button => {
                const rect = button.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) return;
                const minHeight = button.classList.contains('android-subtab')
                    ? 34
                    : button.classList.contains('android-home-trigger')
                        ? 38
                        : 40;
                if (rect.height < minHeight || rect.width < 40) {
                    small.push(`${button.getAttribute('data-testid') ?? button.getAttribute('aria-label') ?? button.className.slice(0, 40)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
                }
            });
        }
        return {
            viewport: { w: window.innerWidth, h: window.innerHeight },
            docScrollWidth: doc.scrollWidth,
            docClientWidth: doc.clientWidth,
            rootScrollWidth: root?.scrollWidth ?? 0,
            rootClientWidth: root?.clientWidth ?? 0,
            profile: root?.getAttribute('data-android-viewport') ?? '',
            small,
            cardOverflows,
            truncatedSubTabs,
            compactSubtabHeight: compactSubtab ? Math.round(compactSubtab.getBoundingClientRect().height) : null,
            detailBg,
            // 详情抬头在虚拟列表里占固定高度的一行：量它的自然高度有没有超出那一行。
            heroOverflow: hero && heroSlot ? Math.round(hero.offsetHeight - heroSlot.clientHeight) : null,
            header: {
                title: box('.android-home-title'),
                subtabs: box('[data-testid="android-streaming-subtabs"]'),
                search: box('[data-testid="android-header-search-btn"]'),
                refresh: box('[data-testid="android-header-refresh-btn"]'),
                // 换行后切换器或手机横滑条：比行宽时必须能自己横向滑。
                subtabsRow: box('.android-home-subtabs, .android-mobile-subtabs-strip'),
                subtabsRowScroll: subTabsRow ? subTabsRow.scrollWidth - subTabsRow.clientWidth : null,
                subtabsRowScrollLeft: subTabsRow ? Math.round(subTabsRow.scrollLeft) : null,
                subtabsRowOverflowX: subTabsRow ? getComputedStyle(subTabsRow).overflowX : null,
            },
        };
    });
    log(`${label}: ${JSON.stringify(result)}`);
    // 顶栏三组（标题 / 子标签 / 操作键）不许互相压住，标题不许被截断。
    const sameRow = (a: { top: number; bottom: number }, b: { top: number; bottom: number }) => a.top < b.bottom && b.top < a.bottom;
    if (result.header.title && result.header.subtabs && sameRow(result.header.title, result.header.subtabs)) {
        expect(result.header.title.right, `${label} 标题与子标签重叠`).toBeLessThanOrEqual(result.header.subtabs.left);
    }
    if (result.header.subtabs && result.header.search && sameRow(result.header.subtabs, result.header.search)) {
        expect(result.header.subtabs.right, `${label} 子标签与操作键重叠`).toBeLessThanOrEqual(result.header.search.left);
    }
    if (result.header.title) {
        expect(result.header.title.overflow, `${label} 标题被截断`).toBeLessThanOrEqual(1);
    }
    if (result.header.title && result.header.subtabs && !sameRow(result.header.title, result.header.subtabs)) {
        const firstRowBottom = Math.max(result.header.title.bottom, result.header.search?.bottom ?? 0);
        expect(result.header.subtabs.top, `${label} 子标签换行后应整块落在第一行下方`).toBeGreaterThanOrEqual(firstRowBottom);
    }
    // 切换器比它那一行还宽时（文案长的语言 + 窄折叠屏），那一行必须能自己横向滑，
    // 且滚回最左时最左边那颗要露得出来（居中溢出会把左侧裁掉，滚到头也点不到）。
    // 探针点靠右的标签时会把那一行滚过去，所以要把当前滚动量加回来再比。
    if (result.header.subtabsRow && (result.header.subtabsRowScroll ?? 0) > 1) {
        expect(['auto', 'scroll'], `${label} 子标签行过宽但不能横向滑动`).toContain(result.header.subtabsRowOverflowX);
        const leftmostReachable = (result.header.subtabs?.left ?? 0) + (result.header.subtabsRowScrollLeft ?? 0);
        expect(leftmostReachable, `${label} 子标签最左侧被裁掉`).toBeGreaterThanOrEqual(result.header.subtabsRow.left);
    }
    expect(result.small, `${label} 有低于 40px 的触控目标`).toEqual([]);
    if (result.compactSubtabHeight !== null) {
        const height = result.viewport.w <= 519 ? 40 : 34;
        expect(Math.abs(result.compactSubtabHeight - height), `${label} 手机二级切换标签高度应为 ${height}px`)
            .toBeLessThanOrEqual(1);
    }
    expect(result.cardOverflows, `${label} 画廊卡片存在跨列溢出`).toEqual([]);
    expect(result.truncatedSubTabs, `${label} 二级切换标签存在裁切`).toEqual([]);
    if (result.detailBg) {
        expect(result.detailBg, `${label} 详情页背景不应透明`).not.toBe('rgba(0, 0, 0, 0)');
        expect(result.detailBg, `${label} 详情页背景不应透明`).not.toBe('transparent');
    }
    expect(result.heroOverflow ?? 0, `${label} 详情抬头超出虚拟列表行高`).toBeLessThanOrEqual(0);
    expect(result.docScrollWidth, `${label} 整页横向溢出`).toBeLessThanOrEqual(result.docClientWidth);
    expect(result.rootScrollWidth, `${label} 根容器横向溢出`).toBeLessThanOrEqual(result.rootClientWidth);
    return result;
};

/**
 * 手机竖屏的手风琴仍是单一滚动流：没有上下钉死的整条 dock。展开的那根平台栏吸在滚动容器顶部，
 * 向下浏览这个平台的专辑/单曲时一直可见（随时一点收起）；其余内容照常从它下面滚过去。
 */
const assertAccordionExpandedBarSticks = async (page: Page, label: string) => {
    const accordion = page.locator('[data-testid="android-streaming-sections"][data-layout-mode="accordion"]');
    await expect(accordion, `${label} 缺少手风琴滚动容器`).toHaveCount(1);
    await expect(page.getByTestId('android-accordion-top-dock'), `${label} 不应再有顶部钉死区`).toHaveCount(0);
    await expect(page.getByTestId('android-accordion-bottom-dock'), `${label} 不应再有底部钉死区`).toHaveCount(0);
    await expect(page.getByTestId('android-accordion-body'), `${label} 手风琴默认应展开一个平台`).toHaveCount(1);

    const scrollInfo = await accordion.evaluate(element => {
        const header = element.querySelector<HTMLElement>('[data-testid^="android-accordion-header-"][data-expanded="true"]');
        const content = element.querySelector<HTMLElement>('.android-gallery-card, .android-track-row');
        const maxScroll = element.scrollHeight - element.clientHeight;
        const containerTop = element.getBoundingClientRect().top;
        const containerPaddingTop = parseFloat(getComputedStyle(element).paddingTop) || 0;
        const before = header?.getBoundingClientRect().top ?? 0;
        const contentBefore = content?.getBoundingClientRect().top ?? 0;
        element.scrollTop = Math.min(240, Math.max(0, maxScroll));
        const style = header ? getComputedStyle(header) : null;
        return {
            maxScroll,
            scrollTop: element.scrollTop,
            headerTopBefore: before,
            headerTopAfter: header?.getBoundingClientRect().top ?? 0,
            contentTopBefore: contentBefore,
            contentTopAfter: content?.getBoundingClientRect().top ?? 0,
            containerTop,
            containerPaddingTop,
            position: style?.position ?? '',
            background: style?.backgroundColor ?? '',
            overflowY: getComputedStyle(element).overflowY,
        };
    });
    log(`${label} accordion scroll: ${JSON.stringify(scrollInfo)}`);
    expect(scrollInfo.maxScroll, `${label} 手风琴内容不足以验证滚动`).toBeGreaterThan(40);
    expect(scrollInfo.overflowY).toBe('auto');
    expect(scrollInfo.scrollTop).toBeGreaterThan(40);
    expect(scrollInfo.position, `${label} 展开的平台栏应吸顶`).toBe('sticky');
    expect(
        Math.abs(scrollInfo.headerTopAfter - (scrollInfo.containerTop + scrollInfo.containerPaddingTop)),
        `${label} 展开的平台栏滚动后没有留在容器顶部`,
    ).toBeLessThanOrEqual(2);
    expect(
        scrollInfo.contentTopBefore - scrollInfo.contentTopAfter,
        `${label} 展开平台的内容没有从吸顶栏下面滚过去`,
    ).toBeGreaterThanOrEqual(scrollInfo.scrollTop - 2);
    // 吸顶栏必须完全不透明，滑上来的封面/单曲不能透出来叠字。
    expect(scrollInfo.background, `${label} 吸顶平台栏背景透明`).not.toBe('transparent');
    expect(scrollInfo.background, `${label} 吸顶平台栏背景透明`).not.toMatch(/rgba\([^)]*,\s*0(?:\.\d+)?\)$/);
    await accordion.evaluate(element => { element.scrollTop = 0; });
};

/** 滚到最底时，最后一行卡片必须完整落在迷你播放条和底栏上方。 */
const assertStreamingBottomClearance = async (page: Page, label: string) => {
    const accordion = page.locator('[data-testid="android-streaming-sections"][data-layout-mode="accordion"]');
    if (await accordion.count() === 0) return;
    const info = await accordion.evaluate(element => {
        element.scrollTop = element.scrollHeight;
        const cards = element.querySelectorAll<HTMLElement>('.android-gallery-card');
        const lastCard = cards[cards.length - 1];
        const mini = document.querySelector<HTMLElement>('[data-testid="android-mini-player"]');
        const nav = document.querySelector<HTMLElement>('[data-testid="android-home-surface"] nav');
        return {
            lastCardBottom: lastCard?.getBoundingClientRect().bottom ?? null,
            miniTop: mini?.getBoundingClientRect().top ?? null,
            navTop: nav?.getBoundingClientRect().top ?? null,
        };
    });
    log(`${label} bottom clearance: ${JSON.stringify(info)}`);
    expect(info.lastCardBottom, `${label} 没有可测量的卡片`).not.toBeNull();
    const chromeTop = Math.min(
        info.miniTop ?? Number.POSITIVE_INFINITY,
        info.navTop ?? Number.POSITIVE_INFINITY,
    );
    if (Number.isFinite(chromeTop)) {
        expect(info.lastCardBottom!, `${label} 最后一行卡片被迷你播放条或底栏挡住`)
            .toBeLessThanOrEqual(chromeTop + 1);
    }
};

const waitForHome = async (page: Page) => {
    await page.goto('/');
    await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 60_000 });
    await page.getByTestId('android-collection-card').first().waitFor({ state: 'visible', timeout: 60_000 });
    await page.waitForTimeout(900);
};

const backToLibrary = async (page: Page) => {
    // 用 testid 而不是 aria-label：文案会跟着界面语言变，英文界面下找不到写死的中文。
    const back = page.getByTestId('android-collection-detail-back');
    if (await back.count() > 0) {
        await back.first().click({ timeout: 10_000 });
        await page.waitForTimeout(500);
    }
};

for (const viewport of VIEWPORTS) {
    for (const theme of ['dark', 'daylight'] as const) {
        test(`touch library ${viewport.key} ${theme}`, async ({ page }) => {
            test.skip(ONLY !== '' && ONLY !== viewport.key);
            test.setTimeout(240_000);
            await page.setViewportSize({ width: viewport.width, height: viewport.height });
            await setup(page, { daylight: theme === 'daylight' });
            await waitForHome(page);
            const tag = `${viewport.key}-${theme}`;

            // 1. 流媒体首页（默认手风琴布局）
            await measure(page, `${tag} home`);
            await shot(page, `${tag}-01-streaming-home`);
            if (viewport.height > viewport.width && viewport.width < 600) {
                await assertAccordionExpandedBarSticks(page, `${tag} home`);
            }

            // 2. 顶部子标签切到「专辑」与「推荐」
            await page.getByTestId('android-tab-albums').first().click({ timeout: 15_000 });
            await page.waitForTimeout(700);
            await measure(page, `${tag} albums`);
            await shot(page, `${tag}-02-streaming-albums`);
            await page.getByTestId('android-tab-recommended').first().click({ timeout: 15_000 });
            await page.waitForTimeout(700);
            await measure(page, `${tag} recommended`);
            await shot(page, `${tag}-03-streaming-recommended`);
            await page.getByTestId('android-tab-playlists').first().click({ timeout: 15_000 });
            await page.waitForTimeout(500);

            // 3. 详情页（平板横屏是右侧分屏，其余是整屏）
            await page.getByTestId('android-collection-card').first().click({ timeout: 15_000 });
            await page.getByTestId('android-collection-detail').waitFor({ state: 'visible', timeout: 15_000 });
            await page.getByTestId('android-track-row').first().waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForTimeout(900);
            await measure(page, `${tag} detail`);
            await shot(page, `${tag}-04-detail`);
            await backToLibrary(page);

            // 4. Folia 与本地
            await page.getByTestId('android-nav-folia').first().click({ timeout: 15_000 });
            await page.waitForTimeout(600);
            await measure(page, `${tag} folia`);
            await shot(page, `${tag}-05-folia`);
            await page.getByTestId('android-nav-local').first().click({ timeout: 15_000 });
            await page.waitForTimeout(600);
            await measure(page, `${tag} local`);
            await shot(page, `${tag}-06-local`);
            await page.getByTestId('android-nav-streaming').first().click({ timeout: 15_000 });
            await page.waitForTimeout(500);

            // 5. 手机竖屏：展开音源面板；手机竖屏再点一下顶栏触发器收起
            if (viewport.height > viewport.width && viewport.width < 600) {
                await page.getByTestId('android-mobile-streaming-menu-trigger').click({ timeout: 15_000 });
                await page.getByTestId('android-mobile-streaming-panel').waitFor({ state: 'visible', timeout: 10_000 });
                await page.waitForTimeout(500);
                await measure(page, `${tag} mobile sheet`);
                await shot(page, `${tag}-07-mobile-source-sheet`);
                await page.getByTestId('android-mobile-streaming-backdrop').click({ timeout: 10_000 });
                await page.waitForTimeout(400);
            }

            // 6. 放一首歌：迷你播放条
            await page.getByTestId('android-collection-card').first().click({ timeout: 15_000 });
            await page.getByTestId('android-track-row').first().waitFor({ state: 'visible', timeout: 15_000 });
            await page.locator('[data-testid="android-collection-detail"] [data-testid="android-track-row"]').first().click({ timeout: 15_000 });
            const playerOverlay = page.getByTestId('android-player-overlay');
            await playerOverlay.waitFor({ state: 'visible', timeout: 15_000 });
            await wakePlayerHudAndClick(page, page.locator('[data-testid="android-player-back"]:visible').first(), 15_000);
            await playerOverlay.waitFor({ state: 'hidden', timeout: 15_000 });
            // 关掉详情（平板横屏是分屏，其余是整屏盖在上面），让迷你播放条真的露出来再截。
            await backToLibrary(page);
            await page.getByTestId('android-mini-player').waitFor({ state: 'visible', timeout: 15_000 });
            await measure(page, `${tag} mini player`);
            await shot(page, `${tag}-08-mini-player`);
            if (viewport.height > viewport.width && viewport.width < 600) {
                await assertStreamingBottomClearance(page, `${tag} mini player`);
            }

            // 7. 多源横滑布局（carousel）：总览一行一个来源，点「全部」进该来源的多列网格。
            await page.evaluate(() => sessionStorage.setItem('probe_streaming_layout', 'carousel'));
            await page.reload();
            await waitForHome(page);
            await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel"]')
                .waitFor({ state: 'visible', timeout: 30_000 });
            await measure(page, `${tag} carousel`);
            // 横滑行自己横向滚动，不许把整页撑宽（measure 已经量过整页，这里再确认行内确实能滑）。
            const rowOverflow = await page.locator('[data-testid^="android-carousel-row-"]').first()
                .evaluate(element => element.scrollWidth - element.clientWidth);
            log(`${tag} carousel row overflow: ${rowOverflow}`);
            await shot(page, `${tag}-09-carousel-overview`);
            await page.getByTestId('android-carousel-all-btn').first().click({ timeout: 15_000 });
            await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel-expanded"]')
                .waitFor({ state: 'visible', timeout: 15_000 });
            await page.waitForTimeout(600);
            await measure(page, `${tag} carousel expanded`);
            await shot(page, `${tag}-10-carousel-expanded`);
            await page.getByTestId('android-carousel-back-btn').click({ timeout: 15_000 });
            await page.locator('[data-testid="android-streaming-sections"][data-layout-mode="carousel"]')
                .waitFor({ state: 'visible', timeout: 15_000 });
        });
    }
}

/**
 * AndroidPlayerOverlay 的控件由 useWallChromeIdle 在播放 3.5s 空闲后自动淡出并加 pointer-events-none；
 * Playwright 的 click() 在命中测试阶段不会先发 pointermove 唤醒 HUD，且在软件 WebGL 渲染下
 * 单次 click() 的稳定性与命中检查本身可能需要 2–3s，容易撞上 3.5s 空闲阈值。
 * 点击期间在页内保持低频 pointermove 心跳并在目标恢复可接收指针事件后执行单次真实点击。
 */
const wakePlayerHudAndClick = async (page: Page, target: Locator, timeout = 15_000) => {
    const deadline = Date.now() + timeout;
    await target.waitFor({ state: 'visible', timeout });
    const keepAliveId = await page.evaluate((maxDurationMs) => {
        const stopAt = Date.now() + maxDurationMs;
        const wake = () => window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
        wake();
        const timer = window.setInterval(() => {
            if (Date.now() >= stopAt) {
                window.clearInterval(timer);
                return;
            }
            wake();
        }, 1000);
        return timer;
    }, timeout + 1000);

    try {
        let lastError: unknown;
        while (Date.now() < deadline) {
            const remaining = Math.max(1000, deadline - Date.now());
            try {
                const isClickable = await target.evaluate(element => getComputedStyle(element).pointerEvents !== 'none');
                if (!isClickable) {
                    await page.waitForTimeout(150);
                    continue;
                }
                await target.click({ timeout: Math.min(8_000, remaining) });
                return;
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError instanceof Error ? lastError : new Error('Timed out waiting to click player HUD control');
    } finally {
        await page.evaluate((timer) => window.clearInterval(timer), keepAliveId).catch(() => undefined);
    }
};

/**
 * 验证「从第 i 首开始、整段 Feed 作为队列」：播放页标题是点的那首，队列抽屉里正好是这几首；
 * 关掉播放页后迷你播放条也停在那一首。生产构建里读不到源码模块，所以只从界面上验。
 */
const assertPlaybackQueue = async (page: Page, expectedCurrent: string, expectedQueue: string[]) => {
    const overlay = page.getByTestId('android-player-overlay');
    await overlay.waitFor({ state: 'visible', timeout: 15_000 });
    // 平板横屏是左侧分栏（标题是分栏里的 h2），其余是整屏 HUD（带 testid 的标题）。
    const trackTitle = page.locator('[data-testid="android-fullscreen-track-title"]:visible, [data-testid="android-split-stage-left"] h2:visible').first();
    await expect(trackTitle).toHaveText(expectedCurrent, { timeout: 15_000 });
    await wakePlayerHudAndClick(page, page.getByTestId('android-queue-btn'), 15_000);
    await expect(page.getByRole('heading', { name: `队列 (${expectedQueue.length})` })).toBeVisible({ timeout: 15_000 });
    for (const name of expectedQueue) {
        await expect(page.getByRole('button').filter({ hasText: name }).first()).toBeVisible();
    }
    await shot(page, `feed-queue-${expectedQueue.length}`);
    // 点抽屉外的遮罩收起队列，再退回曲库。
    await page.locator('div.fixed.inset-0.z-30').last().click({ position: { x: 6, y: 6 } });
    await page.waitForTimeout(400);
    await wakePlayerHudAndClick(page, page.locator('[data-testid="android-player-back"]:visible').first(), 15_000);
    await overlay.waitFor({ state: 'hidden', timeout: 15_000 });
    await expect(page.getByTestId('android-mini-player')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid="android-mini-player"] .android-mini-title')).toHaveText(expectedCurrent);
};

/** 手风琴默认展开第一根平台栏；退出播放页后会重置，所以每一步先按 aria-expanded 确认目标平台是展开的。 */
const ensureAccordionExpanded = async (page: Page, providerId: string) => {
    const header = page.getByTestId(`android-accordion-header-${providerId}`);
    await header.waitFor({ state: 'visible', timeout: 30_000 });
    if ((await header.getAttribute('aria-expanded')) !== 'true') {
        await header.click();
    }
    await expect(header).toHaveAttribute('aria-expanded', 'true');
};

const musicPreview = async (page: Page, name: string) => {
    await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.images)
            .filter(image => image.getBoundingClientRect().top < window.innerHeight)
            .map(image => image.decode().catch(() => undefined)));
    });
    await page.screenshot({ path: path.resolve('android-artifacts', 'bandcamp-manual-20261214', `${name}.png`) });
};

const installMusicBatches = async (page: Page) => {
    const reads = { latest: 0, updates: [] as string[], discover: 0 };
    const feedState = { latestIds: Array.from({ length: 15 }, (_, index) => index), failNextRefresh: false };
    const releases = (start: number, count: number) => Array.from({ length: count }, (_, index) => {
        const number = start + index;
        const album = ['Glass Harbor', 'Slow Tramways', 'Sunrise Over the Western Ridge', 'Low Tide', 'The Amber Room', 'Open Circuit', 'Shoreline', 'On Paper', 'Past Midnight', 'New Ground'][number % 10];
        return {
            story_type: 'nr', item_type: 'a', tralbum_id: 55000 + number, band_id: 9000 + number,
            item_title: `${album} · ${number + 1}`,
            band_name: ['Clara Vance', 'Kino Polar', 'Koto Circuit', 'Ocean Crossing Quartet', 'The Pines'][number % 5],
            item_url: `https://midnightlabel.bandcamp.com/album/record-${number}`,
            item_art_url: `https://f4.bcbits.com/__feed_cover__/bc_${number}.svg`,
            num_streamable_tracks: number % 2 ? 1 : number % 12 + 8,
            featured_track: {
                track_id: 66000 + number, title: `Prelude ${number + 1}`, duration: 180,
                file: { 'mp3-128': `https://f4.bcbits.com/__feed_audio__/${number}.mp3` },
            },
        };
    });
    await page.route('**/__folia_source_proxy/bandcamp', async route => {
        const request = route.request().postDataJSON() as { url: string; body: string };
        if (request.url.endsWith('/foliafan/feed')) {
            reads.latest++;
            if (feedState.failNextRefresh) {
                feedState.failNextRefresh = false;
                return route.fulfill({ status: 503, body: 'offline' });
            }
            const entries = feedState.latestIds.map(id => releases(id, 1)[0]);
            const stories = { oldest_story_date: 985, entries };
            return route.fulfill({
                contentType: 'text/html',
                body: `<div data-blob="${encodeAttr({ fan_data: { fan_id: 4242 }, feed_data: { stories } })}"></div>`,
            });
        }
        if (request.url.endsWith('/fan_dash_feed_updates')) {
            const cursor = new URLSearchParams(request.body).get('older_than') ?? '';
            reads.updates.push(cursor);
            return route.fulfill({ json: { stories: {
                oldest_story_date: cursor === '985' ? 960 : 0,
                entries: cursor === '985' ? [...releases(13, 2), ...releases(15, 12)] : [],
            } } });
        }
        if (request.url.endsWith('/discover_web')) {
            reads.discover++;
            const initial = (JSON.parse(request.body) as { cursor: string }).cursor === '*';
            const results = releases(initial ? 40 : 64, 24).map(entry => ({
                id: entry.tralbum_id, result_type: 'a', title: entry.item_title, album_artist: entry.band_name,
                item_url: entry.item_url, art_url: entry.item_art_url, track_count: entry.num_streamable_tracks,
            }));
            return route.fulfill({ json: { results, result_count: 48, cursor: initial ? 'next' : '' } });
        }
        return route.fallback();
    });
    return { reads, feedState };
};

for (const device of ['phone', 'tablet', 'guest'] as const) {
    test(`manual Music Feed ${device}`, async ({ page }) => {
        test.setTimeout(120_000);
        const guest = device === 'guest';
        await page.setViewportSize(device === 'tablet' ? { width: 1480, height: 924 } : { width: 384, height: 832 });
        await setup(page, { feedSources: true, daylight: !guest, language: 'en', guest });
        const { reads, feedState } = await installMusicBatches(page);
        await waitForHome(page);
        if (device === 'tablet') await page.getByTestId('android-streaming-submenu-toggle').click();
        await page.getByTestId('android-tab-recommended').first().click();
        await ensureAccordionExpanded(page, 'bandcamp');
        const root = page.getByTestId('android-streaming-sections');
        const header = page.getByTestId('android-accordion-header-bandcamp');
        const feed = page.getByTestId('android-accordion-subsection-rec:bandcamp:bandcamp-music-feed');
        const discover = page.getByTestId('android-accordion-subsection-rec:bandcamp:bandcamp-discover');
        const albums = feed.getByTestId('android-collection-card');
        const discoverCards = discover.getByTestId('android-collection-card');
        const feedCount = feed.getByTestId('android-subsection-count');
        const discoverCount = discover.getByTestId('android-subsection-count');
        const feedToggle = feed.locator('button[aria-expanded]');
        const discoverToggle = discover.locator('button[aria-expanded]');
        const refresh = feed.getByTestId('android-feed-refresh-btn');
        const pin = async (id: string, distance: number) => {
            const result = await root.evaluate((container, args) => {
                const section = container.querySelector<HTMLElement>(`[data-section-id="rec:bandcamp:bandcamp-${args.id}"]`)!;
                const provider = container.querySelector<HTMLElement>('[data-testid="android-accordion-header-bandcamp"]')!;
                container.scrollTop += section.getBoundingClientRect().top - container.getBoundingClientRect().top + args.distance;
                const first = provider.getBoundingClientRect();
                const second = section.firstElementChild!.getBoundingClientRect();
                return [first.top - container.getBoundingClientRect().top, second.top - first.bottom];
            }, { id, distance });
            expect(result.map(value => Math.round(value))).toEqual([0, 0]);
        };
        const visibleAlbumNames = async () => albums.locator('.android-gallery-title').allTextContents();
        await expect(discoverCount).toHaveText('24', { timeout: 25_000 });
        await expect(header.locator('.android-accordion-heading')).toHaveText('Bandcamp');
        await expect(root.locator('button button')).toHaveCount(0);
        expect(await page.getByTestId('android-streaming-subtabs').first().evaluate(element =>
            element.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
        if (guest) {
            await expect(feed).toHaveCount(0);
            await expect(discover.getByTestId('android-section-weblogin-bandcamp')).toBeVisible();
            await pin('discover', -44);
            await musicPreview(page, 'phone-guest-dark');
            expect(reads.latest).toBe(0);
            return;
        }
        const releaseName = (id: number) => {
            const album = ['Glass Harbor', 'Slow Tramways', 'Sunrise Over the Western Ridge', 'Low Tide', 'The Amber Room', 'Open Circuit', 'Shoreline', 'On Paper', 'Past Midnight', 'New Ground'][id % 10];
            return `${album} · ${id + 1}`;
        };
        const loadMoreBtn = feed.getByTestId('android-load-more-btn');
        await expect(feedCount).toHaveText('15');
        expect(await albums.count()).toBeGreaterThan(0);
        expect(await albums.count()).toBeLessThanOrEqual(15);
        expect(reads.latest).toBe(1);
        expect(reads.updates).toEqual([]);
        // 滚动到 Music Feed 底部（或平板首屏已见底部按钮）后不得自动触发更早页请求。
        await loadMoreBtn.scrollIntoViewIfNeeded();
        await expect(loadMoreBtn).toBeVisible();
        await page.waitForTimeout(350);
        expect(reads.updates).toEqual([]);
        await expect(feedCount).toHaveText('15');
        // 仅主动点击底部「Load More」按钮才触发第一页更早请求（'985'）。
        await loadMoreBtn.click();
        await expect.poll(() => reads.updates).toEqual(['985']);
        await expect(feedCount).toHaveText('27');
        // 追加后再次滚到 Music Feed 底部，仍不得自动触发下一页请求。
        await loadMoreBtn.scrollIntoViewIfNeeded();
        await expect(loadMoreBtn).toBeVisible();
        await page.waitForTimeout(350);
        expect(reads.updates).toEqual(['985']);
        // 再次点击底部按钮请求下一页（'960'），直到真实到底后在底部区域展示结束态。
        await loadMoreBtn.click();
        await expect.poll(() => reads.updates).toEqual(['985', '960']);
        await expect(loadMoreBtn).toHaveCount(0);
        const endStatus = feed.getByRole('status');
        await expect(endStatus).toContainText('End of Music Feed');
        const endBelowCards = await feed.evaluate(section => {
            const status = section.querySelector<HTMLElement>('[role="status"]');
            const cards = section.querySelectorAll<HTMLElement>('[data-testid="android-collection-card"]');
            if (!status || cards.length === 0) return false;
            const lastCard = cards[cards.length - 1];
            return status.getBoundingClientRect().top >= lastCard.getBoundingClientRect().bottom - 1;
        });
        expect(endBelowCards).toBe(true);
        await expect(feedCount).toHaveText('27');
        expect(await albums.count()).toBeGreaterThan(0);
        expect(await albums.count()).toBeLessThanOrEqual(27);
        await root.evaluate(element => { element.scrollTop = 0; });
        await expect.poll(visibleAlbumNames).toContain(releaseName(0));
        expect(reads).toEqual({ latest: 1, updates: ['985', '960'], discover: 1 });
        await expect(albums.nth(1).locator('.android-gallery-count')).toHaveText('1 track');
        await expect(albums.first().getByTestId('android-card-source-badge')).toHaveText('Album');
        await expect(feedToggle).toHaveAttribute('aria-expanded', 'true');
        await musicPreview(page, `${device}-feed`);
        await pin('music-feed', 110);
        await pin('discover', 145);
        await pin('discover', -44);
        await musicPreview(page, `${device}-discover`);
        await root.evaluate(element => { element.scrollTop = element.scrollHeight; });
        await expect(discoverCount).toHaveText('48');
        await expect.poll(() => discoverCards.count()).toBeGreaterThan(0);
        expect(await discoverCards.count()).toBeLessThanOrEqual(48);
        expect(reads).toEqual({ latest: 1, updates: ['985', '960'], discover: 2 });
        await musicPreview(page, `${device}-older-page`);
        await discoverToggle.click();
        await expect(discoverToggle).toBeInViewport();
        await expect(discoverToggle).toHaveAttribute('aria-expanded', 'false');
        await discoverToggle.click();
        await pin('music-feed', 130);
        await feedToggle.click();
        await expect(feedToggle).toBeInViewport();
        await expect(feedToggle).toHaveAttribute('aria-expanded', 'false');
        await expect(discoverToggle).toBeInViewport();
        await musicPreview(page, `${device}-collapsed`);
        await header.click();
        await expect(header).toBeInViewport();
        await header.click();
        await expect(feedToggle).toHaveAttribute('aria-expanded', 'false');
        await feedToggle.click();
        await ensureAccordionExpanded(page, 'soundcloud');
        await expect(page.getByTestId('android-feed-track-row')).toHaveCount(4);
        await ensureAccordionExpanded(page, 'bandcamp');
        await page.getByTestId('android-tab-playlists').first().click();
        await page.getByTestId('android-tab-recommended').first().click();
        await ensureAccordionExpanded(page, 'bandcamp');
        await expect(feedCount).toHaveText('27');
        expect(reads.latest).toBe(1);
        expect(reads.updates).toEqual(['985', '960']);
        if (device === 'tablet') return;

        const beforeNoChange = await visibleAlbumNames();
        await refresh.click();
        await expect(feed.getByTestId('android-feed-refresh-notice')).toContainText('up to date');
        expect(await visibleAlbumNames()).toEqual(beforeNoChange);
        expect(reads.latest).toBe(2);
        expect(reads.updates).toEqual(['985', '960']);

        // 顶部全局刷新按钮同样走真实查新，无新条目时不得换批或轮换旧条目。
        await page.getByTestId('android-header-refresh-btn').click();
        await expect.poll(() => reads.latest).toBe(3);
        await expect(feed.getByTestId('android-feed-refresh-notice')).toContainText('up to date');
        expect(await visibleAlbumNames()).toEqual(beforeNoChange);
        expect(reads.updates).toEqual(['985', '960']);

        feedState.latestIds = [30, 27, ...feedState.latestIds];
        await refresh.click();
        await expect(feedCount).toHaveText('29');
        const afterPrepend = await visibleAlbumNames();
        expect(afterPrepend[0]).toBe(releaseName(30));
        expect(afterPrepend[1]).toBe(releaseName(27));
        expect(reads.latest).toBe(4);
        expect(reads.updates).toEqual(['985', '960']);
        await musicPreview(page, 'phone-latest-prepended');

        feedState.failNextRefresh = true;
        const beforeFailure = await visibleAlbumNames();
        await refresh.click();
        await expect(feed.getByRole('alert')).toBeVisible();
        expect(await visibleAlbumNames()).toEqual(beforeFailure);
        await musicPreview(page, 'phone-retry');
        await feed.getByRole('alert').getByRole('button').click();
        await expect(feed.getByRole('alert')).toHaveCount(0);
        expect(await visibleAlbumNames()).toEqual(beforeFailure);
        expect(reads.latest).toBe(6);

        await feed.getByTestId('android-bandcamp-queue-btn').click();
        await page.getByTestId('android-player-overlay').waitFor({ state: 'visible', timeout: 20_000 });
        await wakePlayerHudAndClick(page, page.getByTestId('android-queue-btn'), 20_000);
        await expect(page.getByRole('heading', { name: /Queue \(29\)/ })).toBeVisible();
        await expect(page.getByRole('button').filter({ hasText: 'Prelude 31' }).first()).toBeVisible();
        await musicPreview(page, 'phone-queue');
        await page.locator('div.fixed.inset-0.z-30').last().click({ position: { x: 5, y: 5 } });
        await wakePlayerHudAndClick(page, page.locator('[data-testid="android-player-back"]:visible').first(), 15_000);
        await page.getByTestId('android-player-overlay').waitFor({ state: 'hidden', timeout: 15_000 });
        await ensureAccordionExpanded(page, 'bandcamp');
        await expect(feedCount).toHaveText('29');
        await expect(page.locator('.android-mini-title')).toHaveText('Prelude 31');
        await refresh.click();
        await expect(feed.getByTestId('android-feed-refresh-notice')).toContainText('up to date');
        expect(await visibleAlbumNames()).toEqual(beforeFailure);
        await expect(page.locator('.android-mini-title')).toHaveText('Prelude 31');
        expect(reads.latest).toBe(7);
    });
}

test('feed sources: SoundCloud song list / refresh / queue start, Bandcamp one-per-album queue, Bravais menu opacity', async ({ page }) => {
    test.setTimeout(240_000);
    let soundCloudFeedRequests = 0;
    page.on('request', request => {
        if (!request.url().includes('/__folia_source_proxy/soundcloud')) return;
        if ((request.postData() ?? '').includes('/stream?')) soundCloudFeedRequests += 1;
    });
    await page.setViewportSize({ width: 1480, height: 924 });
    await setup(page, { feedSources: true });
    await waitForHome(page);

    // 只留 Bandcamp + SoundCloud：手风琴里就两根平台栏，Feed 分区不会混进歌单/专辑子页。
    await page.getByTestId('android-streaming-submenu-toggle').click();
    await expect(page.getByTestId('android-submenu-toggle-netease')).toBeVisible();
    await page.getByTestId('android-submenu-toggle-netease').click();
    await page.getByTestId('android-streaming-submenu-toggle').click();

    await page.getByTestId('android-tab-recommended').first().click();
    await expect(page.getByTestId('android-accordion-header-soundcloud')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('android-accordion-header-bandcamp')).toBeVisible();

    // ---- SoundCloud Feed：主页直接是单曲列表 ----
    await ensureAccordionExpanded(page, 'soundcloud');
    const feedRows = page.getByTestId('android-feed-track-row');
    await expect(feedRows).toHaveCount(4, { timeout: 30_000 });
    await expect(feedRows.first().locator('.android-track-title')).toHaveText('Feed Track One');
    await expect(feedRows.first().locator('.android-track-artist')).toContainText('Kuro Dubs');
    await shot(page, 'feed-01-soundcloud-feed-list');

    // 点第 3 首：从它开始，整段 Feed 作为队列。
    const clickedTitle = await feedRows.nth(2).locator('.android-track-title').innerText();
    await feedRows.nth(2).click();
    await page.waitForTimeout(1800);
    log(`soundcloud feed clicked: ${clickedTitle}`);
    await assertPlaybackQueue(page, clickedTitle, [
        'Feed Track One', 'Feed Track Two', 'Feed Track Three', 'Feed Track Four',
    ]);

    // 退出播放页回到曲库后，手风琴会回到默认展开的平台；先确认 SoundCloud 仍展开再刷新。
    await ensureAccordionExpanded(page, 'soundcloud');
    await expect(feedRows).toHaveCount(4, { timeout: 30_000 });
    // 分区自己的刷新按钮：点一下仍回到同一段 Feed。
    const refreshBtn = page.getByTestId('android-feed-refresh-btn').first();
    await expect(refreshBtn).toBeVisible();
    const feedRequestsBeforeRefresh = soundCloudFeedRequests;
    await refreshBtn.click();
    await expect.poll(() => soundCloudFeedRequests, { timeout: 30_000 }).toBeGreaterThan(feedRequestsBeforeRefresh);
    await expect(feedRows).toHaveCount(4, { timeout: 30_000 });
    await expect(feedRows.first().locator('.android-track-title')).toHaveText('Feed Track One');
    await shot(page, 'feed-02-soundcloud-feed-refreshed');

    // ---- Bandcamp Music Feed：每专一首队列 ----
    await ensureAccordionExpanded(page, 'bandcamp');
    const queueBtn = page.getByTestId('android-bandcamp-queue-btn').first();
    await expect(queueBtn).toBeVisible({ timeout: 30_000 });
    await expect(queueBtn).toHaveAccessibleName(/每专一首/);
    await shot(page, 'feed-03-bandcamp-queue-button');
    await queueBtn.click();
    await page.waitForTimeout(2200);
    await assertPlaybackQueue(page, 'Foghorn Prelude', [
        'Foghorn Prelude', 'Tram at Dusk', 'Last Tram Home',
    ]);
    await shot(page, 'feed-04-bandcamp-queue-playing');

    // ---- Bravais 3D 视图的「⋯」菜单：实底不透明 ----
    await page.getByTestId('android-classic-grid-btn').first().click();
    const moreButton = page.locator('[data-bravais-seam-action="more"]').first();
    await expect(moreButton).toBeVisible({ timeout: 30_000 });
    await moreButton.click();
    const menu = page.locator('[data-bravais-seam-menu]').first();
    await expect(menu).toBeVisible({ timeout: 15_000 });
    const menuStyle = await menu.evaluate(element => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, boxShadow: style.boxShadow };
    });
    log(`bravais seam menu style: ${JSON.stringify(menuStyle)}`);
    expect(menuStyle.background, 'Bravais「⋯」菜单背景透明').not.toBe('transparent');
    expect(menuStyle.background, 'Bravais「⋯」菜单背景透明').not.toMatch(/rgba\([^)]*,\s*0(?:\.\d+)?\)$/);
    expect(menuStyle.boxShadow, 'Bravais「⋯」菜单缺少描边/投影').not.toBe('none');
    await shot(page, 'feed-05-bravais-menu-opaque');
});
