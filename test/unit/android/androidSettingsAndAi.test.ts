// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANDROID_AI_SETTINGS_STORAGE_KEY,
    clearAndroidAiApiKey,
    generateAndroidAiTheme,
    getAndroidAiCredentialStatus,
    isAllowedAndroidAiUrl,
    listAndroidAiModels,
    readAndroidAiSettings,
    resetPreviewAndroidAiSecrets,
    saveAndroidAiApiKey,
    segmentAndroidAiLyrics,
    testAndroidAiConnection,
    writeAndroidAiSettings,
} from '../../../src/services/androidAiClient';
import { getAiAdapter } from '../../../shared/ai/providerRegistry.mjs';
import { openAIEndpointOf } from '../../../src/utils/openAIEndpoint';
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

    it('does not assume an OpenAI default model for a custom endpoint with no model', async () => {
        const aiHttpRequest = vi.fn();
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { aiHttpRequest } },
        };
        const result = await testAndroidAiConnection({
            provider: 'openai',
            presetId: 'custom',
            apiKey: 'sk-custom-draft',
            apiUrl: 'https://maas.whu.edu.cn/v1',
            model: '',
        });
        expect(result.ok).toBe(false);
        expect(result.errorKind).toBe('config');
        expect(aiHttpRequest).not.toHaveBeenCalled();
    });

    it('preserves public http:// endpoints and ports across normalization, native chat/test, and model listing', async () => {
        expect(openAIEndpointOf('http://203.0.113.10:7863/v1')).toBe('http://203.0.113.10:7863');
        expect(openAIEndpointOf('http://ai-proxy.example.com:8080/v1/chat/completions')).toBe('http://ai-proxy.example.com:8080');
        expect(isAllowedAndroidAiUrl('http://203.0.113.10:7863/v1')).toBe(true);
        expect(isAllowedAndroidAiUrl('http://198.51.100.25:8080/v1/models')).toBe(true);
        expect(isAllowedAndroidAiUrl('http://ai-proxy.example.com:8080/v1')).toBe(true);

        const aiHttpRequest = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    choices: [{ message: { content: 'pong-http' } }],
                }),
                durationMs: 85,
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    data: [{ id: 'proxy-gpt-4o-mini' }, { id: 'proxy-claude-sonnet' }],
                }),
                durationMs: 64,
            });
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: {
                    aiHttpRequest,
                },
            },
        };

        const testRes = await testAndroidAiConnection({
            provider: 'openai',
            presetId: 'custom',
            apiKey: 'sk-http-proxy-draft-key',
            apiUrl: 'http://203.0.113.10:7863/v1',
            model: 'proxy-gpt-4o-mini',
        });
        expect(testRes.ok).toBe(true);
        expect(testRes.text).toBe('pong-http');
        expect(aiHttpRequest).toHaveBeenNthCalledWith(1, expect.objectContaining({
            method: 'POST',
            url: 'http://203.0.113.10:7863/v1/chat/completions',
            endpointUrl: 'http://203.0.113.10:7863/v1',
            authSlot: 'OPENAI_API_KEY',
            authScheme: 'bearer',
            draftApiKey: 'sk-http-proxy-draft-key',
        }));
        expect(typeof aiHttpRequest.mock.calls[0][0].body).toBe('string');
        expect(JSON.parse(aiHttpRequest.mock.calls[0][0].body)).toMatchObject({
            model: 'proxy-gpt-4o-mini',
        });

        const modelsRes = await listAndroidAiModels({
            provider: 'openai',
            presetId: 'custom',
            apiKey: 'sk-http-proxy-draft-key',
            apiUrl: 'http://203.0.113.10:7863/v1',
        });
        expect(modelsRes.ok).toBe(true);
        if (modelsRes.ok) {
            expect((modelsRes.models ?? []).map(m => m.id)).toEqual(['proxy-gpt-4o-mini', 'proxy-claude-sonnet']);
        }
        expect(aiHttpRequest).toHaveBeenNthCalledWith(2, expect.objectContaining({
            method: 'GET',
            url: 'http://203.0.113.10:7863/v1/models',
            endpointUrl: 'http://203.0.113.10:7863/v1',
            authSlot: 'OPENAI_API_KEY',
            authScheme: 'bearer',
            draftApiKey: 'sk-http-proxy-draft-key',
        }));
    });

    it('rejects disallowed schemes, embedded credentials, and malformed AI endpoint URLs before sending requests', async () => {
        const badUrls = [
            'file:///etc/passwd',
            'ftp://203.0.113.10:7863/v1',
            'javascript:alert(1)',
            'http://user:pass@203.0.113.10:7863/v1',
            'https://user:pass@ai-proxy.example.com/v1',
            'http://@203.0.113.10:7863/v1',
            'http:///v1',
            'not-a-url',
        ];
        for (const badUrl of badUrls) {
            expect(isAllowedAndroidAiUrl(badUrl)).toBe(false);
        }

        const aiHttpRequest = vi.fn();
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: {
                FoliaAndroid: {
                    aiHttpRequest,
                },
            },
        };

        for (const badUrl of badUrls) {
            const testRes = await testAndroidAiConnection({
                provider: 'openai',
                presetId: 'custom',
                apiKey: 'sk-should-not-be-sent',
                apiUrl: badUrl,
                model: 'proxy-gpt-4o-mini',
            });
            expect(testRes.ok).toBe(false);
            expect(testRes.errorKind).toBe('config');

            const modelsRes = await listAndroidAiModels({
                provider: 'openai',
                presetId: 'custom',
                apiKey: 'sk-should-not-be-sent',
                apiUrl: badUrl,
            });
            expect(modelsRes.ok).toBe(false);
            expect(modelsRes.errorKind).toBe('config');
        }

        expect(aiHttpRequest).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('segments lyrics from plain JSON, markdown fences, top-level arrays, and throws on invalid JSON', async () => {
        const aiHttpRequest = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    choices: [{ message: { content: JSON.stringify({ lines: [['hello', 'world']] }) } }],
                }),
                durationMs: 25,
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    choices: [{ message: { content: '```json\n{"lines":[["morning","light"]]}\n```' } }],
                }),
                durationMs: 25,
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    choices: [{ message: { content: '```\n{"lines":[["night","sky"]]}\n```' } }],
                }),
                durationMs: 25,
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    choices: [{ message: { content: '[["top","level"]]' } }],
                }),
                durationMs: 25,
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    choices: [{ message: { content: 'not valid json {' } }],
                }),
                durationMs: 25,
            });
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { aiHttpRequest } },
        };

        writeAndroidAiSettings({
            AI_PROVIDER: 'openai',
            AI_PROVIDER_PRESET: 'deepseek',
            OPENAI_API_URL: 'https://api.deepseek.com/v1',
            OPENAI_API_MODEL: 'deepseek-chat',
        });

        await expect(segmentAndroidAiLyrics(['hello world'])).resolves.toEqual([['hello', 'world']]);
        await expect(segmentAndroidAiLyrics(['morning light'])).resolves.toEqual([['morning', 'light']]);
        await expect(segmentAndroidAiLyrics(['night sky'])).resolves.toEqual([['night', 'sky']]);
        await expect(segmentAndroidAiLyrics(['top level'])).resolves.toEqual([['top', 'level']]);
        await expect(segmentAndroidAiLyrics(['broken'])).rejects.toThrow(SyntaxError);
    });

    it('assembles Gemini native proxy requests, strips models/ prefix, rejects invalid models, and filters thought parts', async () => {
        const aiHttpRequest = vi.fn().mockResolvedValueOnce({
            ok: true,
            status: 200,
            statusText: 'OK',
            bodyText: JSON.stringify({
                candidates: [{
                    content: {
                        parts: [
                            { text: 'internal chain of thought', thought: true },
                            { text: SAMPLE_DUAL_THEME_JSON },
                        ],
                    },
                }],
            }),
            durationMs: 42,
        });
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { aiHttpRequest } },
        };

        writeAndroidAiSettings({
            AI_PROVIDER: 'gemini',
            AI_PROVIDER_PRESET: 'gemini',
            GEMINI_API_MODEL: 'models/gemini-2.5-flash',
        });

        const dualTheme = await generateAndroidAiTheme('Sunlight through tall pines', { songTitle: 'Pine' });
        expect(aiHttpRequest).toHaveBeenCalledTimes(1);
        expect(aiHttpRequest.mock.calls[0][0]).toMatchObject({
            method: 'POST',
            url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
            authSlot: 'GEMINI_API_KEY',
            authScheme: 'x-goog-api-key',
        });
        expect(dualTheme.light.name).toBe('Morning Mist');
        expect(dualTheme.light.provider).toBe('Google Gemini (Android)');

        writeAndroidAiSettings({
            AI_PROVIDER: 'gemini',
            AI_PROVIDER_PRESET: 'gemini',
            GEMINI_API_MODEL: 'models/bad model/../../evil',
        });
        await expect(generateAndroidAiTheme('Invalid model test')).rejects.toThrow('Select a valid Gemini model in settings');
        expect(aiHttpRequest).toHaveBeenCalledTimes(1);
    });

    it('assembles Anthropic native proxy requests with /messages normalization, version header, and text-only extraction', async () => {
        const aiHttpRequest = vi.fn().mockResolvedValueOnce({
            ok: true,
            status: 200,
            statusText: 'OK',
            bodyText: JSON.stringify({
                content: [
                    { type: 'thinking', text: 'hidden reasoning block' },
                    { type: 'text', text: SAMPLE_DUAL_THEME_JSON.slice(0, 40) },
                    { type: 'tool_use', text: 'ignored block' },
                    { type: 'text', text: SAMPLE_DUAL_THEME_JSON.slice(40) },
                ],
            }),
            durationMs: 55,
        });
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { aiHttpRequest } },
        };

        writeAndroidAiSettings({
            AI_PROVIDER: 'openai',
            AI_PROVIDER_PRESET: 'anthropic',
            OPENAI_API_URL: 'https://api.anthropic.com',
            OPENAI_API_MODEL: 'claude-sonnet-4-5',
        });

        const dualTheme = await generateAndroidAiTheme('Quiet rain on glass', { songTitle: 'Rain' });
        expect(aiHttpRequest).toHaveBeenCalledTimes(1);
        expect(aiHttpRequest.mock.calls[0][0]).toMatchObject({
            method: 'POST',
            url: 'https://api.anthropic.com/v1/messages',
            headers: {
                'Content-Type': 'application/json',
                'anthropic-version': '2023-06-01',
            },
            authSlot: 'OPENAI_API_KEY',
            authScheme: 'x-api-key',
            endpointUrl: 'https://api.anthropic.com',
        });
        expect(dualTheme.light.name).toBe('Morning Mist');
        expect(dualTheme.dark.provider).toBe('Anthropic (Android)');
    });

    it('falls back to plain attempt config when adapter.attempts is empty and defaults invalid temperature to 0.7', async () => {
        const aiHttpRequest = vi.fn().mockResolvedValueOnce({
            ok: true,
            status: 200,
            statusText: 'OK',
            bodyText: JSON.stringify({
                choices: [{ message: { content: JSON.stringify({ lines: [['a', 'b']] }) } }],
            }),
            durationMs: 18,
        });
        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { aiHttpRequest } },
        };

        const deepseekAdapter = getAiAdapter('deepseek');
        expect(deepseekAdapter).toBeDefined();
        const attemptsSpy = vi.spyOn(deepseekAdapter!, 'attempts').mockReturnValueOnce([]);

        writeAndroidAiSettings({
            AI_PROVIDER: 'openai',
            AI_PROVIDER_PRESET: 'deepseek',
            OPENAI_API_URL: 'https://api.deepseek.com/v1',
            OPENAI_API_MODEL: 'deepseek-chat',
            OPENAI_API_TEMPERATURE: 'not-a-valid-temp',
        });

        await expect(segmentAndroidAiLyrics(['a b'])).resolves.toEqual([['a', 'b']]);
        expect(attemptsSpy).toHaveBeenCalledTimes(1);
        const sentBody = JSON.parse(aiHttpRequest.mock.calls[0][0].body as string) as Record<string, unknown>;
        expect(sentBody.temperature).toBe(0.7);
        expect(sentBody.thinking).toBeUndefined();
        expect(sentBody.reasoning_effort).toBeUndefined();
    });

    it('classifies keystore-error, missing-key, and rejected native bridge calls while redacting draftApiKey', async () => {
        const draftSecret = 'sk-draft-placeholder-secret-987654';
        const aiHttpRequest = vi.fn()
            .mockResolvedValueOnce({
                ok: false,
                status: 0,
                statusText: '',
                bodyText: '',
                durationMs: 5,
                errorCode: 'keystore-error',
                errorMessage: 'Keystore unavailable',
            })
            .mockResolvedValueOnce({
                ok: false,
                status: 0,
                statusText: '',
                bodyText: '',
                durationMs: 3,
                errorCode: 'missing-key',
                errorMessage: 'OPENAI_API_KEY is not configured in settings',
            })
            .mockRejectedValueOnce(new Error(`Native bridge exploded with ${draftSecret} in payload`));

        (window as Window & { Capacitor?: unknown }).Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { FoliaAndroid: { aiHttpRequest } },
        };

        writeAndroidAiSettings({
            AI_PROVIDER: 'openai',
            AI_PROVIDER_PRESET: 'deepseek',
            OPENAI_API_URL: 'https://api.deepseek.com/v1',
            OPENAI_API_MODEL: 'deepseek-chat',
        });

        // 1. keystore-error propagates structured errorCode.
        await expect(segmentAndroidAiLyrics(['line 1'])).rejects.toMatchObject({
            message: 'Keystore unavailable',
            errorCode: 'keystore-error',
        });

        // 2. missing-key is recognized by isMissingAiApiKeyError.
        let missingKeyErr: unknown;
        try {
            await segmentAndroidAiLyrics(['line 2']);
        } catch (err) {
            missingKeyErr = err;
        }
        expect(missingKeyErr).toBeInstanceOf(Error);
        expect(isMissingAiApiKeyError(missingKeyErr)).toBe(true);

        // 3. Direct native bridge rejection becomes native_bridge_error with draftApiKey redacted.
        const rejectedRes = await testAndroidAiConnection({
            provider: 'openai',
            presetId: 'deepseek',
            apiKey: draftSecret,
            apiUrl: 'https://api.deepseek.com/v1',
            model: 'deepseek-chat',
        });
        expect(rejectedRes.ok).toBe(false);
        expect(rejectedRes.errorKind).toBe('network');
        expect(rejectedRes.error).not.toContain(draftSecret);
        expect(rejectedRes.error).toContain('[REDACTED]');

        // Direct call to segmentAndroidAiLyrics also surfaces errorCode = 'native_bridge_error' on bridge reject.
        aiHttpRequest.mockRejectedValueOnce(new Error('Bridge IPC failure'));
        await expect(segmentAndroidAiLyrics(['line 3'])).rejects.toMatchObject({
            errorCode: 'native_bridge_error',
            message: 'Bridge IPC failure',
        });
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
