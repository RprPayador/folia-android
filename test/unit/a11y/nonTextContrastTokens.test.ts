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
});
