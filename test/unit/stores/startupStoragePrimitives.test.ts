// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// test/unit/stores/startupStoragePrimitives.test.ts
// 静态契约与受限存储启动门禁：禁止 src/stores/ 与 src/i18n/ 除 storagePrimitives.ts 外裸调 localStorage.，
// 并验证 window.localStorage 抛出 SecurityError 时，国际化配置与全部核心启动 Store 均可安全加载并回退默认值。

const REPO_ROOT = path.resolve(__dirname, '../../..');
const ALLOWED_STORAGE_PRIMITIVES_FILE = 'src/stores/storagePrimitives.ts';

const collectSourceFiles = (dir: string): string[] => (
    readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
        const relative = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) {
            return relative === 'src/i18n/locales' ? [] : collectSourceFiles(relative);
        }
        return /\.(?:ts|tsx)$/.test(entry.name) ? [relative] : [];
    })
);

const stripComments = (source: string): string => (
    source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
);

describe('startup storage primitives contract', () => {
    it('forbids bare localStorage. access in src/stores/ and src/i18n/ outside storagePrimitives.ts', () => {
        const files = [
            ...collectSourceFiles('src/stores'),
            ...collectSourceFiles('src/i18n'),
        ].filter((file) => file !== ALLOWED_STORAGE_PRIMITIVES_FILE);

        const offenders = files.filter((file) => {
            const source = stripComments(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
            return /\blocalStorage\s*\./.test(source);
        });

        expect(offenders).toEqual([]);
    });
});

describe('restricted storage (SecurityError) startup module evaluation', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');

    afterEach(() => {
        if (originalDescriptor) {
            Object.defineProperty(window, 'localStorage', originalDescriptor);
        }
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('evaluates i18n config and all core startup stores without throwing when window.localStorage throws SecurityError', async () => {
        vi.resetModules();
        Object.defineProperty(window, 'localStorage', {
            configurable: true,
            get() {
                throw new DOMException('storage denied', 'SecurityError');
            },
        });

        const [
            i18nMod,
            playbackMod,
            themeMod,
            playerChromeMod,
            sleepTimerMod,
            searchNavigationMod,
            visualizerPersistenceMod,
            visualizerStoreMod,
            typographyMod,
            automixMod,
            stageMod,
        ] = await Promise.all([
            import('../../../src/i18n/config'),
            import('../../../src/stores/usePlaybackStore'),
            import('../../../src/stores/useThemeSettingsStore'),
            import('../../../src/stores/usePlayerChromeSettingsStore'),
            import('../../../src/stores/useSleepTimerStore'),
            import('../../../src/stores/useSearchNavigationStore'),
            import('../../../src/stores/visualizerSettingsPersistence'),
            import('../../../src/stores/useVisualizerSettingsStore'),
            import('../../../src/stores/useTypographySettingsStore'),
            import('../../../src/stores/useAutomixSettingsStore'),
            import('../../../src/stores/useStageSettingsStore'),
        ]);

        expect(i18nMod.readStoredAppLanguagePreference()).toBe('system');
        await expect(i18nMod.applyAppLanguagePreference('en')).resolves.toBe('en');

        expect(playbackMod.usePlaybackStore.getState().replayGainMode).toBe('off');

        expect(themeMod.useThemeSettingsStore.getState().disableHomeDynamicBackground).toBe(false);
        expect(themeMod.useThemeSettingsStore.getState().isDaylight).toBe(false);

        expect(playerChromeMod.usePlayerChromeSettingsStore.getState().autoHidePlayerChrome).toBe(false);
        expect(() => playerChromeMod.usePlayerChromeSettingsStore.getState().handleToggleAutoHidePlayerChrome(true)).not.toThrow();
        expect(playerChromeMod.usePlayerChromeSettingsStore.getState().autoHidePlayerChrome).toBe(true);

        expect(sleepTimerMod.useSleepTimerStore.getState().sleepTimerHours).toBe(0);
        expect(sleepTimerMod.useSleepTimerStore.getState().sleepTimerMinutes).toBe(0);
        expect(() => sleepTimerMod.useSleepTimerStore.getState().handleSetSleepTimerMinutes(15)).not.toThrow();
        expect(sleepTimerMod.useSleepTimerStore.getState().sleepTimerMinutes).toBe(15);

        expect(searchNavigationMod.useSearchNavigationStore.getState().homeViewTab).toBe('playlist');
        expect(() => searchNavigationMod.useSearchNavigationStore.getState().setHomeViewTab('local')).not.toThrow();
        expect(searchNavigationMod.useSearchNavigationStore.getState().homeViewTab).toBe('local');

        expect(visualizerPersistenceMod.readStoredBackgroundOpacity()).toBe(0.75);
        expect(visualizerPersistenceMod.readStoredVisualizerOpacity()).toBe(1);
        expect(visualizerPersistenceMod.readStoredVisualizerFrameRate()).toBe('off');
        expect(visualizerStoreMod.useVisualizerSettingsStore.getState().backgroundOpacity).toBe(0.75);
        expect(() => visualizerStoreMod.useVisualizerSettingsStore.getState().handleSetBackgroundOpacity(0.5)).not.toThrow();
        expect(visualizerStoreMod.useVisualizerSettingsStore.getState().backgroundOpacity).toBe(0.5);

        expect(typographyMod.useTypographySettingsStore.getState().lyricsFontStyle).toBe('sans');
        expect(typographyMod.useTypographySettingsStore.getState().lyricsFontScale).toBe(1);
        expect(() => typographyMod.useTypographySettingsStore.getState().handleSetLyricsFontStyle('serif')).not.toThrow();
        expect(typographyMod.useTypographySettingsStore.getState().lyricsFontStyle).toBe('serif');

        expect(automixMod.useAutomixSettingsStore.getState().automixEnabled).toBe(false);
        expect(automixMod.useAutomixSettingsStore.getState().transitionAnimationCard).toBe(false);
        expect(() => automixMod.useAutomixSettingsStore.getState().handleSetCrossfadeMaxSec(6)).not.toThrow();

        expect(stageMod.useStageSettingsStore.getState().webObsThemeMode).toBe('builtin');
        expect(stageMod.useStageSettingsStore.getState().stageTrackPillMode).toBe('auto');
        expect(stageMod.useStageSettingsStore.getState().stageTrackPillTimeoutSec).toBe(10);
        expect(() => stageMod.useStageSettingsStore.getState().setWebObsThemeMode('static')).not.toThrow();
        expect(stageMod.useStageSettingsStore.getState().webObsThemeMode).toBe('static');
    }, 30_000);
});
