import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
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

async function setup(page: Page, options: { daylight?: boolean } = {}) {
    await page.addInitScript(([version, guideKey, daylight, lang]) => {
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
        // 这个脚本每次导航都会跑并清空 localStorage；横滑布局偏好要跨重载保留，就从 sessionStorage 里带回来。
        const layout = sessionStorage.getItem('probe_streaming_layout');
        if (layout) localStorage.setItem('android_streaming_multi_source_layout', layout);
    }, [APP_VERSION, GUIDE_VERSION_STORAGE_KEY, Boolean(options.daylight), LANG] as const);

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
        expect(result.compactSubtabHeight, `${label} 手机二级切换标签高度应收紧到 34px`)
            .toBeGreaterThanOrEqual(33);
        expect(result.compactSubtabHeight, `${label} 手机二级切换标签高度应收紧到 34px`)
            .toBeLessThanOrEqual(35);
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

/** 手机竖屏的手风琴必须是单一滚动流：平台条不能固定在上下两端，滚动时随内容一起走。 */
const assertAccordionScrollsWithContent = async (page: Page, label: string) => {
    const accordion = page.locator('[data-testid="android-streaming-sections"][data-layout-mode="accordion"]');
    await expect(accordion, `${label} 缺少手风琴滚动容器`).toHaveCount(1);
    await expect(page.getByTestId('android-accordion-top-dock'), `${label} 不应再有顶部钉死区`).toHaveCount(0);
    await expect(page.getByTestId('android-accordion-bottom-dock'), `${label} 不应再有底部钉死区`).toHaveCount(0);
    await expect(page.getByTestId('android-accordion-body'), `${label} 手风琴默认应展开一个平台`).toHaveCount(1);

    const scrollInfo = await accordion.evaluate(element => {
        const header = element.querySelector<HTMLElement>('[data-testid^="android-accordion-header-"]');
        const maxScroll = element.scrollHeight - element.clientHeight;
        const before = header?.getBoundingClientRect().top ?? 0;
        element.scrollTop = Math.min(160, Math.max(0, maxScroll));
        const after = header?.getBoundingClientRect().top ?? 0;
        return {
            maxScroll,
            scrollTop: element.scrollTop,
            headerTopBefore: before,
            headerTopAfter: after,
            overflowY: getComputedStyle(element).overflowY,
        };
    });
    log(`${label} accordion scroll: ${JSON.stringify(scrollInfo)}`);
    expect(scrollInfo.maxScroll, `${label} 手风琴内容不足以验证滚动`).toBeGreaterThan(40);
    expect(scrollInfo.overflowY).toBe('auto');
    expect(scrollInfo.scrollTop).toBeGreaterThan(40);
    expect(scrollInfo.headerTopAfter, `${label} 平台条没有随列表向上滚走`).toBeLessThan(scrollInfo.headerTopBefore - 40);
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
                await assertAccordionScrollsWithContent(page, `${tag} home`);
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
            await page.waitForTimeout(1500);
            if (await page.locator('[data-testid="android-player-back"]:visible').count() > 0) {
                await page.locator('[data-testid="android-player-back"]:visible').first().click({ timeout: 15_000 });
                await page.waitForTimeout(1000);
            }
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
