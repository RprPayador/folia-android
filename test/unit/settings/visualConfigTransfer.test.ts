// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { applyImportedConfig, buildCurrentConfig, planConfigImport, type ConfigThemeControls } from '@/components/modal/settings/pages/storage/visualConfigTransfer';
import { importFoliumParams, snapshotFoliumParams } from '@/mods/params/paramStore';
import { useStageSettingsStore } from '@/stores/useStageSettingsStore';
import { useLatticeSettingsStore } from '@/stores/useLatticeSettingsStore';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import type { DualTheme } from '@/types';
import { compressConfig, type AppearanceConfig } from '@/utils/appearanceCodec';
import { ACTIVATE_CUSTOM_THEME_KEY, THEME_DARK_KEY } from '@/utils/appearanceImportPlan';

// test/unit/settings/visualConfigTransfer.test.ts
// Applying an imported config: which picked field ends up in which store, and what is left alone.
// Nobody sees this by looking: a field applied to the wrong place, or one applied without being
// picked, only shows up later as a setting that changed by itself. The cases are the ones that
// differ in where a value goes: a settings store, the now playing card's store, the app shell.

const dual = (name: string) => ({ light: { name: `${name} light` }, dark: { name: `${name} dark` } }) as unknown as DualTheme;

const controls = (over: Partial<ConfigThemeControls> = {}): ConfigThemeControls => ({
    bgMode: 'default',
    aiTheme: null,
    customTheme: null,
    isCustomThemePreferred: false,
    songThemeAutoSwitchEnabled: true,
    songThemeAutoGenerateEnabled: false,
    onSaveCustomTheme: vi.fn(),
    onApplyCustomTheme: vi.fn(),
    onToggleSongThemeAutoSwitch: vi.fn(),
    onToggleSongThemeAutoGenerate: vi.fn(),
    onChangeThemeGenerationSource: vi.fn(),
    ...over,
});

describe('applyImportedConfig', () => {
    it('applies the picked fields and leaves the others as they are', () => {
        const before = useVisualizerSettingsStore.getState().backgroundOpacity;

        applyImportedConfig({ visualizerOpacity: 0.5, backgroundOpacity: before === 0.3 ? 0.4 : 0.3 }, ['visualizerOpacity'], controls());

        expect(useVisualizerSettingsStore.getState().visualizerOpacity).toBe(0.5);
        expect(useVisualizerSettingsStore.getState().backgroundOpacity).toBe(before);
    });

    it('writes the now playing card to its store', () => {
        applyImportedConfig(
            { stageTrackPillMode: 'always', stageTrackPillTimeoutSec: 20, stageTrackPillOnHome: true },
            ['stageTrackPillMode', 'stageTrackPillTimeoutSec', 'stageTrackPillOnHome'],
            controls(),
        );

        const card = useStageSettingsStore.getState();
        expect([card.stageTrackPillMode, card.stageTrackPillTimeoutSec, card.stageTrackPillOnHome]).toEqual(['always', 20, true]);
    });

    it('skips a card mode it does not know and a timeout that is not a number', () => {
        useStageSettingsStore.getState().handleSetStageTrackPillMode('never');
        useStageSettingsStore.getState().handleSetStageTrackPillTimeoutSec(12);

        applyImportedConfig(
            { stageTrackPillMode: 'sometimes', stageTrackPillTimeoutSec: 'soon' } as unknown as AppearanceConfig,
            ['stageTrackPillMode', 'stageTrackPillTimeoutSec'],
            controls(),
        );

        const card = useStageSettingsStore.getState();
        expect([card.stageTrackPillMode, card.stageTrackPillTimeoutSec]).toEqual(['never', 12]);
    });

    // 用户 2026-11-08 定：歌词画布的分辨率与抗锯齿进外观配置（OBS 页面看得到）；导出带上，导入读成合法值
    it('exports and imports the lyric render quality', () => {
        useVisualizerSettingsStore.getState().handleSetLyricRenderQuality({ scale: 1.5, antialias: 'on' });
        expect((buildCurrentConfig(controls(), 'none') as Record<string, unknown>).lyricRenderQuality).toEqual({ scale: 1.5, antialias: 'on' });
        applyImportedConfig({ lyricRenderQuality: { scale: 0.75, antialias: 'sharp' } } as unknown as AppearanceConfig, ['lyricRenderQuality'], controls());
        expect(useVisualizerSettingsStore.getState().lyricRenderQuality).toEqual({ scale: 0.75, antialias: 'auto' });
        useVisualizerSettingsStore.getState().handleSetLyricRenderQuality({ scale: 1, antialias: 'auto' });
    });

    it('turns following the system theme on and off', () => {
        applyImportedConfig({ followSystemTheme: true }, ['followSystemTheme'], controls());
        expect(useThemeSettingsStore.getState().followSystemTheme).toBe(true);

        applyImportedConfig({ followSystemTheme: false }, ['followSystemTheme'], controls());
        expect(useThemeSettingsStore.getState().followSystemTheme).toBe(false);
    });

    it('exports and imports split AI theme decoration toggles and honors legacy aiThemeDecorationsEnabled with split precedence', () => {
        const themeStore = useThemeSettingsStore.getState();
        onTestFinished(() => {
            themeStore.handleToggleAiThemeWordColors(true);
            themeStore.handleToggleAiThemeLyricsIcons(true);
        });

        themeStore.handleToggleAiThemeWordColors(false);
        themeStore.handleToggleAiThemeLyricsIcons(true);
        const exported = buildCurrentConfig(controls(), 'none');
        expect(exported.aiThemeWordColorsEnabled).toBe(false);
        expect(exported.aiThemeLyricsIconsEnabled).toBe(true);

        // Legacy combined flag sets both switches when split flags are absent.
        applyImportedConfig({ aiThemeDecorationsEnabled: false }, ['aiThemeDecorationsEnabled'], controls());
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(false);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);

        // Split flags take precedence over the legacy combined flag.
        applyImportedConfig(
            { aiThemeDecorationsEnabled: false, aiThemeWordColorsEnabled: true },
            ['aiThemeDecorationsEnabled', 'aiThemeWordColorsEnabled'],
            controls(),
        );
        expect(useThemeSettingsStore.getState().aiThemeWordColorsEnabled).toBe(true);
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);

        // Unselected split flag is left untouched.
        applyImportedConfig({ aiThemeLyricsIconsEnabled: true }, [], controls());
        expect(useThemeSettingsStore.getState().aiThemeLyricsIconsEnabled).toBe(false);

        // Plan skips legacy aiThemeDecorationsEnabled when both split fields are present.
        const { plan } = planConfigImport(
            compressConfig({ aiThemeDecorationsEnabled: false, aiThemeWordColorsEnabled: true, aiThemeLyricsIconsEnabled: true }),
            controls(),
        );
        expect(plan.changes.map(change => change.key)).toContain('aiThemeLyricsIconsEnabled');
        expect(plan.changes.map(change => change.key)).not.toContain('aiThemeDecorationsEnabled');
    });

    it('writes numbering only the playing song to the tile wall store, and only when picked', () => {
        onTestFinished(() => useLatticeSettingsStore.getState().handleToggleLatticeBadgeCurrentOnly(false));
        applyImportedConfig({ latticeBadgeCurrentOnly: true }, ['latticeBadgeCurrentOnly'], controls());
        expect(useLatticeSettingsStore.getState().latticeBadgeCurrentOnly).toBe(true);

        applyImportedConfig({ latticeBadgeCurrentOnly: false }, [], controls());
        expect(useLatticeSettingsStore.getState().latticeBadgeCurrentOnly).toBe(true);

        applyImportedConfig({ latticeBadgeCurrentOnly: false }, ['latticeBadgeCurrentOnly'], controls());
        expect(useLatticeSettingsStore.getState().latticeBadgeCurrentOnly).toBe(false);
    });

    it('takes the picked side of an incoming theme and keeps the saved other side', () => {
        const saved = dual('saved');
        const incoming = dual('incoming');
        const theme = controls({ customTheme: saved });

        applyImportedConfig({ theme: incoming }, [THEME_DARK_KEY], theme);

        expect(theme.onSaveCustomTheme).toHaveBeenCalledWith({ light: saved.light, dark: incoming.dark });
        expect(theme.onApplyCustomTheme).not.toHaveBeenCalled();
    });

    it('only switches to the custom theme when no side is to be saved', () => {
        const theme = controls({ customTheme: dual('saved') });

        applyImportedConfig({ theme: dual('saved') }, [ACTIVATE_CUSTOM_THEME_KEY], theme);

        expect(theme.onApplyCustomTheme).toHaveBeenCalledTimes(1);
        expect(theme.onSaveCustomTheme).not.toHaveBeenCalled();
    });

    it('hands the song theme switches to the app shell, and no source it does not know', () => {
        const theme = controls();

        applyImportedConfig(
            { songThemeAutoSwitchEnabled: false, songThemeAutoGenerateEnabled: true, themeGenerationSource: 'somewhere' } as unknown as AppearanceConfig,
            ['songThemeAutoSwitchEnabled', 'songThemeAutoGenerateEnabled', 'themeGenerationSource'],
            theme,
        );

        expect(theme.onToggleSongThemeAutoSwitch).toHaveBeenCalledWith(false);
        expect(theme.onToggleSongThemeAutoGenerate).toHaveBeenCalledWith(true);
        expect(theme.onChangeThemeGenerationSource).not.toHaveBeenCalled();

        applyImportedConfig({ themeGenerationSource: 'cover' }, ['themeGenerationSource'], theme);
        expect(theme.onChangeThemeGenerationSource).toHaveBeenCalledWith('cover');
    });
});

describe('buildCurrentConfig', () => {
    it('carries the chosen theme, or none, and the two song theme switches', () => {
        const theme = controls({ aiTheme: dual('ai'), customTheme: dual('custom'), songThemeAutoGenerateEnabled: true });

        expect(buildCurrentConfig(theme, 'ai').theme).toBe(theme.aiTheme);
        expect(buildCurrentConfig(theme, 'custom').theme).toBe(theme.customTheme);
        const bare = buildCurrentConfig(theme, 'none');
        expect(bare.theme).toBeNull();
        expect([bare.songThemeAutoSwitchEnabled, bare.songThemeAutoGenerateEnabled]).toEqual([true, true]);
    });
});

describe('foliumParams config transfer round-trip', () => {
    it('exports, diffs against snapshotFoliumParams, applies when selected, and skips when deselected', () => {
        const originalParams = snapshotFoliumParams();
        onTestFinished(() => importFoliumParams(originalParams));

        const theme = controls();
        importFoliumParams({ 'visualizer:nebula': { speed: 2, glow: true } });

        const exported = buildCurrentConfig(theme, 'none');
        expect(exported.foliumParams).toEqual({ 'visualizer:nebula': { speed: 2, glow: true } });
        const encoded = compressConfig(exported as AppearanceConfig);

        // Switch local params to a different state and plan import.
        importFoliumParams({
            'visualizer:nebula': { speed: 1 },
            'visualizer:legacy': { opacity: 0.5 },
        });
        const { config, plan } = planConfigImport(encoded, theme);
        const foliumChange = plan.changes.find(c => c.key === 'foliumParams');
        expect(foliumChange).toBeDefined();
        expect(foliumChange?.group).toBe('visualizer');
        expect(foliumChange?.children).toEqual(expect.arrayContaining([
            { group: 'visualizer', key: 'visualizer:nebula.speed', from: 1, to: 2 },
            { group: 'visualizer', key: 'visualizer:nebula.glow', from: undefined, to: true },
            { group: 'visualizer', key: 'visualizer:legacy.opacity', from: 0.5, to: undefined },
        ]));

        // Skipping foliumParams keeps existing params untouched.
        applyImportedConfig(config, [], theme);
        expect(snapshotFoliumParams()).toEqual({
            'visualizer:nebula': { speed: 1 },
            'visualizer:legacy': { opacity: 0.5 },
        });

        // Selecting foliumParams replaces stored params and converges on re-import.
        applyImportedConfig(config, ['foliumParams'], theme);
        expect(snapshotFoliumParams()).toEqual({ 'visualizer:nebula': { speed: 2, glow: true } });

        const secondPlan = planConfigImport(encoded, theme).plan;
        expect(secondPlan.changes.some(c => c.key === 'foliumParams')).toBe(false);
        expect(secondPlan.unchanged.some(c => c.key === 'foliumParams')).toBe(true);
    });
});
