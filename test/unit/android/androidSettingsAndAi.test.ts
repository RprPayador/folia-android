// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_AI_SETTINGS_STORAGE_KEY,
    clearAndroidAiApiKey,
    generateAndroidAiTheme,
    getAndroidAiCredentialStatus,
    listAndroidAiModels,
    readAndroidAiSettings,
    resetPreviewAndroidAiSecrets,
    saveAndroidAiApiKey,
    testAndroidAiConnection,
    writeAndroidAiSettings,
} from '../../../src/services/androidAiClient';
import { isMissingAiApiKeyError } from '../../../src/services/aiText';
import { buildSettingsNavGroups } from '../../../src/components/modal/settings/navigation/settingsNavModel';
import { buildSettingsSearchEntries } from '../../../src/components/modal/settings/navigation/settingsNavSearch';
import { SETTINGS_PAGE_OPTIONS } from '../../../src/components/modal/settings/pages';
import { redactSensitiveLogText } from '../../../src/utils/androidShare';

// Verifies Android Settings navigation/search exposure, Keystore/preview AI client safety, and log redaction.

const identityT = (key: string) => key;

const SAMPLE_DUAL_THEME_JSON = JSON.stringify({
    light: {
        name: 'Morning Mist',
        description: 'Airy dawn tones',
        primaryColor: '#1f2937',
        secondaryColor: '#4b5563',
        accentColor: '#2563eb',
        backgroundColor: '#f8fafc',
        visualizerColors: ['#3b82f6', '#60a5fa', '#93c5fd'],
        fontStyle: 'modern',
        animationIntensity: 0.7,
    },
    dark: {
        name: 'Midnight Mist',
        description: 'Deep twilight palette',
        primaryColor: '#f8fafc',
        secondaryColor: '#cbd5e1',
        accentColor: '#60a5fa',
        backgroundColor: '#0f172a',
        visualizerColors: ['#2563eb', '#38bdf8', '#818cf8'],
        fontStyle: 'modern',
        animationIntensity: 0.7,
    },
});

describe('Android Settings navigation & search scope', () => {
    it('exposes AI and Sources sections on Android while excluding desktop-only sections', () => {
        const groups = buildSettingsNavGroups(identityT, { isElectron: false, isAndroid: true });
        const sectionIds = groups.flatMap(group => group.items.map(item => item.id));

        expect(sectionIds).toContain('ai');
        expect(sectionIds).toContain('sources');
        expect(sectionIds).toContain('appearance');
        expect(sectionIds).toContain('playback');
        expect(sectionIds).toContain('general');
        expect(sectionIds).toContain('storage');
        expect(sectionIds).toContain('developer');

        expect(sectionIds).not.toContain('desktop');
        expect(sectionIds).not.toContain('remote');
        expect(sectionIds).not.toContain('mods');
    });

    it('indexes Android-supported options and excludes desktop-only options in Settings search', () => {
        const groups = buildSettingsNavGroups(identityT, { isElectron: false, isAndroid: true });
        const entries = buildSettingsSearchEntries(groups, SETTINGS_PAGE_OPTIONS, identityT, {
            isElectron: false,
            isAndroid: true,
        });
        const targetIds = new Set(entries.map(entry => entry.targetId));

        expect(targetIds.has('aiProvider')).toBe(true);
        expect(targetIds.has('streamingMultiSourceLayout')).toBe(true);
        expect(targetIds.has('openPlayerOnLaunch')).toBe(true);
        expect(targetIds.has('preventDisplaySleepDuringPlayback')).toBe(true);
        expect(targetIds.has('mediaCacheLimit')).toBe(true);

        expect(targetIds.has('useSystemProxyAI')).toBe(false);
        expect(targetIds.has('discordRichPresence')).toBe(false);
        expect(targetIds.has('obsBrowserSource')).toBe(false);
        expect(targetIds.has('cacheDirectory')).toBe(false);

        // Desktop/web settings search excludes Android-only streaming layout switcher.
        const desktopGroups = buildSettingsNavGroups(identityT, { isElectron: true, isAndroid: false });
        const desktopEntries = buildSettingsSearchEntries(desktopGroups, SETTINGS_PAGE_OPTIONS, identityT, {
            isElectron: true,
            isAndroid: false,
        });
        expect(desktopEntries.some(entry => entry.targetId === 'streamingMultiSourceLayout')).toBe(false);
    });
});

describe('Android AI client credential isolation & end-to-end execution', () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        resetPreviewAndroidAiSecrets();
        delete (window as Window & { Capacitor?: unknown }).Capacitor;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        delete (window as Window & { Capacitor?: unknown }).Capacitor;
    });

    it('persists non-secret provider config in localStorage without ever storing API keys there', async () => {
        writeAndroidAiSettings({
            AI_PROVIDER: 'openai',
            AI_PROVIDER_PRESET: 'deepseek',
            OPENAI_API_URL: 'https://api.deepseek.com/v1',
            OPENAI_API_MODEL: 'deepseek-chat',
            OPENAI_API_TEMPERATURE: '0.6',
            OPENAI_API_STREAM: false,
        });
        const status = await saveAndroidAiApiKey('OPENAI_API_KEY', 'sk-test-secret-999999999', 'https://api.deepseek.com/v1');

        expect(status.OPENAI_API_KEY).toBe(true);
        expect(status.OPENAI_API_KEY_ENDPOINT).toBe('https://api.deepseek.com');

        const rawLocalStorage = localStorage.getItem(ANDROID_AI_SETTINGS_STORAGE_KEY) || '';
        expect(rawLocalStorage).not.toContain('sk-test-secret-999999999');
        expect(readAndroidAiSettings().OPENAI_API_MODEL).toBe('deepseek-chat');

        const cleared = await clearAndroidAiApiKey('OPENAI_API_KEY');
        expect(cleared.OPENAI_API_KEY).toBe(false);
        expect(cleared.OPENAI_API_KEY_ENDPOINT).toBeNull();
    });

    it('throws a missing-key error recognized by theme controller fallback when no key is configured', async () => {
        writeAndroidAiSettings({
            AI_PROVIDER: 'gemini',
            AI_PROVIDER_PRESET: 'gemini',
        });

        let caught: unknown;
        try {
            await generateAndroidAiTheme('Sample lyric line\nAnother bright line', { songTitle: 'Dawn' });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(isMissingAiApiKeyError(caught)).toBe(true);
    });

    it('generates and sanitizes a DualTheme via mocked OpenAI-compatible native proxy', async () => {
        const aiHttpRequest = vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            statusText: 'OK',
            bodyText: JSON.stringify({
                choices: [{ message: { content: SAMPLE_DUAL_THEME_JSON } }],
            }),
            durationMs: 142,
        });
        const getAiCredentialStatus = vi.fn().mockResolvedValue({
            GEMINI_API_KEY: false,
            OPENAI_API_KEY: true,
            OPENAI_API_KEY_ENDPOINT: 'https://api.deepseek.com/v1',
        });
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: {
                    aiHttpRequest,
                    getAiCredentialStatus,
                },
            },
        };

        writeAndroidAiSettings({
            AI_PROVIDER: 'openai',
            AI_PROVIDER_PRESET: 'deepseek',
            OPENAI_API_URL: 'https://api.deepseek.com/v1',
            OPENAI_API_MODEL: 'deepseek-chat',
        });

        const dualTheme = await generateAndroidAiTheme('Golden morning light across the shore', {
            songTitle: 'Morning Mist',
        });

        expect(aiHttpRequest).toHaveBeenCalledTimes(1);
        expect(aiHttpRequest.mock.calls[0][0]).toMatchObject({
            method: 'POST',
            url: 'https://api.deepseek.com/v1/chat/completions',
            authSlot: 'OPENAI_API_KEY',
            authScheme: 'bearer',
        });
        expect(dualTheme.light.name).toBe('Morning Mist');
        expect(dualTheme.dark.name).toBe('Midnight Mist');
        expect(dualTheme.light.provider).toBe('OpenAI Compatible (Android)');
    });

    it('handles connection test success, auth errors, and model listing cleanly', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch');
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'pong' }] } }],
        }), { status: 200 }));

        const okResult = await testAndroidAiConnection({
            provider: 'gemini',
            presetId: 'gemini',
            apiKey: 'AIzaSyMockKey1234567890123456',
            model: 'gemini-2.5-flash',
        });
        expect(okResult.ok).toBe(true);
        expect(okResult.text).toBe('pong');

        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
            error: { message: 'Invalid API key' },
        }), { status: 401 }));

        const authFail = await testAndroidAiConnection({
            provider: 'openai',
            presetId: 'deepseek',
            apiKey: 'sk-invalid-key-123456789',
            apiUrl: 'https://api.deepseek.com/v1',
            model: 'deepseek-chat',
        });
        expect(authFail.ok).toBe(false);
        expect(authFail.errorKind).toBe('http');
        expect(authFail.status).toBe(401);

        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
            data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }],
        }), { status: 200 }));

        const models = await listAndroidAiModels({
            provider: 'openai',
            presetId: 'deepseek',
            apiKey: 'sk-valid-key-123456789',
            apiUrl: 'https://api.deepseek.com/v1',
        });
        expect(models.ok).toBe(true);
        if (models.ok) {
            expect((models.models ?? []).map(m => m.id)).toEqual(['deepseek-chat', 'deepseek-reasoner']);
        }
    });

    it('rejects saved OpenAI keys when switched to a different endpoint', async () => {
        await saveAndroidAiApiKey('OPENAI_API_KEY', 'sk-bound-key-1234567890', 'https://api.deepseek.com/v1');
        const result = await testAndroidAiConnection({
            provider: 'openai',
            presetId: 'openai',
            apiKey: '',
            apiUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1-mini',
        });
        expect(result.ok).toBe(false);
        expect(result.errorKind).toBe('config');
        const status = await getAndroidAiCredentialStatus();
        expect(status.OPENAI_API_KEY_ENDPOINT).toBe('https://api.deepseek.com');
    });
});

describe('Android diagnostic log redaction', () => {
    it('strips bearer tokens, API keys, and cookies before sharing', () => {
        const raw = [
            'Authorization: Bearer secret-token-abc.123',
            'x-goog-api-key: AIzaSyD123456789012345678901234',
            'cookie: MUSIC_U=deadbeef123456; __csrf=xyz',
            'openai key sk-proj-abcdefghijklmnop12345',
        ].join('\n');

        const redacted = redactSensitiveLogText(raw);
        expect(redacted).not.toContain('secret-token-abc.123');
        expect(redacted).not.toContain('AIzaSyD123456789012345678901234');
        expect(redacted).not.toContain('deadbeef123456');
        expect(redacted).not.toContain('sk-proj-abcdefghijklmnop12345');
        expect(redacted).toContain('[REDACTED]');
    });
});
