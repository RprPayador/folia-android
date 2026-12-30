import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';

// src/hooks/useMenuKeyboardNav.ts
// Container-agnostic WAI-ARIA menu keyboard navigation primitive: moves focus into the menu on
// open, cycles enabled items with ArrowDown/ArrowUp/Home/End, opens on trigger ArrowDown/ArrowUp,
// and closes on Escape/Tab with focus restoration to the trigger without coupling to .st-window.

const DEFAULT_MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

export interface UseMenuKeyboardNavOptions {
    isOpen: boolean;
    menuRef: React.RefObject<HTMLElement | null>;
    triggerRef: React.RefObject<HTMLElement | null>;
    onClose: () => void;
    /** Optional opener invoked when ArrowDown or ArrowUp is pressed on the closed trigger. */
    onOpen?: () => void;
    /** Optional selector inside menuRef for the preferred initial focus target (e.g. '[aria-current="true"]'). */
    initialFocusSelector?: string;
    /** Selector for focusable menu items inside menuRef. Defaults to standard ARIA menuitem roles. */
    itemSelector?: string;
    /** Whether closing via Escape or Tab returns focus to triggerRef. Defaults to true. */
    restoreFocusOnClose?: boolean;
    /** Whether opening the menu automatically moves focus into menuRef. Defaults to true. */
    focusOnOpen?: boolean;
}

export interface UseMenuKeyboardNavResult {
    menuProps: {
        onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
    };
    triggerProps: {
        onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
    };
}

const isElementDisabled = (element: HTMLElement): boolean => (
    element.matches(':disabled')
    || element.getAttribute('aria-disabled') === 'true'
);

const getEnabledMenuItems = (menu: HTMLElement | null, selector: string): HTMLElement[] => {
    if (!menu) return [];
    return Array.from(menu.querySelectorAll<HTMLElement>(selector)).filter(item => !isElementDisabled(item));
};

export const useMenuKeyboardNav = ({
    isOpen,
    menuRef,
    triggerRef,
    onClose,
    onOpen,
    initialFocusSelector,
    itemSelector = DEFAULT_MENU_ITEM_SELECTOR,
    restoreFocusOnClose = true,
    focusOnOpen = true,
}: UseMenuKeyboardNavOptions): UseMenuKeyboardNavResult => {
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const onOpenRef = useRef(onOpen);
    onOpenRef.current = onOpen;
    const initialFocusSelectorRef = useRef(initialFocusSelector);
    initialFocusSelectorRef.current = initialFocusSelector;
    const itemSelectorRef = useRef(itemSelector);
    itemSelectorRef.current = itemSelector;
    const restoreFocusOnCloseRef = useRef(restoreFocusOnClose);
    restoreFocusOnCloseRef.current = restoreFocusOnClose;
    const focusOnOpenRef = useRef(focusOnOpen);
    focusOnOpenRef.current = focusOnOpen;
    const pendingFocusModeRef = useRef<'initial' | 'last'>('initial');

    const focusTargetItem = useCallback((mode: 'initial' | 'last'): boolean => {
        const menu = menuRef.current;
        const items = getEnabledMenuItems(menu, itemSelectorRef.current);
        if (items.length === 0) return false;

        let target: HTMLElement | undefined;
        if (mode === 'last') {
            target = items[items.length - 1];
        } else {
            const preferredSelector = initialFocusSelectorRef.current;
            if (preferredSelector && menu) {
                const preferred = menu.querySelector<HTMLElement>(preferredSelector);
                if (preferred && !isElementDisabled(preferred) && items.includes(preferred)) {
                    target = preferred;
                }
            }
            target ??= items[0];
        }

        target.focus({ preventScroll: true });
        return true;
    }, [menuRef]);

    const closeAndRestoreFocus = useCallback((shouldRestoreFocus: boolean) => {
        onCloseRef.current();
        if (shouldRestoreFocus && restoreFocusOnCloseRef.current) {
            triggerRef.current?.focus({ preventScroll: true });
        }
    }, [triggerRef]);

    // Move focus into the menu when it opens (if focusOnOpen is enabled).
    useEffect(() => {
        if (!isOpen) {
            pendingFocusModeRef.current = 'initial';
            return undefined;
        }
        if (!focusOnOpen) {
            pendingFocusModeRef.current = 'initial';
            return undefined;
        }

        const mode = pendingFocusModeRef.current;
        pendingFocusModeRef.current = 'initial';

        if (focusTargetItem(mode)) {
            return undefined;
        }

        const frame = requestAnimationFrame(() => {
            focusTargetItem(mode);
        });
        return () => cancelAnimationFrame(frame);
    }, [isOpen, focusOnOpen, focusTargetItem]);

    // Capture Escape at window level while open so outer modals/overlays do not close on the same keypress.
    useEffect(() => {
        if (!isOpen) return undefined;
        const handleWindowEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            const active = document.activeElement;
            const focusBelongsToMenu = Boolean(
                focusOnOpenRef.current
                || (active instanceof Node && (menuRef.current?.contains(active) || triggerRef.current?.contains(active))),
            );
            closeAndRestoreFocus(focusBelongsToMenu);
        };
        window.addEventListener('keydown', handleWindowEscape, true);
        return () => window.removeEventListener('keydown', handleWindowEscape, true);
    }, [isOpen, menuRef, triggerRef, closeAndRestoreFocus]);

    const handleMenuKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
        if (!isOpen || event.altKey || event.ctrlKey || event.metaKey) return;

        if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape' && event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            event.nativeEvent.stopPropagation();
            closeAndRestoreFocus(true);
            return;
        }

        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') {
            return;
        }

        const items = getEnabledMenuItems(menuRef.current, itemSelectorRef.current);
        if (items.length === 0) return;

        const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const currentIndex = activeEl ? items.indexOf(activeEl) : -1;

        let nextIndex: number;
        if (event.key === 'ArrowDown') {
            nextIndex = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
        } else if (event.key === 'ArrowUp') {
            nextIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
        } else if (event.key === 'Home') {
            nextIndex = 0;
        } else {
            nextIndex = items.length - 1;
        }

        event.preventDefault();
        event.stopPropagation();
        event.nativeEvent.stopPropagation();
        items[nextIndex]?.focus({ preventScroll: true });
    }, [isOpen, menuRef, closeAndRestoreFocus]);

    const handleTriggerKeyDown = useCallback((event: React.KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;

        if (event.key === 'Escape' && isOpen && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            event.nativeEvent.stopPropagation();
            closeAndRestoreFocus(true);
            return;
        }

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const mode = event.key === 'ArrowUp' ? 'last' : 'initial';
            if (!isOpen) {
                if (!onOpenRef.current) return;
                event.preventDefault();
                event.stopPropagation();
                event.nativeEvent.stopPropagation();
                pendingFocusModeRef.current = mode;
                onOpenRef.current();
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.nativeEvent.stopPropagation();
            focusTargetItem(mode);
        }
    }, [isOpen, closeAndRestoreFocus, focusTargetItem]);

    return {
        menuProps: {
            onKeyDown: handleMenuKeyDown,
        },
        triggerProps: {
            onKeyDown: handleTriggerKeyDown,
        },
    };
};

export default useMenuKeyboardNav;
