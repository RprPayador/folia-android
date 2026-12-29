import { option, type SettingsGroupDef, type SettingsOptionDef } from '../kit/options';
import { getElectronBridge } from '../../../../platform/runtime';
import { hasWallpaperDisplayChoice } from './desktop/wallpaperDisplays';

// src/components/modal/settings/pages/electronOnlyPageOptions.ts
// Lightweight search-index metadata for electronOnly settings pages (desktop, remote, mods).
// Kept separate from their React page components so Android builds can keep the full
// Record<SettingsSectionId, ...> registry and desktop search entries without statically bundling
// those desktop-only page trees.

export const DESKTOP_WINDOW_GROUP: SettingsGroupDef = {
    id: 'desktopTrayBehavior',
    titleKey: 'options.desktopTrayBehavior',
    electronOnly: true,
};

export const DESKTOP_OPTION_MAP = {
    uiZoom: option(DESKTOP_WINDOW_GROUP, 'uiZoom', 'options.uiZoom'),
    uiZoomStep: option(DESKTOP_WINDOW_GROUP, 'uiZoomStep', 'options.uiZoomStep'),
    minimizeToTray: option(DESKTOP_WINDOW_GROUP, 'minimizeToTray', 'options.minimizeToTray'),
    closeToTray: option(DESKTOP_WINDOW_GROUP, 'closeToTray', 'options.closeToTray'),
    hideTaskbarIcon: option(DESKTOP_WINDOW_GROUP, 'hideTaskbarIcon', 'options.hideTaskbarIcon'),
    titlebarSide: option(DESKTOP_WINDOW_GROUP, 'titlebarSide', 'options.titlebarSide'),
    hideFullscreenButton: option(DESKTOP_WINDOW_GROUP, 'hideFullscreenButton', 'options.hideFullscreenButton'),
    nativeMacFullscreen: option(DESKTOP_WINDOW_GROUP, 'useNativeMacFullscreenButton', 'options.useNativeMacFullscreenButton'),
    nativeMacTrafficLights: option(DESKTOP_WINDOW_GROUP, 'useNativeMacTrafficLights', 'options.useNativeMacTrafficLights'),
    wallpaperMode: option(DESKTOP_WINDOW_GROUP, 'wallpaperMode', 'options.wallpaperMode'),
    // Drawn only with more than one display connected, where wallpaper mode can use any of them.
    wallpaperDisplay: option(DESKTOP_WINDOW_GROUP, 'wallpaperDisplay', 'options.wallpaperDisplay', { available: hasWallpaperDisplayChoice }),
    wallpaperDock: option(DESKTOP_WINDOW_GROUP, 'wallpaperMacAutohideDock', 'options.wallpaperMacAutohideDock'),
};

const DESKTOP_PLATFORM = getElectronBridge()?.platform;
const IS_DESKTOP_MAC = DESKTOP_PLATFORM === 'darwin';
const DESKTOP_MAC_ONLY: SettingsOptionDef[] = [
    DESKTOP_OPTION_MAP.nativeMacFullscreen,
    DESKTOP_OPTION_MAP.nativeMacTrafficLights,
    DESKTOP_OPTION_MAP.wallpaperDock,
];

// The search lists the macOS rows only on macOS.
export const DESKTOP_PAGE_OPTIONS: SettingsOptionDef[] = Object.values(DESKTOP_OPTION_MAP)
    .filter(row => IS_DESKTOP_MAC || !DESKTOP_MAC_ONLY.includes(row));

export const ALPHA_EXPORT_GROUP: SettingsGroupDef = {
    id: 'alphaVideoExport',
    titleKey: 'options.alphaExportGroup',
    electronOnly: true,
};

export const ALPHA_EXPORT_OPTIONS = {
    ffmpeg: option(ALPHA_EXPORT_GROUP, 'alphaExportFfmpeg', 'options.alphaExportFfmpeg'),
    formats: option(ALPHA_EXPORT_GROUP, 'alphaExportFormats', 'options.alphaExportFormats'),
};

export const REMOTE_WINDOW_GROUP: SettingsGroupDef = {
    id: 'remoteControl',
    titleKey: 'options.remoteControlWindowGroup',
    electronOnly: true,
};

export const REMOTE_LYRICS_GROUP: SettingsGroupDef = {
    id: 'remoteLyrics',
    titleKey: 'options.remoteLyricsGroup',
    electronOnly: true,
};

export const REMOTE_OPTION_MAP = {
    remoteOpen: option(REMOTE_WINDOW_GROUP, 'remoteControlOpen', 'options.remoteControlOpen'),
    remoteTaskbarIcon: option(REMOTE_WINDOW_GROUP, 'hideRemoteControlTaskbarIcon', 'options.hideRemoteControlTaskbarIcon'),
    remoteTitlebar: option(REMOTE_WINDOW_GROUP, 'hideRemoteControlTitlebar', 'options.hideRemoteControlTitlebar'),
    remoteClickThrough: option(REMOTE_WINDOW_GROUP, 'remoteControlClickThrough', 'options.remoteControlClickThrough'),
    remoteExpandCover: option(REMOTE_WINDOW_GROUP, 'remoteControlExpandCover', 'options.remoteControlExpandCover'),
    remoteTextShade: option(REMOTE_WINDOW_GROUP, 'remoteControlTextShade', 'options.remoteControlTextShade'),
    lyricPairs: option(REMOTE_LYRICS_GROUP, 'remoteLyricPairs', 'options.remoteLyricPairs'),
    lyricRow1: option(REMOTE_LYRICS_GROUP, 'remoteLyricRow1', 'options.remoteLyricRow1'),
    lyricRow2: option(REMOTE_LYRICS_GROUP, 'remoteLyricRow2', 'options.remoteLyricRow2'),
    lyricRow3: option(REMOTE_LYRICS_GROUP, 'remoteLyricRow3', 'options.remoteLyricRow3'),
    lyricRow4: option(REMOTE_LYRICS_GROUP, 'remoteLyricRow4', 'options.remoteLyricRow4'),
};

export const REMOTE_PAGE_OPTIONS: SettingsOptionDef[] = [
    ...Object.values(REMOTE_OPTION_MAP),
    ...Object.values(ALPHA_EXPORT_OPTIONS),
];

export const MODS_SYSTEM_GROUP: SettingsGroupDef = {
    id: 'modSystem',
    titleKey: 'options.enableModSystem',
    electronOnly: true,
};

export const MODS_MANAGER_GROUP: SettingsGroupDef = {
    id: 'modList',
    titleKey: 'mods.title',
    electronOnly: true,
};

export const MODS_OPTION_MAP = {
    enabled: option(MODS_SYSTEM_GROUP, 'enableModSystem', 'options.enableModSystem'),
    community: option(MODS_SYSTEM_GROUP, 'enableCommunityMods', 'options.enableCommunityMods'),
    market: option(MODS_MANAGER_GROUP, 'modMarket', 'mods.market'),
};

export const MODS_PAGE_OPTIONS: SettingsOptionDef[] = Object.values(MODS_OPTION_MAP);

export const GLOBAL_SHORTCUTS_GROUP: SettingsGroupDef = {
    id: 'globalShortcuts',
    titleKey: 'options.settingsHeadingGlobalShortcuts',
    electronOnly: true,
};

export const GLOBAL_SHORTCUTS_OPTION_MAP = {
    slots: option(GLOBAL_SHORTCUTS_GROUP, 'globalShortcutSlots', 'options.globalShortcuts'),
};

export const GLOBAL_SHORTCUTS_OPTIONS: SettingsOptionDef[] = Object.values(GLOBAL_SHORTCUTS_OPTION_MAP);
