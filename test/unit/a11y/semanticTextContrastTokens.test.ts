import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveTertiaryText } from '../../../src/components/app/presentation/buildAppStyle';
import { DAYLIGHT_THEME, DEFAULT_THEME } from '../../../src/services/baseThemes';
import { getContrastRatio, mixHexColors } from '../../../src/utils/themeColorMath';

// test/unit/a11y/semanticTextContrastTokens.test.ts
// 校验共享语义次级文字令牌（--text-secondary / --text-tertiary）、全局安全默认值、
// Bravais 现代与 WebView 110 回退分支，以及曲库与浮层组件的 WCAG 2.2 AA 对比度约束。

const readRepoFile = (relativePath: string): string => (
    readFileSync(path.resolve(process.cwd(), relativePath), 'utf8')
);

const compositeAlpha = (fgHex: string, alpha: number, bgHex: string): string => (
    mixHexColors(bgHex, fgHex, alpha)
);

const parseAlphaRatio = (tokenValue: string): number => {
    const colorMixMatch = tokenValue.match(/color-mix\(in srgb,\s*.+?\s+(\d+(?:\.\d+)?)%,\s*transparent\)/);
    if (colorMixMatch) {
        return Number(colorMixMatch[1]) / 100;
    }
    const rgbaMatch = tokenValue.match(/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([\d.]+)\s*\)/);
    if (rgbaMatch) {
        return Number(rgbaMatch[1]);
    }
    throw new Error(`Unsupported alpha token format: ${tokenValue}`);
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('Shared semantic tertiary text token contrast (WCAG 2.2 SC 1.4.3)', () => {
    for (const supportsColorMix of [true, false]) {
        it(`meets >= 4.5:1 across dark and daylight surfaces (${supportsColorMix ? 'color-mix' : 'WebView 110 rgba'})`, () => {
            vi.stubGlobal('CSS', { supports: () => supportsColorMix });

            const darkToken = resolveTertiaryText(DEFAULT_THEME.primaryColor, false);
            const daylightToken = resolveTertiaryText(DAYLIGHT_THEME.primaryColor, true);

            const darkAlpha = parseAlphaRatio(darkToken);
            const daylightAlpha = parseAlphaRatio(daylightToken);

            for (const surface of [DEFAULT_THEME.backgroundColor, '#18181b', '#232327']) {
                const composited = compositeAlpha(DEFAULT_THEME.primaryColor, darkAlpha, surface);
                expect(getContrastRatio(composited, surface), `dark on ${surface}`).toBeGreaterThanOrEqual(4.5);
            }

            for (const surface of [DAYLIGHT_THEME.backgroundColor, '#f3f3f4', '#ffffff']) {
                const composited = compositeAlpha(DAYLIGHT_THEME.primaryColor, daylightAlpha, surface);
                expect(getContrastRatio(composited, surface), `daylight on ${surface}`).toBeGreaterThanOrEqual(4.5);
            }
        });
    }

    it('declares safe :root and :root.is-daylight defaults in src/index.css with WebView 110 fallback', () => {
        const indexCss = readRepoFile('src/index.css');

        expect(indexCss).toContain('--text-secondary: #91919a;');
        expect(indexCss).toContain('--text-tertiary: rgba(244, 244, 245, 0.55);');
        expect(indexCss).toContain('--text-secondary: #44403c;');
        expect(indexCss).toContain('--text-tertiary: rgba(28, 25, 23, 0.62);');
        expect(indexCss).toContain('--text-tertiary: color-mix(in srgb, var(--text-primary, #f4f4f5) 55%, transparent);');
        expect(indexCss).toContain('--text-tertiary: color-mix(in srgb, var(--text-primary, #1c1917) 62%, transparent);');
    });
});

describe('Bravais seam and empty-wall hint contrast (modern + WebView 110 fallback)', () => {
    const bravaisCss = readRepoFile('src/library/suites/bravais/bravais.css');

    it('calibrates --bravais-seam-ink-soft in both @supports and WebView 110 fallback branches to >= 4.5:1', () => {
        expect(bravaisCss).toContain('--bravais-seam-ink-soft: rgba(247, 244, 238, 0.55);');
        expect(bravaisCss).toContain('--bravais-seam-ink-soft: rgba(28, 25, 23, 0.62);');
        expect(bravaisCss).toContain('--bravais-seam-ink-soft: color-mix(in srgb, var(--text-primary, #f7f4ee) 55%, transparent);');
        expect(bravaisCss).toContain('--bravais-seam-ink-soft: color-mix(in srgb, var(--text-primary, #1c1917) 62%, transparent);');

        expect(getContrastRatio(compositeAlpha('#f7f4ee', 0.55, '#17171a'), '#17171a')).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeAlpha('#1c1917', 0.62, '#f4f2ee'), '#f4f2ee')).toBeGreaterThanOrEqual(4.5);
    });

    it('calibrates .bravais-wall-hint-title (>= 3.0:1) and .bravais-wall-hint-body (>= 4.5:1) in modern and WebView 110 branches', () => {
        expect(bravaisCss).toContain('color: var(--text-tertiary, color-mix(in srgb, var(--text-primary, #fff) 55%, transparent));');
        expect(bravaisCss).not.toContain('22%, transparent');
        expect(bravaisCss).not.toContain('36%, transparent');
        expect(bravaisCss).not.toContain('rgba(255, 255, 255, 0.22)');
        expect(bravaisCss).not.toContain('rgba(255, 255, 255, 0.36)');
        expect(bravaisCss).not.toContain('rgba(28, 25, 23, 0.22)');
        expect(bravaisCss).not.toContain('rgba(28, 25, 23, 0.36)');

        expect(bravaisCss).toContain('color: rgba(255, 255, 255, 0.55);');
        expect(bravaisCss).toContain('color: rgba(28, 25, 23, 0.62);');

        expect(getContrastRatio(compositeAlpha('#ffffff', 0.55, DEFAULT_THEME.backgroundColor), DEFAULT_THEME.backgroundColor)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeAlpha('#1c1917', 0.62, DAYLIGHT_THEME.backgroundColor), DAYLIGHT_THEME.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    });
});

describe('LyricMatchWindow and overlay contrast calibration', () => {
    it('calibrates LyricMatchWindow save button, no-match button, unselected tabs, search icon, and empty state', () => {
        const source = readRepoFile('src/components/modal/lyric-match/LyricMatchWindow.tsx');

        expect(source).toContain('bg-blue-600 hover:bg-blue-700');
        expect(source).not.toContain('bg-blue-500 hover:bg-blue-600');
        expect(source).toContain("isDaylight ? 'text-red-700' : 'text-red-400'");
        expect(source).toContain('border-transparent text-[color:var(--text-tertiary)] hover:text-[color:var(--text-primary)]');
        expect(source).not.toContain('opacity-40 ${textSecondary}');
        expect(source).not.toContain('opacity-50 ${textSecondary}');

        // Tailwind v4 blue-600 (#2563eb) / blue-700 (#1d4ed8) with white text
        expect(getContrastRatio('#ffffff', '#2563eb')).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio('#ffffff', '#1d4ed8')).toBeGreaterThanOrEqual(4.5);

        // Tailwind red-700 (#b91c1c) on bg-red-500/5 (#ef4444 @ 5%) over daylight sheet (#f3f3f4)
        const daylightNoMatchBg = compositeAlpha('#ef4444', 0.05, '#f3f3f4');
        expect(getContrastRatio('#b91c1c', daylightNoMatchBg)).toBeGreaterThanOrEqual(4.5);

        // Tailwind red-400 (#f87171) on bg-red-500/10 (#ef4444 @ 10%) over dark sheet (#18181b)
        const darkNoMatchBg = compositeAlpha('#ef4444', 0.1, '#18181b');
        expect(getContrastRatio('#f87171', darkNoMatchBg)).toBeGreaterThanOrEqual(4.5);
    });

    it('calibrates PerfCheckResults muted text to text-white/65 (>= 4.5:1 on #0a0a0a)', () => {
        const source = readRepoFile('src/components/perfCheck/PerfCheckResults.tsx');

        expect(source).not.toContain('text-white/40');
        expect(source).not.toContain('text-white/45');
        expect(source).not.toContain('text-white/50');
        expect(source).toContain('text-white/65');
        expect(getContrastRatio(compositeAlpha('#ffffff', 0.65, '#0a0a0a'), '#0a0a0a')).toBeGreaterThanOrEqual(4.5);
    });

    it('does not stack low-opacity classes onto --text-secondary in migrated Grid and overlay components', () => {
        const filesToCheck = [
            'src/library/suites/grid/home/Grid3DSlider.tsx',
            'src/library/suites/grid/collection/GridView.tsx',
            'src/components/command-palette/surfaces/LyricExportSurfaceParts.tsx',
            'src/components/command-palette/surfaces/FmModeSurfaceView.tsx',
            'src/components/app/overlays/NowPlayingToast.tsx',
            'src/library/suites/grid/shared/PolaroidCard.tsx',
            'src/library/suites/grid/directory/GridMap.tsx',
            'src/library/suites/grid/home/Grid3D.tsx',
            'src/library/suites/tui/LibraryTuiArtist.tsx',
            'src/library/suites/tui/LibraryTuiDirectory.tsx',
            'src/library/suites/tui/LibraryTuiHome.tsx',
            'src/library/suites/tui/LibraryTuiRow.tsx',
            'src/library/suites/tui/LibraryTuiAccountList.tsx',
        ];

        for (const file of filesToCheck) {
            const source = readRepoFile(file);
            expect(source, `${file} should not stack opacity-* on --text-secondary`).not.toMatch(
                /opacity-(?:35|40|45|50|55|60)[^>\n]*--text-secondary|--text-secondary[^>\n]*opacity-(?:35|40|45|50|55|60)/,
            );
        }
    });
});
