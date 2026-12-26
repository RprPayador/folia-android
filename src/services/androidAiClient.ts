import type { DualTheme } from '../types';
import {
    getAiAdapter,
    resolveAiConnection,
    resolveAiProviderPreset,
} from '../../shared/ai/providerRegistry.mjs';
import { budgetFor } from '../../shared/ai/aiTasks.mjs';
import { buildCompatibleBody } from '../../shared/ai/compatibleBody.mjs';
import { generateContentUrl } from '../../shared/ai/gemini.mjs';
import { normalizeAndroidBridgeError } from '../utils/androidBridgeError';
import {
    getAndroidNativePlugin,
    isCapacitorNativeAndroid,
    type AndroidAiCredentialStatus,
    type AndroidAiProxyRequest,
    type AndroidAiProxyResponse,
} from '../utils/androidRuntime';
import { openAIEndpointOf } from '../utils/openAIEndpoint';
import { parseAiThemeJsonInput, THEME_GENERATION_PROMPT_PREFIX } from '../utils/aiThemePrompts';
import { applyStoredAnimationIntensityToDualTheme } from './themePreferences';
import { sanitizeDualTheme } from './themeSanitizer';

// Android AI client: stores non-secret provider config in localStorage and API keys in native
// Android Keystore (AES-256-GCM) with explicit tab-scoped sessionStorage fallback in Web Preview.

export const ANDROID_AI_SETTINGS_STORAGE_KEY = 'android_ai_settings_v1';
const PREVIEW_SESSION_KEYS_STORAGE_KEY = '__folia_android_preview_ai_keys_v1__';
const DEFAULT_OPENAI_TEMPERATURE = '0.7';
const THEME_ANSWER_TOKENS = 8192;

export interface AndroidAiSettings {
    AI_PROVIDER: 'gemini' | 'openai';
    AI_PROVIDER_PRESET: string;
    GEMINI_API_MODEL: string;
    OPENAI_API_URL: string;
    OPENAI_API_MODEL: string;
    OPENAI_API_TEMPERATURE: string;
    OPENAI_API_STREAM: boolean;
}

export const DEFAULT_ANDROID_AI_SETTINGS: AndroidAiSettings = {
    AI_PROVIDER: 'gemini',
    AI_PROVIDER_PRESET: 'gemini',
    GEMINI_API_MODEL: '',
    OPENAI_API_URL: '',
    OPENAI_API_MODEL: '',
    OPENAI_API_TEMPERATURE: DEFAULT_OPENAI_TEMPERATURE,
    OPENAI_API_STREAM: false,
};

type PreviewSecretBag = {
    GEMINI_API_KEY: string;
    OPENAI_API_KEY: string;
    OPENAI_API_KEY_ENDPOINT: string | null;
};

const EMPTY_PREVIEW_SECRETS: PreviewSecretBag = {
    GEMINI_API_KEY: '',
    OPENAI_API_KEY: '',
    OPENAI_API_KEY_ENDPOINT: null,
};

// Ephemeral in-memory copy for Web Preview when sessionStorage is unavailable (e.g. strict test sandbox).
let memoryPreviewSecrets: PreviewSecretBag = { ...EMPTY_PREVIEW_SECRETS };

const readPreviewSecrets = (): PreviewSecretBag => {
    try {
        if (typeof sessionStorage === 'undefined') return { ...memoryPreviewSecrets };
        const raw = sessionStorage.getItem(PREVIEW_SESSION_KEYS_STORAGE_KEY);
        if (!raw) return { ...memoryPreviewSecrets };
        const parsed = JSON.parse(raw) as Partial<PreviewSecretBag>;
        return {
            GEMINI_API_KEY: typeof parsed.GEMINI_API_KEY === 'string' ? parsed.GEMINI_API_KEY : '',
            OPENAI_API_KEY: typeof parsed.OPENAI_API_KEY === 'string' ? parsed.OPENAI_API_KEY : '',
            OPENAI_API_KEY_ENDPOINT: typeof parsed.OPENAI_API_KEY_ENDPOINT === 'string' ? parsed.OPENAI_API_KEY_ENDPOINT : null,
        };
    } catch {
        return { ...memoryPreviewSecrets };
    }
};

const writePreviewSecrets = (next: PreviewSecretBag): void => {
    memoryPreviewSecrets = { ...next };
    try {
        if (typeof sessionStorage !== 'undefined') {
            if (!next.GEMINI_API_KEY && !next.OPENAI_API_KEY) {
                sessionStorage.removeItem(PREVIEW_SESSION_KEYS_STORAGE_KEY);
            } else {
                sessionStorage.setItem(PREVIEW_SESSION_KEYS_STORAGE_KEY, JSON.stringify(next));
            }
        }
    } catch {
        // Memory fallback already updated.
    }
};

/** Clears Web Preview ephemeral keys (for unit tests and explicit logout/clear flows). */
export const resetPreviewAndroidAiSecrets = (): void => {
    writePreviewSecrets({ ...EMPTY_PREVIEW_SECRETS });
};

/** True when API keys are backed by native Android Keystore AES-GCM rather than Web Preview session memory. */
export const isAndroidAiKeystoreBacked = (): boolean => Boolean(
    isCapacitorNativeAndroid() && getAndroidNativePlugin()?.getAiCredentialStatus,
);

/** Reads non-secret Android AI provider preferences from localStorage. */
export const readAndroidAiSettings = (): AndroidAiSettings => {
    try {
        if (typeof localStorage === 'undefined') return { ...DEFAULT_ANDROID_AI_SETTINGS };
        const raw = localStorage.getItem(ANDROID_AI_SETTINGS_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_ANDROID_AI_SETTINGS };
        const parsed = JSON.parse(raw) as Partial<AndroidAiSettings>;
        const provider = parsed.AI_PROVIDER === 'openai' ? 'openai' : 'gemini';
        return {
            AI_PROVIDER: provider,
            AI_PROVIDER_PRESET: typeof parsed.AI_PROVIDER_PRESET === 'string' ? parsed.AI_PROVIDER_PRESET : '',
            GEMINI_API_MODEL: typeof parsed.GEMINI_API_MODEL === 'string' ? parsed.GEMINI_API_MODEL : '',
            OPENAI_API_URL: typeof parsed.OPENAI_API_URL === 'string' ? parsed.OPENAI_API_URL : '',
            OPENAI_API_MODEL: typeof parsed.OPENAI_API_MODEL === 'string' ? parsed.OPENAI_API_MODEL : '',
            OPENAI_API_TEMPERATURE: typeof parsed.OPENAI_API_TEMPERATURE === 'string' && parsed.OPENAI_API_TEMPERATURE.trim()
                ? parsed.OPENAI_API_TEMPERATURE.trim()
                : DEFAULT_OPENAI_TEMPERATURE,
            OPENAI_API_STREAM: parsed.OPENAI_API_STREAM === true,
        };
    } catch {
        return { ...DEFAULT_ANDROID_AI_SETTINGS };
    }
};

/** Persists non-secret Android AI provider preferences (never writes API keys here). */
export const writeAndroidAiSettings = (patch: Partial<AndroidAiSettings>): AndroidAiSettings => {
    const merged: AndroidAiSettings = {
        ...readAndroidAiSettings(),
        ...patch,
    };
    const next: AndroidAiSettings = {
        AI_PROVIDER: merged.AI_PROVIDER === 'openai' ? 'openai' : 'gemini',
        AI_PROVIDER_PRESET: String(merged.AI_PROVIDER_PRESET || ''),
        GEMINI_API_MODEL: String(merged.GEMINI_API_MODEL || ''),
        OPENAI_API_URL: String(merged.OPENAI_API_URL || ''),
        OPENAI_API_MODEL: String(merged.OPENAI_API_MODEL || ''),
        OPENAI_API_TEMPERATURE: String(merged.OPENAI_API_TEMPERATURE || DEFAULT_OPENAI_TEMPERATURE).trim() || DEFAULT_OPENAI_TEMPERATURE,
        OPENAI_API_STREAM: merged.OPENAI_API_STREAM === true,
    };
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(ANDROID_AI_SETTINGS_STORAGE_KEY, JSON.stringify(next));
        }
    } catch {
        // Storage quota or restricted preview mode.
    }
    return next;
};

/** Reads configured key presence (never exposes raw API keys to callers). */
export const getAndroidAiCredentialStatus = async (): Promise<AndroidAiCredentialStatus> => {
    const plugin = getAndroidNativePlugin();
    if (plugin?.getAiCredentialStatus) {
        return plugin.getAiCredentialStatus();
    }
    const bag = readPreviewSecrets();
    return {
        GEMINI_API_KEY: Boolean(bag.GEMINI_API_KEY.trim()),
        OPENAI_API_KEY: Boolean(bag.OPENAI_API_KEY.trim()),
        OPENAI_API_KEY_ENDPOINT: bag.OPENAI_API_KEY.trim() ? bag.OPENAI_API_KEY_ENDPOINT : null,
    };
};

/** Saves a user-provided API key into Android Keystore (or Web Preview tab session). */
export const saveAndroidAiApiKey = async (
    keyName: 'GEMINI_API_KEY' | 'OPENAI_API_KEY',
    apiKey: string,
    endpointUrl?: string,
): Promise<AndroidAiCredentialStatus> => {
    const trimmed = apiKey.trim();
    const plugin = getAndroidNativePlugin();
    if (plugin?.saveAiApiKey) {
        return plugin.saveAiApiKey({ keyName, apiKey: trimmed, endpointUrl });
    }
    const bag = readPreviewSecrets();
    if (!trimmed) {
        return clearAndroidAiApiKey(keyName);
    }
    bag[keyName] = trimmed;
    if (keyName === 'OPENAI_API_KEY') {
        bag.OPENAI_API_KEY_ENDPOINT = endpointUrl ? (openAIEndpointOf(endpointUrl) || null) : null;
    }
    writePreviewSecrets(bag);
    return getAndroidAiCredentialStatus();
};

/** Removes a saved API key from Android Keystore (or Web Preview tab session). */
export const clearAndroidAiApiKey = async (
    keyName: 'GEMINI_API_KEY' | 'OPENAI_API_KEY',
): Promise<AndroidAiCredentialStatus> => {
    const plugin = getAndroidNativePlugin();
    if (plugin?.clearAiApiKey) {
        return plugin.clearAiApiKey({ keyName });
    }
    const bag = readPreviewSecrets();
    bag[keyName] = '';
    if (keyName === 'OPENAI_API_KEY') {
        bag.OPENAI_API_KEY_ENDPOINT = null;
    }
    writePreviewSecrets(bag);
    return getAndroidAiCredentialStatus();
};

const INVALID_AI_URL_MESSAGE = 'Only valid HTTP or HTTPS AI endpoints without embedded credentials are allowed';

/**
 * Validates that an AI endpoint URL uses http/https, has a non-empty host, and carries no embedded
 * userinfo credentials (matching AndroidAiHttpProxy.isAllowedAiUrl on the native side).
 */
export const isAllowedAndroidAiUrl = (rawUrl: string): boolean => {
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        if (!parsed.hostname) return false;
        if (parsed.username || parsed.password) return false;
        // Also reject missing authority (`http:///v1`, which WHATWG URL normalizes to host `v1`)
        // and empty userinfo syntax (`http://@host/v1`) which WHATWG URL strips.
        const authority = trimmed.slice(parsed.protocol.length + 2).split(/[/?#\\]/, 1)[0] ?? '';
        if (!authority || authority.includes('@')) return false;
        return true;
    } catch {
        return false;
    }
};

const normalizeOpenAIChatUrl = (rawUrl: string): string => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return 'https://api.openai.com/v1/chat/completions';
    try {
        const parsed = new URL(trimmed);
        const path = parsed.pathname.replace(/\/+$/, '');
        if (!path || path === '/') {
            parsed.pathname = '/v1/chat/completions';
            return parsed.toString();
        }
        if (/\/v\d+$/.test(path)) {
            parsed.pathname = `${path}/chat/completions`;
            return parsed.toString();
        }
        if (path.endsWith('/chat/completions')) {
            parsed.pathname = path;
            return parsed.toString();
        }
        parsed.pathname = `${path}/chat/completions`;
        return parsed.toString();
    } catch {
        return trimmed;
    }
};

const normalizeAnthropicMessagesUrl = (rawUrl: string): string => {
    const trimmed = rawUrl.trim() || 'https://api.anthropic.com/v1';
    try {
        const parsed = new URL(trimmed);
        const path = parsed.pathname.replace(/\/+$/, '');
        if (path.endsWith('/messages')) {
            parsed.pathname = path;
            return parsed.toString();
        }
        parsed.pathname = `${path || '/v1'}/messages`;
        return parsed.toString();
    } catch {
        return trimmed;
    }
};

const redactSecret = (text: string, secret?: string): string => {
    if (!text || !secret) return text;
    return text.split(secret).join('[REDACTED]');
};

const executeAndroidAiHttp = async (request: AndroidAiProxyRequest): Promise<AndroidAiProxyResponse> => {
    if (!isAllowedAndroidAiUrl(request.url)) {
        return {
            ok: false,
            status: 0,
            statusText: '',
            bodyText: '',
            durationMs: 0,
            errorCode: 'invalid-url',
            errorMessage: INVALID_AI_URL_MESSAGE,
        };
    }

    const plugin = getAndroidNativePlugin();
    if (plugin?.aiHttpRequest) {
        const startedAt = Date.now();
        try {
            return await plugin.aiHttpRequest(request);
        } catch (error) {
            const { message } = normalizeAndroidBridgeError(error, 'Android AI request failed');
            const trimmedDraftKey = request.draftApiKey?.trim();
            const safeMessage = redactSecret(
                redactSecret(message, request.draftApiKey),
                trimmedDraftKey,
            );
            return {
                ok: false,
                status: 0,
                statusText: '',
                bodyText: '',
                durationMs: Date.now() - startedAt,
                errorCode: 'native_bridge_error',
                errorMessage: safeMessage,
            };
        }
    }

    // Web Preview fallback: inject ephemeral preview key (or unsaved draft key) into direct browser fetch.
    const startedAt = Date.now();
    const bag = readPreviewSecrets();
    let secret = request.draftApiKey?.trim() || '';
    if (!secret) {
        secret = bag[request.authSlot]?.trim() || '';
        if (!secret) {
            return {
                ok: false,
                status: 0,
                statusText: '',
                bodyText: '',
                durationMs: 0,
                errorCode: 'missing-key',
                errorMessage: `${request.authSlot} is not configured in settings`,
            };
        }
        if (request.authSlot === 'OPENAI_API_KEY') {
            const boundEndpoint = bag.OPENAI_API_KEY_ENDPOINT;
            const targetEndpoint = openAIEndpointOf(request.url);
            if (!boundEndpoint || !targetEndpoint || targetEndpoint !== boundEndpoint) {
                return {
                    ok: false,
                    status: 0,
                    statusText: '',
                    bodyText: '',
                    durationMs: 0,
                    errorCode: 'endpoint-mismatch',
                    errorMessage: boundEndpoint
                        ? `Saved API key is bound to another endpoint (${boundEndpoint}).`
                        : 'Saved API key is not bound to an endpoint.',
                };
            }
        }
        if (request.authSlot === 'GEMINI_API_KEY') {
            let parsedGeminiUrl: URL | null = null;
            try {
                parsedGeminiUrl = new URL(request.url.trim());
            } catch {
                parsedGeminiUrl = null;
            }
            if (
                !parsedGeminiUrl ||
                parsedGeminiUrl.protocol !== 'https:' ||
                parsedGeminiUrl.hostname.toLowerCase() !== 'generativelanguage.googleapis.com' ||
                (parsedGeminiUrl.port !== '' && parsedGeminiUrl.port !== '443')
            ) {
                return {
                    ok: false,
                    status: 0,
                    statusText: '',
                    bodyText: '',
                    durationMs: 0,
                    errorCode: 'endpoint-mismatch',
                    errorMessage: 'Gemini API key can only be sent over HTTPS to generativelanguage.googleapis.com.',
                };
            }
        }
    }

    const headers: Record<string, string> = { ...(request.headers ?? {}) };
    if (request.method === 'POST' && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
    }
    if (request.authScheme === 'bearer') headers.Authorization = `Bearer ${secret}`;
    else if (request.authScheme === 'x-api-key') headers['x-api-key'] = secret;
    else if (request.authScheme === 'x-goog-api-key') headers['x-goog-api-key'] = secret;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutMs = request.timeoutMs ?? 60_000;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const res = await fetch(request.url, {
            method: request.method,
            headers,
            credentials: 'omit',
            ...(request.method === 'POST' ? { body: request.body ?? '{}' } : {}),
            ...(controller ? { signal: controller.signal } : {}),
        });
        const bodyText = redactSecret(await res.text(), secret);
        return {
            ok: res.ok,
            status: res.status,
            statusText: res.statusText,
            bodyText,
            durationMs: Date.now() - startedAt,
        };
    } catch (error) {
        const isAbort = error instanceof Error && error.name === 'AbortError';
        const message = error instanceof Error ? redactSecret(error.message, secret) : 'Network error';
        return {
            ok: false,
            status: 0,
            statusText: '',
            bodyText: '',
            durationMs: Date.now() - startedAt,
            errorCode: isAbort ? 'timeout' : 'network',
            errorMessage: isAbort ? 'AI request timed out' : message,
        };
    } finally {
        if (timer !== null) clearTimeout(timer);
    }
};

const extractProviderErrorDetail = (bodyText: string, fallback: string): string => {
    const trimmed = bodyText.trim();
    if (!trimmed) return fallback;
    try {
        const parsed = JSON.parse(trimmed) as { error?: string | { message?: string }; message?: string };
        if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
        if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
            return parsed.error.message.trim();
        }
        if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    } catch {
        // Non-JSON error body
    }
    return trimmed.slice(0, 320);
};

const extractReplyText = (protocol: 'openai' | 'anthropic' | 'gemini', bodyText: string): string => {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    if (protocol === 'gemini') {
        const candidates = parsed.candidates as Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> | undefined;
        const parts = candidates?.[0]?.content?.parts ?? [];
        const answerParts = parts.filter(part => !part.thought && typeof part.text === 'string').map(part => part.text ?? '');
        return answerParts.join('').trim();
    }
    if (protocol === 'anthropic') {
        const blocks = parsed.content as Array<{ type?: string; text?: string }> | undefined;
        return (blocks ?? []).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text ?? '').join('').trim();
    }
    const choices = parsed.choices as Array<{ message?: { content?: string | Array<{ text?: string }> } }> | undefined;
    const content = choices?.[0]?.message?.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
        return content.map(item => (typeof item?.text === 'string' ? item.text : '')).join('').trim();
    }
    return '';
};

const THEME_JSON_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
        light: {
            type: 'object',
            additionalProperties: false,
            properties: {
                name: { type: 'string' },
                description: { type: 'string' },
                backgroundColor: { type: 'string' },
                primaryColor: { type: 'string' },
                accentColor: { type: 'string' },
                secondaryColor: { type: 'string' },
                wordColors: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: { word: { type: 'string' }, color: { type: 'string' } },
                        required: ['word', 'color'],
                    },
                },
                lyricsIcons: { type: 'array', items: { type: 'string' } },
            },
            required: ['name', 'description', 'backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor', 'wordColors', 'lyricsIcons'],
        },
        dark: {
            type: 'object',
            additionalProperties: false,
            properties: {
                name: { type: 'string' },
                description: { type: 'string' },
                backgroundColor: { type: 'string' },
                primaryColor: { type: 'string' },
                accentColor: { type: 'string' },
                secondaryColor: { type: 'string' },
                wordColors: {
                    type: 'array',
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: { word: { type: 'string' }, color: { type: 'string' } },
                        required: ['word', 'color'],
                    },
                },
                lyricsIcons: { type: 'array', items: { type: 'string' } },
            },
            required: ['name', 'description', 'backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor', 'wordColors', 'lyricsIcons'],
        },
    },
    required: ['light', 'dark'],
};

const buildThemeSystemPrompt = (): string => (
    `${THEME_GENERATION_PROMPT_PREFIX}

Response MUST be a single valid JSON object with "light" and "dark" keys. Do not include markdown fences or prose.
JSON Schema:
${JSON.stringify(THEME_JSON_SCHEMA, null, 2)}`
);

const buildThemeSourcePrompt = (snippet: string, isPureMusic: boolean, songTitle?: string): string => (
    `Pure instrumental: ${isPureMusic ? 'yes' : 'no'}\n${isPureMusic && songTitle ? `Song title: ${songTitle}\n` : ''}Source snippet:\n${snippet.slice(0, 2000)}`
);

const runAndroidAiCompletion = async ({
    task,
    settings,
    systemPrompt,
    sourcePrompt,
    answerTokens,
    draftApiKey,
    timeoutMs,
}: {
    task: 'theme' | 'segmentation' | 'test';
    settings: AndroidAiSettings;
    systemPrompt?: string;
    sourcePrompt: string;
    answerTokens: number;
    draftApiKey?: string;
    timeoutMs: number;
}): Promise<{ text: string; response: AndroidAiProxyResponse; protocol: 'openai' | 'anthropic' | 'gemini'; model: string }> => {
    const connection = resolveAiConnection(settings, { allowCustomDefault: false });
    const adapter = getAiAdapter(connection.adapterId);
    if (!adapter) {
        throw new Error('Unknown AI provider configuration');
    }
    if (!connection.model) {
        throw Object.assign(new Error('Select a model in AI settings before continuing'), { errorCode: 'invalid-model', durationMs: 0 });
    }
    if (connection.presetId === 'custom' && !connection.apiUrl) {
        throw new Error('API URL is required for a custom AI provider');
    }
    if (connection.protocol !== 'gemini' && connection.apiUrl && !isAllowedAndroidAiUrl(connection.apiUrl)) {
        throw Object.assign(new Error(INVALID_AI_URL_MESSAGE), { errorCode: 'invalid-url', durationMs: 0 });
    }

    const attempts = adapter.attempts(task, connection.model);
    const attempt = attempts[0] ?? { label: 'plain', reasoningOff: true, params: {}, knobs: [] };
    const budget = budgetFor(task, answerTokens, attempt);
    const parsedTemp = Number.parseFloat(settings.OPENAI_API_TEMPERATURE);
    const temperature = Number.isFinite(parsedTemp) && parsedTemp >= 0 && parsedTemp <= 2 ? parsedTemp : 0.7;

    let req: AndroidAiProxyRequest;
    if (connection.protocol === 'gemini') {
        const cleanModel = connection.model.replace(/^models\//, '');
        if (!/^[\w.-]{1,256}$/.test(cleanModel)) {
            throw new Error('Select a valid Gemini model in settings');
        }
        const bodyObj = adapter.buildBody!({
            task,
            model: cleanModel,
            attempt,
            systemPrompt,
            sourcePrompt,
            budget,
        });
        req = {
            method: 'POST',
            url: generateContentUrl(cleanModel),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyObj),
            authSlot: 'GEMINI_API_KEY',
            authScheme: 'x-goog-api-key',
            draftApiKey,
            timeoutMs,
        };
    } else if (connection.protocol === 'anthropic') {
        const bodyObj = adapter.buildBody!({
            task,
            model: connection.model,
            attempt,
            systemPrompt,
            sourcePrompt,
            schema: task === 'theme' ? THEME_JSON_SCHEMA : undefined,
            schemaName: task === 'theme' ? 'dual_theme' : undefined,
            budget,
            temperature,
        });
        req = {
            method: 'POST',
            url: normalizeAnthropicMessagesUrl(connection.apiUrl),
            headers: {
                'Content-Type': 'application/json',
                'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify(bodyObj),
            authSlot: 'OPENAI_API_KEY',
            authScheme: 'x-api-key',
            endpointUrl: connection.apiUrl,
            draftApiKey,
            timeoutMs,
        };
    } else {
        const bodyObj = buildCompatibleBody(adapter, {
            task,
            model: connection.model,
            attempt,
            systemPrompt,
            sourcePrompt,
            schema: task === 'theme' ? THEME_JSON_SCHEMA : undefined,
            schemaName: task === 'theme' ? 'dual_theme' : undefined,
            budget,
            temperature,
            stream: false,
        });
        req = {
            method: 'POST',
            url: normalizeOpenAIChatUrl(connection.apiUrl),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyObj),
            authSlot: 'OPENAI_API_KEY',
            authScheme: 'bearer',
            endpointUrl: connection.apiUrl,
            draftApiKey,
            timeoutMs,
        };
    }

    const response = await executeAndroidAiHttp(req);
    if (!response.ok) {
        if (response.errorCode === 'missing-key') {
            throw new Error(response.errorMessage || `${req.authSlot} is not configured in settings`);
        }
        const detail = response.errorMessage || extractProviderErrorDetail(response.bodyText, `HTTP ${response.status}`);
        const err = Object.assign(new Error(detail), {
            status: response.status,
            errorCode: response.errorCode,
            durationMs: response.durationMs,
        });
        throw err;
    }

    const text = extractReplyText(connection.protocol, response.bodyText);
    return { text, response, protocol: connection.protocol, model: connection.model };
};

/** Generates a DualTheme on Android via the user's configured AI provider and Keystore credentials. */
export const generateAndroidAiTheme = async (
    lyricsText: string,
    options?: { isPureMusic?: boolean; songTitle?: string },
): Promise<DualTheme> => {
    const settings = readAndroidAiSettings();
    const { text, protocol } = await runAndroidAiCompletion({
        task: 'theme',
        settings,
        systemPrompt: buildThemeSystemPrompt(),
        sourcePrompt: buildThemeSourcePrompt(lyricsText, Boolean(options?.isPureMusic), options?.songTitle),
        answerTokens: THEME_ANSWER_TOKENS,
        timeoutMs: 90_000,
    });

    if (!text) {
        throw new Error('Model returned an empty response');
    }
    const parsed = parseAiThemeJsonInput(text);
    const providerLabel = protocol === 'gemini'
        ? 'Google Gemini (Android)'
        : protocol === 'anthropic'
            ? 'Anthropic (Android)'
            : 'OpenAI Compatible (Android)';
    const dualTheme = applyStoredAnimationIntensityToDualTheme(sanitizeDualTheme(parsed as DualTheme));
    dualTheme.light.provider = providerLabel;
    dualTheme.dark.provider = providerLabel;
    return dualTheme;
};

/** Tests unsaved AI provider form values on Android without mutating saved Keystore credentials. */
export const testAndroidAiConnection = async (
    payload: AiConnectionTestPayload,
): Promise<AiConnectionTestResult> => {
    const settings: AndroidAiSettings = {
        ...readAndroidAiSettings(),
        AI_PROVIDER: payload.provider === 'openai' ? 'openai' : 'gemini',
        AI_PROVIDER_PRESET: payload.presetId || '',
        OPENAI_API_URL: payload.provider === 'openai' ? (payload.apiUrl || '') : '',
        OPENAI_API_MODEL: payload.provider === 'openai' ? (payload.model || '') : '',
        GEMINI_API_MODEL: payload.provider === 'gemini' ? (payload.model || '') : '',
    };
    const startedAt = Date.now();
    try {
        const { text, response, model } = await runAndroidAiCompletion({
            task: 'test',
            settings,
            sourcePrompt: 'hello',
            answerTokens: 256,
            draftApiKey: payload.apiKey?.trim() || undefined,
            timeoutMs: 30_000,
        });
        return {
            ok: true,
            durationMs: response.durationMs || (Date.now() - startedAt),
            status: response.status,
            model,
            text: text.slice(0, 500),
            ...(text ? {} : { emptyReason: 'empty' }),
        };
    } catch (error) {
        const err = error as Error & { status?: number; errorCode?: string; durationMs?: number };
        const status = typeof err.status === 'number' && err.status > 0 ? err.status : undefined;
        let errorKind: AiConnectionTestResult['errorKind'] = 'network';
        if (err.errorCode === 'missing-key' || err.errorCode === 'endpoint-mismatch' || err.errorCode === 'invalid-url' || err.errorCode === 'invalid-model') {
            errorKind = 'config';
        } else if (err.errorCode === 'timeout') {
            errorKind = 'timeout';
        } else if (status) {
            errorKind = 'http';
        }
        return {
            ok: false,
            durationMs: err.durationMs ?? (Date.now() - startedAt),
            status,
            errorKind,
            error: (err.message || 'Connection test failed').slice(0, 500),
        };
    }
};

/** Discovers models from the configured provider on Android (falling back to preset suggestedModels). */
export const listAndroidAiModels = async (
    payload: AiConnectionTestPayload,
): Promise<AiModelListResult> => {
    const preset = resolveAiProviderPreset({
        AI_PROVIDER: payload.provider,
        AI_PROVIDER_PRESET: payload.presetId,
        OPENAI_API_URL: payload.apiUrl,
    });
    const connection = resolveAiConnection({
        AI_PROVIDER: payload.provider,
        AI_PROVIDER_PRESET: payload.presetId,
        OPENAI_API_URL: payload.apiUrl,
        OPENAI_API_MODEL: payload.model,
        GEMINI_API_MODEL: payload.model,
    }, { allowCustomDefault: false });
    const adapter = getAiAdapter(connection.adapterId);
    const suggestedModels = Array.isArray(preset.suggestedModels) ? [...preset.suggestedModels] : [];
    const catalogue = adapter?.models;
    if (!catalogue) {
        return { ok: false, errorKind: 'config', suggestedModels };
    }

    let url: string;
    let authSlot: 'GEMINI_API_KEY' | 'OPENAI_API_KEY';
    let authScheme: 'bearer' | 'x-api-key' | 'x-goog-api-key';
    const headers: Record<string, string> = {};

    if (connection.protocol === 'gemini') {
        url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';
        authSlot = 'GEMINI_API_KEY';
        authScheme = 'x-goog-api-key';
    } else {
        const base = (connection.apiUrl || preset.baseUrl || '').trim().replace(/\/+$/, '');
        if (!base || !isAllowedAndroidAiUrl(base)) return { ok: false, errorKind: 'config', suggestedModels };
        try {
            const parsed = new URL(base);
            if (catalogue.path) {
                parsed.pathname = catalogue.path;
            } else {
                const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|messages)$/, '');
                parsed.pathname = `${cleanPath || '/v1'}/models`;
            }
            if (catalogue.query) {
                for (const [k, v] of Object.entries(catalogue.query)) {
                    parsed.searchParams.set(k, v);
                }
            }
            url = parsed.toString();
        } catch {
            return { ok: false, errorKind: 'config', suggestedModels };
        }
        authSlot = 'OPENAI_API_KEY';
        authScheme = connection.protocol === 'anthropic' ? 'x-api-key' : 'bearer';
        if (connection.protocol === 'anthropic') {
            headers['anthropic-version'] = '2023-06-01';
        }
    }

    const res = await executeAndroidAiHttp({
        method: 'GET',
        url,
        headers,
        authSlot,
        authScheme,
        endpointUrl: connection.apiUrl,
        draftApiKey: payload.apiKey?.trim() || undefined,
        timeoutMs: 20_000,
    });
    if (!res.ok) {
        const errorKind: AiModelListResult['errorKind'] = res.errorCode === 'missing-key'
            || res.errorCode === 'endpoint-mismatch'
            || res.errorCode === 'invalid-url'
            ? 'config'
            : res.errorCode === 'timeout'
                ? 'timeout'
                : res.status === 401 || res.status === 403
                    ? 'auth'
                    : res.status
                        ? 'http'
                        : 'network';
        return { ok: false, errorKind, suggestedModels };
    }

    try {
        const json = JSON.parse(res.bodyText);
        const rows = catalogue.rows(json);
        if (!Array.isArray(rows)) {
            return { ok: false, errorKind: 'invalid', suggestedModels };
        }
        const seen = new Set<string>();
        const models: Array<{ id: string; name: string }> = [];
        for (const row of rows) {
            const rawId = catalogue.id(row);
            if (typeof rawId !== 'string' || !rawId.trim()) continue;
            const id = rawId.trim().replace(/^models\//, '');
            if (seen.has(id) || !catalogue.keep(row, id)) continue;
            seen.add(id);
            const rawName = catalogue.name(row);
            models.push({ id, name: typeof rawName === 'string' && rawName.trim() ? rawName.trim() : id });
        }
        return models.length > 0
            ? { ok: true, models }
            : { ok: false, errorKind: 'empty', suggestedModels };
    } catch {
        return { ok: false, errorKind: 'invalid', suggestedModels };
    }
};

/** Segments lyric lines on Android via the configured AI provider. */
export const segmentAndroidAiLyrics = async (lines: string[]): Promise<unknown> => {
    const settings = readAndroidAiSettings();
    const { text } = await runAndroidAiCompletion({
        task: 'segmentation',
        settings,
        systemPrompt: 'Segment each input lyric line into natural words/tokens. Respond strictly as a JSON object {"lines": [[...], ...]} with the same number of rows as input.',
        sourcePrompt: JSON.stringify({ lines }),
        answerTokens: 4096,
        timeoutMs: 60_000,
    });
    const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const parsed = JSON.parse(trimmed) as { lines?: unknown };
    return Array.isArray(parsed) ? parsed : parsed.lines;
};
