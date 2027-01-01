// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from '@/components/modal/settings/kit/Button';
import { Row } from '@/components/modal/settings/kit/Row';
import { TextArea } from '@/components/modal/settings/kit/TextArea';
import { TextField, mergeAriaIds } from '@/components/modal/settings/kit/TextField';

// test/unit/settings/settingsKitFormPrimitives.test.ts
// Verifies Settings Kit form primitives: TextField/TextArea ARIA validation & describedby merging, and Button type="submit".

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('Settings Kit form primitives', () => {
    it('deduplicates and merges space-separated ARIA IDs in order', () => {
        expect(mergeAriaIds(undefined, undefined)).toBeUndefined();
        expect(mergeAriaIds('hint-1', 'error-1')).toBe('hint-1 error-1');
        expect(mergeAriaIds('hint-1  extra-1', 'hint-1 error-1')).toBe('hint-1 extra-1 error-1');
    });

    it('forwards required, aria-required, aria-invalid, and merged aria-describedby on TextField without overwriting Row hint', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(
                React.createElement(
                    Row,
                    { label: 'Server URL', hint: 'Include scheme' },
                    React.createElement(TextField, {
                        value: '',
                        onChange: () => {},
                        required: true,
                        ariaInvalid: true,
                        ariaDescribedBy: 'custom-error',
                    }),
                ),
            );
        });

        const input = container.querySelector('input');
        expect(input).not.toBeNull();
        expect(input?.required).toBe(true);
        expect(input?.getAttribute('aria-required')).toBe('true');
        expect(input?.getAttribute('aria-invalid')).toBe('true');

        const describedBy = (input?.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
        expect(describedBy).toContain('custom-error');
        expect(describedBy.some(id => id.endsWith('hint'))).toBe(true);
        expect(new Set(describedBy).size).toBe(describedBy.length);
    });

    it('merges Row hint aria-describedby with external ariaDescribedBy and forwards aria-invalid on TextArea', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(
                React.createElement(
                    Row,
                    {
                        label: 'Pattern',
                        hint: 'Regular expression',
                        below: React.createElement(TextArea, {
                            value: '[',
                            onChange: () => {},
                            ariaInvalid: true,
                            ariaDescribedBy: 'pattern-err',
                        }),
                    },
                ),
            );
        });

        const textarea = container.querySelector('textarea');
        expect(textarea).not.toBeNull();
        expect(textarea?.getAttribute('aria-invalid')).toBe('true');
        const describedBy = (textarea?.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
        expect(describedBy).toContain('pattern-err');
        expect(describedBy.some(id => id.endsWith('hint'))).toBe(true);
    });

    it('defaults Button type to button and allows type="submit" without onClick to submit a form', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        const onSubmit = vi.fn((event: React.FormEvent<HTMLFormElement>) => {
            event.preventDefault();
        });

        act(() => {
            root!.render(
                React.createElement(
                    'form',
                    { onSubmit },
                    React.createElement(Button, { onClick: () => {}, testId: 'normal-btn' }, 'Normal'),
                    React.createElement(Button, { type: 'submit', variant: 'primary', testId: 'submit-btn' }, 'Submit'),
                ),
            );
        });

        const normalBtn = container.querySelector<HTMLButtonElement>('[data-testid="normal-btn"]');
        const submitBtn = container.querySelector<HTMLButtonElement>('[data-testid="submit-btn"]');
        expect(normalBtn?.getAttribute('type')).toBe('button');
        expect(submitBtn?.getAttribute('type')).toBe('submit');

        act(() => {
            submitBtn?.click();
        });
        expect(onSubmit).toHaveBeenCalledTimes(1);
    });
});
