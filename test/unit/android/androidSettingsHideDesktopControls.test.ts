// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// test/unit/android/androidSettingsHideDesktopControls.test.ts
// Verifies that Android native mode hides desktop/Electron/OBS/cursor/shortcut dead controls and
// navigation entries in Settings, falls back safely from hidden categories, and preserves desktop/web.

vi.hoisted(() => {
    const g = globalThis as Record<string, unknown>;
    g.__APP_RELEASE_CHANNEL__ = 'realeco';
    g.__APP_VERSION__ = '0.0.0-test';
    g.__APP_VERSION_LABEL__ = '0.0.0-test';
    g.__DOCKER_STACK_VERSION__ = '0.0.0-test';
    g.__GIT_BRANCH__ = 'test';
    g.__COMMIT_HASH__ = '0000000';
    g.__ANDROID_APP_VERSION__ = '0.0.0-test';
    g.__ANDROID_VERSION_CODE__ = '1';
    if (typeof navigator !== 'undefined') {
        Object.defineProperty(navigator, 'userAgent', {
            value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
            configurable: true,
        });
    }
});

vi.mock('react-i18next', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN', changeLanguage: vi.fn() },
        }),
    };
});

import SettingsModal from '../../../src/components/modal/SettingsModal';
import { buildSettingsNavGroups, flattenSettingsNavItems } from '../../../src/components/modal/settings/navigation/settingsNavModel';
import {
    DEFAULT_SETTINGS_SECTION,
    SETTINGS_LAST_SECTION_STORAGE_KEY,
    getAvailableSettingsSectionIds,
    readLastSettingsSection,
    resolveInitialSettingsSection,
    type SettingsSectionStorage,
} from '../../../src/components/modal/settings/navigation/settingsLastSection';
import { buildSettingsSearchEntries } from '../../../src/components/modal/settings/navigation/settingsNavSearch';
import { SETTINGS_PAGE_OPTIONS } from '../../../src/components/modal/settings/pages';
import { SettingsPageContext, type ElectronSettingsState, type SettingsPageContextValue } from '../../../src/components/modal/settings/pages/settingsPageContext';
import { SettingsKitThemeContext } from '../../../src/components/modal/settings/kit/kitTheme';
import IntegrationPage from '../../../src/components/modal/settings/pages/IntegrationPage';
import PlaybackPage from '../../../src/components/modal/settings/pages/PlaybackPage';
import PlayerPage from '../../../src/components/modal/settings/pages/PlayerPage';
import GraphicsPage from '../../../src/components/modal/settings/pages/GraphicsPage';
import { ConfigTransferRows } from '../../../src/components/modal/settings/pages/storage/ConfigTransferRows';
import { useStageSettingsStore } from '../../../src/stores/useStageSettingsStore';
import { usePlayerChromeSettingsStore } from '../../../src/stores/usePlayerChromeSettingsStore';
import type { DualTheme } from '../../../src/types';

const echo = (key: string) => key;

const SAMPLE_DUAL_THEME: DualTheme = {
    light: {
        name: 'Light',
        description: 'Light theme',
        primaryColor: '#1f2937',
        secondaryColor: '#4b5563',
        accentColor: '#2563eb',
        backgroundColor: '#f8fafc',
        fontStyle: 'sans',
        animationIntensity: 'normal',
    },
    dark: {
        name: 'Dark',
        description: 'Dark theme',
        primaryColor: '#f8fafc',
        secondaryColor: '#cbd5e1',
        accentColor: '#60a5fa',
        backgroundColor: '#0f172a',
        fontStyle: 'sans',
        animationIntensity: 'normal',
    },
};

const DEFAULT_ELECTRON_SETTINGS: ElectronSettingsState = {
    GEMINI_API_KEY: '',
    GEMINI_API_MODEL: 'gemini-2.5-flash',
    AI_PROVIDER_PRESET: 'gemini',
    OPENAI_API_KEY: '',
    OPENAI_API_URL: '',
    OPENAI_API_MODEL: '',
    OPENAI_API_TEMPERATURE: '0.7',
    OPENAI_API_STREAM: false,
    AI_PROVIDER: 'gemini',
    USE_SYSTEM_PROXY_FOR_AI: false,
    ENABLE_UPDATE_CHECK: true,
    ENABLE_AUTO_UPDATE: false,
    UPDATE_CHANNEL: 'realeco',
    STAGE_MODE_SOURCE: 'folia',
    DISCORD_RICH_PRESENCE_ENABLED: false,
};

const createStorage = (initial: Record<string, string> = {}): SettingsSectionStorage => {
    const data = { ...initial };
    return {
        getItem: (key: string) => (key in data ? data[key] : null),
        setItem: (key: string, value: string) => {
            data[key] = value;
        },
    };
};

type RuntimeMode = 'android' | 'web' | 'desktop';

const setRuntimeMode = (mode: RuntimeMode) => {
    const win = window as Window & {
        Capacitor?: { isNativePlatform: () => boolean; getPlatform: () => string };
    };
    if (mode === 'android') {
        win.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android' };
        Reflect.deleteProperty(win, 'electron');
        document.documentElement.setAttribute('data-android-app', 'true');
    } else if (mode === 'desktop') {
        Reflect.deleteProperty(win, 'Capacitor');
        Reflect.set(win, 'electron', {});
        document.documentElement.removeAttribute('data-android-app');
    } else {
        Reflect.deleteProperty(win, 'Capacitor');
        Reflect.deleteProperty(win, 'electron');
        document.documentElement.removeAttribute('data-android-app');
    }
};

const createMockSettingsContext = (overrides: Partial<SettingsPageContextValue> = {}): SettingsPageContextValue => ({
    isElectron: false,
    isAndroid: false,
    themeControls: {
        bgMode: 'default',
        hasAiTheme: false,
        hasCustomTheme: false,
        isCustomThemePreferred: false,
        isGeneratingTheme: false,
        hasCurrentSong: false,
        songThemeAutoSwitchEnabled: false,
        songThemeAutoGenerateEnabled: false,
        themeGenerationSource: 'cover',
        aiApiKeyStatus: 'missing',
        onApplyDefaultTheme: vi.fn(),
        onApplyAiTheme: vi.fn(),
        onApplyCustomTheme: vi.fn(),
        onGenerateSongTheme: vi.fn(),
        onToggleCustomThemePreferred: vi.fn(),
        onToggleSongThemeAutoSwitch: vi.fn(),
        onToggleSongThemeAutoGenerate: vi.fn(),
        onChangeThemeGenerationSource: vi.fn(),
    },
    onOpenVisPlayground: vi.fn(),
    onOpenThemePark: vi.fn(),
    onOpenSceneWindow: vi.fn(),
    onOpenModsWindow: vi.fn(),
    onToggleTransparentPlayerBackground: vi.fn(),
    viewProps: {
        appearance: {
            bgMode: 'default',
            aiTheme: null,
            customTheme: null,
            isCustomThemePreferred: false,
            songThemeAutoSwitchEnabled: false,
            songThemeAutoGenerateEnabled: false,
            onApplyCustomTheme: vi.fn(),
            onChangeThemeGenerationSource: vi.fn(),
            onSaveCustomTheme: vi.fn(),
            onToggleSongThemeAutoGenerate: vi.fn(),
            onToggleSongThemeAutoSwitch: vi.fn(),
        },
        playback: {
            onAudioOutputDeviceChange: vi.fn().mockReturnValue(true),
            onOpenGlobalLyricOffsetSettings: vi.fn(),
            onOpenLyricFilterSettings: vi.fn(),
            replayGainMode: 'off',
            onReplayGainModeChange: vi.fn(),
        },
        integration: {
            navidrome: {
                navidromeConfigured: false,
                navidromeEnabled: false,
                navidromePassword: '',
                navidromeServerProfile: null,
                navidromeTestStatus: 'idle',
                navidromeTestError: null,
                navidromeUrl: '',
                navidromeUsername: '',
                navidromeCanRestorePreset: false,
                navidromeRestoreFailed: false,
                navidromeRestoring: false,
                navidromeUsesPreset: false,
                onRestoreNavidromePreset: vi.fn(),
                onClearNavidrome: vi.fn(),
                onToggleNavidrome: vi.fn(),
                setNavidromePassword: vi.fn(),
                setNavidromeUrl: vi.fn(),
                setNavidromeUsername: vi.fn(),
                testNavidromeConnection: vi.fn(),
            },
            discord: {
                enabled: false,
                onToggle: vi.fn(),
                status: null,
            },
            lyricApi: {
                status: null,
                onToggle: vi.fn(),
            },
            stage: {
                nowPlayingConnectionStatus: 'disabled',
                obsBrowserSourceStatus: null,
                onRegenerateObsBrowserSourceToken: vi.fn(),
                onRegenerateStageToken: vi.fn(),
                onStageSourceChange: vi.fn(),
                onToggleObsBrowserSource: vi.fn(),
                onToggleStageMode: vi.fn(),
                playerCapConnectionStatus: 'disconnected',
                playerCapPlayers: [],
                stageSource: 'now-playing',
                stageStatus: null,
            },
        },
        storage: {
            cacheDirectory: '',
            cacheDirectoryIsDefault: true,
            cacheDirectoryStatus: 'idle',
            cacheSizes: {
                playlist: '0 B',
                lyrics: '0 B',
                cover: '0 B',
                media: '0 B',
                analysis: '0 B',
                volumeBalance: '0 B',
            },
            isCleaning: null,
            mediaCount: 0,
            onChooseCacheDirectory: vi.fn(),
            onClear: vi.fn(),
            onRefreshCacheUsage: vi.fn(),
        },
        desktop: {
            model: {
                canDownloadUpdate: false,
                canEnableAutoUpdate: false,
                electronSaveStatus: 'idle',
                electronSettings: DEFAULT_ELECTRON_SETTINGS,
                onCheckForUpdates: vi.fn(),
                onClearAiApiKey: vi.fn(),
                onDownloadUpdate: vi.fn(),
                onInstallUpdate: vi.fn(),
                onOpenBaiduDownload: vi.fn(),
                onOpenChinaDownload: vi.fn(),
                onUpdateChannelChange: vi.fn(),
                onSaveElectronSettings: vi.fn(),
                onToggleAutoUpdate: vi.fn(),
                onToggleUpdateCheck: vi.fn(),
                savedAiApiKeys: { GEMINI_API_KEY: false, OPENAI_API_KEY: false },
                savedOpenAIKeyEndpoint: null,
                setElectronSettings: vi.fn(),
                updateBadgeLabel: '',
                updateStatus: null,
            },
            preferences: {
                openPlayerOnLaunch: false,
                onToggleOpenPlayerOnLaunch: vi.fn(),
            },
        },
        lab: {
            voiceInputPause: {
                enabled: false,
                supported: false,
                onToggle: vi.fn(),
            },
        },
    },
    ...overrides,
});

let host: HTMLElement | null = null;
let root: Root | null = null;

const render = async (element: React.ReactElement) => {
    if (!root) {
        host = document.createElement('div');
        host.className = 'st-window';
        document.body.appendChild(host);
        root = createRoot(host);
    }
    const activeRoot = root;
    await act(async () => {
        activeRoot.render(element);
    });
};

const wrapWithSettingsContext = (
    node: React.ReactElement,
    overrides: Partial<SettingsPageContextValue>,
) => (
    React.createElement(
        SettingsKitThemeContext.Provider,
        { value: { isDaylight: false, theme: SAMPLE_DUAL_THEME.dark } },
        React.createElement(
            SettingsPageContext.Provider,
            { value: createMockSettingsContext(overrides) },
            node,
        ),
    )
);

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
    Element.prototype.scrollIntoView = vi.fn();
    if (typeof ResizeObserver === 'undefined') {
        class StubResizeObserver {
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        (globalThis as unknown as { ResizeObserver: typeof StubResizeObserver }).ResizeObserver = StubResizeObserver;
    }
});

afterEach(async () => {
    const activeRoot = root;
    if (activeRoot) {
        await act(async () => {
            activeRoot.unmount();
        });
    }
    host?.remove();
    root = null;
    host = null;
    setRuntimeMode('web');
    localStorage.clear();
    useStageSettingsStore.setState({ enableNowPlayingStage: false, enablePlayerCapStage: false });
    usePlayerChromeSettingsStore.setState({ autoHidePlayerChrome: false });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('Android settings navigation model and hidden-category fallback', () => {
    it('hides desktop, remote, mods, and interaction on Android while preserving core sections', () => {
        const androidIds = flattenSettingsNavItems(
            buildSettingsNavGroups(echo, { isElectron: false, isAndroid: true }),
        ).map(item => item.id);

        expect(androidIds).not.toContain('desktop');
        expect(androidIds).not.toContain('remote');
        expect(androidIds).not.toContain('mods');
        expect(androidIds).not.toContain('interaction');

        expect(androidIds).toEqual(expect.arrayContaining([
            'appearance', 'player', 'home', 'graphics', 'playback',
            'lyrics', 'sources', 'general', 'integration', 'ai', 'storage', 'developer',
        ]));
        expect(getAvailableSettingsSectionIds({ isElectron: false, isAndroid: true })).toEqual(androidIds);
    });

    it('preserves interaction on desktop and web without regression', () => {
        const desktopIds = getAvailableSettingsSectionIds({ isElectron: true, isAndroid: false });
        const webIds = getAvailableSettingsSectionIds({ isElectron: false, isAndroid: false });

        expect(desktopIds).toContain('interaction');
        expect(desktopIds).toContain('desktop');
        expect(desktopIds).toContain('remote');
        expect(desktopIds).toContain('mods');

        expect(webIds).toContain('interaction');
        expect(webIds).not.toContain('desktop');
    });

    it('falls back to appearance on Android when stored or explicit section is hidden', () => {
        const android = { isElectron: false, isAndroid: true };
        for (const hiddenId of ['desktop', 'remote', 'mods', 'interaction'] as const) {
            const storage = createStorage({ [SETTINGS_LAST_SECTION_STORAGE_KEY]: hiddenId });
            expect(readLastSettingsSection(android, storage)).toBeNull();
            expect(
                resolveInitialSettingsSection({ ...android, initialSubview: null, hasInitialAnchor: false }, storage),
            ).toBe(DEFAULT_SETTINGS_SECTION);
            expect(
                resolveInitialSettingsSection({ ...android, initialSubview: hiddenId, hasInitialAnchor: false }, createStorage()),
            ).toBe(DEFAULT_SETTINGS_SECTION);
        }

        // Valid Android sections are still restored and honored.
        const validStorage = createStorage({ [SETTINGS_LAST_SECTION_STORAGE_KEY]: 'playback' });
        expect(readLastSettingsSection(android, validStorage)).toBe('playback');
        expect(
            resolveInitialSettingsSection({ ...android, initialSubview: null, hasInitialAnchor: false }, validStorage),
        ).toBe('playback');
        expect(
            resolveInitialSettingsSection({ ...android, initialSubview: 'integration', hasInitialAnchor: false }, createStorage()),
        ).toBe('integration');
    });
});

describe('Android settings search index filtering', () => {
    it('excludes hidden desktop, OBS, cursor, native-blur, output-device, and shortcut entries on Android', () => {
        const androidGroups = buildSettingsNavGroups(echo, { isElectron: false, isAndroid: true });
        const androidEntries = buildSettingsSearchEntries(androidGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: false,
            isAndroid: true,
        });
        const androidTargets = new Set(androidEntries.map(entry => entry.targetId));

        for (const hiddenTarget of [
            'streaming',
            'transparentPlayerBackground',
            'obsBrowserSource',
            'stageMode',
            'audioOutputDevice',
            'stageTrackPillInObs',
            'autoHideCursorWithPlayerChrome',
            'hideCursorWhenIdle',
            'alwaysShowPlayerBackButton',
            'enablePlayerPageNativeBlur',
            'globalShortcutSlots',
            'pinnedCommandSlots',
            'customShortcut',
        ]) {
            expect(androidTargets.has(hiddenTarget), `${hiddenTarget} should be hidden on Android`).toBe(false);
        }

        // Core Android options remain searchable.
        for (const expectedTarget of [
            'navidrome',
            'r2Sync',
            'scrobbleSettings',
            'replayGainSettings',
            'playbackFade',
            'preventDisplaySleepDuringPlayback',
            'autoHidePlayerChrome',
            'enableStaticMode',
        ]) {
            expect(androidTargets.has(expectedTarget), `${expectedTarget} should remain searchable on Android`).toBe(true);
        }
    });

    it('keeps desktop and web options searchable when not running on Android', () => {
        const webGroups = buildSettingsNavGroups(echo, { isElectron: false, isAndroid: false });
        const webEntries = buildSettingsSearchEntries(webGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: false,
            isAndroid: false,
        });
        const webTargets = new Set(webEntries.map(entry => entry.targetId));

        expect(webTargets.has('audioOutputDevice')).toBe(true);
        expect(webTargets.has('autoHideCursorWithPlayerChrome')).toBe(true);
        expect(webTargets.has('hideCursorWhenIdle')).toBe(true);
        expect(webTargets.has('alwaysShowPlayerBackButton')).toBe(true);
        expect(webTargets.has('enablePlayerPageNativeBlur')).toBe(true);
        expect(webTargets.has('stageTrackPillInObs')).toBe(true);
        expect(webTargets.has('pinnedCommandSlots')).toBe(true);
    });
});

describe('Android settings page rendering hides unsupported controls', () => {
    it('IntegrationPage hides streaming/OBS/Lyric API group on Android while keeping Services', async () => {
        await render(
            wrapWithSettingsContext(React.createElement(IntegrationPage), {
                isElectron: false,
                isAndroid: true,
            }),
        );

        expect(host?.querySelector('[data-settings-anchor="streaming"]')).toBeNull();
        expect(host?.querySelector('[data-settings-row="transparentPlayerBackground"]')).toBeNull();
        expect(host?.querySelector('[data-settings-row="stageMode"]')).toBeNull();

        expect(host?.querySelector('[data-settings-anchor="services"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="navidrome"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="r2Sync"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="scrobbleSettings"]')).not.toBeNull();

        // Web mode still renders the streaming group.
        await render(
            wrapWithSettingsContext(React.createElement(IntegrationPage), {
                isElectron: false,
                isAndroid: false,
            }),
        );
        expect(host?.querySelector('[data-settings-anchor="streaming"]')).not.toBeNull();
    });

    it('ConfigTransferRows hides ObsLinkRows on Android even when a web stage source is active, and shows it on Web', async () => {
        useStageSettingsStore.setState({ enableNowPlayingStage: true });

        await render(
            wrapWithSettingsContext(React.createElement(ConfigTransferRows), {
                isElectron: false,
                isAndroid: true,
            }),
        );
        expect(host?.textContent).not.toContain('options.copyObsUrl');
        expect(host?.textContent).toContain('options.exportThemeLabel');

        await render(
            wrapWithSettingsContext(React.createElement(ConfigTransferRows), {
                isElectron: false,
                isAndroid: false,
            }),
        );
        expect(host?.textContent).toContain('options.copyObsUrl');
    });

    it('PlaybackPage hides desktop audioOutputDevice on Android while keeping ReplayGain and playback fade', async () => {
        await render(
            wrapWithSettingsContext(React.createElement(PlaybackPage), {
                isElectron: false,
                isAndroid: true,
            }),
        );

        expect(host?.querySelector('[data-settings-row="audioOutputDevice"]')).toBeNull();
        expect(host?.querySelector('[data-settings-row="replayGainSettings"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="playbackFade"]')).not.toBeNull();

        await render(
            wrapWithSettingsContext(React.createElement(PlaybackPage), {
                isElectron: false,
                isAndroid: false,
            }),
        );
        expect(host?.querySelector('[data-settings-row="audioOutputDevice"]')).not.toBeNull();
    });

    it('PlayerPage hides cursor, OBS track pill, and desktop back button on Android while keeping core player controls', async () => {
        usePlayerChromeSettingsStore.setState({ autoHidePlayerChrome: true });
        await render(
            wrapWithSettingsContext(React.createElement(PlayerPage), {
                isElectron: false,
                isAndroid: true,
            }),
        );

        expect(host?.querySelector('[data-settings-row="autoHideCursorWithPlayerChrome"]')).toBeNull();
        expect(host?.querySelector('[data-settings-row="hideCursorWhenIdle"]')).toBeNull();
        expect(host?.querySelector('[data-settings-row="stageTrackPillInObs"]')).toBeNull();
        expect(host?.querySelector('[data-settings-row="alwaysShowPlayerBackButton"]')).toBeNull();

        expect(host?.querySelector('[data-settings-row="autoHidePlayerChrome"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="alwaysShowTrackSwitchButtons"]')).not.toBeNull();

        await render(
            wrapWithSettingsContext(React.createElement(PlayerPage), {
                isElectron: false,
                isAndroid: false,
            }),
        );
        expect(host?.querySelector('[data-settings-row="autoHideCursorWithPlayerChrome"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="hideCursorWhenIdle"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="stageTrackPillInObs"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="alwaysShowPlayerBackButton"]')).not.toBeNull();
    });

    it('GraphicsPage hides enablePlayerPageNativeBlur on Android while keeping core graphics controls', async () => {
        await render(
            wrapWithSettingsContext(React.createElement(GraphicsPage), {
                isElectron: false,
                isAndroid: true,
            }),
        );

        expect(host?.querySelector('[data-settings-row="enablePlayerPageNativeBlur"]')).toBeNull();
        expect(host?.querySelector('[data-settings-row="enableStaticMode"]')).not.toBeNull();

        await render(
            wrapWithSettingsContext(React.createElement(GraphicsPage), {
                isElectron: false,
                isAndroid: false,
            }),
        );
        expect(host?.querySelector('[data-settings-row="enablePlayerPageNativeBlur"]')).not.toBeNull();
    });
});

describe('SettingsModal Android integration, fallback, and navigation', () => {
    const renderSettingsModal = async (
        overrides: Partial<React.ComponentProps<typeof SettingsModal>> = {},
    ) => {
        vi.stubGlobal('matchMedia', (query: string) => ({
            matches: query.includes('min-width'),
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));

        await render(
            React.createElement(SettingsModal, {
                onClose: vi.fn(),
                initialTab: 'options',
                bgMode: 'default',
                onApplyDefaultTheme: vi.fn(),
                hasCustomTheme: false,
                themeParkInitialTheme: SAMPLE_DUAL_THEME,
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
                loadLyricFilterPreview: vi.fn().mockResolvedValue(null),
                currentLyrics: null,
                lyricCurrentTime: motionValue(0),
                onSaveLyricFilterPattern: vi.fn(),
                onAudioOutputDeviceChange: vi.fn().mockReturnValue(true),
                replayGainMode: 'off',
                onReplayGainModeChange: vi.fn(),
                ...overrides,
            }),
        );
    };

    it('falls back safely from hidden stored/initial categories on Android and navigates across visible sections', async () => {
        setRuntimeMode('android');
        localStorage.setItem(SETTINGS_LAST_SECTION_STORAGE_KEY, 'interaction');

        await renderSettingsModal({ initialSubview: 'desktop', requestSeq: 1 });

        const activeSectionEl = document.body.querySelector<HTMLElement>('[data-settings-active-section]');
        expect(activeSectionEl?.getAttribute('data-settings-active-section')).toBe('appearance');

        // Hidden categories are absent from sidebar navigation.
        expect(document.body.querySelector('[data-settings-nav="desktop"]')).toBeNull();
        expect(document.body.querySelector('[data-settings-nav="remote"]')).toBeNull();
        expect(document.body.querySelector('[data-settings-nav="mods"]')).toBeNull();
        expect(document.body.querySelector('[data-settings-nav="interaction"]')).toBeNull();

        // Clicking Playback switches cleanly and hides desktop audioOutputDevice.
        const playbackNav = document.body.querySelector<HTMLButtonElement>('[data-settings-nav="playback"]');
        expect(playbackNav).not.toBeNull();
        await act(async () => {
            playbackNav?.click();
        });
        expect(
            document.body.querySelector('[data-settings-active-section]')?.getAttribute('data-settings-active-section'),
        ).toBe('playback');
        expect(document.body.querySelector('[data-settings-row="audioOutputDevice"]')).toBeNull();
        expect(document.body.querySelector('[data-settings-row="replayGainSettings"]')).not.toBeNull();

        // Clicking Integration switches cleanly and hides streaming/OBS while showing Navidrome.
        const integrationNav = document.body.querySelector<HTMLButtonElement>('[data-settings-nav="integration"]');
        expect(integrationNav).not.toBeNull();
        await act(async () => {
            integrationNav?.click();
        });
        expect(
            document.body.querySelector('[data-settings-active-section]')?.getAttribute('data-settings-active-section'),
        ).toBe('integration');
        expect(document.body.querySelector('[data-settings-anchor="streaming"]')).toBeNull();
        expect(document.body.querySelector('[data-settings-row="navidrome"]')).not.toBeNull();
    });

    it('keeps interaction category visible and navigable when not running in Android mode', async () => {
        setRuntimeMode('web');
        await renderSettingsModal({ initialSubview: 'appearance', requestSeq: 1 });

        const interactionNav = document.body.querySelector<HTMLButtonElement>('[data-settings-nav="interaction"]');
        expect(interactionNav).not.toBeNull();

        await act(async () => {
            interactionNav?.click();
        });
        expect(
            document.body.querySelector('[data-settings-active-section]')?.getAttribute('data-settings-active-section'),
        ).toBe('interaction');
    });
});
