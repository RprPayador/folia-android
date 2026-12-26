import { Boxes, Cable, Contrast, Database, Gauge, Keyboard, LayoutGrid, Link2, Monitor, MonitorPlay, PictureInPicture2, PlayCircle, SlidersHorizontal, Sparkles, Terminal, TextAlignStart, type LucideIcon } from 'lucide-react';
// src/components/modal/settings/navigation/settingsNavModel.ts
// Single source of truth for the settings categories: their order in the side list, their grouping,
// icons and names. A category is cut by what the listener is looking at or doing, so each page holds
// one subject; which page an option is on is settingsAnchorModel's and the page files' to say.

export type SettingsSectionId =
    | 'appearance'
    | 'player'
    | 'home'
    | 'graphics'
    | 'playback'
    | 'lyrics'
    | 'sources'
    | 'general'
    | 'interaction'
    | 'integration'
    | 'ai'
    | 'storage'
    | 'desktop'
    | 'remote'
    | 'mods'
    | 'developer';

export interface SettingsNavItem {
    id: SettingsSectionId;
    icon: LucideIcon;
    label: string;
}

export interface SettingsNavGroup {
    id: string;
    label: string;
    items: SettingsNavItem[];
}

type Translate = (key: string) => string;

interface SectionSpec {
    id: SettingsSectionId;
    icon: LucideIcon;
    labelKey: string;
    /** Sections that only exist on the desktop build (unless androidSupported is also true). */
    electronOnly?: boolean;
    /** Enables an electronOnly section in Android builds with its Android equivalent implementation. */
    androidSupported?: boolean;
    /** Hides a section on Android builds when its controls are desktop/keyboard-only. */
    hideOnAndroid?: boolean;
}

interface GroupSpec {
    id: string;
    labelKey: string;
    sections: SectionSpec[];
}

export const SETTINGS_NAV_GROUP_SPECS: GroupSpec[] = [
    {
        id: 'interface',
        labelKey: 'options.settingsGroupInterface',
        sections: [
            { id: 'appearance', icon: Contrast, labelKey: 'options.settingsPageAppearance' },
            { id: 'player', icon: MonitorPlay, labelKey: 'options.settingsPagePlayer' },
            { id: 'home', icon: LayoutGrid, labelKey: 'options.settingsPageHome' },
            { id: 'graphics', icon: Gauge, labelKey: 'options.settingsPageGraphics' },
        ],
    },
    {
        id: 'music',
        labelKey: 'options.settingsGroupMusic',
        sections: [
            { id: 'playback', icon: PlayCircle, labelKey: 'options.settingsPagePlayback' },
            { id: 'lyrics', icon: TextAlignStart, labelKey: 'options.settingsPageLyrics' },
            // Folium 2.0 (plan §5.3): every online source's state. Android renders its bundled source overview here.
            { id: 'sources', icon: Cable, labelKey: 'options.settingsPageSources', electronOnly: true, androidSupported: true },
        ],
    },
    {
        id: 'app',
        labelKey: 'options.settingsGroupApp',
        sections: [
            { id: 'general', icon: SlidersHorizontal, labelKey: 'options.settingsPageGeneral' },
            { id: 'interaction', icon: Keyboard, labelKey: 'options.settingsPageInteraction', hideOnAndroid: true },
            { id: 'integration', icon: Link2, labelKey: 'options.settingsPageIntegration' },
            // 所有 AI 功能共用的接口与密钥：桌面端走主进程 safeStorage，Android 走 Keystore 加密存储与原生代理。
            { id: 'ai', icon: Sparkles, labelKey: 'options.settingsPageAi', electronOnly: true, androidSupported: true },
            { id: 'storage', icon: Database, labelKey: 'options.settingsPageStorage' },
            { id: 'desktop', icon: Monitor, labelKey: 'options.settingsPageDesktop', electronOnly: true },
            // The Remote Control window is a desktop-app window; its settings key opens this page.
            { id: 'remote', icon: PictureInPicture2, labelKey: 'options.settingsPageRemote', electronOnly: true },
        ],
    },
    {
        id: 'advanced',
        labelKey: 'options.settingsGroupAdvanced',
        sections: [
            // The loader only exists in the desktop main process; on web there is nothing to switch on.
            { id: 'mods', icon: Boxes, labelKey: 'options.settingsPageMods', electronOnly: true },
            { id: 'developer', icon: Terminal, labelKey: 'options.settingsPageDeveloper' },
        ],
    },
];

/** Whether a settings section is visible in the sidebar for the given runtime. */
export const isSettingsSectionVisible = (
    section: Pick<SectionSpec, 'electronOnly' | 'androidSupported' | 'hideOnAndroid'>,
    options: { isElectron: boolean; isAndroid?: boolean },
): boolean => {
    if (options.isAndroid && section.hideOnAndroid) {
        return false;
    }
    return !section.electronOnly || options.isElectron || (Boolean(options.isAndroid) && Boolean(section.androidSupported));
};

/** Resolves the grouping into translated nav items, keeping desktop/Android-supported sections for this runtime. */
export const buildSettingsNavGroups = (t: Translate, options: { isElectron: boolean; isAndroid?: boolean }): SettingsNavGroup[] => (
    SETTINGS_NAV_GROUP_SPECS
        .map(group => ({
            id: group.id,
            label: t(group.labelKey),
            items: group.sections
                .filter(section => isSettingsSectionVisible(section, options))
                .map(section => ({
                    id: section.id,
                    icon: section.icon,
                    label: t(section.labelKey),
                })),
        }))
        .filter(group => group.items.length > 0)
);

export const flattenSettingsNavItems = (groups: SettingsNavGroup[]): SettingsNavItem[] => (
    groups.flatMap(group => group.items)
);

export const findSettingsNavItem = (groups: SettingsNavGroup[], id: SettingsSectionId): SettingsNavItem | undefined => (
    flattenSettingsNavItems(groups).find(item => item.id === id)
);
