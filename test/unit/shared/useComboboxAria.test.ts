// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useComboboxAria } from '@/components/shared/useComboboxAria';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

type HarnessProps = {
    isExpanded: boolean;
    optionCount: number;
    activeIndex: number;
    autocomplete?: 'list' | 'both' | 'none';
};

const ComboboxHarness: React.FC<HarnessProps> = ({ isExpanded, optionCount, activeIndex, autocomplete }) => {
    const aria = useComboboxAria({ isExpanded, optionCount, activeIndex, autocomplete });
    return React.createElement(
        'div',
        null,
        React.createElement('input', { 'data-testid': 'combo-input', ...aria.inputProps }),
        isExpanded
            ? React.createElement(
                'ul',
                { 'data-testid': 'combo-listbox', ...aria.listboxProps },
                Array.from({ length: optionCount }, (_, index) =>
                    React.createElement(
                        'li',
                        { key: index, ...aria.getOptionProps(index) },
                        `Item ${index}`,
                    ),
                ),
            )
            : null,
    );
};

describe('useComboboxAria', () => {
    it('wires role, aria-expanded, aria-controls, and aria-activedescendant when expanded', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(React.createElement(ComboboxHarness, { isExpanded: true, optionCount: 3, activeIndex: 1 }));
        });

        const input = container.querySelector<HTMLInputElement>('[data-testid="combo-input"]')!;
        const listbox = container.querySelector<HTMLElement>('[data-testid="combo-listbox"]')!;
        const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'));

        expect(input.getAttribute('role')).toBe('combobox');
        expect(input.getAttribute('aria-autocomplete')).toBe('list');
        expect(input.getAttribute('aria-expanded')).toBe('true');
        expect(input.getAttribute('aria-controls')).toBe(listbox.id);
        expect(listbox.getAttribute('role')).toBe('listbox');
        expect(options).toHaveLength(3);
        expect(options[1].getAttribute('aria-selected')).toBe('true');
        expect(options[0].getAttribute('aria-selected')).toBe('false');
        expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
    });

    it('omits aria-activedescendant when collapsed or activeIndex is out of range', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        act(() => {
            root!.render(React.createElement(ComboboxHarness, { isExpanded: false, optionCount: 3, activeIndex: 0 }));
        });

        const input = container.querySelector<HTMLInputElement>('[data-testid="combo-input"]')!;
        expect(input.getAttribute('aria-expanded')).toBe('false');
        expect(input.hasAttribute('aria-activedescendant')).toBe(false);

        act(() => {
            root!.render(React.createElement(ComboboxHarness, { isExpanded: true, optionCount: 2, activeIndex: 5 }));
        });
        expect(input.getAttribute('aria-expanded')).toBe('true');
        expect(input.hasAttribute('aria-activedescendant')).toBe(false);

        act(() => {
            root!.render(React.createElement(ComboboxHarness, { isExpanded: true, optionCount: 2, activeIndex: -1 }));
        });
        expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    });
});
