import type { Theme } from '../types';

// Filters theme lyric decorations (keyword colors and lyric icons) according to user preferences without mutating saved themes.

/** Returns a theme with disabled decoration fields cleared via shallow copy, or the original reference when unchanged. */
export const applyAiThemeDecorationPreference = (
    theme: Theme,
    wordColorsEnabled: boolean,
    lyricsIconsEnabled: boolean,
): Theme => {
    const stripWordColors = !wordColorsEnabled && Boolean(theme.wordColors?.length);
    const stripLyricsIcons = !lyricsIconsEnabled && Boolean(theme.lyricsIcons?.length);
    if (!stripWordColors && !stripLyricsIcons) {
        return theme;
    }
    return {
        ...theme,
        ...(stripWordColors ? { wordColors: [] } : {}),
        ...(stripLyricsIcons ? { lyricsIcons: [] } : {}),
    };
};
