import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as tsSanitizer from '@/services/themeSanitizer';
import type { DualTheme, Theme } from '@/types';
import * as esmSanitizer from '../../../shared/themeSanitizer.mjs';

// test/unit/theme/themeSanitizerParity.test.ts
// Verifies that the TypeScript wrapper (src/services/themeSanitizer.ts), ESM runtime
// (shared/themeSanitizer.mjs), and Electron CommonJS runtime (shared/themeSanitizer.cjs)
// produce identical results across all edge cases.

interface SanitizerModule {
    FALLBACK_AI_DUAL_THEME: DualTheme;
    isThemeHexColor: (value: unknown) => boolean;
    normalizeThemeHexColor: (value: unknown, fallback: string, hardFallback?: string) => string;
    sanitizeTheme: (value: unknown, fallbackTheme: Theme) => Theme;
    sanitizeDualTheme: (value: unknown, fallbackTheme?: DualTheme) => DualTheme;
}

const cjsSanitizer = createRequire(import.meta.url)('../../../shared/themeSanitizer.cjs') as SanitizerModule;

const modules: Array<[string, SanitizerModule]> = [
    ['ts', tsSanitizer],
    ['mjs', esmSanitizer as unknown as SanitizerModule],
    ['cjs', cjsSanitizer],
];

const CUSTOM_FALLBACK_THEME: Theme = {
    name: 'Fallback Theme',
    description: 'Fallback description',
    backgroundColor: '#102030',
    primaryColor: '#f0f0f0',
    accentColor: '#336699',
    secondaryColor: '#667788',
    fontStyle: 'serif',
    animationIntensity: 'calm',
    wordColors: [{ word: 'ocean', color: '#00aaff' }],
    lyricsIcons: ['Waves', 'Moon'],
    provider: 'CustomFallback',
};

const CUSTOM_FALLBACK_DUAL: DualTheme = {
    light: {
        ...CUSTOM_FALLBACK_THEME,
        name: 'Fallback Light',
        backgroundColor: '#fafafa',
        primaryColor: '#111111',
    },
    dark: CUSTOM_FALLBACK_THEME,
};

describe('themeSanitizer 3-way parity (ts / mjs / cjs)', () => {
    it('exports identical FALLBACK_AI_DUAL_THEME constants', () => {
        expect(esmSanitizer.FALLBACK_AI_DUAL_THEME).toEqual(tsSanitizer.FALLBACK_AI_DUAL_THEME);
        expect(cjsSanitizer.FALLBACK_AI_DUAL_THEME).toEqual(tsSanitizer.FALLBACK_AI_DUAL_THEME);
    });

    it('agrees on isThemeHexColor across valid and invalid inputs', () => {
        const cases: Array<[unknown, boolean]> = [
            ['#abc', true],
            ['#ABCDEF', true],
            ['  #09f  ', true],
            ['#123456', true],
            ['#12', false],
            ['#1234', false],
            ['#12345678', false],
            ['#gggggg', false],
            ['ffffff', false],
            ['rgb(0, 0, 0)', false],
            ['', false],
            [null, false],
            [undefined, false],
            [123456, false],
            [{}, false],
        ];

        for (const [input, expected] of cases) {
            for (const [label, mod] of modules) {
                expect(mod.isThemeHexColor(input), `${label}: isThemeHexColor(${JSON.stringify(input)})`).toBe(expected);
            }
        }
    });

    it('agrees on normalizeThemeHexColor including fallback and hardFallback', () => {
        const cases: Array<[unknown, string, string | undefined, string]> = [
            ['#ABC', '#111111', undefined, '#aabbcc'],
            ['  #0f8  ', '#111111', undefined, '#00ff88'],
            ['#123456', '#111111', undefined, '#123456'],
            ['invalid', '#DEF', undefined, '#ddeeff'],
            [null, 'also-bad', undefined, '#ffffff'],
            [undefined, 'also-bad', '#000000', '#000000'],
        ];

        for (const [value, fallback, hardFallback, expected] of cases) {
            for (const [label, mod] of modules) {
                const actual = hardFallback === undefined
                    ? mod.normalizeThemeHexColor(value, fallback)
                    : mod.normalizeThemeHexColor(value, fallback, hardFallback);
                expect(actual, `${label}: normalizeThemeHexColor(${JSON.stringify(value)})`).toBe(expected);
            }
        }
    });

    it('preserves fallbackTheme wordColors and lyricsIcons when source fields are undefined', () => {
        const inputs: unknown[] = [
            {},
            { name: '  Partial  ', accentColor: '#abc' },
            { wordColors: undefined, lyricsIcons: undefined },
            null,
            'not-an-object',
            ['array-is-not-record'],
        ];

        for (const input of inputs) {
            const tsResult = tsSanitizer.sanitizeTheme(input, CUSTOM_FALLBACK_THEME);
            expect(tsResult.wordColors).toEqual(CUSTOM_FALLBACK_THEME.wordColors);
            expect(tsResult.lyricsIcons).toEqual(CUSTOM_FALLBACK_THEME.lyricsIcons);

            expect(esmSanitizer.sanitizeTheme(input, CUSTOM_FALLBACK_THEME)).toEqual(tsResult);
            expect(cjsSanitizer.sanitizeTheme(input, CUSTOM_FALLBACK_THEME)).toEqual(tsResult);
        }
    });

    it('sanitizes explicit null, non-array, and empty array wordColors/lyricsIcons to empty arrays', () => {
        const invalidFieldValues: unknown[] = [null, 'bad', 42, { word: 'a', color: '#fff' }, []];

        for (const invalidValue of invalidFieldValues) {
            const input = {
                wordColors: invalidValue,
                lyricsIcons: invalidValue,
            };

            const tsResult = tsSanitizer.sanitizeTheme(input, CUSTOM_FALLBACK_THEME);
            expect(tsResult.wordColors).toEqual([]);
            expect(tsResult.lyricsIcons).toEqual([]);

            expect(esmSanitizer.sanitizeTheme(input, CUSTOM_FALLBACK_THEME)).toEqual(tsResult);
            expect(cjsSanitizer.sanitizeTheme(input, CUSTOM_FALLBACK_THEME)).toEqual(tsResult);
        }
    });

    it('sanitizes mixed valid and invalid wordColors, lyricsIcons, and theme fields identically', () => {
        const mixedInput = {
            name: '  Midnight Rain  ',
            description: '  Cool palette  ',
            backgroundColor: ' #0a1 ',
            primaryColor: 'not-a-hex',
            accentColor: '#f0a',
            secondaryColor: '#123456',
            fontStyle: 'mono',
            animationIntensity: 'chaotic',
            wordColors: [
                null,
                'str',
                { word: '   ', color: '#ffffff' },
                { word: 123, color: '#ffffff' },
                { word: '  rain  ', color: '#abc' },
                { word: 'night', color: 'bad-color' },
            ],
            lyricsIcons: [
                '  CloudRain ',
                '',
                '   ',
                null,
                123,
                'Icon1',
                'Icon2',
                'Icon3',
                'Icon4',
                'Icon5',
                'Icon6',
                'Icon7',
                'Icon8',
                'Icon9',
                'Icon10',
                'Icon11',
                'Icon12',
            ],
            provider: '  OpenAI  ',
        };

        const tsResult = tsSanitizer.sanitizeTheme(mixedInput, CUSTOM_FALLBACK_THEME);
        expect(tsResult).toEqual({
            name: 'Midnight Rain',
            description: 'Cool palette',
            backgroundColor: '#00aa11',
            primaryColor: CUSTOM_FALLBACK_THEME.primaryColor,
            accentColor: '#ff00aa',
            secondaryColor: '#123456',
            fontStyle: 'mono',
            animationIntensity: 'chaotic',
            wordColors: [
                { word: 'rain', color: '#aabbcc' },
                { word: 'night', color: '#ff00aa' },
            ],
            lyricsIcons: [
                'CloudRain',
                'Icon1',
                'Icon2',
                'Icon3',
                'Icon4',
                'Icon5',
                'Icon6',
                'Icon7',
                'Icon8',
                'Icon9',
                'Icon10',
                'Icon11',
            ],
            provider: 'OpenAI',
        });

        expect(esmSanitizer.sanitizeTheme(mixedInput, CUSTOM_FALLBACK_THEME)).toEqual(tsResult);
        expect(cjsSanitizer.sanitizeTheme(mixedInput, CUSTOM_FALLBACK_THEME)).toEqual(tsResult);
    });

    it('agrees on sanitizeDualTheme with default and custom fallbacks', () => {
        const inputs: unknown[] = [
            null,
            {},
            {
                light: { name: 'Day', accentColor: '#123' },
                dark: { name: 'Night', wordColors: null, lyricsIcons: ['Star'] },
            },
        ];

        for (const input of inputs) {
            const tsDefault = tsSanitizer.sanitizeDualTheme(input);
            expect(esmSanitizer.sanitizeDualTheme(input)).toEqual(tsDefault);
            expect(cjsSanitizer.sanitizeDualTheme(input)).toEqual(tsDefault);

            const tsCustom = tsSanitizer.sanitizeDualTheme(input, CUSTOM_FALLBACK_DUAL);
            expect(esmSanitizer.sanitizeDualTheme(input, CUSTOM_FALLBACK_DUAL)).toEqual(tsCustom);
            expect(cjsSanitizer.sanitizeDualTheme(input, CUSTOM_FALLBACK_DUAL)).toEqual(tsCustom);
        }
    });
});
