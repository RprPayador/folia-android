import { useEffect } from 'react';
import type { PanelTab } from '../components/UnifiedPanel';
import { effectiveKeyCode, hasBlockingWindow, isTextEntryTarget } from '../utils/keyboardTargets';

// src/hooks/usePlayerPanelTabShortcut.ts
// Cycles through the tabs that are currently available in the open player panel using Alt+[ / Alt+].
// Bare Tab / Shift+Tab is left to native focus order; focused tablist buttons use ArrowLeft / ArrowRight / Home / End.

type UsePlayerPanelTabShortcutParams = {
    isOpen: boolean;
    currentTab: PanelTab;
    availableTabs: PanelTab[];
    onTabChange: (tab: PanelTab) => void;
};

export const resolveCycledPanelTab = (
    currentTab: PanelTab,
    availableTabs: PanelTab[],
    direction: 1 | -1,
): PanelTab | null => {
    if (availableTabs.length === 0) {
        return null;
    }

    const currentIndex = availableTabs.indexOf(currentTab);
    if (currentIndex < 0) {
        return direction === 1 ? availableTabs[0] : availableTabs[availableTabs.length - 1];
    }

    return availableTabs[(currentIndex + direction + availableTabs.length) % availableTabs.length];
};

export const usePlayerPanelTabShortcut = ({
    isOpen,
    currentTab,
    availableTabs,
    onTabChange,
}: UsePlayerPanelTabShortcutParams) => {
    useEffect(() => {
        if (!isOpen) {
            return undefined;
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (
                !event.altKey
                || event.ctrlKey
                || event.metaKey
                || event.shiftKey
                || event.repeat
                || isTextEntryTarget(event.target)
                || hasBlockingWindow()
            ) {
                return;
            }

            const code = effectiveKeyCode(event);
            const direction: 1 | -1 | null = code === 'BracketLeft'
                ? -1
                : code === 'BracketRight'
                    ? 1
                    : null;
            if (!direction) {
                return;
            }

            const nextTab = resolveCycledPanelTab(currentTab, availableTabs, direction);
            if (!nextTab) {
                return;
            }

            event.preventDefault();
            event.stopImmediatePropagation();
            onTabChange(nextTab);
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [availableTabs, currentTab, isOpen, onTabChange]);
};
