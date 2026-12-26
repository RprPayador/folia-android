// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearManagedAiApiKey,
    DEFAULT_MANAGED_AI_SETTINGS,
    loadManagedAiSettings,
    normalizeManagedAiTemperature,
    saveManagedAiSettings,
    usesManagedAiCredentials,
} from '../../../src/platform/aiCredentials';

// Verifies cross-platform managed AI settings/credentials loading, saving, and clearing across Electron, Android, and Web.

const clearRuntimeGlobals = () => {
    const win = window as unknown as Record<string, unknown>;
    win.electron = undefined;
    win.Capacitor = undefined;
};

describe('src/platform/aiCredentials', () => {
    beforeEach(() => {
        vi.unstubAllEnvs();
        clearRuntimeGlobals();
        window.localStorage.clear();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        clearRuntimeGlobals();
        window.localStorage.clear();
    });

    it('normalizes temperature strings into [0, 2] with 0.7 fallback', () => {
        expect(normalizeManagedAiTemperature('1.2')).toBe('1.2');
        expect(normalizeManagedAiTemperature('0,5')).toBe('0.5');
        expect(normalizeManagedAiTemperature('0')).toBe('0');
        expect(normalizeManagedAiTemperature('2')).toBe('2');
        expect(normalizeManagedAiTemperature('-0.1')).toBe('0.7');
        expect(normalizeManagedAiTemperature('2.5')).toBe('0.7');
        expect(normalizeManagedAiTemperature('not-a-number')).toBe('0.7');
        expect(normalizeManagedAiTemperature('')).toBe('0.7');
    });

    it('returns null / false on Web runtime', async () => {
        vi.stubEnv('MODE', 'production');
        vi.stubEnv('VITE_ANDROID_APP', '');

        expect(usesManagedAiCredentials()).toBe(false);
        expect(await loadManagedAiSettings()).toBeNull();
        expect(await saveManagedAiSettings(DEFAULT_MANAGED_AI_SETTINGS)).toBeNull();
        expect(await clearManagedAiApiKey('GEMINI_API_KEY')).toBeNull();
    });

    it('loads, saves (URL before OpenAI key + extra desktop entries), and clears keys on Electron', async () => {
        const savedOrder: Array<[string, unknown]> = [];
        const getSettings = vi.fn().mockResolvedValue({
            AI_PROVIDER: 'openai',
            AI_PROVIDER_PRESET: 'openrouter',
            GEMINI_API_MODEL: 'gemini-2.5-flash',
            OPENAI_API_URL: 'https://api.example.com/v1',
            OPENAI_API_MODEL: 'gpt-4o-mini',
            OPENAI_API_TEMPERATURE: '0.9',
            OPENAI_API_STREAM: true,
            USE_SYSTEM_PROXY_FOR_AI: true,
            AI_API_KEYS_CONFIGURED: {
                GEMINI_API_KEY: false,
                OPENAI_API_KEY: true,
            },
            OPENAI_API_KEY_ENDPOINT: 'https://api.example.com/v1',
        });
        const saveSettings = vi.fn().mockImplementation((key: string, value: unknown) => {
            savedOrder.push([key, value]);
            return Promise.resolve({
                AI_PROVIDER: 'openai',
                AI_API_KEYS_CONFIGURED: {
                    GEMINI_API_KEY: key !== 'GEMINI_API_KEY' || value !== '',
                    OPENAI_API_KEY: key !== 'OPENAI_API_KEY' || value !== '',
                },
                OPENAI_API_KEY_ENDPOINT: 'https://api.example.com/v1',
            });
        });

        (window as unknown as { electron?: unknown }).electron = { getSettings, saveSettings };

        expect(usesManagedAiCredentials()).toBe(true);

        const snapshot = await loadManagedAiSettings();
        expect(snapshot).toEqual({
            settings: {
                GEMINI_API_KEY: '',
                GEMINI_API_MODEL: 'gemini-2.5-flash',
                AI_PROVIDER_PRESET: 'openrouter',
                OPENAI_API_KEY: '',
                OPENAI_API_URL: 'https://api.example.com/v1',
                OPENAI_API_MODEL: 'gpt-4o-mini',
                OPENAI_API_TEMPERATURE: '0.9',
                OPENAI_API_STREAM: true,
                AI_PROVIDER: 'openai',
                USE_SYSTEM_PROXY_FOR_AI: true,
            },
            credentials: {
                AI_PROVIDER: 'openai',
                GEMINI_API_KEY: false,
                OPENAI_API_KEY: true,
                OPENAI_API_KEY_ENDPOINT: 'https://api.example.com/v1',
            },
        });

        const saveResult = await saveManagedAiSettings(
            {
                ...DEFAULT_MANAGED_AI_SETTINGS,
                AI_PROVIDER: 'openai',
                OPENAI_API_URL: 'https://api.example.com/v1',
                OPENAI_API_KEY: ' sk-secret ',
                OPENAI_API_MODEL: ' gpt-4o ',
                OPENAI_API_TEMPERATURE: '1.1',
                OPENAI_API_STREAM: true,
            },
            {
                desktopExtraEntries: [['LOCAL_AUDIO_WATCHER_ENABLED', true]],
            },
        );

        const urlIndex = savedOrder.findIndex(([k]) => k === 'OPENAI_API_URL');
        const keyIndex = savedOrder.findIndex(([k]) => k === 'OPENAI_API_KEY');
        const extraIndex = savedOrder.findIndex(([k]) => k === 'LOCAL_AUDIO_WATCHER_ENABLED');
        expect(urlIndex).toBeGreaterThanOrEqual(0);
        expect(keyIndex).toBeGreaterThan(urlIndex);
        expect(extraIndex).toBeGreaterThan(keyIndex);
        expect(saveResult?.normalizedTemperature).toBe('1.1');
        expect(saveResult?.clearedDrafts).toEqual({
            geminiKeyDraft: '',
            openaiKeyDraft: 'sk-secret',
        });

        const cleared = await clearManagedAiApiKey('OPENAI_API_KEY', 'openai');
        expect(saveSettings).toHaveBeenLastCalledWith('OPENAI_API_KEY', '');
        expect(cleared?.OPENAI_API_KEY).toBe(false);
    });

    it('loads, saves, and clears keys via Android native Keystore plugin on native Android runtime', async () => {
        const plugin = {
            getAiCredentialStatus: vi.fn().mockResolvedValue({
                GEMINI_API_KEY: false,
                OPENAI_API_KEY: false,
                OPENAI_API_KEY_ENDPOINT: null,
            }),
            saveAiApiKey: vi.fn().mockResolvedValue({
                GEMINI_API_KEY: true,
                OPENAI_API_KEY: false,
                OPENAI_API_KEY_ENDPOINT: null,
            }),
            clearAiApiKey: vi.fn().mockResolvedValue({
                GEMINI_API_KEY: false,
                OPENAI_API_KEY: false,
                OPENAI_API_KEY_ENDPOINT: null,
            }),
        };

        (window as unknown as { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: plugin,
            },
        };

        expect(usesManagedAiCredentials()).toBe(true);

        const saved = await saveManagedAiSettings({
            ...DEFAULT_MANAGED_AI_SETTINGS,
            AI_PROVIDER: 'gemini',
            GEMINI_API_KEY: 'gemini-secret',
            GEMINI_API_MODEL: 'gemini-2.5-pro',
            OPENAI_API_TEMPERATURE: '0.6',
        });
        expect(plugin.saveAiApiKey).toHaveBeenCalledWith({
            keyName: 'GEMINI_API_KEY',
            apiKey: 'gemini-secret',
            endpointUrl: undefined,
        });
        expect(saved?.credentials.GEMINI_API_KEY).toBe(true);

        const loaded = await loadManagedAiSettings();
        expect(loaded?.settings.GEMINI_API_MODEL).toBe('gemini-2.5-pro');
        expect(loaded?.settings.GEMINI_API_KEY).toBe('');

        const cleared = await clearManagedAiApiKey('GEMINI_API_KEY', 'gemini');
        expect(plugin.clearAiApiKey).toHaveBeenCalledWith({ keyName: 'GEMINI_API_KEY' });
        expect(cleared?.GEMINI_API_KEY).toBe(false);
    });
});
