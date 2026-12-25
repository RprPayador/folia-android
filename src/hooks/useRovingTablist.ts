import { useId } from 'react';
import type React from 'react';

// src/hooks/useRovingTablist.ts
// Shared WAI-ARIA tablist primitive: roving tabIndex, Arrow/Home/End keyboard navigation skipping
// disabled tabs, and paired useId-based tabId / panelId bindings for aria-controls and aria-labelledby.

export interface RovingTabItem<T extends string = string> {
    id: T;
    disabled?: boolean;
}

export interface UseRovingTablistOptions<T extends string = string> {
    tabs: ReadonlyArray<RovingTabItem<T>>;
    activeId: T | null;
    onSelect: (id: T) => void;
    orientation?: 'horizontal' | 'vertical';
    /** Optional base id for coordinating tab and panel IDs across parent/child components. */
    idPrefix?: string;
}

export interface RovingTablistResult<T extends string = string> {
    baseId: string;
    tabId: (id: T) => string;
    panelId: (id: T) => string;
    getTabIndex: (id: T) => 0 | -1;
    tablistProps: {
        role: 'tablist';
        'aria-orientation'?: 'horizontal' | 'vertical';
        onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
    };
    getTabProps: (id: T) => {
        id: string;
        role: 'tab';
        'aria-selected': boolean;
        'aria-controls': string;
        tabIndex: 0 | -1;
    };
    getPanelProps: (id: T) => {
        id: string;
        role: 'tabpanel';
        'aria-labelledby': string;
    };
}

/** Builds deterministic tab and panel DOM IDs from a shared prefix. */
export const buildTablistIds = (prefix: string, id: string): { tabId: string; panelId: string } => ({
    tabId: `${prefix}-tab-${id}`,
    panelId: `${prefix}-panel-${id}`,
});

export const useRovingTablist = <T extends string = string>({
    tabs,
    activeId,
    onSelect,
    orientation,
    idPrefix,
}: UseRovingTablistOptions<T>): RovingTablistResult<T> => {
    const generatedId = useId();
    const baseId = idPrefix ?? generatedId;

    const tabId = (id: T): string => `${baseId}-tab-${id}`;
    const panelId = (id: T): string => `${baseId}-panel-${id}`;

    // The active enabled tab owns tabIndex=0; otherwise fall back to the first enabled tab.
    const activeTab = tabs.find(tab => tab.id === activeId && !tab.disabled);
    const stopId = activeTab ? activeTab.id : tabs.find(tab => !tab.disabled)?.id;

    const getTabIndex = (id: T): 0 | -1 => (stopId !== undefined && id === stopId ? 0 : -1);

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey || tabs.length === 0) {
            return;
        }

        const isNextKey = orientation === 'vertical'
            ? (event.key === 'ArrowDown' || event.key === 'ArrowRight')
            : event.key === 'ArrowRight';
        const isPrevKey = orientation === 'vertical'
            ? (event.key === 'ArrowUp' || event.key === 'ArrowLeft')
            : event.key === 'ArrowLeft';
        const isHome = event.key === 'Home';
        const isEnd = event.key === 'End';

        if (!isNextKey && !isPrevKey && !isHome && !isEnd) {
            return;
        }

        const tabElements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
        const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const currentIndex = activeEl ? tabElements.indexOf(activeEl) : -1;
        if (currentIndex < 0) {
            return;
        }

        const isIndexEnabled = (idx: number): boolean => {
            const tab = tabs.at(idx);
            const el = tabElements.at(idx);
            if (!tab || tab.disabled || !el) return false;
            if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
                return false;
            }
            return true;
        };

        let targetIndex = -1;
        if (isHome) {
            for (let i = 0; i < tabs.length; i += 1) {
                if (isIndexEnabled(i)) {
                    targetIndex = i;
                    break;
                }
            }
        } else if (isEnd) {
            for (let i = tabs.length - 1; i >= 0; i -= 1) {
                if (isIndexEnabled(i)) {
                    targetIndex = i;
                    break;
                }
            }
        } else {
            const step = isNextKey ? 1 : -1;
            for (let offset = 1; offset <= tabs.length; offset += 1) {
                const candidate = (currentIndex + step * offset + tabs.length) % tabs.length;
                if (isIndexEnabled(candidate)) {
                    targetIndex = candidate;
                    break;
                }
            }
        }

        if (targetIndex < 0) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        tabElements.at(targetIndex)?.focus();
        const targetTab = tabs.at(targetIndex);
        if (targetTab) {
            onSelect(targetTab.id);
        }
    };

    return {
        baseId,
        tabId,
        panelId,
        getTabIndex,
        tablistProps: {
            role: 'tablist',
            ...(orientation ? { 'aria-orientation': orientation } : {}),
            onKeyDown: handleKeyDown,
        },
        getTabProps: (id: T) => ({
            id: tabId(id),
            role: 'tab',
            'aria-selected': id === activeId,
            'aria-controls': panelId(id),
            tabIndex: getTabIndex(id),
        }),
        getPanelProps: (id: T) => ({
            id: panelId(id),
            role: 'tabpanel',
            'aria-labelledby': tabId(id),
        }),
    };
};

export default useRovingTablist;
