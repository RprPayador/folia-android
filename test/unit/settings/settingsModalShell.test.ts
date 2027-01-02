// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { motionValue } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DualTheme } from '../../../src/types';
import type * as RuntimeModule from '../../../src/platform/runtime';
import type * as AiCredentialsModule from '../../../src/platform/aiCredentials';
import type * as DbModule from '../../../src/services/db';
import { useSettingsPage, type SettingsPageContextValue } from '../../../src/components/modal/settings/pages/settingsPageContext';

// Unit tests for SettingsModal shell: Android back-key subview cascade and memoized SettingsPageContext reference stability.

const mockBackHandlers = vi.hoisted(() => {
    (globalThis as Record<string, unknown>).__APP_RELEASE_CHANNEL__ = 'realeco';
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    return [] as Array<() => boolean>;
});
const mockPlatformState = vi.hoisted(() => ({ platform: 'web' as 'web' | 'electron' | 'android' }));
const observedContexts = vi.hoisted(() => [] as SettingsPageContextValue[]);

vi.mock('../../../src/platform/runtime', async (importOriginal) => {
    const actual = await importOriginal<typeof RuntimeModule>();
    return {
        ...actual,
        getRuntimePlatform: () => mockPlatformState.platform,
        isAndroidRuntime: () => mockPlatformState.platform === 'android',
        isElectronRuntime: () => mockPlatformState.platform === 'electron',
        getElectronBridge: () => null,
        hasElectronMethod: () => false,
        registerAndroidBackHandler: (handler: () => boolean) => {
            mockBackHandlers.push(handler);
            return () => {
                const index = mockBackHandlers.indexOf(handler);
                if (index >= 0) mockBackHandlers.splice(index, 1);
            };
        },
    };
});

vi.mock('../../../src/platform/aiCredentials', async (importOriginal) => {
    const actual = await importOriginal<typeof AiCredentialsModule>();
    return {
        ...actual,
        usesManagedAiCredentials: () => false,
        loadManagedAiSettings: vi.fn().mockResolvedValue(null),
    };
});

vi.mock('../../../src/services/db', async (importOriginal) => {
    const actual = await importOriginal<typeof DbModule>();
    return {
        ...actual,
        getCacheUsageByCategory: vi.fn().mockResolvedValue({
            playlist: 0,
            lyrics: 0,
            cover: 0,
            media: 0,
            analysis: 0,
            volumeBalance: 0,
            mediaCount: 0,
        }),
        clearCacheByCategory: vi.fn().mockResolvedValue(undefined),
    };
});

vi.mock('../../../src/services/navidromeServerPreset', () => ({
    fetchNavidromeServerPreset: vi.fn().mockResolvedValue(null),
    markNavidromeConfigAsPresetIfMatching: vi.fn().mockResolvedValue(false),
    restoreNavidromeServerPreset: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../src/components/modal/settings/SettingsModalSubviews', () => ({
    SettingsModalSubviews: (props: {
        showVisPlayground: boolean;
        showReleaseNotes: boolean;
        showAiHelpPrompt: boolean;
        showLyricFilterSettings: boolean;
        showGlobalLyricOffset: boolean;
    }) => React.createElement('div', {
        'data-testid': 'mock-subviews',
        'data-vis': String(props.showVisPlayground),
        'data-release-notes': String(props.showReleaseNotes),
        'data-ai-help': String(props.showAiHelpPrompt),
        'data-lyric-filter': String(props.showLyricFilterSettings),
        'data-global-offset': String(props.showGlobalLyricOffset),
    }),
}));

vi.mock('../../../src/components/modal/settings/pages/HelpPage', () => {
    const MockHelpPage: React.FC<{
        onOpenReleaseNotes: () => void;
        onOpenAiHelp: () => void;
    }> = (props) => {
        const ctx = useSettingsPage();
        observedContexts.push(ctx);
        return React.createElement(
            'div',
            { 'data-testid': 'mock-help-page' },
            React.createElement('button', { type: 'button', 'data-testid': 'open-release-notes', onClick: props.onOpenReleaseNotes }, 'Release Notes'),
            React.createElement('button', { type: 'button', 'data-testid': 'open-ai-help', onClick: props.onOpenAiHelp }, 'AI Help'),
            React.createElement('button', { type: 'button', 'data-testid': 'open-vis', onClick: ctx.onOpenVisPlayground }, 'Vis'),
        );
    };
    return { default: MockHelpPage };
});

import SettingsModal from '../../../src/components/modal/SettingsModal';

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

const createBaseProps = (overrides: Partial<React.ComponentProps<typeof SettingsModal>> = {}): React.ComponentProps<typeof SettingsModal> => ({
    onClose: vi.fn(),
    initialTab: 'help',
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
});

describe('SettingsModal shell', () => {
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        vi.clearAllMocks();
        mockBackHandlers.length = 0;
        observedContexts.length = 0;
        mockPlatformState.platform = 'android';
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
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        host?.remove();
        host = null;
        vi.unstubAllGlobals();
    });

    it('cascades Android back presses through nested subviews in priority order before closing modal', async () => {
        const onClose = vi.fn();
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        await act(async () => {
            root?.render(React.createElement(SettingsModal, createBaseProps({ onClose })));
            await Promise.resolve();
        });

        // Open VisPlayground, AI Help, and Release Notes simultaneously to test priority cascade.
        const openVis = host.querySelector<HTMLButtonElement>('[data-testid="open-vis"]');
        const openAiHelp = host.querySelector<HTMLButtonElement>('[data-testid="open-ai-help"]');
        const openReleaseNotes = host.querySelector<HTMLButtonElement>('[data-testid="open-release-notes"]');

        await act(async () => {
            openVis?.click();
            openAiHelp?.click();
            openReleaseNotes?.click();
        });

        const subviews = host.querySelector<HTMLElement>('[data-testid="mock-subviews"]');
        expect(subviews?.getAttribute('data-release-notes')).toBe('true');
        expect(subviews?.getAttribute('data-ai-help')).toBe('true');
        expect(subviews?.getAttribute('data-vis')).toBe('true');
        expect(mockBackHandlers.length).toBe(1);

        // 1st back closes ReleaseNotesDialog.
        await act(async () => {
            expect(mockBackHandlers[mockBackHandlers.length - 1]()).toBe(true);
        });
        expect(subviews?.getAttribute('data-release-notes')).toBe('false');
        expect(subviews?.getAttribute('data-ai-help')).toBe('true');
        expect(onClose).not.toHaveBeenCalled();

        // 2nd back closes AiHelpPromptModal.
        await act(async () => {
            expect(mockBackHandlers[mockBackHandlers.length - 1]()).toBe(true);
        });
        expect(subviews?.getAttribute('data-ai-help')).toBe('false');
        expect(subviews?.getAttribute('data-vis')).toBe('true');
        expect(onClose).not.toHaveBeenCalled();

        // 3rd back closes VisPlayground work window.
        await act(async () => {
            expect(mockBackHandlers[mockBackHandlers.length - 1]()).toBe(true);
        });
        expect(subviews?.getAttribute('data-vis')).toBe('false');
        expect(mockBackHandlers.length).toBe(0);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('closes the whole modal on Android back when opened directly into a non-section subview', async () => {
        const onClose = vi.fn();
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        await act(async () => {
            root?.render(React.createElement(SettingsModal, createBaseProps({
                onClose,
                initialSubview: 'visualizer',
                requestSeq: 1,
            })));
            await Promise.resolve();
        });

        expect(mockBackHandlers.length).toBe(1);
        await act(async () => {
            expect(mockBackHandlers[mockBackHandlers.length - 1]()).toBe(true);
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('preserves SettingsPageContext object identity when unrelated shell state (subview visibility) changes', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        await act(async () => {
            root?.render(React.createElement(SettingsModal, createBaseProps()));
            await Promise.resolve();
        });

        expect(observedContexts.length).toBeGreaterThan(0);
        const contextBefore = observedContexts[observedContexts.length - 1];

        const openReleaseNotes = host.querySelector<HTMLButtonElement>('[data-testid="open-release-notes"]');
        await act(async () => {
            openReleaseNotes?.click();
        });

        const contextAfter = observedContexts[observedContexts.length - 1];
        expect(contextAfter).toBe(contextBefore);
    });
});
