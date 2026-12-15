// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import AiProviderSettings from '../../../src/components/modal/settings/pages/ai/AiProviderSettings';
import {
    SettingsPageContext,
    type ElectronSettingsState,
    type SettingsPageContextValue,
} from '../../../src/components/modal/settings/pages/settingsPageContext';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let root: Root | null = null;
let host: HTMLDivElement;

const base: ElectronSettingsState = {
    AI_PROVIDER: 'openai',
    AI_PROVIDER_PRESET: 'custom',
    OPENAI_API_URL: 'https://maas.whu.edu.cn/v1',
    OPENAI_API_MODEL: '',
    OPENAI_API_KEY: 'sk-test-draft',
    OPENAI_API_TEMPERATURE: '0.7',
    OPENAI_API_STREAM: false,
    GEMINI_API_KEY: '',
    GEMINI_API_MODEL: '',
    USE_SYSTEM_PROXY_FOR_AI: false,
    ENABLE_UPDATE_CHECK: true,
    ENABLE_AUTO_UPDATE: false,
    UPDATE_CHANNEL: 'realeco',
    STAGE_MODE_SOURCE: '',
    DISCORD_RICH_PRESENCE_ENABLED: false,
};

const Harness: React.FC<{
    initial: ElectronSettingsState;
    onState: (s: ElectronSettingsState) => void;
    onSave?: () => void;
    clearKeyOnSave?: boolean;
}> = ({ initial, onState, onSave, clearKeyOnSave = false }) => {
    const [settings, setSettings] = useState(initial);
    const [savedKey, setSavedKey] = useState(false);
    const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
    const wrappedSet = (value: React.SetStateAction<ElectronSettingsState>) => {
        setSettings(previous => {
            const next = typeof value === 'function' ? value(previous) : value;
            onState(next);
            return next;
        });
    };
    const save = async () => {
        onSave?.();
        if (clearKeyOnSave) {
            setSettings(previous => {
                const next = { ...previous, OPENAI_API_KEY: '' };
                onState(next);
                return next;
            });
            setSavedKey(true);
            setSaveStatus('saved');
        }
    };
    const value = {
        isElectron: false,
        isAndroid: true,
        viewProps: {
            desktop: {
                model: {
                    electronSettings: settings,
                    setElectronSettings: wrappedSet,
                    onSaveElectronSettings: save,
                    electronSaveStatus: saveStatus,
                    savedAiApiKeys: { GEMINI_API_KEY: false, OPENAI_API_KEY: savedKey },
                    savedOpenAIKeyEndpoint: null,
                    onClearAiApiKey: vi.fn(),
                },
            },
        },
    } as unknown as SettingsPageContextValue;
    return React.createElement(
        SettingsPageContext.Provider,
        { value },
        React.createElement(AiProviderSettings),
    );
};

const button = (key: string) => [...host.querySelectorAll('button')].find(item => item.textContent === key)!;
const inputByPlaceholder = (key: string) => host.querySelector<HTMLInputElement>(`input[placeholder="${key}"]`)!;
const setInput = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const flush = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
};
const combobox = (labelKey: string) => {
    const label = [...host.querySelectorAll('span[id]')].find(item => item.textContent === labelKey)!;
    return [...host.querySelectorAll<HTMLButtonElement>('[role="combobox"]')]
        .find(item => (item.getAttribute('aria-labelledby') ?? '').split(' ').includes(label.id))!;
};
const installPlugin = (aiHttpRequest: ReturnType<typeof vi.fn>) => {
    (window as any).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {
            FoliaAndroid: {
                getAiCredentialStatus: vi.fn().mockResolvedValue({
                    GEMINI_API_KEY: false,
                    OPENAI_API_KEY: false,
                    OPENAI_API_KEY_ENDPOINT: null,
                }),
                aiHttpRequest,
            },
        },
    };
};

beforeAll(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; });

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    host?.remove();
    root = null;
    delete (window as any).Capacitor;
});

describe('Android custom provider manual model repro', () => {
    it('does not send OpenAI default model for a custom endpoint and exposes manual entry immediately', async () => {
        const calls: any[] = [];
        installPlugin(vi.fn(async (req: any) => { calls.push(req); return { ok: false, status: 403, statusText: 'Forbidden', bodyText: '{}', durationMs: 1 }; }));
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(React.createElement(Harness, { initial: base, onState: () => {} }));
        });
        expect(button('options.aiTestConnection').disabled).toBe(true);
        expect(button('options.save').disabled).toBe(true);
        expect(inputByPlaceholder('options.aiModelPlaceholder')).not.toBeNull();
        expect(calls).toHaveLength(0);
    });

    it('keeps a manual model usable after a failed model listing and saves a successful Android test', async () => {
        const calls: any[] = [];
        installPlugin(vi.fn(async (req: any) => {
            calls.push(req);
            if (req.method === 'GET') {
                return {
                    ok: false,
                    status: 403,
                    statusText: 'Forbidden',
                    bodyText: JSON.stringify({ error: { message: 'model listing forbidden' } }),
                    durationMs: 20,
                };
            }
            return {
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({ choices: [{ message: { content: 'hello back' } }] }),
                durationMs: 80,
            };
        }));

        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
        let state = base;
        const onSave = vi.fn();
        await act(async () => {
            root!.render(React.createElement(Harness, {
                initial: base,
                onState: next => { state = next; },
                onSave,
                clearKeyOnSave: true,
            }));
        });

        await act(async () => { button('options.aiModelsFetch').click(); });
        await flush();
        expect(host.textContent).toContain('options.aiModelsAuthError');

        const modelInput = inputByPlaceholder('options.aiModelPlaceholder');
        await setInput(modelInput, 'deepseek-flash');
        expect(state.OPENAI_API_MODEL).toBe('deepseek-flash');
        expect(button('options.aiTestConnection').disabled).toBe(false);
        expect(host.textContent).toContain('options.aiModelsManualFallback');
        expect(host.textContent).not.toContain('options.aiModelsAuthError');

        await act(async () => { button('options.aiTestConnection').click(); });
        await flush();
        const post = calls.filter(req => req.method === 'POST').at(-1);
        expect(JSON.parse(post.body).model).toBe('deepseek-flash');
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(state.OPENAI_API_KEY).toBe('');
        expect(host.textContent).toContain('options.aiTestSuccess');
        expect(host.textContent).toContain('options.settingsSaved');
    });

    it('loads and selects a model returned by the custom endpoint', async () => {
        const calls: any[] = [];
        installPlugin(vi.fn(async (req: any) => {
            calls.push(req);
            return {
                ok: true,
                status: 200,
                statusText: 'OK',
                bodyText: JSON.stringify({
                    data: [
                        { id: 'deepseek-flash' },
                        { id: 'glm-5.3-flash' },
                    ],
                }),
                durationMs: 20,
            };
        }));
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
        let state = base;
        await act(async () => {
            root!.render(React.createElement(Harness, { initial: base, onState: next => { state = next; } }));
        });

        await act(async () => { button('options.aiModelsFetch').click(); });
        await flush();
        await act(async () => {
            combobox('options.aiModel').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });
        const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
        const picked = options.find(item => item.textContent === 'deepseek-flash')!;
        await act(async () => {
            picked.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });
        expect(state.OPENAI_API_MODEL).toBe('deepseek-flash');
        expect(button('options.aiTestConnection').disabled).toBe(false);
    });
});
