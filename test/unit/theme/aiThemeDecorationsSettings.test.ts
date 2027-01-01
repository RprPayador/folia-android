// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Theme } from '@/types';
import { applyAiThemeDecorationPreference } from '@/utils/aiThemeDecorations';
import { compressConfig, decompressConfig } from '@/utils/appearanceCodec';

// Unit tests for AI theme lyric decoration filtering, split toggle persistence with legacy fallback, and appearance shortcode codec.

const sampleTheme: Theme = {
    name: 'Aurora',
    backgroundColor: '#0b1020',
    primaryColor: '#f8fafc',
    accentColor: '#38bdf8',
    secondaryColor: '#94a3b8',
    fontStyle: 'sans',
    animationIntensity: 'normal',
    wordColors: [{ word: 'starlight', color: '#38bdf8' }],
    lyricsIcons: ['sparkles'],
};

describe('applyAiThemeDecorationPreference', () => {
    it('returns the original theme reference when both switches are enabled', () => {
        const result = applyAiThemeDecorationPreference(sampleTheme, true, true);
        expect(result).toBe(sampleTheme);
    });

    it('clears only wordColors when keyword coloring is off without mutating the source theme', () => {
        const result = applyAiThemeDecorationPreference(sampleTheme, false, true);
        expect(result).not.toBe(sampleTheme);
        expect(result.wordColors).toEqual([]);
        expect(result.lyricsIcons).toEqual(['sparkles']);
        expect(sampleTheme.wordColors).toEqual([{ word: 'starlight', color: '#38bdf8' }]);
    });

    it('clears only lyricsIcons when lyric icons are off without mutating the source theme', () => {
        const result = applyAiThemeDecorationPreference(sampleTheme, true, false);
        expect(result).not.toBe(sampleTheme);
        expect(result.wordColors).toEqual([{ word: 'starlight', color: '#38bdf8' }]);
        expect(result.lyricsIcons).toEqual([]);
        expect(sampleTheme.lyricsIcons).toEqual(['sparkles']);
    });

    it('returns the original theme reference when disabled fields are already empty', () => {
        const bareTheme: Theme = { ...sampleTheme, wordColors: [], lyricsIcons: [] };
        expect(applyAiThemeDecorationPreference(bareTheme, false, false)).toBe(bareTheme);
    });
});

describe('useThemeSettingsStore AI theme decoration toggles', () => {
    afterEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it('defaults both toggles to true when nothing is stored', async () => {
        vi.resetModules();
        const { useThemeSettingsStore } = await import('@/stores/useThemeSettingsStore');
        const state = useThemeSettingsStore.getState();
        expect(state.aiThemeWordColorsEnabled).toBe(true);
        expect(state.aiThemeLyricsIconsEnabled).toBe(true);
    });

    it('falls back to legacy ai_theme_decorations_enabled and keeps toggles independent after editing one', async () => {
        localStorage.setItem('ai_theme_decorations_enabled', 'false');
        vi.resetModules();
        const {
            AI_THEME_DECORATIONS_ENABLED_STORAGE_KEY,
            AI_THEME_LYRICS_ICONS_ENABLED_STORAGE_KEY,
            AI_THEME_WORD_COLORS_ENABLED_STORAGE_KEY,
            useThemeSettingsStore,
        } = await import('@/stores/useThemeSettingsStore');

        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(false);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);

        useThemeSettingsStore.getState().handleToggleAiThemeWordColors(true);
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(true);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);
        expect(localStorage.getItem(AI_THEME_WORD_COLORS_ENABLED_STORAGE_KEY)).toBe('true');
        expect(localStorage.getItem(AI_THEME_LYRICS_ICONS_ENABLED_STORAGE_KEY)).toBeNull();
        expect(localStorage.getItem(AI_THEME_DECORATIONS_ENABLED_STORAGE_KEY)).toBe('false');

        // Reloading preserves the explicitly enabled wordColors while lyricsIcons still falls back to legacy false.
        vi.resetModules();
        const reloaded = await import('@/stores/useThemeSettingsStore');
        expect(reloaded.useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(true);
        expect(reloaded.useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);
    });
});

describe('appearanceCodec AI theme decoration short keys', () => {
    it('round-trips atwc and atli short keys', () => {
        const shortcode = compressConfig({
            aiThemeWordColorsEnabled: false,
            aiThemeLyricsIconsEnabled: true,
        });
        expect(decompressConfig(shortcode)).toMatchObject({
            aiThemeWordColorsEnabled: false,
            aiThemeLyricsIconsEnabled: true,
        });
    });

    it('decodes legacy atd short key from minified JSON and shortcodes', () => {
        const fromMinifiedJson = decompressConfig(JSON.stringify({ atd: false }));
        expect(fromMinifiedJson.aiThemeDecorationsEnabled).toBe(false);

        const shortcode = compressConfig({ aiThemeDecorationsEnabled: false });
        expect(decompressConfig(shortcode).aiThemeDecorationsEnabled).toBe(false);
    });
});
