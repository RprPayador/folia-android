import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { settingsTokens } from '../../../src/components/modal/settings/kit/kitTheme';
import { getContrastRatio } from '../../../src/utils/themeColorMath';

type Rgb = readonly [number, number, number];

const hexToRgb = (hex: string): Rgb => {
    const normalized = hex.replace('#', '');
    return [
        parseInt(normalized.slice(0, 2), 16),
        parseInt(normalized.slice(2, 4), 16),
        parseInt(normalized.slice(4, 6), 16),
    ];
};

const rgbToHex = ([r, g, b]: Rgb): string => (
    `#${[r, g, b].map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`
);

const compositeOver = (fg: Rgb, alpha: number, bg: Rgb): string => rgbToHex([
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
]);

const parseAlphaToken = (tokenValue: string, inkHex: string, surfaceHex: string): { alpha: number; compositedHex: string } => {
    const colorMixMatch = tokenValue.match(/color-mix\(in srgb,\s*.+?\s+(\d+(?:\.\d+)?)%,\s*transparent\)/);
    if (colorMixMatch) {
        const alpha = Number(colorMixMatch[1]) / 100;
        return { alpha, compositedHex: compositeOver(hexToRgb(inkHex), alpha, hexToRgb(surfaceHex)) };
    }
    const rgbaMatch = tokenValue.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/);
    if (rgbaMatch) {
        const fg: Rgb = [Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3])];
        const alpha = Number(rgbaMatch[4]);
        return { alpha, compositedHex: compositeOver(fg, alpha, hexToRgb(surfaceHex)) };
    }
    throw new Error(`Unsupported token format: ${tokenValue}`);
};

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('Settings kit WCAG 2.2 SC 1.4.11 non-text contrast tokens', () => {
    const modes = [
        { name: 'dark', isDaylight: false, inkHex: '#f4f4f5' },
        { name: 'daylight', isDaylight: true, inkHex: '#18181b' },
    ] as const;

    for (const supportsColorMix of [true, false]) {
        describe(supportsColorMix ? 'color-mix branch' : 'rgba fallback branch', () => {
            for (const mode of modes) {
                it(`meets >= 3.00:1 non-text contrast in ${mode.name} mode without altering decorative tokens`, () => {
                    vi.stubGlobal('CSS', { supports: () => supportsColorMix });
                    const tokens = settingsTokens(mode.isDaylight) as Record<string, string>;
                    const cardHex = tokens['--st-card'];
                    const winHex = tokens['--st-win'];
                    const knobHex = tokens['--st-knob'];

                    const borderOnCard = parseAlphaToken(tokens['--st-control-border'], mode.inkHex, cardHex);
                    const borderOnWin = parseAlphaToken(tokens['--st-control-border'], mode.inkHex, winHex);
                    const trackOnCard = parseAlphaToken(tokens['--st-track'], mode.inkHex, cardHex);
                    const trackOnWin = parseAlphaToken(tokens['--st-track'], mode.inkHex, winHex);

                    expect(getContrastRatio(borderOnCard.compositedHex, cardHex)).toBeGreaterThanOrEqual(3.0);
                    expect(getContrastRatio(borderOnWin.compositedHex, winHex)).toBeGreaterThanOrEqual(3.0);
                    expect(getContrastRatio(trackOnCard.compositedHex, cardHex)).toBeGreaterThanOrEqual(3.0);
                    expect(getContrastRatio(trackOnWin.compositedHex, winHex)).toBeGreaterThanOrEqual(3.0);
                    // Switch knob must retain >= 3.00:1 against the unchecked track in both themes.
                    expect(getContrastRatio(knobHex, trackOnCard.compositedHex)).toBeGreaterThanOrEqual(3.0);

                    // Decorative hairline and fill tokens remain unchanged.
                    expect(parseAlphaToken(tokens['--st-line'], mode.inkHex, cardHex).alpha).toBeCloseTo(0.08, 2);
                    expect(parseAlphaToken(tokens['--st-fill'], mode.inkHex, cardHex).alpha).toBeCloseTo(0.07, 2);
                });
            }
        });
    }
});

describe('Android surface WCAG 2.2 SC 1.4.11 contrast tokens and shape cues', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'src/components/android/android.css'), 'utf8');

    it('calibrates dark and daylight rgba fallback tokens to >= 3.00:1 against --android-paper', () => {
        const darkPaper = '#17171a';
        const daylightPaper = '#eeece8';

        expect(css).toContain('--android-check-border: rgba(247, 244, 238, 0.40);');
        expect(css).toContain('--android-status-muted: rgba(247, 244, 238, 0.40);');
        expect(css).toContain('--android-status-ok: #34d399;');

        expect(css).toContain('--android-check-border: rgba(28, 25, 23, 0.50);');
        expect(css).toContain('--android-status-muted: rgba(28, 25, 23, 0.50);');
        expect(css).toContain('--android-status-ok: #047857;');

        expect(getContrastRatio(compositeOver([247, 244, 238], 0.4, hexToRgb(darkPaper)), darkPaper)).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio('#34d399', darkPaper)).toBeGreaterThanOrEqual(3.0);

        expect(getContrastRatio(compositeOver([28, 25, 23], 0.5, hexToRgb(daylightPaper)), daylightPaper)).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio('#047857', daylightPaper)).toBeGreaterThanOrEqual(3.0);
    });

    it('keeps @supports color-mix branch aligned with dark (40%) and daylight (50%) contrast targets', () => {
        expect(css).toContain('--android-check-border: color-mix(in srgb, var(--android-ink) 40%, transparent);');
        expect(css).toContain('--android-status-muted: color-mix(in srgb, var(--android-ink) 40%, transparent);');
        expect(css).toContain('--android-check-border: color-mix(in srgb, var(--android-ink) 50%, transparent);');
        expect(css).toContain('--android-status-muted: color-mix(in srgb, var(--android-ink) 50%, transparent);');
    });

    it('differentiates signed-in vs signed-out source status by shape (solid fill vs hollow ring)', () => {
        expect(css).toContain('.android-source-status.is-signed-in { background: var(--android-status-ok); }');
        expect(css).toContain('.android-source-status.is-signed-out { background: transparent; border: 1.5px solid var(--android-status-muted); }');
    });

    it('derives @supports color-mix surface tokens symmetrically from --android-ink and --android-bg with WCAG AA daylight contrast', () => {
        expect(css).toContain('--android-bg: var(--bg-color, #070707);');
        expect(css).toContain('--android-bg: var(--bg-color, #f5f5f4);');

        const surfaceSupportsMatch = css.match(
            /@supports \(color: color-mix\(in srgb, #000, #fff\)\)\s*\{\s*\.android-touch-home,\s*\.android-touch-home\.is-daylight,\s*\.android-surface-tokens,\s*\.android-surface-tokens\.is-daylight\s*\{([\s\S]*?)\}\s*\.android-surface-tokens\.is-daylight,\s*\.android-touch-home\.is-daylight\s*\{([\s\S]*?)\}/,
        );
        expect(surfaceSupportsMatch).not.toBeNull();
        const sharedBlock = surfaceSupportsMatch?.[1] ?? '';
        const daylightBlock = surfaceSupportsMatch?.[2] ?? '';

        // Shared derivation block uses --android-ink / --android-bg with no hardcoded dark fallbacks.
        expect(sharedBlock).not.toContain('#f7f4ee');
        expect(sharedBlock).not.toContain('#070707');
        expect(sharedBlock).toContain('--android-ink-soft: color-mix(in srgb, var(--android-ink) 68%, transparent);');
        expect(sharedBlock).toContain('--android-ink-faint: color-mix(in srgb, var(--android-ink) 54%, transparent);');
        expect(sharedBlock).toContain('--android-paper: color-mix(in srgb, var(--android-bg) 90%, var(--android-ink));');
        expect(sharedBlock).toContain('--android-hairline: color-mix(in srgb, var(--android-ink) 7%, transparent);');
        expect(sharedBlock).toContain('--android-rule: color-mix(in srgb, var(--android-ink) 12%, transparent);');
        expect(sharedBlock).toContain('--android-switch-track-off: color-mix(in srgb, var(--android-ink) 44%, transparent);');
        expect(sharedBlock).toContain('--android-switch-track-on: color-mix(in srgb, var(--android-accent) 82%, var(--android-ink));');
        expect(sharedBlock).toContain('--android-switch-thumb: var(--android-bg);');

        // Daylight block applies identically to both .android-surface-tokens.is-daylight and .android-touch-home.is-daylight.
        expect(daylightBlock).toContain('--android-paper: color-mix(in srgb, var(--android-bg) 94%, var(--android-ink));');
        expect(daylightBlock).toContain('--android-ink-soft: color-mix(in srgb, var(--android-ink) 76%, transparent);');
        expect(daylightBlock).toContain('--android-ink-faint: color-mix(in srgb, var(--android-ink) 66%, transparent);');
        expect(daylightBlock).toContain('--android-hairline: color-mix(in srgb, var(--android-ink) 8%, transparent);');
        expect(daylightBlock).toContain('--android-rule: color-mix(in srgb, var(--android-ink) 16%, transparent);');
        expect(daylightBlock).toContain('--android-queue-active-accent: color-mix(in srgb, var(--android-accent) 78%, var(--android-ink));');
        expect(daylightBlock).toContain('--android-switch-track-off: color-mix(in srgb, var(--android-ink) 54%, transparent);');
        expect(daylightBlock).toContain('--android-switch-track-on: color-mix(in srgb, var(--android-accent) 76%, var(--android-ink));');

        const mixHex = (a: string, percentA: number, b: string): string => {
            const ra = hexToRgb(a);
            const rb = hexToRgb(b);
            const t = percentA / 100;
            return rgbToHex([
                ra[0] * t + rb[0] * (1 - t),
                ra[1] * t + rb[1] * (1 - t),
                ra[2] * t + rb[2] * (1 - t),
            ]);
        };

        // Daylight default, warm paper, and rose light themes must achieve >= 4.5:1 for --android-ink-soft on both bg and paper.
        const daylightThemes = [
            { name: 'daylight-default', bg: '#f5f5f4', ink: '#1c1917', accent: '#ea580c' },
            { name: 'warm-paper', bg: '#f4ead5', ink: '#3a291a', accent: '#c2591a' },
            { name: 'rose-light', bg: '#fcecf0', ink: '#4a1926', accent: '#c83e63' },
        ];
        for (const theme of daylightThemes) {
            const paperHex = mixHex(theme.bg, 94, theme.ink);
            const softOnBg = compositeOver(hexToRgb(theme.ink), 0.76, hexToRgb(theme.bg));
            const softOnPaper = compositeOver(hexToRgb(theme.ink), 0.76, hexToRgb(paperHex));
            expect(getContrastRatio(softOnBg, theme.bg), `${theme.name} soft on bg`).toBeGreaterThanOrEqual(4.5);
            expect(getContrastRatio(softOnPaper, paperHex), `${theme.name} soft on paper`).toBeGreaterThanOrEqual(4.5);

            const trackOnHex = mixHex(theme.accent, 76, theme.ink);
            expect(getContrastRatio(theme.bg, trackOnHex), `${theme.name} switch thumb vs track`).toBeGreaterThanOrEqual(3.0);
        }

        // Dark default and deep forest themes must achieve >= 4.5:1 for active queue title (--android-ink) and >= 3.0:1 for switch thumb vs track.
        const darkThemes = [
            { name: 'dark-default', bg: '#09090b', ink: '#f4f4f5', accent: '#f4f4f5' },
            { name: 'deep-forest', bg: '#0c1b14', ink: '#e5f2eb', accent: '#2a6f4e' },
        ];
        for (const theme of darkThemes) {
            const paperHex = mixHex(theme.bg, 90, theme.ink);
            const activeRowBg = compositeOver(hexToRgb(theme.ink), 0.14, hexToRgb(paperHex));
            expect(getContrastRatio(theme.ink, activeRowBg), `${theme.name} active queue title`).toBeGreaterThanOrEqual(4.5);

            const trackOnHex = mixHex(theme.accent, 82, theme.ink);
            expect(getContrastRatio(theme.bg, trackOnHex), `${theme.name} switch thumb vs track`).toBeGreaterThanOrEqual(3.0);
        }
    });

    it('calibrates switch-track-off, faint placeholders, player muted ink, daylight muted transport fallback, and search duration to WCAG 2.2 AA', () => {
        const searchCss = readFileSync(path.resolve(process.cwd(), 'src/components/app/search/search.css'), 'utf8');

        // Fallback rgba declarations in android.css
        expect(css).toContain('--android-ink-soft: rgba(247, 244, 238, 0.68);');
        expect(css).toContain('--android-ink-faint: rgba(247, 244, 238, 0.54);');
        expect(css).toContain('--android-switch-track-off: rgba(247, 244, 238, 0.44);');
        expect(css).toContain('--android-ink-soft: rgba(28, 25, 23, 0.76);');
        expect(css).toContain('--android-ink-faint: rgba(28, 25, 23, 0.66);');
        expect(css).toContain('--android-switch-track-off: rgba(28, 25, 23, 0.54);');

        // Player muted ink (rgba fallback + color-mix) and daylight muted transport fallback
        expect(css).toContain('--android-player-ink-muted: rgba(255, 255, 255, 0.54);');
        expect(css).toContain('--android-player-ink-muted: rgba(24, 24, 27, 0.64);');
        expect(css).toContain('--android-player-ink-muted: color-mix(in srgb, var(--text-primary, #f7f4ee) 54%, transparent);');
        expect(css).toContain('--android-player-ink-muted: color-mix(in srgb, var(--text-primary, #1c1917) 64%, transparent);');
        expect(css).toContain('color: var(--android-ink-faint, color-mix(in srgb, var(--text-primary, #1c1917) 52%, transparent));');

        // Search row duration uses --search-ink-soft (74%)
        expect(searchCss).toContain('.search-row-duration {\n    color: var(--search-ink-soft);\n}');

        // Quantitative sRGB compositing checks for default dark (#09090b / #f4f4f5) and daylight (#f5f5f4 / #1c1917)
        const darkBg = '#09090b';
        const darkInk = '#f4f4f5';
        const darkPaper = compositeOver(hexToRgb(darkInk), 0.1, hexToRgb(darkBg));
        const darkSwitchRow = compositeOver(hexToRgb(darkInk), 0.08, hexToRgb(compositeOver(hexToRgb(darkInk), 0.08, hexToRgb(darkPaper))));
        const darkDialogInput = compositeOver(hexToRgb(darkInk), 0.06, hexToRgb(darkPaper));

        const daylightBg = '#f5f5f4';
        const daylightInk = '#1c1917';
        const daylightPaper = compositeOver(hexToRgb(daylightInk), 0.06, hexToRgb(daylightBg));
        const daylightSwitchRow = compositeOver(hexToRgb(daylightInk), 0.08, hexToRgb(compositeOver(hexToRgb(daylightInk), 0.08, hexToRgb(daylightPaper))));
        const daylightDialogInput = compositeOver(hexToRgb(daylightInk), 0.06, hexToRgb(daylightPaper));

        // SC 1.4.11: --android-switch-track-off >= 3.0:1 on switch row, paper, and fallback paper
        expect(getContrastRatio(compositeOver(hexToRgb(darkInk), 0.44, hexToRgb(darkSwitchRow)), darkSwitchRow)).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio(compositeOver(hexToRgb(darkInk), 0.44, hexToRgb(darkPaper)), darkPaper)).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio(compositeOver([247, 244, 238], 0.44, hexToRgb('#17171a')), '#17171a')).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.54, hexToRgb(daylightSwitchRow)), daylightSwitchRow)).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.54, hexToRgb(daylightPaper)), daylightPaper)).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio(compositeOver([28, 25, 23], 0.54, hexToRgb('#eeece8')), '#eeece8')).toBeGreaterThanOrEqual(3.0);

        // SC 1.4.3: --android-ink-faint placeholders >= 4.5:1 on bg, paper, and dialog input
        expect(getContrastRatio(compositeOver(hexToRgb(darkInk), 0.54, hexToRgb(darkBg)), darkBg)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver(hexToRgb(darkInk), 0.54, hexToRgb(darkPaper)), darkPaper)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver(hexToRgb(darkInk), 0.54, hexToRgb(darkDialogInput)), darkDialogInput)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.66, hexToRgb(daylightBg)), daylightBg)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.66, hexToRgb(daylightPaper)), daylightPaper)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.66, hexToRgb(daylightDialogInput)), daylightDialogInput)).toBeGreaterThanOrEqual(4.5);

        // SC 1.4.3: --android-player-ink-muted >= 4.5:1 in dark & daylight
        expect(getContrastRatio(compositeOver(hexToRgb(darkInk), 0.54, hexToRgb(darkBg)), darkBg)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.64, hexToRgb(daylightBg)), daylightBg)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver([24, 24, 27], 0.64, hexToRgb(daylightBg)), daylightBg)).toBeGreaterThanOrEqual(4.5);

        // SC 1.4.11: daylight .android-hud-transport-btn.is-muted fallback (52%) >= 3.0:1
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.52, hexToRgb(daylightBg)), daylightBg)).toBeGreaterThanOrEqual(3.0);

        // SC 1.4.3: SearchResultRow duration (--search-ink-soft 74%) >= 4.5:1 in dark & daylight
        expect(getContrastRatio(compositeOver(hexToRgb(darkInk), 0.74, hexToRgb(darkBg)), darkBg)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(compositeOver(hexToRgb(daylightInk), 0.74, hexToRgb(daylightBg)), daylightBg)).toBeGreaterThanOrEqual(4.5);
    });
});

describe('Settings kit daylight semantic colors (WCAG 2.2 SC 1.4.3)', () => {
    it('calibrates daylight --st-ok/--st-warn/--st-err to >= 4.5:1 across surfaces and 13%-16% semantic tints while keeping dark mode unchanged', () => {
        const daylight = settingsTokens(true) as Record<string, string>;
        const dark = settingsTokens(false) as Record<string, string>;

        expect(daylight['--st-ok']).toBe('#0f6e3f');
        expect(daylight['--st-warn']).toBe('#8a5200');
        expect(daylight['--st-err']).toBe('#b32626');

        // Dark mode semantic tokens remain unchanged.
        expect(dark['--st-ok']).toBe('#56c98d');
        expect(dark['--st-warn']).toBe('#e3a949');
        expect(dark['--st-err']).toBe('#ef6f6f');

        const surfaces = [
            ['--st-card', daylight['--st-card']],
            ['--st-win', daylight['--st-win']],
            ['--st-pv', daylight['--st-pv']],
            ['--st-side', daylight['--st-side']],
        ] as const;

        const semanticTokens = [
            ['--st-ok', daylight['--st-ok']],
            ['--st-warn', daylight['--st-warn']],
            ['--st-err', daylight['--st-err']],
        ] as const;

        for (const [tokenName, fgHex] of semanticTokens) {
            for (const [surfaceName, bgHex] of surfaces) {
                expect(
                    getContrastRatio(fgHex, bgHex),
                    `daylight ${tokenName} on ${surfaceName}`,
                ).toBeGreaterThanOrEqual(4.5);
            }
        }

        // Same-color semantic tint backgrounds over --st-win (SetupChecklist 16%/14%, FormLogin 13%).
        const winRgb = hexToRgb(daylight['--st-win']);
        const tintCases = [
            { name: '--st-ok on 16% tint', fgHex: daylight['--st-ok'], alpha: 0.16 },
            { name: '--st-warn on 16% tint', fgHex: daylight['--st-warn'], alpha: 0.16 },
            { name: '--st-err on 14% tint', fgHex: daylight['--st-err'], alpha: 0.14 },
            { name: '--st-err on 13% tint', fgHex: daylight['--st-err'], alpha: 0.13 },
        ] as const;

        for (const { name, fgHex, alpha } of tintCases) {
            const tintedBg = compositeOver(hexToRgb(fgHex), alpha, winRgb);
            expect(getContrastRatio(fgHex, tintedBg), `daylight ${name}`).toBeGreaterThanOrEqual(4.5);
        }
    });
});

describe('Desktop remote floating window contrast tokens and active tab indicator (WCAG 2.2 SC 1.4.1, 1.4.3, 1.4.11)', () => {
    const remoteCss = readFileSync(path.resolve(process.cwd(), 'src/components/remote/remote.css'), 'utf8');
    const sheetCss = readFileSync(path.resolve(process.cwd(), 'src/components/remote/RemoteSheet.css'), 'utf8');
    const queueCss = readFileSync(path.resolve(process.cwd(), 'src/components/remote/RemoteQueue.css'), 'utf8');
    const sheetTsx = readFileSync(path.resolve(process.cwd(), 'src/components/remote/RemoteSheet.tsx'), 'utf8');

    const extractBlock = (css: string, headerPattern: RegExp): { index: number; body: string } => {
        const match = headerPattern.exec(css);
        expect(match, `Missing CSS block matching ${headerPattern.source}`).not.toBeNull();
        return { index: match?.index ?? -1, body: match?.[1] ?? '' };
    };

    const extractInkAlpha = (block: string, varName: string): number => {
        const match = block.match(new RegExp(`${varName}:\\s*rgba\\(var\\(--remote-ink\\),\\s*([\\d.]+)\\);`));
        expect(match, `Missing ${varName} rgba(var(--remote-ink), ...) declaration`).not.toBeNull();
        return Number(match?.[1] ?? 0);
    };

    const extractHexVar = (block: string, varName: string): string => {
        const match = block.match(new RegExp(`${varName}:\\s*(#[0-9a-fA-F]{6});`));
        expect(match, `Missing ${varName} hex declaration`).not.toBeNull();
        return match?.[1] ?? '#000000';
    };

    it('defines dark, light, and cover/transparent contrast tokens in consistent cascade order and meets WCAG AA', () => {
        const defaultBlock = extractBlock(remoteCss, /\.remote-window\s*\{([^}]*)\}/);
        const lightBlock = extractBlock(remoteCss, /\.remote-window\[data-theme='light'\]\s*\{([^}]*)\}/);
        const coverTransparentBlock = extractBlock(
            remoteCss,
            /\.remote-window\[data-bg='cover'\],\s*\.remote-window\[data-bg='transparent'\]\s*\{([^}]*)\}/,
        );

        // Cascade order: default < [data-theme='light'] < [data-bg='cover'], [data-bg='transparent'].
        expect(defaultBlock.index).toBeLessThan(lightBlock.index);
        expect(lightBlock.index).toBeLessThan(coverTransparentBlock.index);

        const thumbMatch = sheetCss.match(/\.remote-switch__track::after\s*\{[^}]*background:\s*rgba\(var\(--remote-ink\),\s*([\d.]+)\);/s);
        expect(thumbMatch).not.toBeNull();
        const thumbAlpha = Number(thumbMatch?.[1] ?? 0);

        const darkInk: Rgb = [255, 255, 255];
        const lightInk: Rgb = [17, 17, 22];

        for (const [label, block] of [
            ['default dark', defaultBlock.body],
            ['cover/transparent', coverTransparentBlock.body],
        ] as const) {
            const mutedAlpha = extractInkAlpha(block, '--remote-ink-muted');
            const switchOffAlpha = extractInkAlpha(block, '--remote-ink-switch-off');
            const errorHex = extractHexVar(block, '--remote-error');
            const trackBgAlpha = extractInkAlpha(block, '--remote-track-off-bg');
            const trackBorderAlpha = extractInkAlpha(block, '--remote-track-off-border');

            for (const surface of ['#18181c', '#111114']) {
                const surfaceRgb = hexToRgb(surface);
                expect(
                    getContrastRatio(compositeOver(darkInk, mutedAlpha, surfaceRgb), surface),
                    `${label} --remote-ink-muted on ${surface}`,
                ).toBeGreaterThanOrEqual(4.5);
                expect(
                    getContrastRatio(compositeOver(darkInk, switchOffAlpha, surfaceRgb), surface),
                    `${label} --remote-ink-switch-off on ${surface}`,
                ).toBeGreaterThanOrEqual(4.5);
                expect(
                    getContrastRatio(errorHex, surface),
                    `${label} --remote-error on ${surface}`,
                ).toBeGreaterThanOrEqual(4.5);
                expect(
                    getContrastRatio(compositeOver(darkInk, trackBorderAlpha, surfaceRgb), surface),
                    `${label} --remote-track-off-border on ${surface}`,
                ).toBeGreaterThanOrEqual(3.0);

                const trackBgHex = compositeOver(darkInk, trackBgAlpha, surfaceRgb);
                const thumbHex = compositeOver(darkInk, thumbAlpha, hexToRgb(trackBgHex));
                expect(
                    getContrastRatio(thumbHex, trackBgHex),
                    `${label} off-state switch thumb on ${surface}`,
                ).toBeGreaterThanOrEqual(3.0);
            }
        }

        const lightMutedAlpha = extractInkAlpha(lightBlock.body, '--remote-ink-muted');
        const lightSwitchOffAlpha = extractInkAlpha(lightBlock.body, '--remote-ink-switch-off');
        const lightErrorHex = extractHexVar(lightBlock.body, '--remote-error');
        const lightTrackBgAlpha = extractInkAlpha(lightBlock.body, '--remote-track-off-bg');
        const lightTrackBorderAlpha = extractInkAlpha(lightBlock.body, '--remote-track-off-border');

        for (const surface of ['#f3f2ee', '#fbfaf8', '#ffffff']) {
            const surfaceRgb = hexToRgb(surface);
            expect(
                getContrastRatio(compositeOver(lightInk, lightMutedAlpha, surfaceRgb), surface),
                `light --remote-ink-muted on ${surface}`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(
                getContrastRatio(compositeOver(lightInk, lightSwitchOffAlpha, surfaceRgb), surface),
                `light --remote-ink-switch-off on ${surface}`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(
                getContrastRatio(lightErrorHex, surface),
                `light --remote-error on ${surface}`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(
                getContrastRatio(compositeOver(lightInk, lightTrackBorderAlpha, surfaceRgb), surface),
                `light --remote-track-off-border on ${surface}`,
            ).toBeGreaterThanOrEqual(3.0);

            const trackBgHex = compositeOver(lightInk, lightTrackBgAlpha, surfaceRgb);
            const thumbHex = compositeOver(lightInk, thumbAlpha, hexToRgb(trackBgHex));
            expect(
                getContrastRatio(thumbHex, trackBgHex),
                `light off-state switch thumb on ${surface}`,
            ).toBeGreaterThanOrEqual(3.0);
        }
    });

    it('wires RemoteSheet.css and RemoteQueue.css to semantic contrast tokens and adds a non-color active tab underline', () => {
        expect(sheetCss).toMatch(/\.remote-row__label\s*\{[^}]*color:\s*var\(--remote-ink-muted\);/s);
        expect(sheetCss).toMatch(/\.remote-row__note\s*\{[^}]*color:\s*var\(--remote-ink-muted\);/s);
        expect(sheetCss).toMatch(/\.remote-field__times\s*\{[^}]*color:\s*var\(--remote-ink-muted\);/s);
        expect(sheetCss).toMatch(/\.remote-switch\s*\{[^}]*color:\s*var\(--remote-ink-switch-off\);/s);
        expect(sheetCss).toMatch(/\.remote-row__note--error\s*\{[^}]*color:\s*var\(--remote-error\);/s);
        expect(sheetCss).toMatch(/\.remote-sheet__error\s*\{[^}]*color:\s*var\(--remote-error\);/s);
        expect(sheetCss).toMatch(/\.remote-action--alert\s*\{[^}]*color:\s*var\(--remote-error\);/s);
        expect(sheetCss).toMatch(/\.remote-switch__track\s*\{[^}]*background:\s*var\(--remote-track-off-bg\);[^}]*box-shadow:\s*inset 0 0 0 1px var\(--remote-track-off-border\);/s);

        // Active tab button gets a non-color bottom underline without touching ::after 24px hit area or view === 'size' <span>.
        expect(sheetCss).toMatch(/button\.remote-sheet__tab\[data-on='true'\]\s*\{[^}]*box-shadow:\s*inset 0 -2px 0 rgba\(var\(--remote-ink\),\s*0\.96\);/s);
        expect(sheetCss).toMatch(/\.remote-sheet__tab::after\s*\{[^}]*min-width:\s*24px;[^}]*height:\s*max\(100%,\s*24px\);/s);

        expect(queueCss).toMatch(/\.remote-queue-search input::placeholder\s*\{[^}]*color:\s*var\(--remote-ink-muted\);/s);
        expect(queueCss).toMatch(/\.remote-queue-note\s*\{[^}]*color:\s*var\(--remote-ink-muted\);/s);
        expect(queueCss).toMatch(/\.remote-queue-song__position\s*\{[^}]*color:\s*var\(--remote-ink-muted\);/s);
        expect(queueCss).toMatch(/\.remote-queue-song__artist\s*\{[^}]*color:\s*var\(--remote-ink-muted\);/s);

        // Export tab data-on is unified with view === 'export' so it stays aligned with aria-selected.
        expect(sheetTsx).toContain("data-on={view === 'export'}");
        expect(sheetTsx).not.toContain("data-on={tab === 'export'}");
        expect(sheetTsx).toContain('<span className="remote-sheet__tab" data-on="true">{t(\'remote.rowSize\')}</span>');
    });
});
