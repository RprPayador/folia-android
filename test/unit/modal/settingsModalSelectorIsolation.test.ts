// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionValue } from 'framer-motion';
import type * as FramerMotionModule from 'framer-motion';
import { DEFAULT_THEME, BASE_DUAL_THEME } from '@/services/baseThemes';
import { useThemeSettingsStore } from '@/stores/useThemeSettingsStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import { useDesktopSettingsStore } from '@/stores/useDesktopSettingsStore';
import { useVisualizerSettingsStore } from '@/stores/useVisualizerSettingsStore';
import { useLyricSettingsStore } from '@/stores/useLyricSettingsStore';

// test/unit/modal/settingsModalSelectorIsolation.test.ts
// 渲染隔离单测：验证修改可视化调参、未消费主题/播放器栏/桌面字段时 SettingsModal 宿主与 SettingsPageContext 保持稳定，
// 以及 showLyricFilterSettings 关闭时外层 SettingsModalSubviews 不订阅歌词设置 Store。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    helpPageRenderCount: 0,
    lastPageContext: null as unknown,
    lyricFilterRenderCount: 0,
    lastLyricFilterProps: null as Record<string, unknown> | null,
    subviewsRenderCount: 0,
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: vi.fn() },
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
    }),
}));

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal<typeof FramerMotionModule>();
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
        useIsPresent: () => true,
        motion: {
            ...actual.motion,
            div: ({ children, className }: { children?: ReactNode; className?: string }) => createElement('div', { className }, children),
        },
    };
});

vi.mock('@/components/shared/useDialogA11y', () => ({
    useDialogA11y: vi.fn(),
}));

vi.mock('@/components/modal/settings/hooks/useSettingsNavigation', () => ({
    useSettingsNavigation: () => ({
        activeTab: 'options',
        setActiveTab: vi.fn(),
        activeSubview: 'appearance',
        setActiveSubview: vi.fn(),
        resolvedSettingsSection: 'appearance',
        activeSettingsNavItem: { id: 'appearance', label: 'Appearance' },
        settingsNavGroups: [],
        settingsAnchors: [],
        activeAnchorId: null,
        landOnGroup: vi.fn(),
        isWideSettingsLayout: true,
        isAndroidSingleColumn: false,
        isSearching: false,
        searchQuery: '',
        setSearchQuery: vi.fn(),
        searchHits: [],
        handleSelectSettingsSection: vi.fn(),
        handleSelectHelp: vi.fn(),
        handleSearchQueryChange: vi.fn(),
        handleSubmitSearchQuery: vi.fn(),
        ActivePage: () => {
            mocks.helpPageRenderCount += 1;
            return createElement('div', { 'data-testid': 'mock-active-page' });
        },
        handleBack: vi.fn(),
        handleSearchSelect: vi.fn(),
        clearSearch: vi.fn(),
    }),
}));

vi.mock('@/components/modal/settings/hooks/useSettingsCacheStorage', () => ({
    useSettingsCacheStorage: () => ({
        cacheStats: null,
        isLoadingCacheStats: false,
        clearingCategory: null,
        cacheDirectory: '',
        isChangingCacheDirectory: false,
        refreshCacheStats: vi.fn(),
        applyInitialCacheDirectory: vi.fn(),
        handleChooseCacheDirectory: vi.fn(() => Promise.resolve()),
        handleClear: vi.fn(() => Promise.resolve()),
    }),
}));

vi.mock('@/components/modal/settings/hooks/useSettingsAiAndDesktop', () => ({
    useSettingsAiAndDesktop: () => ({
        aiApiKeyStatus: { configured: false, source: 'none' },
        desktopSettings: { DISCORD_RICH_PRESENCE_ENABLED: false },
        combinedElectronSettings: {},
        electronSettings: {},
        updateStatus: null,
        isCheckingUpdate: false,
        canEnableAutoUpdate: false,
        canDownloadUpdate: false,
        onToggleAutoUpdate: vi.fn(() => Promise.resolve()),
        onUpdateChannelChange: vi.fn(() => Promise.resolve()),
        onCheckForUpdates: vi.fn(() => Promise.resolve()),
    }),
}));

vi.mock('@/components/modal/settings/hooks/useSettingsNavidrome', () => ({
    useSettingsNavidrome: () => ({
        enabled: false,
        config: null,
        status: 'idle',
        onToggle: vi.fn(),
        onSaveConfig: vi.fn(),
    }),
}));

vi.mock('@/components/modal/settings/pages/HelpPage', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-help-page' }),
}));

vi.mock('@/components/modal/settings/navigation/SettingsSideList', () => ({
    default: () => createElement('div'),
}));

vi.mock('@/components/modal/settings/navigation/SettingsCompactNav', () => ({
    default: () => createElement('div'),
}));

vi.mock('@/components/modal/settings/navigation/SettingsSearchResults', () => ({
    default: () => createElement('div'),
}));

vi.mock('@/components/visualizer/window/VisPlayground', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-vis-playground' }),
}));

vi.mock('@/components/modal/ThemePark', () => ({
    default: () => createElement('div', { 'data-testid': 'mock-theme-park' }),
}));

vi.mock('@/components/scenes/settings/SceneWindow', () => ({
    default: () => createElement('div'),
}));

vi.mock('@/components/modal/LyricFilterSettingsModal', () => ({
    default: (props: Record<string, unknown>) => {
        mocks.lyricFilterRenderCount += 1;
        mocks.lastLyricFilterProps = props;
        return createElement('div', { 'data-testid': 'mock-lyric-filter-modal' });
    },
}));

vi.mock('@/components/modal/settings/GlobalLyricOffsetModal', () => ({
    default: () => createElement('div'),
}));

vi.mock('@/components/modal/AiHelpPromptModal', () => ({
    AiHelpPromptModal: () => createElement('div'),
}));

vi.mock('@/components/modal/ReleaseNotesDialog', () => ({
    default: () => createElement('div'),
}));

import SettingsModal from '@/components/modal/SettingsModal';
import { SettingsModalSubviews } from '@/components/modal/settings/SettingsModalSubviews';

const createSettingsModalProps = (): React.ComponentProps<typeof SettingsModal> => ({
    onClose: vi.fn(),
    initialTab: 'options',
    theme: DEFAULT_THEME,
    bgMode: 'default',
    onApplyDefaultTheme: vi.fn(),
    hasCustomTheme: false,
    themeParkInitialTheme: BASE_DUAL_THEME,
    isCustomThemePreferred: false,
    songThemeAutoSwitchEnabled: false,
    songThemeAutoGenerateEnabled: false,
    onSaveCustomTheme: vi.fn(),
    onSaveAiTheme: vi.fn(),
    onApplyCustomTheme: vi.fn(),
    onToggleCustomThemePreferred: vi.fn(),
    onToggleSongThemeAutoSwitch: vi.fn(),
    themeGenerationSource: 'cover',
    onChangeThemeGenerationSource: vi.fn(),
    onToggleSongThemeAutoGenerate: vi.fn(),
    loadLyricFilterPreview: vi.fn(() => Promise.resolve(null)),
    currentLyrics: null,
    lyricCurrentTime: motionValue(0),
    onSaveLyricFilterPattern: vi.fn(),
    onAudioOutputDeviceChange: vi.fn(() => true),
    replayGainMode: 'off',
    onReplayGainModeChange: vi.fn(),
});

const createSubviewsProps = (showLyricFilterSettings: boolean): React.ComponentProps<typeof SettingsModalSubviews> => ({
    theme: DEFAULT_THEME,
    isDaylight: false,
    initialVisualizerSection: null,
    themeParkInitialTheme: BASE_DUAL_THEME,
    currentSongTitle: 'Test Song',
    currentLyrics: null,
    lyricCurrentTime: motionValue(0),
    loadLyricFilterPreview: vi.fn(() => Promise.resolve(null)),
    onSaveLyricFilterPattern: vi.fn(),
    onSaveCustomTheme: vi.fn(),
    onSaveAiTheme: vi.fn(),
    showVisPlayground: false,
    showThemePark: false,
    showSceneWindow: false,
    showModsWindow: false,
    showLyricFilterSettings,
    showGlobalLyricOffset: false,
    showAiHelpPrompt: false,
    showReleaseNotes: false,
    onCloseVisPlayground: vi.fn(),
    onCloseThemePark: vi.fn(),
    onDismissThemePark: vi.fn(),
    onCloseSceneWindow: vi.fn(),
    onCloseModsWindow: vi.fn(),
    onCloseLyricFilterSettings: vi.fn(),
    onCloseGlobalLyricOffset: vi.fn(),
    onCloseAiHelpPrompt: vi.fn(),
    onCloseReleaseNotes: vi.fn(),
});

describe('SettingsModal and SettingsModalSubviews selector isolation', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        mocks.helpPageRenderCount = 0;
        mocks.lastPageContext = null;
        mocks.lyricFilterRenderCount = 0;
        mocks.lastLyricFilterProps = null;
        mocks.subviewsRenderCount = 0;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
    });

    it('keeps SettingsModal host silent when visualizer tunings or unconsumed theme/chrome/desktop fields change', () => {
        const props = createSettingsModalProps();

        act(() => {
            root.render(createElement(SettingsModal, props));
        });
        const initialRenderCount = mocks.helpPageRenderCount;
        expect(initialRenderCount).toBeGreaterThanOrEqual(1);

        // 修改可视化调参、播放器栏（原 44 字段宽订阅）、主题无关字段、桌面无关字段均不应触发 SettingsModal 重渲染
        act(() => {
            const vis = useVisualizerSettingsStore.getState();
            vis.handleSetVisualizerOpacity(0.55);
            vis.handleSetBackgroundOpacity(0.75);
            vis.handleSetClassicTuning({ ...vis.classicTuning, breathingFloatMultiplier: vis.classicTuning.breathingFloatMultiplier + 0.25 });

            const chrome = usePlayerChromeSettingsStore.getState();
            chrome.handleToggleHidePlayerProgressBar(!chrome.hidePlayerProgressBar);
            chrome.handleToggleAutoHidePlayerChrome(!chrome.autoHidePlayerChrome);
            chrome.handleSetPlayerBottomBarOffset(chrome.playerBottomBarOffset + 4);

            const theme = useThemeSettingsStore.getState();
            theme.handleToggleCoverColorBg(!theme.useCoverColorBg);
            theme.handleToggleStaticMode(!theme.staticMode);

            const desktop = useDesktopSettingsStore.getState();
            desktop.handleToggleMinimizeToTray(!desktop.minimizeToTray);
            desktop.handleToggleCloseToTray(!desktop.closeToTray);
        });
        expect(mocks.helpPageRenderCount).toBe(initialRenderCount);

        // 真正消费的 isDaylight 变更时应正常触发更新
        act(() => {
            const theme = useThemeSettingsStore.getState();
            theme.setDaylightPreference(!theme.isDaylight);
        });
        expect(mocks.helpPageRenderCount).toBe(initialRenderCount + 1);
    });

    it('does not subscribe outer SettingsModalSubviews to lyric settings while showLyricFilterSettings is false', () => {
        let wrapperRenderCount = 0;
        const closedProps = createSubviewsProps(false);

        const Wrapper = ({ props }: { props: React.ComponentProps<typeof SettingsModalSubviews> }) => {
            wrapperRenderCount += 1;
            return createElement(SettingsModalSubviews, props);
        };

        act(() => {
            root.render(createElement(Wrapper, { props: closedProps }));
        });
        expect(wrapperRenderCount).toBe(1);
        expect(mocks.lyricFilterRenderCount).toBe(0);

        // 关闭状态下变更歌词过滤规则与全局偏移，外层与弹窗均不渲染
        act(() => {
            const lyric = useLyricSettingsStore.getState();
            lyric.handleSetGlobalLyricTimelineOffsetMs(lyric.globalLyricTimelineOffsetMs + 50);
            lyric.handleSetLyricStaffPattern('作词|作曲|编曲');
            lyric.handleSetLyricStaffPolicy(lyric.lyricStaffPolicy === 'hide' ? 'keep' : 'hide');
        });
        expect(wrapperRenderCount).toBe(1);
        expect(mocks.lyricFilterRenderCount).toBe(0);

        // 打开后挂载独立子视图边界，透传最新歌词过滤配置
        const openProps = createSubviewsProps(true);
        act(() => {
            root.render(createElement(Wrapper, { props: openProps }));
        });
        expect(mocks.lyricFilterRenderCount).toBe(1);
        expect(mocks.lastLyricFilterProps?.isOpen).toBe(true);
        expect(mocks.lastLyricFilterProps?.initialStaffPattern).toBe('作词|作曲|编曲');
    });
});
