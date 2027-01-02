import { expect, type Locator, type Page } from '@playwright/test';
import type {
    AndroidFoldPostureState,
    AndroidGestureExclusionRect,
    AndroidSetSleepTimerOptions,
    AndroidSleepTimerExpiredEvent,
} from '../../../../src/utils/android/nativePlugin';
import { APP_VERSION, GUIDE_VERSION_STORAGE_KEY } from '../../../helpers/appState';
import { waitForAnimationFrames } from '../../../helpers/deterministicWait';

// test/ui/android/helpers/androidFixtures.ts
// Shared offline fixtures, route stubs, mocked Capacitor native bridge, and interaction helpers
// for the formal `android-touch` Playwright regression suite.

export const ANDROID_VIEWPORTS = {
    phonePortrait: { width: 390, height: 844 },
    phoneLandscape: { width: 844, height: 390 },
    tabletTouch: { width: 1024, height: 768 },
    tabletLargeLandscape: { width: 1480, height: 924 },
    tabletPortrait: { width: 924, height: 1480 },
    tabletCompactSplit: { width: 1024, height: 640 },
    foldableBook: { width: 900, height: 840 },
    foldableTabletop: { width: 900, height: 840 },
} as const;

export type AndroidViewportKey = keyof typeof ANDROID_VIEWPORTS;

/** Standard foldable posture geometry presets matching `FoldablePostureState.kt` and `resolveAndroidFoldLayout`. */
export const ANDROID_FOLD_PRESETS: Record<'flat' | 'book' | 'tabletop', AndroidFoldPostureState> = {
    flat: {
        posture: 'flat',
        orientation: 'none',
        isSeparating: false,
        occlusionType: 'none',
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
    },
    book: {
        posture: 'book',
        orientation: 'vertical',
        isSeparating: true,
        occlusionType: 'full',
        left: 430,
        top: 0,
        right: 454,
        bottom: 840,
        width: 24,
        height: 840,
    },
    tabletop: {
        posture: 'tabletop',
        orientation: 'horizontal',
        isSeparating: true,
        occlusionType: 'none',
        left: 0,
        top: 410,
        right: 900,
        bottom: 430,
        width: 900,
        height: 20,
    },
};

export interface AndroidNativeCall {
    method: string;
    args: unknown[];
}

export interface AndroidBaseStateOptions {
    language?: 'zh-CN' | 'en';
    daylight?: boolean;
    openPlayerOnLaunch?: boolean;
    neteaseSignedIn?: boolean;
    bandcampSignedIn?: boolean;
    soundcloudSignedIn?: boolean;
    seededSettingsLastSection?: string;
    /** Optional initial foldable posture applied to `documentElement` before React mounts (cold-start posture). */
    foldPosture?: Partial<AndroidFoldPostureState>;
    nativeBridge?: boolean | {
        safeTop?: number;
        safeBottom?: number;
        safeLeft?: number;
        safeRight?: number;
        immersiveCutoutTop?: number;
        foldPosture?: Partial<AndroidFoldPostureState>;
    };
}

export interface AndroidSourceRoutesOptions {
    bandcampSignedIn?: boolean;
    soundcloudSignedIn?: boolean;
    /** When true, Bandcamp Music Feed returns featured tracks & SoundCloud returns feed tracks for queue tests. */
    feedQueueMode?: boolean;
}

export const encodeHtmlAttr = (obj: unknown): string => (
    JSON.stringify(obj)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
);

const buildSyntheticCoverSvg = (seed: string): string => {
    const isSc = seed.includes('sc_') || seed.includes('sndcdn') || seed.includes('8010') || seed.includes('9500') || seed.includes('9600');
    const isBc = !isSc && (seed.includes('bc_') || seed.includes('bcbits'));
    const digits = seed.replace(/[^0-9]/g, '');
    const idx = Number(digits.slice(-1) || '0');
    const hue = isSc ? (18 + idx * 14) % 360 : isBc ? (192 + idx * 24) % 360 : (346 + idx * 28) % 360;
    const badge = isSc ? 'SC' : isBc ? 'BC' : 'NE';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 74% 52%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360} 62% 18%)"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="200" r="106" fill="none" stroke="rgba(255,255,255,.32)" stroke-width="8"/><text x="200" y="226" font-size="90" font-family="sans-serif" font-weight="700" fill="rgba(255,255,255,.92)" text-anchor="middle">${badge}${idx + 1}</text></svg>`;
};

let cachedSilentWav: Buffer | null = null;
const getSilentWavBuffer = (): Buffer => {
    if (cachedSilentWav) return cachedSilentWav;
    const dataSize = 16 * 8000 * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(8000, 24);
    buf.writeUInt32LE(16000, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);
    cachedSilentWav = buf;
    return buf;
};

const createNeteaseFixtures = (origin: string) => {
    const tracks = Array.from({ length: 10 }, (_, idx) => ({
        id: 2001 + idx,
        name: [
            '月光奏鸣曲 第三乐章',
            'Nocturne No. 9',
            '晚风',
            'Clair de Lune',
            '海潮',
            'Gymnopédie No.1',
            '雨后街角',
            'River Flows in You',
            '夜航',
            'Comptine',
        ][idx],
        ar: [{
            id: 700 + idx,
            name: [
                '林深见鹿',
                'Clara Vance',
                '鲸鱼马戏团',
                'Erik Satie',
                '落日飞车',
                'Yiruma',
                '万能青年旅店',
                'Ólafur Arnalds',
                '陈粒',
                'Yann Tiersen',
            ][idx],
        }],
        al: {
            id: 3000 + idx,
            name: `网易专辑 ${idx + 1}`,
            picUrl: `${origin}/__android_test_cover__/ne_${idx}.svg`,
        },
        dt: 215_000 + idx * 7_000,
        fee: 0,
        privilege: { id: 2001 + idx, st: 0, pl: 320000, dl: 320000, fee: 0 },
    }));

    const playlists = [
        { id: 88001, name: '深夜书房 · 纯音乐', coverImgUrl: `${origin}/__android_test_cover__/ne_0.svg`, trackCount: 42, specialType: 5, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '一个人的夜晚' },
        { id: 88002, name: '通勤路上的华语独立', coverImgUrl: `${origin}/__android_test_cover__/ne_1.svg`, trackCount: 128, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '地铁上听' },
        { id: 88003, name: 'Lo-fi 雨天', coverImgUrl: `${origin}/__android_test_cover__/ne_2.svg`, trackCount: 66, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '雨声与电钢琴' },
        { id: 88004, name: '写代码时听的电子', coverImgUrl: `${origin}/__android_test_cover__/ne_3.svg`, trackCount: 73, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '极简合成器' },
        { id: 88005, name: '古典钢琴小品', coverImgUrl: `${origin}/__android_test_cover__/ne_4.svg`, trackCount: 54, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '' },
        { id: 88006, name: '周末早晨的爵士', coverImgUrl: `${origin}/__android_test_cover__/ne_5.svg`, trackCount: 21, specialType: 0, updateTime: 1730000000000, creator: { userId: 99001, nickname: 'Folia 听友' }, description: '' },
    ];

    const albums = [
        { id: 77001, name: '月光 · 钢琴独奏集', picUrl: `${origin}/__android_test_cover__/ne_4.svg`, size: 12, artists: [{ id: 501, name: '林深见鹿' }] },
        { id: 77002, name: '城市夜行', picUrl: `${origin}/__android_test_cover__/ne_5.svg`, size: 10, artists: [{ id: 502, name: '落日飞车' }] },
        { id: 77003, name: '雨季来信', picUrl: `${origin}/__android_test_cover__/ne_0.svg`, size: 9, artists: [{ id: 503, name: '鲸鱼马戏团' }] },
    ];

    const recommended = [
        { id: 99001, name: '根据你常听 · 钢琴与氛围', picUrl: `${origin}/__android_test_cover__/ne_1.svg`, playCount: 120000, trackCount: 30, creator: { userId: 99001, nickname: '网易云雷达' } },
        { id: 99002, name: '深夜独立唱片铺', picUrl: `${origin}/__android_test_cover__/ne_2.svg`, playCount: 98000, trackCount: 25, creator: { userId: 99001, nickname: '网易云雷达' } },
        { id: 99003, name: '华语独立新声', picUrl: `${origin}/__android_test_cover__/ne_3.svg`, playCount: 84000, trackCount: 28, creator: { userId: 99001, nickname: '网易云雷达' } },
    ];

    return { tracks, playlists, albums, recommended };
};

const createBandcampFixtures = (origin: string) => {
    const albumTralbum = {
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
            { track_id: 66001, title: 'Harbor Lights', duration: 214.5, title_link: '/track/harbor-lights', file: { 'mp3-128': `${origin}/__android_test_audio__/66001.wav` } },
            { track_id: 66002, title: 'Foghorn Prelude', duration: 185.0, title_link: '/track/foghorn-prelude', file: { 'mp3-128': `${origin}/__android_test_audio__/66002.wav` } },
            { track_id: 66003, title: 'North Pier Tape', duration: 242.0, title_link: '/track/north-pier-tape', file: { 'mp3-128': `${origin}/__android_test_audio__/66003.wav` } },
            { track_id: 66004, title: 'Salt & Glass', duration: 198.0, title_link: '/track/salt-and-glass', file: { 'mp3-128': `${origin}/__android_test_audio__/66004.wav` } },
        ],
    };

    const midnightTramTralbum = {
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
                file: { 'mp3-128': 'https://f4.bcbits.com/__android_test_audio__/67001.mp3' },
            },
            {
                track_id: 67002,
                title: 'Depot Lights',
                duration: 198,
                title_link: '/track/depot-lights',
                file: { 'mp3-128': 'https://f4.bcbits.com/__android_test_audio__/67002.mp3' },
            },
        ],
    };

    const feedHtml = `
<html><body>
<div id="js-crumbs-data" data-crumbs="${encodeHtmlAttr({ fan_dash_feed_updates: '|crumb-android-spec' })}"></div>
<div id="pagedata" data-blob="${encodeHtmlAttr({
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
                    item_art_url: `${origin}/__android_test_cover__/bc_0.svg`,
                    num_streamable_tracks: 4,
                    featured_track: {
                        track_id: 66002,
                        title: 'Foghorn Prelude',
                        duration: 185,
                        title_link: '/track/foghorn-prelude',
                        file: { 'mp3-128': 'https://f4.bcbits.com/__android_test_audio__/66002.mp3' },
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
                    item_art_url: `${origin}/__android_test_cover__/bc_1.svg`,
                    num_streamable_tracks: 9,
                    featured_track: {
                        track_id: 66011,
                        title: 'Tram at Dusk',
                        duration: 201,
                        title_link: '/track/tram-at-dusk',
                        file: { 'mp3-128': 'https://f4.bcbits.com/__android_test_audio__/66011.mp3' },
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
                    item_art_url: `${origin}/__android_test_cover__/bc_2.svg`,
                    num_streamable_tracks: 2,
                },
            ],
        },
    },
})}"></div>
</body></html>`;

    const discoverJson = {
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
                art_url: `${origin}/__android_test_cover__/bc_0.svg`,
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
                art_url: `${origin}/__android_test_cover__/bc_1.svg`,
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
                art_url: `${origin}/__android_test_cover__/bc_2.svg`,
                track_count: 1,
            },
        ],
    };

    return { albumTralbum, midnightTramTralbum, feedHtml, discoverJson };
};

const createSoundCloudFixtures = (origin: string) => {
    const tracks = [
        {
            id: 801001,
            title: 'Neon Overpass (HLS Mix)',
            duration: 224_000,
            full_duration: 224_000,
            policy: 'ALLOW',
            permalink_url: 'https://soundcloud.com/kuro-dubs/neon-overpass',
            artwork_url: `${origin}/__android_test_cover__/sc_0.svg`,
            track_authorization: 'ta_spec_1',
            user: { id: 901, username: 'Kuro Dubs', avatar_url: `${origin}/__android_test_cover__/sc_0.svg` },
            media: {
                transcodings: [{
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801001/prog/progressive',
                    format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                    snipped: false,
                }],
            },
        },
        {
            id: 801002,
            title: 'Velvet Horizon (Go+ Edition)',
            duration: 30_000,
            full_duration: 256_000,
            policy: 'SNIP',
            permalink_url: 'https://soundcloud.com/sable-fm/velvet-horizon',
            artwork_url: `${origin}/__android_test_cover__/sc_1.svg`,
            track_authorization: 'ta_spec_2',
            user: { id: 902, username: 'Sable FM', avatar_url: `${origin}/__android_test_cover__/sc_1.svg` },
            media: {
                transcodings: [{
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801002/preview/progressive',
                    format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                    snipped: true,
                }],
            },
        },
        {
            id: 801003,
            title: 'Rain On Shibuya Crossing',
            duration: 198_000,
            full_duration: 198_000,
            policy: 'ALLOW',
            permalink_url: 'https://soundcloud.com/mizu-tape/rain-on-shibuya',
            artwork_url: `${origin}/__android_test_cover__/sc_2.svg`,
            track_authorization: 'ta_spec_3',
            user: { id: 903, username: 'Mizu Tape', avatar_url: `${origin}/__android_test_cover__/sc_2.svg` },
            media: {
                transcodings: [{
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801003/prog/progressive',
                    format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                    snipped: false,
                }],
            },
        },
        {
            id: 801004,
            title: 'Subway Drift Tape #04',
            duration: 241_000,
            full_duration: 241_000,
            policy: 'ALLOW',
            permalink_url: 'https://soundcloud.com/kuro-dubs/subway-drift-04',
            artwork_url: `${origin}/__android_test_cover__/sc_3.svg`,
            track_authorization: 'ta_spec_4',
            user: { id: 901, username: 'Kuro Dubs', avatar_url: `${origin}/__android_test_cover__/sc_0.svg` },
            media: {
                transcodings: [{
                    url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:801004/prog/progressive',
                    format: { protocol: 'progressive', mime_type: 'audio/mpeg' },
                    snipped: false,
                }],
            },
        },
    ];

    const playlists = [
        {
            id: 95001,
            title: 'Tokyo Late Night Breaks',
            is_album: false,
            track_count: 4,
            description: 'Breakbeat, UKG & dub techno from underground Tokyo sets.',
            artwork_url: `${origin}/__android_test_cover__/sc_0.svg`,
            user: { id: 8801, username: 'Folia SC' },
            tracks: [tracks[0], tracks[1], { id: 801003 }, { id: 801004 }],
        },
        {
            id: 95002,
            title: 'Ambient Club Mixes',
            is_album: false,
            track_count: 16,
            description: 'Warm tape loops and deep pads.',
            artwork_url: `${origin}/__android_test_cover__/sc_1.svg`,
            user: { id: 8801, username: 'Folia SC' },
            tracks: [tracks[2], tracks[3]],
        },
    ];

    const albums = [
        {
            id: 96001,
            title: 'Nocturne Circuits LP',
            is_album: true,
            track_count: 4,
            description: 'Full-length modular synth & dub album.',
            artwork_url: `${origin}/__android_test_cover__/sc_2.svg`,
            user: { id: 901, username: 'Kuro Dubs' },
            tracks,
        },
        {
            id: 96002,
            title: 'Glass Corridor EP',
            is_album: true,
            track_count: 2,
            description: 'Recorded on 4-track cassette in Osaka.',
            artwork_url: `${origin}/__android_test_cover__/sc_3.svg`,
            user: { id: 903, username: 'Mizu Tape' },
            tracks: [tracks[2], tracks[0]],
        },
    ];

    return { tracks, playlists, albums };
};

const resolveFoldPostureSnapshot = (
    raw?: Partial<AndroidFoldPostureState> | null,
): AndroidFoldPostureState => {
    const posture = raw?.posture === 'book' || raw?.posture === 'tabletop' || raw?.posture === 'flat'
        ? raw.posture
        : 'flat';
    if (posture === 'flat') {
        return { ...ANDROID_FOLD_PRESETS.flat };
    }
    const base = posture === 'book' ? ANDROID_FOLD_PRESETS.book : ANDROID_FOLD_PRESETS.tabletop;
    const left = typeof raw?.left === 'number' && Number.isFinite(raw.left) ? Math.max(0, Math.round(raw.left)) : base.left;
    const top = typeof raw?.top === 'number' && Number.isFinite(raw.top) ? Math.max(0, Math.round(raw.top)) : base.top;
    const right = typeof raw?.right === 'number' && Number.isFinite(raw.right) ? Math.max(left, Math.round(raw.right)) : Math.max(left, base.right);
    const bottom = typeof raw?.bottom === 'number' && Number.isFinite(raw.bottom) ? Math.max(top, Math.round(raw.bottom)) : Math.max(top, base.bottom);
    const width = typeof raw?.width === 'number' && Number.isFinite(raw.width) ? Math.max(0, Math.round(raw.width)) : Math.max(0, right - left);
    const height = typeof raw?.height === 'number' && Number.isFinite(raw.height) ? Math.max(0, Math.round(raw.height)) : Math.max(0, bottom - top);
    const orientation = raw?.orientation === 'horizontal' || raw?.orientation === 'vertical'
        ? raw.orientation
        : base.orientation;
    const occlusionType = raw?.occlusionType === 'full' || raw?.occlusionType === 'none'
        ? raw.occlusionType
        : base.occlusionType;
    return {
        posture,
        orientation,
        isSeparating: raw?.isSeparating ?? base.isSeparating,
        occlusionType,
        left,
        top,
        right,
        bottom,
        width,
        height,
    };
};

/**
 * Installs deterministic localStorage/sessionStorage state and optional mocked Capacitor native bridge
 * before the page loads.
 */
export async function installAndroidBaseState(page: Page, options: AndroidBaseStateOptions = {}): Promise<void> {
    const nativeCfg = options.nativeBridge
        ? {
            enabled: true,
            safeTop: typeof options.nativeBridge === 'object' ? (options.nativeBridge.safeTop ?? 0) : 0,
            safeBottom: typeof options.nativeBridge === 'object' ? (options.nativeBridge.safeBottom ?? 0) : 0,
            safeLeft: typeof options.nativeBridge === 'object' ? (options.nativeBridge.safeLeft ?? 0) : 0,
            safeRight: typeof options.nativeBridge === 'object' ? (options.nativeBridge.safeRight ?? 0) : 0,
            immersiveCutoutTop: typeof options.nativeBridge === 'object' ? (options.nativeBridge.immersiveCutoutTop ?? 0) : 0,
        }
        : { enabled: false, safeTop: 0, safeBottom: 0, safeLeft: 0, safeRight: 0, immersiveCutoutTop: 0 };

    const rawInitialFold = options.foldPosture
        ?? (typeof options.nativeBridge === 'object' ? options.nativeBridge.foldPosture : undefined);
    const initialFold = rawInitialFold ? resolveFoldPostureSnapshot(rawInitialFold) : null;

    await page.addInitScript((payload: {
        version: string;
        guideKey: string;
        language: string;
        daylight: boolean;
        openPlayerOnLaunch: boolean;
        neteaseSignedIn: boolean;
        bandcampSignedIn: boolean;
        soundcloudSignedIn: boolean;
        seededSettingsLastSection: string;
        nativeCfg: typeof nativeCfg;
        initialFold: AndroidFoldPostureState | null;
    }) => {
        const preservedLayout = sessionStorage.getItem('android_test_streaming_layout');
        const preserveSnapshots = sessionStorage.getItem('android_test_preserve_snapshots') === '1';
        const preservedKeysRaw = sessionStorage.getItem('android_test_preserve_local_storage_keys');
        const preservedLocalStorageEntries: Array<[string, string]> = [];
        if (preservedKeysRaw) {
            try {
                const keys = JSON.parse(preservedKeysRaw) as unknown;
                if (Array.isArray(keys)) {
                    for (const key of keys) {
                        if (typeof key !== 'string' || !key) continue;
                        const value = localStorage.getItem(key);
                        if (value !== null) {
                            preservedLocalStorageEntries.push([key, value]);
                        }
                    }
                }
            } catch {
                // Ignore malformed test key preservation payload.
            }
        }
        const restoredFromSavedState = sessionStorage.getItem('android_test_restored_from_saved_state') === '1';
        const launchContextMode = sessionStorage.getItem('android_test_launch_context_mode') || 'global';
        const preservedUiSnapshot = preserveSnapshots
            ? localStorage.getItem('android_ui_session_snapshot_v1')
            : null;
        const preservedNavSnapshot = preserveSnapshots
            ? localStorage.getItem('android_nav_session_snapshot_v1')
            : null;
        const preservedLastAppView = preserveSnapshots
            ? localStorage.getItem('last_app_view')
            : null;
        localStorage.clear();
        sessionStorage.clear();
        if (preservedLayout) {
            sessionStorage.setItem('android_test_streaming_layout', preservedLayout);
            localStorage.setItem('android_streaming_multi_source_layout', preservedLayout);
        }
        if (preservedUiSnapshot !== null) {
            localStorage.setItem('android_ui_session_snapshot_v1', preservedUiSnapshot);
        }
        if (preservedNavSnapshot !== null) {
            localStorage.setItem('android_nav_session_snapshot_v1', preservedNavSnapshot);
        }
        if (preservedLastAppView !== null) {
            localStorage.setItem('last_app_view', preservedLastAppView);
        }
        for (const [key, value] of preservedLocalStorageEntries) {
            localStorage.setItem(key, value);
        }
        if (restoredFromSavedState && launchContextMode === 'global') {
            (window as unknown as { __foliaAndroidLaunchContext?: unknown }).__foliaAndroidLaunchContext = {
                restoredFromSavedState: true,
                immersiveRequested: false,
                lightSystemBarsRequested: payload.daylight,
            };
        }

        localStorage.setItem('library_suite_prompt_seen', 'true');
        localStorage.setItem('folia_app_language', payload.language);
        localStorage.setItem('open_player_on_launch', payload.openPlayerOnLaunch ? 'true' : 'false');
        localStorage.setItem('static_mode', 'false');
        localStorage.setItem('lattice_auto_focus_on_song_change', 'true');
        localStorage.setItem('default_theme_daylight', payload.daylight ? 'true' : 'false');
        localStorage.setItem('follow_system_theme', 'false');
        localStorage.setItem(payload.guideKey, payload.version);

        if (payload.neteaseSignedIn) {
            localStorage.setItem('online_provider:netease:cookie', 'MUSIC_U=android_spec_mock_session');
            localStorage.setItem('netease_cookie', 'MUSIC_U=android_spec_mock_session');
        }
        if (payload.seededSettingsLastSection) {
            localStorage.setItem('folia_settings_last_section', payload.seededSettingsLastSection);
        }

        const previewAuth: Record<string, { cookie: string; updatedAt: number }> = {};
        if (payload.bandcampSignedIn) {
            previewAuth.bandcamp = { cookie: 'identity=android_spec_bc_session', updatedAt: Date.now() };
        }
        if (payload.soundcloudSignedIn) {
            previewAuth.soundcloud = { cookie: 'oauth_token=2-android-spec-sc-token', updatedAt: Date.now() };
        }
        if (Object.keys(previewAuth).length > 0) {
            sessionStorage.setItem('folia_preview_source_auth', JSON.stringify(previewAuth));
        }

        if (payload.initialFold) {
            const applyFoldToRoot = (fold: AndroidFoldPostureState): boolean => {
                const root = document.documentElement;
                if (!root) return false;
                root.style.setProperty('--android-fold-left', `${fold.left}px`);
                root.style.setProperty('--android-fold-top', `${fold.top}px`);
                root.style.setProperty('--android-fold-right', `${fold.right}px`);
                root.style.setProperty('--android-fold-bottom', `${fold.bottom}px`);
                root.style.setProperty('--android-fold-width', `${fold.width}px`);
                root.style.setProperty('--android-fold-height', `${fold.height}px`);
                root.setAttribute('data-android-fold-posture', fold.posture);
                root.setAttribute('data-android-fold-orientation', fold.orientation);
                root.setAttribute('data-android-fold-separating', fold.isSeparating ? 'true' : 'false');
                return true;
            };
            if (!applyFoldToRoot(payload.initialFold)) {
                const observer = new MutationObserver(() => {
                    if (payload.initialFold && applyFoldToRoot(payload.initialFold)) {
                        observer.disconnect();
                    }
                });
                observer.observe(document, { childList: true });
            }
        }

        if (payload.nativeCfg.enabled) {
            const calls: Array<{ method: string; args: unknown[] }> = [];
            const listenersByEvent = new Map<string, Set<(eventPayload: unknown) => void>>();
            const applyInsets = (top: number, right: number, bottom: number, left: number, immersive: boolean) => {
                const root = document.documentElement;
                root.style.setProperty('--android-safe-top', `${top}px`);
                root.style.setProperty('--android-safe-right', `${right}px`);
                root.style.setProperty('--android-safe-bottom', `${bottom}px`);
                root.style.setProperty('--android-safe-left', `${left}px`);
                root.setAttribute('data-android-immersive', immersive ? 'true' : 'false');
                window.dispatchEvent(new CustomEvent('folia-android-insets-changed', {
                    detail: {
                        top,
                        right,
                        bottom,
                        left,
                        immersive,
                        statusBarVisible: !immersive,
                        navigationBarVisible: !immersive,
                    },
                }));
            };

            const plugin: Record<string, unknown> = {
                getSafeAreaInsets: () => {
                    calls.push({ method: 'getSafeAreaInsets', args: [] });
                    return Promise.resolve({
                        top: payload.nativeCfg.safeTop,
                        right: payload.nativeCfg.safeRight,
                        bottom: payload.nativeCfg.safeBottom,
                        left: payload.nativeCfg.safeLeft,
                        immersive: false,
                        statusBarVisible: true,
                        navigationBarVisible: true,
                    });
                },
                getLaunchContext: () => {
                    calls.push({ method: 'getLaunchContext', args: [] });
                    return Promise.resolve({
                        restoredFromSavedState,
                        immersiveRequested: false,
                        lightSystemBarsRequested: payload.daylight,
                    });
                },
                getImmersiveMode: () => {
                    calls.push({ method: 'getImmersiveMode', args: [] });
                    return Promise.resolve({
                        immersive: false,
                        statusBarVisible: true,
                        navigationBarVisible: true,
                    });
                },
                setImmersiveMode: (args?: { enabled?: boolean }) => {
                    calls.push({ method: 'setImmersiveMode', args: args !== undefined ? [args] : [] });
                    const enabled = Boolean(args?.enabled);
                    const nextTop = enabled ? payload.nativeCfg.immersiveCutoutTop : payload.nativeCfg.safeTop;
                    const nextBottom = enabled ? 0 : payload.nativeCfg.safeBottom;
                    applyInsets(nextTop, payload.nativeCfg.safeRight, nextBottom, payload.nativeCfg.safeLeft, enabled);
                    return Promise.resolve({
                        top: nextTop,
                        right: payload.nativeCfg.safeRight,
                        bottom: nextBottom,
                        left: payload.nativeCfg.safeLeft,
                        immersive: enabled,
                        statusBarVisible: !enabled,
                        navigationBarVisible: !enabled,
                    });
                },
                setGestureExclusionRects: (args?: { rects?: AndroidGestureExclusionRect[] }) => {
                    const clonedRects = Array.isArray(args?.rects)
                        ? args.rects.map(rect => ({ ...rect }))
                        : [];
                    calls.push({ method: 'setGestureExclusionRects', args: [{ rects: clonedRects }] });
                    return Promise.resolve();
                },
                updateMediaState: (...args: unknown[]) => {
                    calls.push({ method: 'updateMediaState', args });
                    return Promise.resolve();
                },
                clearMediaState: () => {
                    calls.push({ method: 'clearMediaState', args: [] });
                    return Promise.resolve();
                },
                moveTaskToBack: () => {
                    calls.push({ method: 'moveTaskToBack', args: [] });
                    return Promise.resolve();
                },
                setBackInterceptionEnabled: (args?: { enabled?: boolean }) => {
                    calls.push({ method: 'setBackInterceptionEnabled', args: [{ enabled: Boolean(args?.enabled) }] });
                    return Promise.resolve();
                },
                setSleepTimer: (args?: AndroidSetSleepTimerOptions) => {
                    calls.push({
                        method: 'setSleepTimer',
                        args: [{
                            deadlineMs: typeof args?.deadlineMs === 'number' ? args.deadlineMs : 0,
                            token: typeof args?.token === 'string' ? args.token : '',
                        }],
                    });
                    return Promise.resolve();
                },
                cancelSleepTimer: () => {
                    calls.push({ method: 'cancelSleepTimer', args: [] });
                    return Promise.resolve();
                },
                setKeepScreenOn: (...args: unknown[]) => {
                    calls.push({ method: 'setKeepScreenOn', args });
                    return Promise.resolve();
                },
                setSystemBarAppearance: (...args: unknown[]) => {
                    calls.push({ method: 'setSystemBarAppearance', args });
                    return Promise.resolve();
                },
                addListener: (eventName: string, listener: (eventPayload: unknown) => void) => {
                    let set = listenersByEvent.get(eventName);
                    if (!set) {
                        set = new Set();
                        listenersByEvent.set(eventName, set);
                    }
                    set.add(listener);
                    return Promise.resolve({
                        remove: () => {
                            const current = listenersByEvent.get(eventName);
                            if (current) {
                                current.delete(listener);
                                if (current.size === 0) {
                                    listenersByEvent.delete(eventName);
                                }
                            }
                            return Promise.resolve();
                        },
                    });
                },
            };

            const emitNativeEvent = (eventName: string, eventPayload: unknown): number => {
                const listeners = listenersByEvent.get(eventName);
                if (!listeners || listeners.size === 0) return 0;
                const snapshot = Array.from(listeners);
                for (const listener of snapshot) {
                    listener(eventPayload);
                }
                return snapshot.length;
            };
            const getNativeListenerCount = (eventName: string): number => (
                listenersByEvent.get(eventName)?.size ?? 0
            );

            (window as unknown as { __foliaNativeCalls?: unknown }).__foliaNativeCalls = calls;
            (window as unknown as { __foliaEmitNativeEvent?: typeof emitNativeEvent }).__foliaEmitNativeEvent = emitNativeEvent;
            (window as unknown as { __foliaGetNativeListenerCount?: typeof getNativeListenerCount }).__foliaGetNativeListenerCount = getNativeListenerCount;
            (window as unknown as { Capacitor?: unknown }).Capacitor = {
                isNativePlatform: () => true,
                getPlatform: () => 'android',
                Plugins: { FoliaAndroid: plugin },
            };
        }
    }, {
        version: APP_VERSION,
        guideKey: GUIDE_VERSION_STORAGE_KEY,
        language: options.language ?? 'zh-CN',
        daylight: Boolean(options.daylight),
        openPlayerOnLaunch: Boolean(options.openPlayerOnLaunch),
        neteaseSignedIn: options.neteaseSignedIn ?? true,
        bandcampSignedIn: options.bandcampSignedIn ?? false,
        soundcloudSignedIn: options.soundcloudSignedIn ?? false,
        seededSettingsLastSection: options.seededSettingsLastSection ?? '',
        nativeCfg,
        initialFold,
    });
}

/**
 * Installs offline Playwright route stubs for NetEase, Bandcamp, SoundCloud, lyric/cover proxy,
 * synthetic SVG covers, and synthetic WAV audio. Guarantees zero external network calls.
 */
export async function installAndroidSourceRoutes(page: Page, options: AndroidSourceRoutesOptions = {}): Promise<void> {
    let bandcampAuthed = options.bandcampSignedIn ?? false;
    let soundcloudAuthed = options.soundcloudSignedIn ?? false;
    const feedQueueMode = Boolean(options.feedQueueMode);

    await page.route('**/__android_test_cover__/**', route => {
        const name = route.request().url().split('/').pop() ?? 'ne_0.svg';
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: buildSyntheticCoverSvg(name),
        });
    });

    await page.route('**/api/lyric-proxy**', route => {
        const target = new URL(route.request().url()).searchParams.get('url') ?? 'bc_0';
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: buildSyntheticCoverSvg(target),
        });
    });

    await page.route('**/__android_test_audio__/**', route => route.fulfill({
        status: 200,
        contentType: 'audio/wav',
        headers: {
            'access-control-allow-origin': '*',
            'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
            'accept-ranges': 'bytes',
        },
        body: getSilentWavBuffer(),
    }));

    await page.route('https://*.bcbits.com/**', route => {
        const reqUrl = route.request().url();
        if (reqUrl.includes('__android_test_audio__')) {
            return route.fulfill({
                status: 200,
                contentType: 'audio/wav',
                headers: {
                    'access-control-allow-origin': '*',
                    'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
                    'accept-ranges': 'bytes',
                },
                body: getSilentWavBuffer(),
            });
        }
        return route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: buildSyntheticCoverSvg('bc_0'),
        });
    });

    await page.route('https://*.sndcdn.com/**', route => route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: buildSyntheticCoverSvg(route.request().url()),
    }));

    await page.route('**/__folia_source_api/netease/**', route => {
        const url = new URL(route.request().url());
        const origin = url.origin;
        const ep = url.pathname.replace(/^\/__folia_source_api\/netease/, '');
        const ne = createNeteaseFixtures(origin);
        const json = (body: unknown) => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(body),
        });

        if (ep === '/login/status') {
            return json({
                code: 200,
                data: {
                    code: 200,
                    account: { id: 99001 },
                    profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${origin}/__android_test_cover__/ne_0.svg` },
                },
            });
        }
        if (ep === '/user/account') {
            return json({
                code: 200,
                account: { id: 99001 },
                profile: { userId: 99001, nickname: 'Folia 听友', avatarUrl: `${origin}/__android_test_cover__/ne_0.svg` },
            });
        }
        if (ep === '/user/playlist') {
            return json({ code: 200, more: false, playlist: ne.playlists });
        }
        if (ep === '/playlist/track/all') {
            return json({ code: 200, songs: ne.tracks, privileges: ne.tracks.map(t => t.privilege) });
        }
        if (ep === '/playlist/detail') {
            const id = Number(url.searchParams.get('id') || '88001');
            const playlist = ne.playlists.find(item => item.id === id) ?? ne.playlists[0];
            return json({ code: 200, playlist: { ...playlist, tracks: ne.tracks } });
        }
        if (ep === '/album/sublist') {
            return json({ code: 200, data: ne.albums, count: ne.albums.length });
        }
        if (ep === '/album') {
            const id = Number(url.searchParams.get('id') || '77001');
            const album = ne.albums.find(item => item.id === id) ?? ne.albums[0];
            return json({
                code: 200,
                album: { ...album, description: '一张安静的专辑。', publishTime: 1700000000000 },
                songs: ne.tracks,
                privileges: ne.tracks.map(t => t.privilege),
            });
        }
        if (ep === '/recommend/resource') {
            return json({ code: 200, recommend: ne.recommended });
        }
        if (ep === '/recommend/songs') {
            return json({ code: 200, data: { dailySongs: ne.tracks, recommendReasons: [] } });
        }
        if (ep === '/likelist') {
            return json({ code: 200, ids: [2001, 2002] });
        }
        if (ep === '/cloudsearch') {
            const type = Number(url.searchParams.get('type') || '1');
            if (type === 10) {
                return json({ code: 200, result: { albums: ne.albums, albumCount: ne.albums.length } });
            }
            if (type === 1000) {
                return json({ code: 200, result: { playlists: ne.playlists, playlistCount: ne.playlists.length } });
            }
            return json({ code: 200, result: { songs: ne.tracks, songCount: ne.tracks.length } });
        }
        if (ep === '/song/url/v1') {
            const id = Number(url.searchParams.get('id') || '2001');
            return json({
                code: 200,
                data: [{ id, url: `${origin}/__android_test_audio__/${id}.wav`, code: 200, level: 'exhigh' }],
            });
        }
        if (ep === '/lyric' || ep === '/lyric/new') {
            const lines = ['月光落在琴键上', '风从窗外经过', '我把灯调暗一点', '让夜晚慢慢说话', '那些没寄出的信', '都折成了纸飞机']
                .map((text, index) => ({ time: 1500 + index * 3200, text }));
            const lyric = lines
                .map(line => `[00:${String(Math.floor(line.time / 1000)).padStart(2, '0')}.${String(line.time % 1000).padStart(3, '0')}]${line.text}`)
                .join('\n');
            return json({ code: 200, lrc: { version: 1, lyric }, tlyric: { version: 1, lyric: '' } });
        }
        return json({ code: 200, data: [] });
    });

    await page.route('**/__folia_source_proxy/bandcamp', async route => {
        const origin = new URL(route.request().url()).origin;
        const bc = createBandcampFixtures(origin);
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
        if (body?.hasPreviewAuth) bandcampAuthed = true;

        if (targetUrl.includes('/api/fan/2/collection_summary')) {
            if (!bandcampAuthed) {
                return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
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
                            item_art_url: `${origin}/__android_test_cover__/bc_0.svg`,
                            num_streamable_tracks: 4,
                        },
                        {
                            tralbum_id: 55003,
                            tralbum_type: 'a',
                            band_id: 9003,
                            band_name: 'Kino Polar',
                            item_title: 'Slow Tramways',
                            item_url: 'https://kinopolar.bandcamp.com/album/slow-tramways',
                            item_art_url: `${origin}/__android_test_cover__/bc_2.svg`,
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
                            item_art_url: `${origin}/__android_test_cover__/bc_1.svg`,
                            num_streamable_tracks: 1,
                        },
                    ],
                }),
            });
        }
        if (targetUrl.includes('/foliafan/feed')) {
            return route.fulfill({ status: 200, contentType: 'text/html', body: bc.feedHtml });
        }
        if (targetUrl.includes('/api/discover/1/discover_web')) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(bc.discoverJson) });
        }
        if (targetUrl.includes('/album/midnight-tram')) {
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<html><body><script data-tralbum="${encodeHtmlAttr(bc.midnightTramTralbum)}"></script></body></html>`,
            });
        }
        if (targetUrl.includes('/album/glass-harbor') || targetUrl.includes('/track/autumn-static') || targetUrl.includes('/album/slow-tramways')) {
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<html><body><script data-tralbum="${encodeHtmlAttr(bc.albumTralbum)}"></script></body></html>`,
            });
        }
        if (targetUrl.includes('/search?')) {
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<html><body><ul class="result-items">
                    <li class="searchresult data-search">
                        <div class="art"><img src="${origin}/__android_test_cover__/bc_0.svg" /></div>
                        <div class="result-info">
                            <div class="itemtype">TRACK</div>
                            <div class="heading"><a href="https://midnightlabel.bandcamp.com/track/harbor-lights?search_item_id=66001">Harbor Lights (Bandcamp)</a></div>
                            <div class="subhead">from Glass Harbor by Clara Vance</div>
                        </div>
                    </li>
                    <li class="searchresult data-search">
                        <div class="art"><img src="${origin}/__android_test_cover__/bc_0.svg" /></div>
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
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[],"more_available":false}' });
    });

    await page.route('**/__folia_source_proxy/soundcloud', async route => {
        const origin = new URL(route.request().url()).origin;
        const sc = createSoundCloudFixtures(origin);
        const body = route.request().postDataJSON() as { url?: string; hasPreviewAuth?: boolean };
        const targetUrl = String(body?.url ?? '');
        if (body?.hasPreviewAuth) soundcloudAuthed = true;
        const json = (payload: unknown) => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(payload),
        });

        if (targetUrl === 'https://soundcloud.com/' || targetUrl === 'https://soundcloud.com') {
            return route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: '<html><body><script src="https://a-v2.sndcdn.com/assets/49-spec.js"></script></body></html>',
            });
        }
        if (targetUrl.includes('a-v2.sndcdn.com/assets/49-spec.js')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/javascript',
                body: 'window.__sc={client_id:"SpecRuntimeClientId1234567890ab"};',
            });
        }
        if (targetUrl.includes('/me/library/all')) {
            if (!soundcloudAuthed) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            if (feedQueueMode) return json({ collection: [] });
            return json({
                collection: [
                    ...sc.playlists.map(playlist => ({ type: 'playlist', playlist })),
                    ...sc.albums.map(playlist => ({ type: 'playlist-like', playlist })),
                ],
            });
        }
        if (/\/me(?:\?|$)/.test(targetUrl)) {
            if (!soundcloudAuthed) return route.fulfill({ status: 401, contentType: 'application/json', body: '{}' });
            return json({
                id: 8801,
                username: 'FoliaSC',
                full_name: 'Folia SC',
                avatar_url: `${origin}/__android_test_cover__/sc_0.svg`,
                likes_count: sc.tracks.length,
                playlist_count: sc.playlists.length,
            });
        }
        if (targetUrl.includes('/track_likes')) {
            return json({
                collection: sc.tracks.map(track => ({ created_at: '2026-12-08T00:00:00Z', track })),
                next_href: null,
            });
        }
        if (targetUrl.includes('/playlists/95001')) return json(sc.playlists[0]);
        if (targetUrl.includes('/playlists/95002')) return json(sc.playlists[1]);
        if (targetUrl.includes('/playlists/96001')) return json(sc.albums[0]);
        if (targetUrl.includes('/playlists/96002')) return json(sc.albums[1]);
        if (targetUrl.includes('/tracks?ids=')) {
            const parsed = new URL(targetUrl);
            const ids = (parsed.searchParams.get('ids') ?? '').split(',');
            return json(sc.tracks.filter(track => ids.includes(String(track.id))));
        }
        if (targetUrl.includes('/media/')) {
            return json({ url: 'https://api-v2.soundcloud.com/__android_test_audio__/soundcloud.mp3' });
        }
        if (targetUrl.includes('/stream')) {
            if (feedQueueMode) {
                return json({
                    collection: sc.tracks.map(track => ({ type: 'track', user: track.user, track })),
                    next_href: null,
                });
            }
            return json({
                collection: [
                    { type: 'track-repost', user: { id: 901, username: 'Kuro Dubs' }, track: sc.tracks[0] },
                    { type: 'playlist', user: { id: 901, username: 'Kuro Dubs' }, playlist: sc.albums[0] },
                    { type: 'track', user: { id: 903, username: 'Mizu Tape' }, track: sc.tracks[2] },
                ],
                next_href: null,
            });
        }
        if (targetUrl.includes('/mixed-selections')) {
            if (feedQueueMode) return json({ collection: [], next_href: null });
            return json({
                collection: [{
                    id: 'daily-mix',
                    title: 'SoundCloud Mixes',
                    items: { collection: [sc.playlists[0], sc.playlists[1]] },
                }],
            });
        }
        if (targetUrl.includes('/charts')) {
            return json({
                collection: sc.tracks.map(track => ({ track, score: 100 })),
                next_href: null,
            });
        }
        if (targetUrl.includes('/search/tracks')) {
            return json({ collection: sc.tracks, total_results: sc.tracks.length, next_href: null });
        }
        if (targetUrl.includes('/search/albums')) {
            return json({ collection: sc.albums, total_results: sc.albums.length, next_href: null });
        }
        if (targetUrl.includes('/search/playlists')) {
            return json({ collection: sc.playlists, total_results: sc.playlists.length, next_href: null });
        }
        return json({ collection: [] });
    });

    // Offline guardrail: intercept any unexpected external requests to real music provider domains.
    await page.route(/^https:\/\/(?:[^/]+\.)?(?:163\.com|bandcamp\.com|soundcloud\.com)\//, route => {
        if (route.request().url().includes('__android_test_audio__')) {
            return route.fulfill({
                status: 200,
                contentType: 'audio/wav',
                headers: {
                    'access-control-allow-origin': '*',
                    'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges',
                    'accept-ranges': 'bytes',
                },
                body: getSilentWavBuffer(),
            });
        }
        return route.abort('blockedbyclient');
    });
}

/** Sets up base state + offline routes in one call. */
export async function setupAndroidSession(
    page: Page,
    options: AndroidBaseStateOptions & AndroidSourceRoutesOptions = {},
): Promise<void> {
    await installAndroidBaseState(page, options);
    await installAndroidSourceRoutes(page, options);
}

/** Navigates to root and waits for the Android home surface and at least one collection card. */
export async function waitForAndroidHome(page: Page, options: { waitForCard?: boolean } = {}): Promise<void> {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.getByTestId('android-home-surface').waitFor({ state: 'visible', timeout: 30_000 });
    if (options.waitForCard !== false) {
        await page.getByTestId('android-collection-card').first().waitFor({ state: 'visible', timeout: 30_000 });
    }
}

/** Updates `--android-safe-*` CSS variables and emits the native insets-changed event. */
export async function applySafeInsets(
    page: Page,
    insets: { top?: number; right?: number; bottom?: number; left?: number },
): Promise<void> {
    const top = insets.top ?? 0;
    const right = insets.right ?? 0;
    const bottom = insets.bottom ?? 0;
    const left = insets.left ?? 0;
    await page.evaluate(([t, r, b, l]) => {
        const root = document.documentElement;
        root.style.setProperty('--android-safe-top', `${t}px`);
        root.style.setProperty('--android-safe-right', `${r}px`);
        root.style.setProperty('--android-safe-bottom', `${b}px`);
        root.style.setProperty('--android-safe-left', `${l}px`);
        window.dispatchEvent(new CustomEvent('folia-android-insets-changed', {
            detail: { top: t, right: r, bottom: b, left: l, immersive: false, statusBarVisible: true, navigationBarVisible: true },
        }));
    }, [top, right, bottom, left] as const);
    await expect.poll(async () => page.evaluate(([t, r, b, l]) => {
        const root = document.documentElement;
        return root.style.getPropertyValue('--android-safe-top') === `${t}px`
            && root.style.getPropertyValue('--android-safe-right') === `${r}px`
            && root.style.getPropertyValue('--android-safe-bottom') === `${b}px`
            && root.style.getPropertyValue('--android-safe-left') === `${l}px`;
    }, [top, right, bottom, left] as const), { timeout: 5_000 }).toBe(true);
    await waitForAnimationFrames(page, 2);
}

/** Dispatches the Android hardware/gesture Back event (`folia-android-back`) on window. */
export async function dispatchAndroidBack(page: Page): Promise<void> {
    await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('folia-android-back'));
    });
}

/**
 * Synchronizes foldable posture DOM attributes and `--android-fold-*` CSS variables on
 * `document.documentElement` and dispatches `folia-android-fold-posture-changed`.
 */
export async function applyFoldPosture(
    page: Page,
    posture: Partial<AndroidFoldPostureState>,
): Promise<AndroidFoldPostureState> {
    const snapshot = resolveFoldPostureSnapshot(posture);
    await page.evaluate((fold: AndroidFoldPostureState) => {
        const root = document.documentElement;
        root.style.setProperty('--android-fold-left', `${fold.left}px`);
        root.style.setProperty('--android-fold-top', `${fold.top}px`);
        root.style.setProperty('--android-fold-right', `${fold.right}px`);
        root.style.setProperty('--android-fold-bottom', `${fold.bottom}px`);
        root.style.setProperty('--android-fold-width', `${fold.width}px`);
        root.style.setProperty('--android-fold-height', `${fold.height}px`);
        root.setAttribute('data-android-fold-posture', fold.posture);
        root.setAttribute('data-android-fold-orientation', fold.orientation);
        root.setAttribute('data-android-fold-separating', fold.isSeparating ? 'true' : 'false');
        window.dispatchEvent(new CustomEvent('folia-android-fold-posture-changed', {
            detail: fold,
        }));
    }, snapshot);
    await expect.poll(async () => page.evaluate((fold: AndroidFoldPostureState) => {
        const root = document.documentElement;
        return root.getAttribute('data-android-fold-posture') === fold.posture
            && root.getAttribute('data-android-fold-orientation') === fold.orientation
            && root.getAttribute('data-android-fold-separating') === (fold.isSeparating ? 'true' : 'false')
            && root.style.getPropertyValue('--android-fold-width') === `${fold.width}px`
            && root.style.getPropertyValue('--android-fold-height') === `${fold.height}px`;
    }, snapshot), { timeout: 5_000 }).toBe(true);
    await waitForAnimationFrames(page, 2);
    return snapshot;
}

/** Dispatches `folia-android-gesture-exclusion-resync` to force a fresh gesture exclusion report. */
export async function dispatchGestureExclusionResync(page: Page): Promise<void> {
    await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('folia-android-gesture-exclusion-resync'));
    });
}

/** Reads recorded mocked `FoliaAndroid` native plugin calls from `window.__foliaNativeCalls`. */
export async function getNativeCalls(page: Page, method?: string): Promise<AndroidNativeCall[]> {
    return page.evaluate((filterMethod?: string) => {
        const calls = (window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls ?? [];
        return filterMethod ? calls.filter(call => call.method === filterMethod) : calls.slice();
    }, method);
}

/** Clears all recorded mocked `FoliaAndroid` native plugin calls in `window.__foliaNativeCalls`. */
export async function clearNativeCalls(page: Page): Promise<void> {
    await page.evaluate(() => {
        const calls = (window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls;
        if (Array.isArray(calls)) {
            calls.length = 0;
        }
    });
}

/** Returns every recorded `setGestureExclusionRects` rect list snapshot in chronological order. */
export async function getGestureExclusionRectCalls(page: Page): Promise<AndroidGestureExclusionRect[][]> {
    return page.evaluate(() => {
        const calls = (window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls ?? [];
        return calls
            .filter(call => call.method === 'setGestureExclusionRects')
            .map(call => {
                const payload = call.args[0] as { rects?: AndroidGestureExclusionRect[] } | undefined;
                return Array.isArray(payload?.rects) ? payload.rects.map(rect => ({ ...rect })) : [];
            });
    });
}

/** Returns the latest recorded `setGestureExclusionRects` rect snapshot, or `null` if none yet. */
export async function getLatestGestureExclusionRects(page: Page): Promise<AndroidGestureExclusionRect[] | null> {
    const snapshots = await getGestureExclusionRectCalls(page);
    return snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
}

/** Returns every recorded `setBackInterceptionEnabled` boolean value in chronological order. */
export async function getBackInterceptionCalls(page: Page): Promise<boolean[]> {
    return page.evaluate(() => {
        const calls = (window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls ?? [];
        return calls
            .filter(call => call.method === 'setBackInterceptionEnabled')
            .map(call => Boolean((call.args[0] as { enabled?: boolean } | undefined)?.enabled));
    });
}

/** Returns the latest recorded `setBackInterceptionEnabled` state, or `null` if none yet. */
export async function getLatestBackInterceptionEnabled(page: Page): Promise<boolean | null> {
    const snapshots = await getBackInterceptionCalls(page);
    return snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
}

/** Returns every recorded `setImmersiveMode` boolean value in chronological order. */
export async function getImmersiveModeCalls(page: Page): Promise<boolean[]> {
    return page.evaluate(() => {
        const calls = (window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls ?? [];
        return calls
            .filter(call => call.method === 'setImmersiveMode')
            .map(call => Boolean((call.args[0] as { enabled?: boolean } | undefined)?.enabled));
    });
}

/** Returns the latest recorded `setImmersiveMode` state, or `null` if none yet. */
export async function getLatestImmersiveModeEnabled(page: Page): Promise<boolean | null> {
    const snapshots = await getImmersiveModeCalls(page);
    return snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
}

/** Returns every recorded `setSystemBarAppearance` call payload in chronological order. */
export async function getSystemBarAppearanceCalls(page: Page): Promise<Array<{ light: boolean; immersive?: boolean }>> {
    return page.evaluate(() => {
        const calls = (window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls ?? [];
        return calls
            .filter(call => call.method === 'setSystemBarAppearance')
            .map(call => {
                const payload = call.args[0] as { light?: boolean; immersive?: boolean } | undefined;
                return {
                    light: Boolean(payload?.light),
                    ...(typeof payload?.immersive === 'boolean' ? { immersive: payload.immersive } : {}),
                };
            });
    });
}

/** Returns the latest recorded `setSystemBarAppearance` payload, or `null` if none yet. */
export async function getLatestSystemBarAppearance(page: Page): Promise<{ light: boolean; immersive?: boolean } | null> {
    const snapshots = await getSystemBarAppearanceCalls(page);
    return snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
}

/** Returns recorded `setSleepTimer` schedules and `cancelSleepTimer` invocation count. */
export async function getSleepTimerCalls(page: Page): Promise<{
    scheduled: AndroidSetSleepTimerOptions[];
    cancelCount: number;
}> {
    return page.evaluate(() => {
        const calls = (window as unknown as { __foliaNativeCalls?: AndroidNativeCall[] }).__foliaNativeCalls ?? [];
        const scheduled: AndroidSetSleepTimerOptions[] = [];
        let cancelCount = 0;
        for (const call of calls) {
            if (call.method === 'setSleepTimer') {
                const payload = call.args[0] as Partial<AndroidSetSleepTimerOptions> | undefined;
                scheduled.push({
                    deadlineMs: typeof payload?.deadlineMs === 'number' ? payload.deadlineMs : 0,
                    token: typeof payload?.token === 'string' ? payload.token : '',
                });
            } else if (call.method === 'cancelSleepTimer') {
                cancelCount += 1;
            }
        }
        return { scheduled, cancelCount };
    });
}

/** Returns the latest recorded `setSleepTimer` payload, or `null` if none yet. */
export async function getLatestScheduledSleepTimer(page: Page): Promise<AndroidSetSleepTimerOptions | null> {
    const { scheduled } = await getSleepTimerCalls(page);
    return scheduled.length > 0 ? scheduled[scheduled.length - 1] : null;
}

/** Emits a mocked native plugin event to all currently registered `FoliaAndroid.addListener` callbacks. */
export async function emitNativePluginEvent(page: Page, eventName: string, payload: unknown): Promise<number> {
    return page.evaluate(([name, detail]) => {
        const emitter = (window as unknown as {
            __foliaEmitNativeEvent?: (event: string, data: unknown) => number;
        }).__foliaEmitNativeEvent;
        return typeof emitter === 'function' ? emitter(name, detail) : 0;
    }, [eventName, payload] as const);
}

/** Dispatches a mocked native `sleepTimerExpired` plugin event with the specified token and timestamps. */
export async function emitNativeSleepTimerExpired(
    page: Page,
    event: AndroidSleepTimerExpiredEvent,
): Promise<number> {
    return emitNativePluginEvent(page, 'sleepTimerExpired', event);
}

/** Returns the number of active `FoliaAndroid.addListener` registrations for a given event name. */
export async function getNativeListenerCount(page: Page, eventName: string): Promise<number> {
    return page.evaluate((name: string) => {
        const reader = (window as unknown as {
            __foliaGetNativeListenerCount?: (event: string) => number;
        }).__foliaGetNativeListenerCount;
        return typeof reader === 'function' ? reader(name) : 0;
    }, eventName);
}

/** Wakes the player HUD idle timer via a touch pointermove event and waits for interactive HUD readiness. */
export async function wakePlayerHud(page: Page): Promise<void> {
    await expect.poll(async () => page.evaluate(() => {
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'touch', clientX: 4, clientY: 4 }));
        const backBtn = document.querySelector<HTMLElement>('[data-testid="android-player-back"]');
        if (backBtn) {
            const style = getComputedStyle(backBtn);
            return !backBtn.hasAttribute('inert') && style.pointerEvents !== 'none' && Number(style.opacity) > 0.5;
        }
        const trackInfo = document.querySelector<HTMLElement>('[data-testid="android-fullscreen-track-info"]');
        if (trackInfo) {
            return trackInfo.getAttribute('data-hud-hidden') === 'false';
        }
        return true;
    }), { timeout: 5_000 }).toBe(true);
    await waitForAnimationFrames(page, 2);
}

/** Keeps the player HUD awake while waiting for pointer-events and performing a real click. */
export async function wakePlayerHudAndClick(page: Page, target: Locator, timeout = 15_000): Promise<void> {
    const deadline = Date.now() + timeout;
    await target.waitFor({ state: 'visible', timeout });
    const keepAliveId = await page.evaluate((maxDurationMs) => {
        const stopAt = Date.now() + maxDurationMs;
        const wake = () => window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'touch' }));
        wake();
        const timer = window.setInterval(() => {
            if (Date.now() >= stopAt) {
                window.clearInterval(timer);
                return;
            }
            wake();
        }, 900);
        return timer;
    }, timeout + 1000);

    try {
        let lastError: unknown;
        while (Date.now() < deadline) {
            const remaining = Math.max(1000, deadline - Date.now());
            try {
                await expect.poll(
                    async () => target.evaluate(element => getComputedStyle(element).pointerEvents !== 'none'),
                    { timeout: Math.min(5_000, remaining) },
                ).toBe(true);
                await target.click({ timeout: Math.min(8_000, remaining) });
                return;
            } catch (error) {
                lastError = error;
                await waitForAnimationFrames(page, 2);
            }
        }
        throw lastError instanceof Error ? lastError : new Error('Timed out waiting to click player HUD control');
    } finally {
        await page.evaluate((timer) => window.clearInterval(timer), keepAliveId).catch(() => undefined);
    }
}

/** Ensures the target provider accordion is expanded in the streaming sections list. */
export async function ensureAccordionExpanded(page: Page, providerId: string): Promise<void> {
    const header = page.getByTestId(`android-accordion-header-${providerId}`);
    await header.waitFor({ state: 'visible', timeout: 25_000 });
    if ((await header.getAttribute('aria-expanded')) !== 'true') {
        await header.click();
    }
    await expect(header).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Arms one-shot snapshot preservation and optional `savedInstanceState` recreation flags in
 * `sessionStorage` so the immediately following `page.reload()` simulates Android Activity recreation
 * (or a cold start that inspects stale snapshots).
 */
export async function armAndroidActivityRecreation(
    page: Page,
    options: {
        restoredFromSavedState?: boolean;
        preserveSnapshots?: boolean;
        launchContextMode?: 'global' | 'plugin';
    } = {},
): Promise<void> {
    const restored = options.restoredFromSavedState ?? true;
    const preserve = options.preserveSnapshots ?? true;
    const mode = options.launchContextMode ?? 'global';
    await page.evaluate(([isRestored, shouldPreserve, contextMode]) => {
        if (shouldPreserve) {
            sessionStorage.setItem('android_test_preserve_snapshots', '1');
        } else {
            sessionStorage.removeItem('android_test_preserve_snapshots');
        }
        if (isRestored) {
            sessionStorage.setItem('android_test_restored_from_saved_state', '1');
        } else {
            sessionStorage.removeItem('android_test_restored_from_saved_state');
        }
        sessionStorage.setItem('android_test_launch_context_mode', contextMode);
    }, [restored, preserve, mode] as const);
}

/**
 * Arms one-shot preservation of specific `localStorage` keys across the immediately following
 * `page.reload()` so persistence E2E tests can verify real storage hydration without altering
 * default session isolation for other tests.
 */
export async function preserveLocalStorageKeysOnNextReload(
    page: Page,
    keys: readonly string[],
): Promise<void> {
    await page.evaluate((targetKeys: readonly string[]) => {
        sessionStorage.setItem('android_test_preserve_local_storage_keys', JSON.stringify(targetKeys));
    }, keys);
}
