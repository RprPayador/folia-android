// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// test/unit/android/androidClassicHomeSettingsFilter.test.ts
// Verifies the unified classic home active predicate (`!isAndroid || useClassicGrid`),
// HomePage / BravaisWallGroup rendering gates, SettingsModal search index sync,
// persisted store safety, and zero-regression on desktop/web.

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

import '../../../src/library/registry';
import {
    isClassicHomeSurfaceActive,
    resolveClassicHomeSurfaceActive,
} from '../../../src/library/app/classicHomeSurfaceActive';
import { isBravaisLibraryActive } from '../../../src/library/app/bravaisLibraryActive';
import { isGridLibraryActive } from '../../../src/library/app/gridLibraryActive';
import { useLibrarySuiteStore } from '../../../src/library/core/suite/useLibrarySuiteStore';
import { useAndroidUiStore } from '../../../src/components/android/androidUiStore';
import { useHomeLayoutSettingsStore } from '../../../src/stores/useHomeLayoutSettingsStore';
import { useGridViewSettingsStore } from '../../../src/stores/useGridViewSettingsStore';
import { useLibraryWallLookStore } from '../../../src/stores/useLibraryWallLookStore';
import { buildSettingsNavGroups } from '../../../src/components/modal/settings/navigation/settingsNavModel';
import { buildSettingsSearchEntries } from '../../../src/components/modal/settings/navigation/settingsNavSearch';
import { SETTINGS_PAGE_OPTIONS } from '../../../src/components/modal/settings/pages';
import HomePage from '../../../src/components/modal/settings/pages/HomePage';
import {
    SettingsPageContext,
    type SettingsPageContextValue,
} from '../../../src/components/modal/settings/pages/settingsPageContext';
import { SettingsKitThemeContext } from '../../../src/components/modal/settings/kit/kitTheme';
import SettingsModal from '../../../src/components/modal/SettingsModal';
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
    viewProps: {} as SettingsPageContextValue['viewProps'],
    ...overrides,
});

const DESKTOP_HOME_SEARCH_TARGETS = [
    'librarySuiteChoice',
    'homeTabsVisibility',
    'showHomeTabFolia',
    'showHomeTabLocal',
    'showHomeTabPlaylist',
    'showHomeTabRadio',
    'showHomeTabExplore',
    'showHomeTabAlbums',
    'grid3dCardStyle',
    'rememberHomeCardPosition',
    'gridViewFullBleedCover',
    'gridViewSquareCard',
    'gridViewMinCardScale',
    'gridViewMinCardOpacity',
    'libraryWallLook',
    'libraryWallWindows',
    'bravaisHomeFinite',
    'bravaisStackEdges',
    'bravaisCollectionTilt',
    'bravaisSeamDirection',
    'bravaisSeamClear',
    'bravaisSeamStyle',
    'bravaisBackdropLyrics',
    'bravaisBackdropBlur',
] as const;

let host: HTMLDivElement | null = null;
let root: Root | null = null;

const renderNode = async (element: React.ReactElement) => {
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

const wrapHomePage = (overrides: Partial<SettingsPageContextValue>) => React.createElement(
    SettingsKitThemeContext.Provider,
    { value: { isDaylight: false, theme: SAMPLE_DUAL_THEME.dark } },
    React.createElement(
        SettingsPageContext.Provider,
        { value: createMockSettingsContext(overrides) },
        React.createElement(HomePage),
    ),
);

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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

beforeEach(() => {
    setRuntimeMode('web');
    useAndroidUiStore.setState({ useClassicGrid: false });
    useLibrarySuiteStore.setState({ suite: 'bravais' });
});

afterEach(async () => {
    const activeRoot = root;
    if (activeRoot) {
        await act(async () => {
            activeRoot.unmount();
        });
    }
    host?.remove();
    host = null;
    root = null;
    setRuntimeMode('web');
    useAndroidUiStore.setState({ useClassicGrid: false });
    useLibrarySuiteStore.setState({ suite: 'grid' });
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('classicHomeSurfaceActive & suite predicates', () => {
    it('evaluates !isAndroid || useClassicGrid consistently across predicates', () => {
        expect(resolveClassicHomeSurfaceActive(false, false)).toBe(true);
        expect(resolveClassicHomeSurfaceActive(false, true)).toBe(true);
        expect(resolveClassicHomeSurfaceActive(true, false)).toBe(false);
        expect(resolveClassicHomeSurfaceActive(true, true)).toBe(true);

        setRuntimeMode('android');
        useAndroidUiStore.setState({ useClassicGrid: false });
        useLibrarySuiteStore.setState({ suite: 'bravais' });
        expect(isClassicHomeSurfaceActive()).toBe(false);
        expect(isBravaisLibraryActive()).toBe(false);
        expect(isGridLibraryActive()).toBe(false);

        useLibrarySuiteStore.setState({ suite: 'grid' });
        expect(isGridLibraryActive()).toBe(false);

        useAndroidUiStore.setState({ useClassicGrid: true });
        expect(isClassicHomeSurfaceActive()).toBe(true);
        expect(isGridLibraryActive()).toBe(true);
        expect(isBravaisLibraryActive()).toBe(false);

        useLibrarySuiteStore.setState({ suite: 'bravais' });
        expect(isBravaisLibraryActive()).toBe(true);
        expect(isGridLibraryActive()).toBe(false);
    });
});

describe('HomePage & settings search filtering across Android default, Android classic, and Desktop/Web', () => {
    it('hides desktop home/suite/wall/grid groups in Android default touch home while preserving ANDROID_STREAMING_LAYOUT and stored values', async () => {
        setRuntimeMode('android');
        useAndroidUiStore.setState({ useClassicGrid: false });
        useLibrarySuiteStore.setState({ suite: 'bravais' });
        useHomeLayoutSettingsStore.setState({ showHomeTabLocal: false, rememberHomeCardPosition: true });
        useGridViewSettingsStore.setState({ gridViewFullBleedCover: true });
        useLibraryWallLookStore.setState({ look: 'clear' });

        await renderNode(wrapHomePage({ isElectron: false, isAndroid: true }));

        expect(host?.querySelector('[data-testid="android-streaming-layout-row"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-anchor="librarySuite"]')).toBeNull();
        expect(host?.querySelector('[data-settings-anchor="bravaisSettings"]')).toBeNull();
        expect(host?.querySelector('[data-settings-anchor="homeScreen"]')).toBeNull();
        expect(host?.querySelector('[data-settings-anchor="gridViewCardSettings"]')).toBeNull();

        const androidGroups = buildSettingsNavGroups(echo, { isElectron: false, isAndroid: true });
        const entries = buildSettingsSearchEntries(androidGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: false,
            isAndroid: true,
        });
        const targets = new Set(entries.map(entry => entry.targetId));

        expect(targets.has('streamingMultiSourceLayout')).toBe(true);
        for (const hiddenTarget of DESKTOP_HOME_SEARCH_TARGETS) {
            expect(targets.has(hiddenTarget), `${hiddenTarget} should be excluded in Android touch home`).toBe(false);
        }

        // Persisted desktop settings remain untouched while hidden.
        expect(useHomeLayoutSettingsStore.getState().showHomeTabLocal).toBe(false);
        expect(useHomeLayoutSettingsStore.getState().rememberHomeCardPosition).toBe(true);
        expect(useGridViewSettingsStore.getState().gridViewFullBleedCover).toBe(true);
        expect(useLibraryWallLookStore.getState().look).toBe('clear');
    });

    it('restores SUITE, HOME, and active suite groups (Bravais or Grid) when Android enables useClassicGrid', async () => {
        setRuntimeMode('android');
        useAndroidUiStore.setState({ useClassicGrid: true });
        useLibrarySuiteStore.setState({ suite: 'bravais' });

        await renderNode(wrapHomePage({ isElectron: false, isAndroid: true }));

        expect(host?.querySelector('[data-testid="android-streaming-layout-row"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-anchor="librarySuite"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-anchor="bravaisSettings"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-anchor="homeScreen"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-anchor="gridViewCardSettings"]')).toBeNull();

        const androidGroups = buildSettingsNavGroups(echo, { isElectron: false, isAndroid: true });
        const bravaisEntries = buildSettingsSearchEntries(androidGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: false,
            isAndroid: true,
            useClassicGrid: true,
        });
        const bravaisTargets = new Set(bravaisEntries.map(entry => entry.targetId));
        expect(bravaisTargets.has('librarySuiteChoice')).toBe(true);
        expect(bravaisTargets.has('homeTabsVisibility')).toBe(true);
        expect(bravaisTargets.has('libraryWallLook')).toBe(true);
        expect(bravaisTargets.has('bravaisBackdropBlur')).toBe(true);
        expect(bravaisTargets.has('gridViewFullBleedCover')).toBe(false);

        // Switching suite to grid reveals GRID controls and hides Bravais wall controls.
        await act(async () => {
            useLibrarySuiteStore.setState({ suite: 'grid' });
        });
        expect(host?.querySelector('[data-settings-anchor="bravaisSettings"]')).toBeNull();
        expect(host?.querySelector('[data-settings-anchor="gridViewCardSettings"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="grid3dCardStyle"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-row="rememberHomeCardPosition"]')).not.toBeNull();

        const gridEntries = buildSettingsSearchEntries(androidGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: false,
            isAndroid: true,
            useClassicGrid: true,
        });
        const gridTargets = new Set(gridEntries.map(entry => entry.targetId));
        expect(gridTargets.has('grid3dCardStyle')).toBe(true);
        expect(gridTargets.has('rememberHomeCardPosition')).toBe(true);
        expect(gridTargets.has('gridViewFullBleedCover')).toBe(true);
        expect(gridTargets.has('libraryWallLook')).toBe(false);
    });

    it('keeps desktop and web HomePage rendering and search index unchanged even when useClassicGrid is false', async () => {
        setRuntimeMode('desktop');
        useAndroidUiStore.setState({ useClassicGrid: false });
        useLibrarySuiteStore.setState({ suite: 'grid' });

        await renderNode(wrapHomePage({ isElectron: true, isAndroid: false }));

        expect(host?.querySelector('[data-testid="android-streaming-layout-row"]')).toBeNull();
        expect(host?.querySelector('[data-settings-anchor="librarySuite"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-anchor="homeScreen"]')).not.toBeNull();
        expect(host?.querySelector('[data-settings-anchor="gridViewCardSettings"]')).not.toBeNull();

        const desktopGroups = buildSettingsNavGroups(echo, { isElectron: true, isAndroid: false });
        const desktopEntries = buildSettingsSearchEntries(desktopGroups, SETTINGS_PAGE_OPTIONS, echo, {
            isElectron: true,
            isAndroid: false,
        });
        const desktopTargets = new Set(desktopEntries.map(entry => entry.targetId));
        expect(desktopTargets.has('librarySuiteChoice')).toBe(true);
        expect(desktopTargets.has('homeTabsVisibility')).toBe(true);
        expect(desktopTargets.has('gridViewFullBleedCover')).toBe(true);
        expect(desktopTargets.has('streamingMultiSourceLayout')).toBe(false);
    });

    it('dynamically refreshes SettingsModal search results when useClassicGrid toggles on Android', async () => {
        setRuntimeMode('android');
        useAndroidUiStore.setState({ useClassicGrid: false });
        useLibrarySuiteStore.setState({ suite: 'bravais' });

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

        await renderNode(React.createElement(SettingsModal, {
            onClose: vi.fn(),
            initialTab: 'options',
            initialSubview: 'home',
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
        }));

        const searchInput = document.body.querySelector<HTMLInputElement>('input[type="search"], input[role="searchbox"]');
        expect(searchInput).not.toBeNull();

        if (searchInput) {
            const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            await act(async () => {
                setNativeValue?.call(searchInput, 'options.bravaisSettings');
                searchInput.dispatchEvent(new Event('input', { bubbles: true }));
            });

            expect(document.body.textContent).not.toContain('options.bravaisSettings');

            await act(async () => {
                useAndroidUiStore.setState({ useClassicGrid: true });
            });

            expect(document.body.textContent).toContain('options.bravaisSettings');
        }
    });
});
