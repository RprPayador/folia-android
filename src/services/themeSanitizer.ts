import {
    FALLBACK_AI_DUAL_THEME as sharedFallbackAiDualTheme,
    isThemeHexColor as sharedIsThemeHexColor,
    normalizeThemeHexColor as sharedNormalizeThemeHexColor,
    sanitizeDualTheme as sharedSanitizeDualTheme,
    sanitizeTheme as sharedSanitizeTheme,
} from '../../shared/themeSanitizer.mjs';
import type { DualTheme, Theme } from '../types';

// src/services/themeSanitizer.ts
// Thin TypeScript wrapper over shared/themeSanitizer.mjs so browser, API handlers, and workers share one ESM implementation.

export const FALLBACK_AI_DUAL_THEME: DualTheme = sharedFallbackAiDualTheme;

/** Whether `value` is a hex color a theme takes (`#rgb` or `#rrggbb`). */
export const isThemeHexColor = (value: unknown): value is string => sharedIsThemeHexColor(value);

export const normalizeThemeHexColor = (
    value: unknown,
    fallback: string,
    hardFallback = '#ffffff',
): string => sharedNormalizeThemeHexColor(value, fallback, hardFallback);

export const sanitizeTheme = (
    value: unknown,
    fallbackTheme: Theme,
): Theme => sharedSanitizeTheme(value, fallbackTheme) as Theme;

export const sanitizeDualTheme = (
    value: unknown,
    fallbackTheme: DualTheme = FALLBACK_AI_DUAL_THEME,
): DualTheme => sharedSanitizeDualTheme(value, fallbackTheme);
