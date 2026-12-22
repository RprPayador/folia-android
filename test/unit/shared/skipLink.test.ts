// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', async importOriginal => ({
    ...(await importOriginal<typeof import('react-i18next')>()),
    useTranslation: () => ({ t: (_key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? _key }),
}));

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SkipLink } from '@/components/shared/SkipLink';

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
    });
});
