import {
    clearAndroidAiApiKey,
    getAndroidAiCredentialStatus,
    readAndroidAiSettings,
    saveAndroidAiApiKey,
    writeAndroidAiSettings,
} from '../services/androidAiClient';
import { getElectronBridge, isAndroidRuntime, isElectronRuntime } from './runtime';

// Cross-platform adapter for loading, saving, and clearing managed AI settings and credentials
// across Electron (main-process IPC) and Android (localStorage + Keystore/preview secrets).

export type ManagedAiProvider = 'gemini' | 'openai';
export type ManagedAiApiKeyName = 'GEMINI_API_KEY' | 'OPENAI_API_KEY';

export const DEFAULT_MANAGED_AI_TEMPERATURE = '0.7';

export interface ManagedAiSettingsState {
    /** Drafts of a replacement key: a saved key never reaches the renderer. */
    GEMINI_API_KEY: string;
    GEMINI_API_MODEL: string;
    AI_PROVIDER_PRESET: string;
    OPENAI_API_KEY: string;
    OPENAI_API_URL: string;
    OPENAI_API_MODEL: string;
    OPENAI_API_TEMPERATURE: string;
    OPENAI_API_STREAM: boolean;
    AI_PROVIDER: string;
    USE_SYSTEM_PROXY_FOR_AI: boolean;
}

export interface ManagedAiCredentialStatus {
    AI_PROVIDER: ManagedAiProvider;
    GEMINI_API_KEY: boolean;
    OPENAI_API_KEY: boolean;
    OPENAI_API_KEY_ENDPOINT: string | null;
}

export interface ManagedAiSnapshot {
    settings: ManagedAiSettingsState;
    credentials: ManagedAiCredentialStatus;
}

export interface SaveManagedAiResult {
    credentials: ManagedAiCredentialStatus;
    normalizedTemperature: string;
    clearedDrafts: {
        geminiKeyDraft: string;
        openaiKeyDraft: string;
    };
}

export const DEFAULT_MANAGED_AI_SETTINGS: ManagedAiSettingsState = {
    GEMINI_API_KEY: '',
    GEMINI_API_MODEL: '',
    AI_PROVIDER_PRESET: '',
    OPENAI_API_KEY: '',
    OPENAI_API_URL: '',
    OPENAI_API_MODEL: '',
    OPENAI_API_TEMPERATURE: DEFAULT_MANAGED_AI_TEMPERATURE,
    OPENAI_API_STREAM: false,
    AI_PROVIDER: 'gemini',
    USE_SYSTEM_PROXY_FOR_AI: false,
};

export const DEFAULT_MANAGED_AI_CREDENTIAL_STATUS: ManagedAiCredentialStatus = {
    AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: false,
    OPENAI_API_KEY: false,
    OPENAI_API_KEY_ENDPOINT: null,
};

const parseTemperatureText = (raw: string): number | null => {
    const normalized = raw.trim().replace(',', '.');
    if (!normalized) return null;
    const value = Number(normalized);
    return Number.isFinite(value) ? value : null;
};

/** Normalizes a temperature draft string into [0, 2], falling back to the default when out of range. */
export const normalizeManagedAiTemperature = (raw: string): string => {
    const parsed = parseTemperatureText(raw);
    return parsed !== null && parsed >= 0 && parsed <= 2
        ? String(parsed)
        : DEFAULT_MANAGED_AI_TEMPERATURE;
};

const asRecord = (value: unknown): Record<string, unknown> | null => (
    value && typeof value === 'object' ? value as Record<string, unknown> : null
);

const readString = (record: Record<string, unknown> | null, key: string, fallback = ''): string => {
    const value = record?.[key];
    return typeof value === 'string' ? value : fallback;
};

const readElectronCredentialStatus = (
    raw: unknown,
    fallbackProvider: ManagedAiProvider = 'gemini',
): ManagedAiCredentialStatus => {
    const record = asRecord(raw);
    const configuredKeys = asRecord(record?.AI_API_KEYS_CONFIGURED);
    const provider = record?.AI_PROVIDER === 'openai'
        ? 'openai'
        : record?.AI_PROVIDER === 'gemini'
            ? 'gemini'
            : fallbackProvider;
    return {
        AI_PROVIDER: provider,
        GEMINI_API_KEY: configuredKeys?.GEMINI_API_KEY === true,
        OPENAI_API_KEY: configuredKeys?.OPENAI_API_KEY === true,
        OPENAI_API_KEY_ENDPOINT: typeof record?.OPENAI_API_KEY_ENDPOINT === 'string'
            ? record.OPENAI_API_KEY_ENDPOINT
            : null,
    };
};

const readElectronAiSettings = (raw: unknown): ManagedAiSettingsState => {
    const record = asRecord(raw);
    const rawTemperature = record?.OPENAI_API_TEMPERATURE;
    const temperature = typeof rawTemperature === 'string' || typeof rawTemperature === 'number'
        ? String(rawTemperature).trim() || DEFAULT_MANAGED_AI_TEMPERATURE
        : DEFAULT_MANAGED_AI_TEMPERATURE;
    return {
        GEMINI_API_KEY: '',
        GEMINI_API_MODEL: readString(record, 'GEMINI_API_MODEL'),
        AI_PROVIDER_PRESET: readString(record, 'AI_PROVIDER_PRESET'),
        OPENAI_API_KEY: '',
        OPENAI_API_URL: readString(record, 'OPENAI_API_URL'),
        OPENAI_API_MODEL: readString(record, 'OPENAI_API_MODEL'),
        OPENAI_API_TEMPERATURE: temperature,
        OPENAI_API_STREAM: record?.OPENAI_API_STREAM === true,
        AI_PROVIDER: readString(record, 'AI_PROVIDER', 'gemini') || 'gemini',
        USE_SYSTEM_PROXY_FOR_AI: record?.USE_SYSTEM_PROXY_FOR_AI === true,
    };
};

/** True when the active platform manages user-supplied AI credentials locally (Electron or Android). */
export const usesManagedAiCredentials = (): boolean => isElectronRuntime() || isAndroidRuntime();

/** Loads managed AI settings and credential presence for the active platform. */
export const loadManagedAiSettings = async (
    prefetchedElectronSettings?: unknown,
): Promise<ManagedAiSnapshot | null> => {
    const electron = getElectronBridge();
    if (electron) {
        const rawSettings: unknown = prefetchedElectronSettings !== undefined
            ? prefetchedElectronSettings
            : await electron.getSettings();
        if (!asRecord(rawSettings)) {
            return null;
        }
        return {
            settings: readElectronAiSettings(rawSettings),
            credentials: readElectronCredentialStatus(rawSettings),
        };
    }

    if (isAndroidRuntime()) {
        const stored = readAndroidAiSettings();
        const credentials = await getAndroidAiCredentialStatus();
        return {
            settings: {
                ...DEFAULT_MANAGED_AI_SETTINGS,
                ...stored,
                GEMINI_API_KEY: '',
                OPENAI_API_KEY: '',
                OPENAI_API_TEMPERATURE: stored.OPENAI_API_TEMPERATURE.trim() || DEFAULT_MANAGED_AI_TEMPERATURE,
            },
            credentials: {
                AI_PROVIDER: stored.AI_PROVIDER === 'openai' ? 'openai' : 'gemini',
                GEMINI_API_KEY: credentials.GEMINI_API_KEY,
                OPENAI_API_KEY: credentials.OPENAI_API_KEY,
                OPENAI_API_KEY_ENDPOINT: typeof credentials.OPENAI_API_KEY_ENDPOINT === 'string'
                    ? credentials.OPENAI_API_KEY_ENDPOINT
                    : null,
            },
        };
    }

    return null;
};

/** Persists managed AI settings and any newly typed API key drafts for the active platform. */
export const saveManagedAiSettings = async (
    draft: ManagedAiSettingsState,
    options?: {
        desktopExtraEntries?: ReadonlyArray<readonly [string, unknown]>;
    },
): Promise<SaveManagedAiResult | null> => {
    const normalizedTemperature = normalizeManagedAiTemperature(draft.OPENAI_API_TEMPERATURE);
    const geminiKeyDraft = draft.GEMINI_API_KEY.trim();
    const openaiKeyDraft = draft.OPENAI_API_KEY.trim();
    const geminiModel = draft.GEMINI_API_MODEL.trim();
    const openaiModel = draft.OPENAI_API_MODEL.trim();
    const provider: ManagedAiProvider = draft.AI_PROVIDER === 'openai' ? 'openai' : 'gemini';

    const electron = getElectronBridge();
    if (electron) {
        if (geminiKeyDraft) {
            await electron.saveSettings('GEMINI_API_KEY', geminiKeyDraft);
        }
        // URL before key: a new OpenAI-compatible key is bound to the URL saved at that moment.
        await electron.saveSettings('OPENAI_API_URL', draft.OPENAI_API_URL);
        if (openaiKeyDraft) {
            await electron.saveSettings('OPENAI_API_KEY', openaiKeyDraft);
        }
        await electron.saveSettings('OPENAI_API_MODEL', openaiModel);
        await electron.saveSettings('OPENAI_API_TEMPERATURE', normalizedTemperature);
        await electron.saveSettings('OPENAI_API_STREAM', draft.OPENAI_API_STREAM);
        await electron.saveSettings('GEMINI_API_MODEL', geminiModel);
        await electron.saveSettings('AI_PROVIDER_PRESET', draft.AI_PROVIDER_PRESET);
        await electron.saveSettings('AI_PROVIDER', draft.AI_PROVIDER);
        let savedSettings: unknown = await electron.saveSettings('USE_SYSTEM_PROXY_FOR_AI', draft.USE_SYSTEM_PROXY_FOR_AI);
        if (options?.desktopExtraEntries) {
            for (const [key, value] of options.desktopExtraEntries) {
                savedSettings = await electron.saveSettings(key, value);
            }
        }
        return {
            credentials: readElectronCredentialStatus(savedSettings, provider),
            normalizedTemperature,
            clearedDrafts: { geminiKeyDraft, openaiKeyDraft },
        };
    }

    if (isAndroidRuntime()) {
        writeAndroidAiSettings({
            AI_PROVIDER: provider,
            AI_PROVIDER_PRESET: draft.AI_PROVIDER_PRESET,
            GEMINI_API_MODEL: geminiModel,
            OPENAI_API_URL: draft.OPENAI_API_URL,
            OPENAI_API_MODEL: openaiModel,
            OPENAI_API_TEMPERATURE: normalizedTemperature,
            OPENAI_API_STREAM: draft.OPENAI_API_STREAM,
        });
        let credentials = await getAndroidAiCredentialStatus();
        if (geminiKeyDraft) {
            credentials = await saveAndroidAiApiKey('GEMINI_API_KEY', geminiKeyDraft);
        }
        if (openaiKeyDraft) {
            credentials = await saveAndroidAiApiKey('OPENAI_API_KEY', openaiKeyDraft, draft.OPENAI_API_URL);
        }
        return {
            credentials: {
                AI_PROVIDER: provider,
                GEMINI_API_KEY: credentials.GEMINI_API_KEY,
                OPENAI_API_KEY: credentials.OPENAI_API_KEY,
                OPENAI_API_KEY_ENDPOINT: typeof credentials.OPENAI_API_KEY_ENDPOINT === 'string'
                    ? credentials.OPENAI_API_KEY_ENDPOINT
                    : null,
            },
            normalizedTemperature,
            clearedDrafts: { geminiKeyDraft, openaiKeyDraft },
        };
    }

    return null;
};

/** Removes a saved AI provider API key from the active platform's credential store. */
export const clearManagedAiApiKey = async (
    key: ManagedAiApiKeyName,
    fallbackProvider: ManagedAiProvider = 'gemini',
): Promise<ManagedAiCredentialStatus | null> => {
    const electron = getElectronBridge();
    if (electron) {
        const settings: unknown = await electron.saveSettings(key, '');
        return readElectronCredentialStatus(settings, fallbackProvider);
    }

    if (isAndroidRuntime()) {
        const credentials = await clearAndroidAiApiKey(key);
        return {
            AI_PROVIDER: fallbackProvider,
            GEMINI_API_KEY: credentials.GEMINI_API_KEY,
            OPENAI_API_KEY: credentials.OPENAI_API_KEY,
            OPENAI_API_KEY_ENDPOINT: typeof credentials.OPENAI_API_KEY_ENDPOINT === 'string'
                ? credentials.OPENAI_API_KEY_ENDPOINT
                : null,
        };
    }

    return null;
};
