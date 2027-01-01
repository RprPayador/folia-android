// src/stores/useThemeSettingsStore.ts
// Day/night mode and the background-derivation switches.
//
// Split out of useSettingsUiStore so the theme has one owner. Consumers deliberately keep
// receiving isDaylight as a prop for now: it is read in 187 files, and giving each of them its
// own subscription would wake 187 components on every toggle without removing the re-render.
// Changing how it is consumed is a separate, one-shot migration.
//
// @note default_theme_daylight（OBS 链接另有 isDaylight 参数）、disable_home_dynamic_background（以及只在迁移时读的旧键 enable_home_dynamic_background） 是用户明确决定「不进外观配置导入导出」的设置（2026-11-08）：配置码也用于 web 版 OBS 链接，
// 只加 OBS 页面看得到的，这些在 OBS 页面上看不到。不要按 settings-feature-integration「视觉设置必须进
// buildCurrentConfig / compressConfig / decompressConfig / validKeys / handleImportConfig」的规则把它们补进短码或 JSON。

import { create } from 'zustand';
import i18n from '../i18n/config';

import { getStoredBoolean, getStoredString, readStoredString, setStoredBoolean } from './storagePrimitives';
import { setStatusMessage } from './useStatusMessageStore';
import { isPerfCheckSurface } from '../utils/appSurface';
import {
    getAndroidNativePlugin,
    getElectronMethod,
    isAndroidRuntime,
    type AndroidNativeThemeMode,
    type AndroidSystemThemeState,
} from '../platform/runtime';

let lastAppliedAndroidThemeSeq: number | null = null;
let followSystemSyncGeneration = 0;

const syncNativeThemePreference = (
    mode: AndroidNativeThemeMode,
): Promise<AndroidSystemThemeState | null> => {
    if (typeof window === 'undefined') return Promise.resolve(null);
    void getElectronMethod('setNativeTheme')?.(mode);
    if (isAndroidRuntime()) {
        const plugin = getAndroidNativePlugin();
        if (plugin && typeof plugin.setNativeTheme === 'function') {
            return plugin.setNativeTheme({ mode }).catch(() => null);
        }
    }
    return Promise.resolve(null);
};

export const FOLLOW_SYSTEM_THEME_STORAGE_KEY = 'follow_system_theme';
export const AI_THEME_DECORATIONS_ENABLED_STORAGE_KEY = 'ai_theme_decorations_enabled';
export const AI_THEME_WORD_COLORS_ENABLED_STORAGE_KEY = 'ai_theme_word_colors_enabled';
export const AI_THEME_LYRICS_ICONS_ENABLED_STORAGE_KEY = 'ai_theme_lyrics_icons_enabled';

type WindowWithNativeSystemTheme = Window & {
    __foliaSystemTheme?: Partial<AndroidSystemThemeState> | null;
};

export interface ResolveInitialThemeSettingsOptions {
    storedFollowSystem: string | null;
    storedDaylight: string | null;
    isAndroid: boolean;
    nativeEffectiveIsDaylight?: boolean | null;
    systemMediaIsDaylight?: boolean | null;
}

export interface InitialThemeSettings {
    followSystemTheme: boolean;
    isDaylight: boolean;
}

const readNativeEffectiveIsDaylight = (): boolean | null => {
    if (typeof window === 'undefined') {
        return null;
    }
    const nativeTheme = (window as WindowWithNativeSystemTheme).__foliaSystemTheme;
    if (!nativeTheme || typeof nativeTheme !== 'object') {
        return null;
    }
    if (typeof nativeTheme.effectiveIsDaylight === 'boolean') {
        return nativeTheme.effectiveIsDaylight;
    }
    if (typeof nativeTheme.systemIsDaylight === 'boolean') {
        return nativeTheme.systemIsDaylight;
    }
    return null;
};

export const readSystemThemeIsDaylight = (): boolean | null => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return null;
    }

    return window.matchMedia('(prefers-color-scheme: light)').matches;
};

/** Resolves initial theme polarity while defaulting Android first-install (no stored keys) to follow system without migrating existing users. */
export const resolveInitialThemeSettings = ({
    storedFollowSystem,
    storedDaylight,
    isAndroid,
    nativeEffectiveIsDaylight = null,
    systemMediaIsDaylight = null,
}: ResolveInitialThemeSettingsOptions): InitialThemeSettings => {
    const hasAnyStoredPreference = storedFollowSystem !== null || storedDaylight !== null;
    if (!hasAnyStoredPreference && isAndroid) {
        return {
            followSystemTheme: true,
            isDaylight: nativeEffectiveIsDaylight ?? systemMediaIsDaylight ?? false,
        };
    }

    const followSystemTheme = storedFollowSystem === 'true';
    const storedDaylightBool = storedDaylight === 'true';
    const isDaylight = followSystemTheme
        ? (nativeEffectiveIsDaylight ?? systemMediaIsDaylight ?? storedDaylightBool)
        : storedDaylightBool;

    return {
        followSystemTheme,
        isDaylight,
    };
};

const initialIsAndroidRuntime = isAndroidRuntime();
const {
    followSystemTheme: initialFollowSystemTheme,
    isDaylight: initialDaylight,
} = resolveInitialThemeSettings({
    storedFollowSystem: readStoredString(FOLLOW_SYSTEM_THEME_STORAGE_KEY),
    storedDaylight: readStoredString('default_theme_daylight'),
    isAndroid: initialIsAndroidRuntime,
    nativeEffectiveIsDaylight: initialIsAndroidRuntime ? readNativeEffectiveIsDaylight() : null,
    systemMediaIsDaylight: readSystemThemeIsDaylight(),
});

const DISABLE_HOME_DYNAMIC_BACKGROUND_KEY = 'disable_home_dynamic_background';
const ENABLE_HOME_DYNAMIC_BACKGROUND_KEY = 'enable_home_dynamic_background';

const readStoredDisableHomeDynamicBackground = (): boolean => {
    const saved = readStoredString(DISABLE_HOME_DYNAMIC_BACKGROUND_KEY);
    if (saved !== null) {
        return saved === 'true';
    }

    const legacySaved = getStoredString(ENABLE_HOME_DYNAMIC_BACKGROUND_KEY, '');
    if (legacySaved !== '') {
        return legacySaved !== 'true';
    }

    return false;
};

const readStoredAiThemeDecorationFlag = (storageKey: string): boolean => {
    const saved = getStoredString(storageKey, '');
    if (saved !== '') {
        return saved !== 'false';
    }

    const legacySaved = getStoredString(AI_THEME_DECORATIONS_ENABLED_STORAGE_KEY, '');
    if (legacySaved !== '') {
        return legacySaved !== 'false';
    }

    return true;
};

export type ThemeSettingsState = {
    useCoverColorBg: boolean;
    staticMode: boolean;
    disableHomeDynamicBackground: boolean;
    isDaylight: boolean;
    followSystemTheme: boolean;
    aiThemeWordColorsEnabled: boolean;
    aiThemeLyricsIconsEnabled: boolean;
    handleToggleCoverColorBg: (enable: boolean) => void;
    handleToggleStaticMode: (enable: boolean) => void;
    handleToggleDisableHomeDynamicBackground: (disable: boolean) => void;
    handleToggleAiThemeWordColors: (enable: boolean) => void;
    handleToggleAiThemeLyricsIcons: (enable: boolean) => void;
    setDaylightPreference: (isDaylight: boolean) => void;
    setDaylightPreferenceFromSystem: (isDaylight: boolean) => void;
    setFollowSystemTheme: (enabled: boolean) => void;
};

export const useThemeSettingsStore = create<ThemeSettingsState>((set, get) => ({
    useCoverColorBg: getStoredBoolean('use_cover_color_bg', false),
    staticMode: getStoredBoolean('static_mode', false),
    disableHomeDynamicBackground: readStoredDisableHomeDynamicBackground(),
    followSystemTheme: initialFollowSystemTheme,
    isDaylight: initialDaylight,
    aiThemeWordColorsEnabled: readStoredAiThemeDecorationFlag(AI_THEME_WORD_COLORS_ENABLED_STORAGE_KEY),
    aiThemeLyricsIconsEnabled: readStoredAiThemeDecorationFlag(AI_THEME_LYRICS_ICONS_ENABLED_STORAGE_KEY),
    handleToggleCoverColorBg: (enable) => {
        setStoredBoolean('use_cover_color_bg', enable);
        set({ useCoverColorBg: enable });
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'coverColorAdded' : 'coverColorDefault')),
        });
    },
    handleToggleStaticMode: (enable) => {
        setStoredBoolean('static_mode', enable);
        set({ staticMode: enable });
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (enable ? 'staticModeOn' : 'staticModeOff')),
        });
    },
    handleToggleDisableHomeDynamicBackground: (disable) => {
        setStoredBoolean('disable_home_dynamic_background', disable);
        set({ disableHomeDynamicBackground: disable });
        setStatusMessage({
            type: 'info',
            text: i18n.t('notifications.' + (disable ? 'homeBgDisabled' : 'homeBgEnabled')),
        });
    },
    handleToggleAiThemeWordColors: (enable) => {
        setStoredBoolean(AI_THEME_WORD_COLORS_ENABLED_STORAGE_KEY, enable);
        set({ aiThemeWordColorsEnabled: enable });
    },
    handleToggleAiThemeLyricsIcons: (enable) => {
        setStoredBoolean(AI_THEME_LYRICS_ICONS_ENABLED_STORAGE_KEY, enable);
        set({ aiThemeLyricsIconsEnabled: enable });
    },
    // System updates are kept separate from the manual setter so a user click can disable auto-follow.
    setDaylightPreferenceFromSystem: (enabled) => {
        if (!get().followSystemTheme) {
            return;
        }

        if (readStoredString(FOLLOW_SYSTEM_THEME_STORAGE_KEY) === null) {
            setStoredBoolean(FOLLOW_SYSTEM_THEME_STORAGE_KEY, true);
        }
        setStoredBoolean('default_theme_daylight', enabled);
        set({ isDaylight: enabled });
        void syncNativeThemePreference('system');
    },
    setFollowSystemTheme: (enabled) => {
        followSystemSyncGeneration += 1;
        const syncGen = followSystemSyncGeneration;
        lastAppliedAndroidThemeSeq = null;
        setStoredBoolean(FOLLOW_SYSTEM_THEME_STORAGE_KEY, enabled);
        set({ followSystemTheme: enabled });

        const targetMode: AndroidNativeThemeMode = enabled ? 'system' : (get().isDaylight ? 'light' : 'dark');
        const hasAndroidNativeThemeSetter = isAndroidRuntime()
            && typeof getAndroidNativePlugin()?.setNativeTheme === 'function';
        const nativeSyncPromise = syncNativeThemePreference(targetMode);

        if (enabled) {
            if (hasAndroidNativeThemeSetter) {
                void nativeSyncPromise.then(snapshot => {
                    if (syncGen !== followSystemSyncGeneration || !get().followSystemTheme) {
                        return;
                    }
                    applyAndroidSystemThemeSnapshot(snapshot);
                });
            } else {
                const systemThemeIsDaylight = readSystemThemeIsDaylight();
                if (systemThemeIsDaylight !== null) {
                    get().setDaylightPreferenceFromSystem(systemThemeIsDaylight);
                }
            }
        }
    },
    setDaylightPreference: (enabled) => {
        followSystemSyncGeneration += 1;
        lastAppliedAndroidThemeSeq = null;
        const wasFollowingSystem = get().followSystemTheme;
        if (wasFollowingSystem) {
            setStoredBoolean(FOLLOW_SYSTEM_THEME_STORAGE_KEY, false);
        }
        setStoredBoolean('default_theme_daylight', enabled);
        set({ isDaylight: enabled, ...(wasFollowingSystem ? { followSystemTheme: false } : {}) });
        void syncNativeThemePreference(enabled ? 'light' : 'dark');
    },
}));

/** Resets the monotonic Android native theme sequence watermark when listeners tear down. */
export const resetAndroidSystemThemeSeq = (): void => {
    lastAppliedAndroidThemeSeq = null;
};

/**
 * Applies a native Android system theme snapshot while auto-follow is enabled,
 * dropping stale out-of-order snapshots whose finite `seq` is older than the latest applied one.
 */
export const applyAndroidSystemThemeSnapshot = (
    state: AndroidSystemThemeState | null | undefined,
): boolean => {
    if (!state || typeof state.systemIsDaylight !== 'boolean') {
        return false;
    }
    if (!useThemeSettingsStore.getState().followSystemTheme) {
        return false;
    }
    if (typeof state.seq === 'number' && Number.isFinite(state.seq)) {
        if (lastAppliedAndroidThemeSeq !== null && state.seq < lastAppliedAndroidThemeSeq) {
            return false;
        }
        lastAppliedAndroidThemeSeq = state.seq;
    }
    if (readStoredString(FOLLOW_SYSTEM_THEME_STORAGE_KEY) === null) {
        setStoredBoolean(FOLLOW_SYSTEM_THEME_STORAGE_KEY, true);
    }
    setStoredBoolean('default_theme_daylight', state.systemIsDaylight);
    useThemeSettingsStore.setState({ isDaylight: state.systemIsDaylight });
    return true;
};

/**
 * The ThemeSettings half of the former settings snapshot, for the surfaces that
 * legitimately edit this whole domain at once. Ordinary consumers select one field instead.
 */
export const selectThemeSettingsSnapshot = (state: ThemeSettingsState) => ({
    isDaylight: state.isDaylight,
    followSystemTheme: state.followSystemTheme,
    useCoverColorBg: state.useCoverColorBg,
    staticMode: state.staticMode,
    disableHomeDynamicBackground: state.disableHomeDynamicBackground,
    aiThemeWordColorsEnabled: state.aiThemeWordColorsEnabled,
    aiThemeLyricsIconsEnabled: state.aiThemeLyricsIconsEnabled,
    setDaylightPreference: state.setDaylightPreference,
    setDaylightPreferenceFromSystem: state.setDaylightPreferenceFromSystem,
    setFollowSystemTheme: state.setFollowSystemTheme,
    handleToggleCoverColorBg: state.handleToggleCoverColorBg,
    handleToggleStaticMode: state.handleToggleStaticMode,
    handleToggleDisableHomeDynamicBackground: state.handleToggleDisableHomeDynamicBackground,
    handleToggleAiThemeWordColors: state.handleToggleAiThemeWordColors,
    handleToggleAiThemeLyricsIcons: state.handleToggleAiThemeLyricsIcons,
});

// Seed Electron / Android native theme from the stored preference at startup. Lives here rather than in
// useSettingsUiStore because it reads nothing but this domain.
// Not from the performance check's window, which may not set it (the main window has, already).
if (typeof window !== 'undefined' && !isPerfCheckSurface) {
    const initialTheme = useThemeSettingsStore.getState();
    const initialSyncGen = followSystemSyncGeneration;
    const startupSyncPromise = syncNativeThemePreference(
        initialTheme.followSystemTheme ? 'system' : (initialTheme.isDaylight ? 'light' : 'dark'),
    );
    if (initialTheme.followSystemTheme && isAndroidRuntime()) {
        void startupSyncPromise.then((snapshot) => {
            if (initialSyncGen !== followSystemSyncGeneration || !useThemeSettingsStore.getState().followSystemTheme) {
                return;
            }
            applyAndroidSystemThemeSnapshot(snapshot);
        });
    }
}

// Module-level handle for the assembly layer; an action needs no subscription.
export const handleToggleCoverColorBg = (enable: boolean) => useThemeSettingsStore.getState().handleToggleCoverColorBg(enable);
