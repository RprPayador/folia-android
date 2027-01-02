// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TFunction } from 'i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedAiCredentialStatus, ManagedAiSettingsState } from '../../../src/platform/aiCredentials';

// Unit tests for useSettingsAiAndDesktop: Electron/Android bootstrap, managed AI credential save/clear, update controls, and Discord presence toggle.

const mockRuntime = vi.hoisted(() => {
    (globalThis as Record<string, unknown>).__APP_RELEASE_CHANNEL__ = 'realeco';
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    return {
        getElectronBridge: vi.fn(),
        hasElectronMethod: vi.fn(),
        isAndroidRuntime: vi.fn(),
    };
});

const mockAiCredentials = vi.hoisted(() => ({
    DEFAULT_MANAGED_AI_SETTINGS: {
        GEMINI_API_KEY: '',
        GEMINI_API_MODEL: '',
        AI_PROVIDER_PRESET: '',
        OPENAI_API_KEY: '',
        OPENAI_API_URL: '',
        OPENAI_API_MODEL: '',
        OPENAI_API_TEMPERATURE: '0.7',
        OPENAI_API_STREAM: false,
        AI_PROVIDER: 'gemini',
        USE_SYSTEM_PROXY_FOR_AI: false,
    } satisfies ManagedAiSettingsState,
    DEFAULT_MANAGED_AI_CREDENTIAL_STATUS: {
        AI_PROVIDER: 'gemini' as const,
        GEMINI_API_KEY: false,
        OPENAI_API_KEY: false,
        OPENAI_API_KEY_ENDPOINT: null,
    } satisfies ManagedAiCredentialStatus,
    loadManagedAiSettings: vi.fn(),
    saveManagedAiSettings: vi.fn(),
    clearManagedAiApiKey: vi.fn(),
    usesManagedAiCredentials: vi.fn(() => true),
}));

const mockOpenOutsideLink = vi.hoisted(() => vi.fn());

vi.mock('../../../src/platform/runtime', () => mockRuntime);
vi.mock('../../../src/platform/aiCredentials', () => mockAiCredentials);
vi.mock('../../../src/utils/system/outsideLink', () => ({
    openOutsideLink: mockOpenOutsideLink,
}));

import { useSettingsAiAndDesktop } from '../../../src/components/modal/settings/hooks/useSettingsAiAndDesktop';

type HookResult = ReturnType<typeof useSettingsAiAndDesktop>;

const mockT = ((key: string) => key) as unknown as TFunction;

describe('useSettingsAiAndDesktop', () => {
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;
    let latest: HookResult | null = null;

    const mountHook = async (options: {
        isElectron: boolean;
        isAndroid: boolean;
        onInitialCacheDirectory?: (result: ElectronCacheDirectoryResult) => void;
    }) => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        const Harness: React.FC = () => {
            latest = useSettingsAiAndDesktop({
                ...options,
                t: mockT,
            });
            return null;
        };

        await act(async () => {
            root?.render(React.createElement(Harness));
            await Promise.resolve();
            await Promise.resolve();
        });
    };

    const getLatest = (): HookResult => {
        if (!latest) {
            throw new Error('Hook did not mount');
        }
        return latest;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockRuntime.getElectronBridge.mockReturnValue(null);
        mockRuntime.hasElectronMethod.mockReturnValue(false);
        mockRuntime.isAndroidRuntime.mockReturnValue(false);
        mockAiCredentials.usesManagedAiCredentials.mockReturnValue(true);
        mockAiCredentials.loadManagedAiSettings.mockResolvedValue({
            settings: { ...mockAiCredentials.DEFAULT_MANAGED_AI_SETTINGS },
            credentials: { ...mockAiCredentials.DEFAULT_MANAGED_AI_CREDENTIAL_STATUS },
        });
        mockAiCredentials.saveManagedAiSettings.mockResolvedValue(null);
        mockAiCredentials.clearManagedAiApiKey.mockResolvedValue(null);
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
        latest = null;
    });

    it('loads Android managed AI settings and updates aiApiKeyStatus', async () => {
        mockRuntime.isAndroidRuntime.mockReturnValue(true);
        mockAiCredentials.loadManagedAiSettings.mockResolvedValue({
            settings: {
                ...mockAiCredentials.DEFAULT_MANAGED_AI_SETTINGS,
                AI_PROVIDER: 'openai',
            },
            credentials: {
                AI_PROVIDER: 'openai',
                GEMINI_API_KEY: false,
                OPENAI_API_KEY: true,
                OPENAI_API_KEY_ENDPOINT: 'https://api.example.com/v1',
            },
        });

        await mountHook({ isElectron: false, isAndroid: true });

        expect(getLatest().aiApiKeyStatus).toBe('configured');
        expect(getLatest().savedAiApiKeys).toEqual({
            GEMINI_API_KEY: false,
            OPENAI_API_KEY: true,
        });
        expect(getLatest().savedOpenAIKeyEndpoint).toBe('https://api.example.com/v1');
    });

    it('loads Electron settings, forwards initial cache directory, and toggles update check / Discord presence', async () => {
        const onInitialCacheDirectory = vi.fn();
        const saveSettings = vi.fn().mockResolvedValue(undefined);
        const getUpdateStatus = vi.fn().mockResolvedValue({
            status: 'available',
            availableVersion: '0.9.0',
            autoUpdateSupported: true,
            updateSeen: true,
        });
        const getDiscordPresenceStatus = vi.fn().mockResolvedValue({
            connected: true,
        });
        const electron = {
            getSettings: vi.fn().mockResolvedValue({
                ENABLE_UPDATE_CHECK: true,
                ENABLE_AUTO_UPDATE: true,
                UPDATE_CHANNEL: 'limo',
                DISCORD_RICH_PRESENCE_ENABLED: false,
            }),
            getCacheDirectory: vi.fn().mockResolvedValue({
                path: '/app-cache',
                isDefault: true,
            }),
            getUpdateStatus,
            getDiscordPresenceStatus,
            saveSettings,
        };
        mockRuntime.getElectronBridge.mockReturnValue(electron);
        mockRuntime.hasElectronMethod.mockImplementation((name: string) => (
            name === 'getUpdateStatus' || name === 'getDiscordPresenceStatus'
        ));

        await mountHook({
            isElectron: true,
            isAndroid: false,
            onInitialCacheDirectory,
        });

        expect(onInitialCacheDirectory).toHaveBeenCalledWith({ path: '/app-cache', isDefault: true });
        expect(getLatest().desktopSettings.UPDATE_CHANNEL).toBe('limo');
        expect(getLatest().canDownloadUpdate).toBe(true);
        expect(getLatest().canEnableAutoUpdate).toBe(true);
        expect(getLatest().updateBadgeLabel).toBe('options.updateAvailable v0.9.0');

        // Turning off update check also disables auto-update.
        await act(async () => {
            await getLatest().handleToggleUpdateCheck();
        });
        expect(saveSettings).toHaveBeenCalledWith('ENABLE_UPDATE_CHECK', false);
        expect(saveSettings).toHaveBeenCalledWith('ENABLE_AUTO_UPDATE', false);
        expect(getLatest().desktopSettings.ENABLE_UPDATE_CHECK).toBe(false);
        expect(getLatest().desktopSettings.ENABLE_AUTO_UPDATE).toBe(false);

        await act(async () => {
            await getLatest().handleToggleDiscordPresence(true);
        });
        expect(saveSettings).toHaveBeenCalledWith('DISCORD_RICH_PRESENCE_ENABLED', true);
        expect(getLatest().desktopSettings.DISCORD_RICH_PRESENCE_ENABLED).toBe(true);
        expect(getLatest().discordPresenceStatus).toEqual({ connected: true });
    });

    it('saves managed AI settings, clears matching key drafts, and supports clearing saved API keys', async () => {
        mockRuntime.isAndroidRuntime.mockReturnValue(true);
        mockAiCredentials.saveManagedAiSettings.mockResolvedValue({
            credentials: {
                AI_PROVIDER: 'gemini',
                GEMINI_API_KEY: true,
                OPENAI_API_KEY: false,
                OPENAI_API_KEY_ENDPOINT: null,
            },
            normalizedTemperature: '0.8',
            clearedDrafts: {
                geminiKeyDraft: 'secret-gemini',
                openaiKeyDraft: '',
            },
        });
        mockAiCredentials.clearManagedAiApiKey.mockResolvedValue({
            AI_PROVIDER: 'gemini',
            GEMINI_API_KEY: false,
            OPENAI_API_KEY: false,
            OPENAI_API_KEY_ENDPOINT: null,
        });

        await mountHook({ isElectron: false, isAndroid: true });

        await act(async () => {
            getLatest().setCombinedElectronSettings(prev => ({
                ...prev,
                GEMINI_API_KEY: 'secret-gemini',
                OPENAI_API_TEMPERATURE: '0.8',
            }));
        });

        await act(async () => {
            await getLatest().saveElectronSettings();
        });

        expect(getLatest().electronSaveStatus).toBe('saved');
        expect(getLatest().savedAiApiKeys.GEMINI_API_KEY).toBe(true);
        expect(getLatest().combinedElectronSettings.GEMINI_API_KEY).toBe('');

        await act(async () => {
            await getLatest().handleClearAiApiKey('GEMINI_API_KEY');
        });
        expect(mockAiCredentials.clearManagedAiApiKey).toHaveBeenCalledWith('GEMINI_API_KEY', 'gemini');
        expect(getLatest().savedAiApiKeys.GEMINI_API_KEY).toBe(false);
    });
});
