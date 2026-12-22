import type { CSSProperties } from 'react';
import type { Theme } from '../../../types';
import { getContrastRatio, parseThemeColor } from '../../../utils/themeColorMath';

// src/components/app/presentation/buildAppStyle.ts

/**
 * 画在强调色上的前景色（--text-on-accent）：从底色与正文色里挑与强调色对比度更高的那个。
 * 缺省暗色主题的强调色就是正文色（#f4f4f5），正文色画在强调色上会白底白字；日光缺省主题里底色画在强调色上对比又不够。
 * 只在这两个主题色之间挑（不引入第三种颜色），相同时取底色。
 */
export const resolveTextOnAccent = (accentColor: string, backgroundColor: string, primaryColor: string): string => (
    getContrastRatio(primaryColor, accentColor) > getContrastRatio(backgroundColor, accentColor)
        ? primaryColor
        : backgroundColor
);

const supportsColorMix = (): boolean => (
    typeof CSS === 'undefined'
    || typeof CSS.supports !== 'function'
    || CSS.supports('color', 'color-mix(in srgb, #000, #fff)')
);

/** Shared tertiary ink token matching WCAG AA thresholds (62% daylight, 55% dark). */
export const resolveTertiaryText = (primaryColor: string, isDaylight: boolean): string => {
    const percent = isDaylight ? 62 : 55;
    if (supportsColorMix()) {
        return `color-mix(in srgb, var(--text-primary) ${percent}%, transparent)`;
    }
    const parsed = parseThemeColor(primaryColor);
    const rgb = parsed
        ? `${parsed.r}, ${parsed.g}, ${parsed.b}`
        : (isDaylight ? '28, 25, 23' : '244, 244, 245');
    return `rgba(${rgb}, ${(percent / 100).toFixed(2)})`;
};

// Builds CSS custom properties for the top-level app shell theme surface.
export const buildAppStyle = ({
    bgMode,
    isDaylight,
    theme,
    daylightTheme,
    defaultTheme,
    transparentBackground = false,
}: {
    bgMode: string;
    isDaylight: boolean;
    theme: Theme;
    daylightTheme: Theme;
    defaultTheme: Theme;
    transparentBackground?: boolean;
}) => {
    const backgroundColor = bgMode === 'default' ? (isDaylight ? daylightTheme.backgroundColor : defaultTheme.backgroundColor) : theme.backgroundColor;
    return {
        '--bg-color': backgroundColor,
        '--text-primary': theme.primaryColor,
        '--text-secondary': theme.secondaryColor,
        '--text-tertiary': resolveTertiaryText(theme.primaryColor, isDaylight),
        '--text-accent': theme.accentColor,
        '--text-on-accent': resolveTextOnAccent(theme.accentColor, backgroundColor, theme.primaryColor),
        backgroundColor: transparentBackground ? 'transparent' : 'var(--bg-color)',
        color: 'var(--text-primary)',
    } satisfies CSSProperties & Record<`--${string}`, string>;
};
