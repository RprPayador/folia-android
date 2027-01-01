// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LiveStatus } from '@/components/shared/LiveStatus';

// test/unit/shared/liveStatus.test.ts
// Verifies LiveStatus ARIA live region roles, atomic boundaries, and repeated-message refresh.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('LiveStatus', () => {
    it('renders polite status semantics by default and assertive alert semantics when requested', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(LiveStatus, { 'data-testid': 'polite' }, 'Saved'),
                    React.createElement(LiveStatus, { politeness: 'assertive', as: 'p', 'data-testid': 'assertive' }, 'Failed'),
                ),
            );
        });

        const polite = container.querySelector('[data-testid="polite"]')!;
        expect(polite.tagName).toBe('DIV');
        expect(polite.getAttribute('role')).toBe('status');
        expect(polite.getAttribute('aria-live')).toBe('polite');
        expect(polite.getAttribute('aria-atomic')).toBe('true');
        expect(polite.textContent).toBe('Saved');

        const assertive = container.querySelector('[data-testid="assertive"]')!;
        expect(assertive.tagName).toBe('P');
        expect(assertive.getAttribute('role')).toBe('alert');
        expect(assertive.getAttribute('aria-live')).toBe('assertive');
        expect(assertive.getAttribute('aria-atomic')).toBe('true');
        expect(assertive.textContent).toBe('Failed');
    });

    it('keeps the container pre-mounted when empty and applies sr-only when visuallyHidden is set', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(React.createElement(LiveStatus, { as: 'span', visuallyHidden: true, atomic: false, 'data-testid': 'hidden' }, null));
        });

        const node = container.querySelector('[data-testid="hidden"]')!;
        expect(node.tagName).toBe('SPAN');
        expect(node.getAttribute('role')).toBe('status');
        expect(node.getAttribute('aria-live')).toBe('polite');
        expect(node.getAttribute('aria-atomic')).toBe('false');
        expect(node.className).toContain('sr-only');
        expect(node.textContent).toBe('');
    });

    it('replaces the inner text node when announceKey changes for consecutive identical messages', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(React.createElement(LiveStatus, { announceKey: 'copy:1', 'data-testid': 'repeat' }, 'Copied'));
        });

        const region = container.querySelector('[data-testid="repeat"]')!;
        const firstChild = region.firstElementChild;
        expect(firstChild?.textContent).toBe('Copied');

        act(() => {
            root!.render(React.createElement(LiveStatus, { announceKey: 'copy:2', 'data-testid': 'repeat' }, 'Copied'));
        });

        const secondChild = region.firstElementChild;
        expect(secondChild?.textContent).toBe('Copied');
        expect(secondChild).not.toBe(firstChild);
    });

    it('forwards optional id to the root live region element for aria-describedby references', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(
                React.createElement(
                    LiveStatus,
                    { id: 'form-error-banner', politeness: 'assertive', 'data-testid': 'with-id' },
                    'Invalid input',
                ),
            );
        });

        const node = container.querySelector('[data-testid="with-id"]');
        expect(node?.getAttribute('id')).toBe('form-error-banner');
        expect(node?.getAttribute('role')).toBe('alert');
        expect(node?.getAttribute('aria-live')).toBe('assertive');
    });
});
