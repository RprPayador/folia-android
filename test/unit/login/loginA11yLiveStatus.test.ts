// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnlineProviderError, type ProviderLoginForm } from '@/types/onlineMusic';
import type { LoginFailure } from '@/types/loginFailure';
import type { LibraryLoginSelfCheckView } from '@/library/core/account/useLibraryAccount';

// test/unit/login/loginA11yLiveStatus.test.ts
// Verifies WCAG 2.2 live status and form validation semantics in LoginMessage, SelfCheckNote, and FormLogin.

const mockForm: ProviderLoginForm = {
    noteKey: 'login.formNote',
    submitLabelKey: 'login.submit',
    fields: [
        { key: 'base', type: 'url', labelKey: 'login.baseUrl', required: true },
        { key: 'username', type: 'text', labelKey: 'login.username', required: true },
        { key: 'password', type: 'password', labelKey: 'login.password', required: false },
    ],
    errorKeys: {
        'auth-required': 'login.formAuthFailed',
    },
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/services/onlineMusic/omni', () => ({
    omni: {
        getLoginForm: (providerId: string) => (providerId === 'fnmusic' ? mockForm : null),
    },
}));

vi.mock('@/components/modal/settings/kit/motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useKitReducedMotion: () => false,
    };
});

import LoginMessage, { LoginDetails } from '@/components/login/window/LoginMessage';
import FormLogin from '@/components/login/window/FormLogin';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setInputValue = (input: HTMLInputElement, value: string) => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('Login window accessibility and live status semantics', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.clearAllMocks();
    });

    it('keeps a persistent LiveStatus in LoginMessage across sceneKey changes, switching polite to assertive on failure while refreshing inner animation node', () => {
        act(() => {
            root.render(
                React.createElement(LoginMessage, {
                    sceneKey: 'netease:preparing::',
                    politeness: 'polite',
                    headline: 'Preparing QR code',
                    note: 'Please wait',
                    actions: [],
                }),
            );
        });

        const liveRegion = container.querySelector('[aria-live]');
        expect(liveRegion).not.toBeNull();
        expect(liveRegion?.getAttribute('role')).toBe('status');
        expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
        const firstAnimated = liveRegion?.querySelector('.login-in');
        expect(firstAnimated).not.toBeNull();
        expect(liveRegion?.textContent).toContain('Preparing QR code');

        act(() => {
            root.render(
                React.createElement(LoginMessage, {
                    sceneKey: 'netease:failed:network:123',
                    politeness: 'assertive',
                    headline: 'Sign-in failed',
                    note: 'Network error',
                    actions: [],
                }),
            );
        });

        expect(container.querySelector('[aria-live]')).toBe(liveRegion);
        expect(liveRegion?.getAttribute('role')).toBe('alert');
        expect(liveRegion?.getAttribute('aria-live')).toBe('assertive');
        const secondAnimated = liveRegion?.querySelector('.login-in');
        expect(secondAnimated).not.toBeNull();
        expect(secondAnimated).not.toBe(firstAnimated);
        expect(liveRegion?.textContent).toContain('Sign-in failed');
    });

    it('keeps a persistent LiveStatus in SelfCheckNote with polite running/verdict and assertive error semantics', () => {
        const failure = {
            at: 1700000000000,
            case: { id: 'network', kind: 'network', action: 'retry', details: true },
            facts: { step: 'qr', inBrowser: false },
        } as unknown as LoginFailure;

        const renderDetails = (selfCheck: LibraryLoginSelfCheckView) => {
            act(() => {
                root.render(
                    React.createElement(LoginDetails, {
                        providerId: 'netease',
                        providerLabel: 'NetEase',
                        failure,
                        selfCheck,
                        reportElsewhere: null,
                        buildReport: async () => Promise.resolve('report'),
                    }),
                );
            });
        };

        renderDetails({ title: 'Network check', running: true, runningText: 'Checking...', verdict: null, error: null, proxyNote: null, items: [] });
        const selfCheckLive = container.querySelector('[aria-live]');
        expect(selfCheckLive).not.toBeNull();
        expect(selfCheckLive?.getAttribute('role')).toBe('status');
        expect(selfCheckLive?.getAttribute('aria-live')).toBe('polite');
        expect(selfCheckLive?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

        renderDetails({ title: 'Network check', running: false, runningText: '', verdict: 'Reachable', error: null, proxyNote: null, items: [] });
        expect(container.querySelector('[aria-live]')).toBe(selfCheckLive);
        expect(selfCheckLive?.getAttribute('role')).toBe('status');
        expect(selfCheckLive?.getAttribute('aria-live')).toBe('polite');
        expect(selfCheckLive?.textContent).toContain('Reachable');

        renderDetails({ title: 'Network check', running: false, runningText: '', verdict: null, error: 'Self-check crashed', proxyNote: null, items: [] });
        expect(container.querySelector('[aria-live]')).toBe(selfCheckLive);
        expect(selfCheckLive?.getAttribute('role')).toBe('alert');
        expect(selfCheckLive?.getAttribute('aria-live')).toBe('assertive');
        expect(selfCheckLive?.textContent).toContain('Self-check crashed');
    });

    it('renders FormLogin inside a native form with submit button, required semantics, and persistent assertive error banner linked via aria-describedby', async () => {
        const onSubmitForm = vi.fn().mockRejectedValue(new OnlineProviderError('auth-required', 'bad creds', 'fnmusic'));

        act(() => {
            root.render(React.createElement(FormLogin, { providerId: 'fnmusic', onSubmitForm }));
        });

        const formEl = container.querySelector('form');
        expect(formEl).not.toBeNull();
        expect(formEl?.noValidate).toBe(true);

        const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]');
        expect(submitBtn).not.toBeNull();
        expect(submitBtn?.disabled).toBe(true);

        const inputs = Array.from(container.querySelectorAll('input'));
        expect(inputs).toHaveLength(3);
        expect(inputs[0].required).toBe(true);
        expect(inputs[0].getAttribute('aria-required')).toBe('true');
        expect(inputs[1].required).toBe(true);
        expect(inputs[1].getAttribute('aria-required')).toBe('true');
        expect(inputs[2].required).toBe(false);
        expect(inputs[2].getAttribute('aria-required')).toBeNull();

        const errorBanner = container.querySelector('[role="alert"][aria-live="assertive"]');
        expect(errorBanner).not.toBeNull();
        expect(errorBanner?.textContent).toBe('');
        const errorId = errorBanner?.getAttribute('id');
        expect(errorId).toBeTruthy();

        act(() => {
            setInputValue(inputs[0], 'https://nas.example');
            setInputValue(inputs[1], 'alice');
        });
        expect(submitBtn?.disabled).toBe(false);

        await act(async () => {
            formEl?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            await Promise.resolve();
        });

        expect(onSubmitForm).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[role="alert"][aria-live="assertive"]')).toBe(errorBanner);
        expect(errorBanner?.textContent).toBe('login.formAuthFailed');

        for (const input of inputs) {
            expect(input.getAttribute('aria-invalid')).toBe('true');
            expect(input.getAttribute('aria-describedby')).toBe(errorId);
        }
    });
});
