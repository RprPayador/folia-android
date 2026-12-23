// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', async importOriginal => ({
    ...(await importOriginal<typeof import('react-i18next')>()),
    useTranslation: () => ({ t: (_key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? _key }),
}));

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SkipLink } from '@/components/shared/SkipLink';
import { shouldYieldTabToSkipLink } from '@/utils/keyboardTargets';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('SkipLink', () => {
    it('moves focus to the active non-inert main content landmark when clicked', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(SkipLink, { targetId: 'main-content' }),
                    React.createElement(
                        'div',
                        { 'aria-hidden': 'true' },
                        React.createElement('main', { id: 'main-content', tabIndex: -1, 'data-testid': 'hidden-main' }),
                    ),
                    React.createElement('div', {
                        role: 'main',
                        id: 'main-content',
                        tabIndex: -1,
                        'data-testid': 'active-main',
                    }),
                ),
            );
        });

        const link = container.querySelector<HTMLAnchorElement>('[data-testid="skip-to-main-content"]')!;
        const activeMain = container.querySelector<HTMLElement>('[data-testid="active-main"]')!;

        act(() => {
            link.click();
        });

        expect(document.activeElement).toBe(activeMain);
        expect(link.className).toContain('focus:z-[10000]');
        expect(link.className).not.toContain('focus:top-4');
        expect(link.className).not.toContain('focus:left-4');
        expect(link.getAttribute('style')).toContain('--folia-safe-top');
        expect(link.getAttribute('style')).toContain('env(safe-area-inset-top');
        expect(link.getAttribute('style')).toContain('--android-safe-top');
        expect(link.getAttribute('style')).toContain('--folia-safe-left');
    });

    it('yields bare Tab at document root and on SkipLink, but not on other focused controls', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const makeTabEvent = (target: EventTarget | null, shiftKey = false) => ({
            key: 'Tab',
            shiftKey,
            ctrlKey: false,
            altKey: false,
            metaKey: false,
            target,
        });

        // Without SkipLink mounted, Tab at document.body is not yielded.
        expect(shouldYieldTabToSkipLink(makeTabEvent(document.body))).toBe(false);

        act(() => {
            root!.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(SkipLink, { targetId: 'main-content' }),
                    React.createElement('button', { type: 'button', 'data-testid': 'other-btn' }, 'Other'),
                ),
            );
        });

        const link = container.querySelector<HTMLAnchorElement>('[data-testid="skip-to-main-content"]')!;
        const button = container.querySelector<HTMLButtonElement>('[data-testid="other-btn"]')!;

        // At document root on initial load, forward Tab yields to SkipLink.
        expect(shouldYieldTabToSkipLink(makeTabEvent(document.body, false))).toBe(true);
        // Shift+Tab from document root does not yield to SkipLink.
        expect(shouldYieldTabToSkipLink(makeTabEvent(document.body, true))).toBe(false);
        // While focused on SkipLink, both Tab and Shift+Tab yield to browser focus movement.
        link.focus();
        expect(shouldYieldTabToSkipLink(makeTabEvent(link, false))).toBe(true);
        expect(shouldYieldTabToSkipLink(makeTabEvent(link, true))).toBe(true);
        // Once focus is on another control, suite Tab handlers can run normally.
        button.focus();
        expect(shouldYieldTabToSkipLink(makeTabEvent(button, false))).toBe(false);
    });
});
