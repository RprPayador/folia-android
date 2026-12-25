// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AndroidGalleryCard } from '../../../src/components/android/AndroidGalleryCard';
import { settingsTokens } from '../../../src/components/modal/settings/kit/kitTheme';
import { registerCoverUrlRule } from '../../../src/utils/coverUrl';

// test/unit/android/touchLibraryGallery.test.ts
// 触控曲库视图改版的画廊语言：一张卡片（Folia / 本地 / 流媒体三处共用）的渲染契约，
// 以及主题变量层「颜色全部从 --bg-color / --text-primary / --text-accent 现算」这条规矩的钉子。

const ANDROID_DIR = resolve(process.cwd(), 'src/components/android');
const readSource = (file: string) => readFileSync(resolve(ANDROID_DIR, file), 'utf8');

const renderCard = (props: Partial<React.ComponentProps<typeof AndroidGalleryCard>> = {}) => renderToStaticMarkup(
    React.createElement(AndroidGalleryCard, {
        title: '深夜书房 · 纯音乐',
        testId: 'android-collection-card',
        onSelect: () => undefined,
        ...props,
    }),
);

describe('touch library gallery card', () => {
    it('puts a square full-bleed cover first and the information under it', () => {
        const html = renderCard({
            coverUrl: 'https://p1.music.126.net/abc/cover.jpg?param=300y300',
            eyebrowColor: '#e60026',
            eyebrowLabel: '网易云 · 歌单',
            countLabel: '42 首',
            subtitle: 'Folia 用户',
        });
        const cover = html.indexOf('android-gallery-cover');
        const eyebrow = html.indexOf('android-gallery-eyebrow');
        const title = html.indexOf('android-gallery-title');
        const sub = html.indexOf('android-gallery-sub');

        expect(cover).toBeGreaterThan(-1);
        // 顺序：封面 → 眉题 → 标题 → 副信息；信息不压在封面上。
        expect(cover).toBeLessThan(eyebrow);
        expect(eyebrow).toBeLessThan(title);
        expect(title).toBeLessThan(sub);
        expect(html).toContain('data-testid="android-card-source-badge"');
        expect(html).toContain('网易云 · 歌单');
        expect(html).toContain('42 首');
        expect(html).toContain('Folia 用户');
        // 封面按 384px 的大图要（卡片在平板上是 200px 以上见方，2x 屏下不糊）。单测里没有网易云的 covers@1
        // 规则，这里自己注册一条：钉的是「卡片把尺寸交给 getSizedCoverUrl」，不是某一家音源的地址格式。
        const undo = registerCoverUrlRule({
            provider: 'unit-test',
            sized: (url, size) => (url.hostname === 'covers.test' ? `${url.origin}${url.pathname}?size=${size}` : null),
            identity: () => null,
            original: () => null,
            requestedSize: () => undefined,
        });
        try {
            expect(renderCard({ coverUrl: 'https://covers.test/art/1.jpg' }))
                .toContain('src="https://covers.test/art/1.jpg?size=384"');
        } finally {
            undo();
        }
        // 没有圆角盒子与黑底胶囊。
        expect(html).not.toMatch(/rounded-|bg-black|bg-white\/|border-white\//);
    });

    it('keeps the card accessible when nothing but the title is known', () => {
        const html = renderCard();
        expect(html).toContain('android-gallery-empty');
        expect(html).not.toContain('android-gallery-eyebrow');
        expect(html).not.toContain('android-gallery-sub');
        expect(html).toContain('深夜书房 · 纯音乐');
    });

    it('marks the selected card and passes data attributes through for the probes', () => {
        const html = renderCard({
            isSelected: true,
            dataAttributes: { 'data-source-id': 'bandcamp', 'data-collection-group': 'album' },
        });
        expect(html).toContain('android-gallery-card is-selected');
        expect(html).toContain('data-source-id="bandcamp"');
        expect(html).toContain('data-collection-group="album"');
        expect(html).toContain('data-testid="android-collection-card"');
    });
});

describe('touch library theme layer', () => {
    const css = readSource('android.css');
    const rootBlock = css.slice(css.indexOf('.android-touch-home {'), css.indexOf('.android-touch-home.is-daylight'));
    const supportsStart = css.indexOf('@supports (color: color-mix(in srgb, #000, #fff)) {\n    .android-touch-home,');
    const daylightBlock = css.slice(css.indexOf('.android-touch-home.is-daylight'), supportsStart);
    const supportsBlock = css.slice(supportsStart, css.indexOf('@media (min-width: 640px)', supportsStart));
    const detailBlock = css.slice(css.indexOf('.android-detail {'), css.indexOf('.android-detail.is-split'));
    const ambientBlock = css.slice(css.indexOf('.android-detail-ambient {'), css.indexOf('.android-detail-hero'));
    const galleryCardBlock = css.slice(css.indexOf('.android-gallery-card {'), css.indexOf('.android-carousel-row > .android-gallery-card'));
    const gallerySubBlock = css.slice(css.indexOf('.android-gallery-sub {'), css.indexOf('.android-gallery-grid'));
    const galleryGridBlock = css.slice(css.indexOf('.android-gallery-grid {'), css.indexOf('/* ---------- 分区标题'));
    const mobileSubtabsBlock = css.slice(css.indexOf('.android-mobile-subtabs-strip {'), css.indexOf('.android-sheet-backdrop'));
    const compactHeaderBlock = css.slice(
        css.indexOf('.android-home-header:not(.has-subtabs) {'),
        css.indexOf('.android-home-title-group'),
    );
    const compactTriggerBlock = css.slice(
        css.indexOf('.android-home-header:not(.has-subtabs) .android-home-trigger {'),
        css.indexOf('.android-home-trigger.is-open'),
    );
    const compactSubtabBlock = css.slice(
        css.indexOf('.android-subtabs.is-compact .android-subtab {'),
        css.indexOf('.android-subtab svg'),
    );
    const accordionBarBlock = css.slice(
        css.indexOf('.android-accordion-bar {'),
        css.indexOf('.android-accordion-bar.is-expanded'),
    );
    const accordionHeadingBlock = css.slice(
        css.indexOf('.android-accordion-heading {'),
        css.indexOf('.android-accordion-count {'),
    );
    const accordionCountBlock = css.slice(
        css.indexOf('.android-accordion-count {'),
        css.indexOf('.android-accordion-bar > svg'),
    );
    const bottomNavItemBlock = css.slice(
        css.indexOf('.android-bottom-nav-item {'),
        css.indexOf('.android-bottom-nav-item > svg'),
    );
    const bottomNavIconBlock = css.slice(
        css.indexOf('.android-bottom-nav-item > svg'),
        css.indexOf('.android-bottom-nav-item::before'),
    );
    const miniPlayerBlock = css.slice(
        css.indexOf('.android-mini-player {'),
        css.indexOf('.android-mini-open {'),
    );
    const miniOpenBlock = css.slice(
        css.indexOf('.android-mini-open {'),
        css.indexOf('.android-mini-cover {'),
    );
    const miniCoverBlock = css.slice(
        css.indexOf('.android-mini-cover {'),
        css.indexOf('.android-mini-cover img'),
    );

    it('provides solid non-color-mix fallbacks for WebView <= 110 and dynamic color-mix tokens behind @supports', () => {
        for (const token of [
            '--android-ink',
            '--android-ink-soft',
            '--android-ink-faint',
            '--android-paper',
            '--android-hairline',
            '--android-rule',
            '--android-fill-soft',
            '--android-fill-active',
            '--android-fill-pressed',
            '--android-accent',
            '--android-wall',
        ]) {
            expect(rootBlock, `${token} 应当在基础层有不依赖 color-mix() 的回退`).toContain(`${token}:`);
        }
        // WebView <= 110 基础层不得出现 color-mix()，且必须声明实色 background-color 防透明穿透。
        expect(rootBlock).not.toContain('color-mix(');
        expect(daylightBlock).not.toContain('color-mix(');
        expect(rootBlock).toMatch(/background-color:\s*var\(--bg-color,\s*#070707\);/);
        expect(daylightBlock).toContain('--android-paper:');
        expect(daylightBlock).toContain('--android-ink-soft:');
        expect(daylightBlock).toContain('--android-fill-active:');

        // Chromium 111+ 现代层用 @supports 恢复动态混色与两团主题光晕。
        expect(supportsBlock).toMatch(/--android-paper:\s*color-mix\(in srgb, var\(--bg-color[^)]*\) 90%, var\(--text-primary/);
        expect(supportsBlock).toMatch(/--android-ink-soft:\s*color-mix\(in srgb, var\(--text-primary[^)]*\) 55%, transparent\)/);
        expect(supportsBlock).toMatch(/--android-hairline:\s*color-mix\(in srgb, var\(--text-primary[^)]*\) 7%, transparent\)/);
        expect(supportsBlock.match(/radial-gradient/g)).toHaveLength(2);

        // 全屏详情页必须具备非 color-mix() 的实色 background-color，氛围层不得依赖 color-mix()。
        expect(detailBlock).toMatch(/background-color:\s*var\(--bg-color,\s*#070707\);/);
        expect(ambientBlock).toContain('opacity: 0.30;');
        expect(ambientBlock).not.toContain('color-mix(');
    });

    it('bounds gallery grid cards and metadata strictly within their grid column', () => {
        for (const rule of ['width: 100%;', 'max-width: 100%;', 'min-width: 0;', 'overflow: hidden;']) {
            expect(galleryCardBlock, `.android-gallery-card 缺少 ${rule}`).toContain(rule);
            expect(gallerySubBlock, `.android-gallery-sub 缺少 ${rule}`).toContain(rule);
        }
        expect(galleryGridBlock).toContain('width: 100%;');
        expect(galleryGridBlock).toContain('min-width: 0;');
    });

    it('makes compact mobile subtabs horizontally scrollable without hard clipping', () => {
        expect(mobileSubtabsBlock).toContain('overflow-x: auto;');
        expect(mobileSubtabsBlock).toContain('touch-action: pan-x;');
        expect(mobileSubtabsBlock).toContain('width: max-content;');
        expect(mobileSubtabsBlock).toContain('min-width: 100%;');
        expect(mobileSubtabsBlock).toContain('.android-subtabs.is-compact .android-subtab');
    });

    it('compacts the phone header, accordion bars, mini-player, and bottom nav into a thin chrome', () => {
        expect(compactHeaderBlock).toContain('padding-top: 4px;');
        expect(compactHeaderBlock).toContain('padding-bottom: 4px;');
        expect(compactTriggerBlock).toContain('min-height: 44px;');
        expect(compactSubtabBlock).toContain('min-height: 44px;');
        expect(compactSubtabBlock).toContain('padding: 0 10px;');
        expect(compactSubtabBlock).toContain('font-size: 12px;');

        expect(accordionBarBlock).toContain('min-height: 44px;');
        expect(accordionBarBlock).toContain('padding: 4px 4px;');
        expect(accordionHeadingBlock).toContain('font-size: 14.5px;');
        expect(accordionCountBlock).toContain('font-size: 18px;');

        expect(bottomNavItemBlock).toContain('min-height: 44px;');
        expect(bottomNavItemBlock).toContain('gap: 2px;');
        expect(bottomNavItemBlock).toContain('padding: 3px 2px;');
        expect(bottomNavItemBlock).toContain('font-size: 10.5px;');
        expect(bottomNavIconBlock).toContain('width: 18px; height: 18px;');

        expect(miniPlayerBlock).toContain('padding: 4px 6px 4px 4px;');
        expect(miniPlayerBlock).toContain('border: 1px solid var(--android-rule);');
        expect(miniPlayerBlock).toContain('overflow: hidden;');
        expect(miniOpenBlock).toContain('min-height: 42px;');
        expect(miniOpenBlock).toContain('.android-mini-open:active');
        expect(miniCoverBlock).toContain('width: 38px;');
        expect(miniCoverBlock).toContain('height: 38px;');
        expect(miniCoverBlock).toContain('border-radius: 10px;');
    });

    it('enforces 44px feed actions, coverless card feedback, 2-line gallery titles, flush accordion rules, and split detail parity', () => {
        const libraryCss = readSource('androidLibrary.css');
        const homeSource = readSource('AndroidHomeSurface.tsx');

        expect(css).toContain('.android-feed-action.is-icon { width: 44px; padding: 0; }');
        expect(css).toContain('.android-music-bar .android-feed-action { width: 44px; min-height: 44px;');
        expect(css).toContain('.android-gallery-card:active .android-gallery-cover .android-gallery-empty { transform: scale(0.97); }');
        expect(css).toContain('.android-mini-progress-fill');
        expect(css).toContain('data-android-viewport="phone-landscape"');

        expect(libraryCss).toContain('padding-right: 0;');
        expect(libraryCss).toContain('-webkit-line-clamp: 2;');
        expect(libraryCss).not.toContain('margin-top: auto;');
        expect(libraryCss).toContain('.android-touch-home .android-detail.is-split');
        expect(libraryCss).toContain('border-left: 1px solid var(--android-rule);');
        expect(libraryCss).toContain('.android-touch-home .android-detail .android-chrome-button.is-primary');

        expect(homeSource).toContain('calc(var(--folia-safe-bottom) + 62px)');
        expect(homeSource).toContain('mobileSubTabsStripRef');
        expect(homeSource).toContain('data-testid="android-mini-progress"');
        expect(homeSource).toContain('playbackCurrentTime.on(\'change\'');
    });

    it('renders one unified accordion scroll flow instead of pinned top and bottom docks', () => {
        const source = readSource('AndroidStreamingSectionList.tsx');
        expect(source).not.toContain('android-accordion-top-dock');
        expect(source).not.toContain('android-accordion-bottom-dock');
        expect(source).toContain('className="android-scroll flex-1 overflow-y-auto"');
        expect(source).toContain('data-layout-mode="accordion"');
        expect(source).toContain('data-testid="android-accordion-body"');
        expect(source).toContain('className="android-music-section"');
        expect(css).toContain('top: var(--android-provider-height, 44px)');
    });

    it('falls back settingsTokens to rgba values when CSS.supports rejects color-mix()', () => {
        const originalCss = globalThis.CSS;
        const supports = vi.fn(() => false);
        Object.defineProperty(globalThis, 'CSS', { value: { supports }, configurable: true });
        try {
            const daylight = settingsTokens(true) as Record<string, string>;
            const dark = settingsTokens(false) as Record<string, string>;
            for (const key of ['--st-t2', '--st-t3', '--st-line', '--st-line2', '--st-fill', '--st-fill2', '--st-track']) {
                expect(daylight[key]).toMatch(/^rgba\(24, 24, 27,/);
                expect(dark[key]).toMatch(/^rgba\(244, 244, 245,/);
                expect(daylight[key]).not.toContain('color-mix(');
                expect(dark[key]).not.toContain('color-mix(');
            }
        } finally {
            Object.defineProperty(globalThis, 'CSS', { value: originalCss, configurable: true });
        }
    });

    it('keeps the five touch library views free of hard-coded palette utilities', () => {
        const files = [
            'AndroidHomeSurface.tsx',
            'AndroidHomeSections.tsx',
            'AndroidStreamingSectionList.tsx',
            'AndroidCollectionDetail.tsx',
            'AndroidGalleryCard.tsx',
        ];
        const paletteUtility = /(?:bg|text|border)-(?:zinc|neutral|stone|white|black|\[#[0-9a-f]{3,8}\])|bg-\[#[0-9a-f]{3,8}\]|shadow-2xl|backdrop-blur/;
        // 品牌 / 音源标记色不是主题色：Folia 标志的四色块与音源色圆底上的白字母徽标原样保留。
        // 徽标的底色写在 style={{ backgroundColor: mark.color }} 里、在 className 的上一行，所以看相邻两行。
        const brandColors = /#(?:f7c918|e3342a|1f5bc6|18181b|ffffff)|mark\.color/;
        for (const file of files) {
            const lines = readSource(file).split('\n');
            const offenders = lines.filter((line, index) => (
                paletteUtility.test(line) && !brandColors.test(lines[index - 1] ?? '')
            ));
            expect(offenders, `${file} 里不应再有写死的调色板工具类`).toEqual([]);
        }
    });

    it('never trades paint cost for looks on the gallery layer', () => {
        const galleryLayer = css.slice(css.indexOf('.android-touch-home {'));
        expect(galleryLayer).not.toContain('backdrop-filter');
        expect(galleryLayer).not.toContain('will-change');
        // 卡片按下去只有封面的合成器 transform，没有逐卡的阴影过渡。
        expect(galleryLayer).toContain('.android-gallery-card:active .android-gallery-cover img { transform: scale(0.97); }');
    });
});
