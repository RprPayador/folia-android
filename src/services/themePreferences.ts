import { DualTheme, Theme } from '../types';
import {
    getStoredBoolean,
    readStoredString,
    setStoredBoolean,
    setStoredString,
} from '../stores/storagePrimitives';

// Shared helpers for persisted theme preferences and applied theme selection.

export type ThemeAnimationIntensity = Theme['animationIntensity'];
// Where a song theme comes from: the AI model reading the lyrics, or the cover's own palette.
export type ThemeGenerationSource = 'ai' | 'cover';
export type LastAppliedThemePointer = 'default' | 'ai' | 'custom';
export type ThemePreferenceSwitchState = {
    isCustomThemePreferred: boolean;
    songThemeAutoSwitchEnabled: boolean;
    songThemeAutoGenerateEnabled: boolean;
};

const THEME_ANIMATION_INTENSITY_KEY = 'theme_animation_intensity';
const THEME_GENERATION_SOURCE_KEY = 'theme_generation_source';
const THEME_AUTO_SWITCH_KEY = 'theme_auto_switch_enabled';
const THEME_AUTO_GENERATE_KEY = 'theme_auto_generate_enabled';
const LAST_APPLIED_THEME_POINTER_KEY = 'last_applied_theme_pointer';

export const isThemeAnimationIntensity = (value: unknown): value is ThemeAnimationIntensity => (
    value === 'calm' || value === 'normal' || value === 'chaotic'
);

const isLastAppliedThemePointer = (value: unknown): value is LastAppliedThemePointer => (
    value === 'default' || value === 'ai' || value === 'custom'
);

export const isThemeGenerationSource = (value: unknown): value is ThemeGenerationSource => (
    value === 'ai' || value === 'cover'
);

export const readStoredThemeGenerationSource = (): ThemeGenerationSource => {
    const storedValue = readStoredString(THEME_GENERATION_SOURCE_KEY);
    return isThemeGenerationSource(storedValue) ? storedValue : 'ai';
};

export const saveStoredThemeGenerationSource = (value: ThemeGenerationSource) => {
    setStoredString(THEME_GENERATION_SOURCE_KEY, value);
};

export const readStoredAnimationIntensity = (): ThemeAnimationIntensity => {
    const storedValue = readStoredString(THEME_ANIMATION_INTENSITY_KEY);
    return isThemeAnimationIntensity(storedValue) ? storedValue : 'normal';
};

export const saveStoredAnimationIntensity = (value: ThemeAnimationIntensity) => {
    setStoredString(THEME_ANIMATION_INTENSITY_KEY, value);
};

export const applyStoredAnimationIntensityToTheme = (theme: Theme): Theme => ({
    ...theme,
    animationIntensity: readStoredAnimationIntensity(),
});

export const applyStoredAnimationIntensityToDualTheme = (dualTheme: DualTheme): DualTheme => ({
    light: applyStoredAnimationIntensityToTheme(dualTheme.light),
    dark: applyStoredAnimationIntensityToTheme(dualTheme.dark),
});

export const readStoredThemeAutoSwitchEnabled = () => (
    readStoredString(THEME_AUTO_SWITCH_KEY) !== 'false'
);

export const saveStoredThemeAutoSwitchEnabled = (enabled: boolean) => {
    setStoredBoolean(THEME_AUTO_SWITCH_KEY, enabled);
};

export const readStoredThemeAutoGenerateEnabled = () => (
    getStoredBoolean(THEME_AUTO_GENERATE_KEY, false)
);

export const saveStoredThemeAutoGenerateEnabled = (enabled: boolean) => {
    setStoredBoolean(THEME_AUTO_GENERATE_KEY, enabled);
};

export const resolveCustomThemePreferenceChange = (
    state: ThemePreferenceSwitchState,
    enabled: boolean,
): ThemePreferenceSwitchState => (
    enabled
        ? {
            isCustomThemePreferred: true,
            songThemeAutoSwitchEnabled: false,
            songThemeAutoGenerateEnabled: false,
        }
        : {
            ...state,
            isCustomThemePreferred: false,
        }
);

export const resolveSongThemeAutoSwitchChange = (
    state: ThemePreferenceSwitchState,
    enabled: boolean,
): ThemePreferenceSwitchState => (
    enabled
        ? {
            ...state,
            isCustomThemePreferred: false,
            songThemeAutoSwitchEnabled: true,
        }
        : {
            ...state,
            songThemeAutoSwitchEnabled: false,
            songThemeAutoGenerateEnabled: false,
        }
);

export const resolveSongThemeAutoGenerateChange = (
    state: ThemePreferenceSwitchState,
    enabled: boolean,
): ThemePreferenceSwitchState => (
    enabled
        ? {
            ...state,
            isCustomThemePreferred: false,
            songThemeAutoSwitchEnabled: true,
            songThemeAutoGenerateEnabled: true,
        }
        : {
            ...state,
            songThemeAutoGenerateEnabled: false,
        }
);

export const readStoredLastAppliedThemePointer = (): LastAppliedThemePointer => {
    const storedValue = readStoredString(LAST_APPLIED_THEME_POINTER_KEY);
    return isLastAppliedThemePointer(storedValue) ? storedValue : 'default';
};

export const saveStoredLastAppliedThemePointer = (pointer: LastAppliedThemePointer) => {
    setStoredString(LAST_APPLIED_THEME_POINTER_KEY, pointer);
};
