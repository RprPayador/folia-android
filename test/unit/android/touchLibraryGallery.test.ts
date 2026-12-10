// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AndroidGalleryCard } from '../../../src/components/android/AndroidGalleryCard';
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
    const daylightBlock = css.slice(css.indexOf('.android-touch-home.is-daylight'), css.indexOf('@media (min-width: 640px)'));

    it('derives every colour from the theme variables instead of fixed values', () => {
        for (const token of ['--android-ink', '--android-ink-soft', '--android-paper', '--android-hairline', '--android-accent', '--android-wall']) {
            expect(rootBlock, `${token} 应当从主题变量现算`).toContain(`${token}:`);
        }
        expect(rootBlock).toMatch(/--android-paper:\s*color-mix\(in srgb, var\(--bg-color[^)]*\) 90%, var\(--text-primary/);
        expect(rootBlock).toMatch(/--android-ink-soft:\s*color-mix\(in srgb, var\(--text-primary[^)]*\) 55%, transparent\)/);
        expect(rootBlock).toMatch(/--android-hairline:\s*color-mix\(in srgb, var\(--text-primary[^)]*\) 7%, transparent\)/);
        // 墙面与海报视图同一身：两团主题光晕 + 底色。
        expect(rootBlock.match(/radial-gradient/g)).toHaveLength(2);
        // 纸色以外没有写死的背景色；日光下只换投影，不换颜色。
        expect(daylightBlock).not.toMatch(/background|color:/);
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
