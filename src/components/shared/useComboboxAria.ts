import { useId, useMemo } from 'react';

// src/components/shared/useComboboxAria.ts
// Generates stable ARIA 1.2 combobox, listbox, and option props for searchable popups.

export type UseComboboxAriaOptions = {
    isExpanded: boolean;
    optionCount: number;
    activeIndex: number;
    autocomplete?: 'list' | 'both' | 'none';
    listboxId?: string;
    optionIdPrefix?: string;
};

export type ComboboxInputAriaProps = {
    role: 'combobox';
    'aria-autocomplete': 'list' | 'both' | 'none';
    'aria-expanded': boolean;
    'aria-controls'?: string;
    'aria-activedescendant'?: string;
};

export type ComboboxListboxAriaProps = {
    id: string;
    role: 'listbox';
};

export type ComboboxOptionAriaProps = {
    id: string;
    role: 'option';
    'aria-selected': boolean;
};

export const useComboboxAria = ({
    isExpanded,
    optionCount,
    activeIndex,
    autocomplete = 'list',
    listboxId: explicitListboxId,
    optionIdPrefix,
}: UseComboboxAriaOptions) => {
    const reactId = useId();
    const listboxId = explicitListboxId ?? `${reactId}-listbox`;
    const prefix = optionIdPrefix ?? `${listboxId}-opt`;

    const hasOptions = isExpanded && optionCount > 0;
    const validActiveIndex = hasOptions && activeIndex >= 0 && activeIndex < optionCount ? activeIndex : -1;
    const getOptionId = (index: number) => `${prefix}-${index}`;

    const inputProps = useMemo<ComboboxInputAriaProps>(() => ({
        role: 'combobox',
        'aria-autocomplete': autocomplete,
        'aria-expanded': hasOptions,
        ...(hasOptions ? { 'aria-controls': listboxId } : {}),
        ...(validActiveIndex >= 0 ? { 'aria-activedescendant': `${prefix}-${validActiveIndex}` } : {}),
    }), [autocomplete, hasOptions, listboxId, prefix, validActiveIndex]);

    const listboxProps = useMemo<ComboboxListboxAriaProps>(() => ({
        id: listboxId,
        role: 'listbox',
    }), [listboxId]);

    const getOptionProps = (index: number): ComboboxOptionAriaProps => ({
        id: getOptionId(index),
        role: 'option',
        'aria-selected': hasOptions && index === validActiveIndex,
    });

    return {
        listboxId,
        getOptionId,
        inputProps,
        listboxProps,
        getOptionProps,
    };
};
