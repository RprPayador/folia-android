import { useCallback, useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

// src/hooks/useMenuKeyboardNav.ts
// Shared container-agnostic WAI-ARIA menu keyboard navigation primitive: moves focus into open
// menus (including portalled menus), loops ArrowUp/ArrowDown and jumps Home/End across enabled
// menu items, opens from the trigger via ArrowDown/ArrowUp, and closes on Escape/Tab with
// optional focus restoration to the trigger.

const DEFAULT_MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

type PendingFocusMode = 'initial' | 'last';

export interface UseMenuKeyboardNavOptions {
    isOpen: boolean;
    menuRef: RefObject<HTMLElement | null>;
    triggerRef: RefObject<HTMLElement | null>;
    onClose: () => void;
    /** Optional opener invoked when ArrowDown or ArrowUp is pressed on the closed trigger. */
    onOpen?: () => void;
    /** CSS selector matching menu items inside `menuRef`. */
    itemSelector?: string;
    /** Optional selector inside `menuRef` preferred over the first enabled item when opening. */
    initialFocusSelector?: string;
    /** Whether opening the menu automatically moves focus into the menu. Defaults to true. */
    autoFocusOnOpen?: boolean;
    /** Whether closing via Escape or Tab restores focus to `triggerRef`. Defaults to true. */
    restoreFocusOnClose?: boolean;
}

export interface UseMenuKeyboardNavResult {
    menuKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
    triggerKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
    closeAndRestoreFocus: () => void;
}

const isItemEnabled = (element: HTMLElement): boolean => {
    if ((element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true') {
        return false;
    }
    if (element.hasAttribute('hidden')) {
        return false;
    }
    return true;
};

const queryEnabledItems = (container: HTMLElement | null, selector: string): HTMLElement[] => {
    if (!container) return [];
    return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(isItemEnabled);
};

export const useMenuKeyboardNav = ({
    isOpen,
    menuRef,
    triggerRef,
    onClose,
    onOpen,
    itemSelector = DEFAULT_MENU_ITEM_SELECTOR,
    initialFocusSelector,
    autoFocusOnOpen = true,
    restoreFocusOnClose = true,
}: UseMenuKeyboardNavOptions): UseMenuKeyboardNavResult => {
    const pendingFocusModeRef = useRef<PendingFocusMode>('initial');

    const resolveInitialTarget = useCallback((mode: PendingFocusMode): HTMLElement | null => {
        const items = queryEnabledItems(menuRef.current, itemSelector);
        if (items.length === 0) return null;
        if (mode === 'last') {
            return items.at(-1) ?? null;
        }
        if (initialFocusSelector && menuRef.current) {
            const preferred = menuRef.current.querySelector<HTMLElement>(initialFocusSelector);
            if (preferred && isItemEnabled(preferred) && items.includes(preferred)) {
                return preferred;
            }
        }
        return items.at(0) ?? null;
    }, [initialFocusSelector, itemSelector, menuRef]);

    const closeAndRestoreFocus = useCallback(() => {
        onClose();
        if (restoreFocusOnClose) {
            triggerRef.current?.focus({ preventScroll: true });
        }
    }, [onClose, restoreFocusOnClose, triggerRef]);

    useEffect(() => {
        if (!isOpen) {
            pendingFocusModeRef.current = 'initial';
            return undefined;
        }
        const mode = pendingFocusModeRef.current;
        pendingFocusModeRef.current = 'initial';

        if (!autoFocusOnOpen) {
            return undefined;
        }

        const target = resolveInitialTarget(mode);
        if (target) {
            target.focus({ preventScroll: true });
            return undefined;
        }

        const frame = requestAnimationFrame(() => {
            resolveInitialTarget(mode)?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
    }, [autoFocusOnOpen, isOpen, resolveInitialTarget]);

    const menuKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
        if (!isOpen || event.altKey || event.ctrlKey || event.metaKey) {
            return;
        }

        if (event.key === 'Escape' || event.key === 'Tab') {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') {
                event.nativeEvent.stopImmediatePropagation();
            }
            closeAndRestoreFocus();
            return;
        }

        if (
            event.key !== 'ArrowDown'
            && event.key !== 'ArrowUp'
            && event.key !== 'Home'
            && event.key !== 'End'
        ) {
            return;
        }

        const items = queryEnabledItems(menuRef.current, itemSelector);
        if (items.length === 0) {
            return;
        }

        const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const currentIndex = activeElement ? items.indexOf(activeElement) : -1;
        let nextIndex: number;

        if (event.key === 'Home') {
            nextIndex = 0;
        } else if (event.key === 'End') {
            nextIndex = items.length - 1;
        } else if (event.key === 'ArrowDown') {
            nextIndex = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
        } else {
            nextIndex = currentIndex >= 0 ? (currentIndex - 1 + items.length) % items.length : items.length - 1;
        }

        event.preventDefault();
        event.stopPropagation();
        items.at(nextIndex)?.focus({ preventScroll: true });
    }, [closeAndRestoreFocus, isOpen, itemSelector, menuRef]);

    const triggerKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey) {
            return;
        }

        if (event.key === 'Escape' && isOpen) {
            event.preventDefault();
            event.stopPropagation();
            event.nativeEvent.stopImmediatePropagation();
            closeAndRestoreFocus();
            return;
        }

        if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            if (isOpen) {
                resolveInitialTarget('initial')?.focus({ preventScroll: true });
            } else if (onOpen) {
                pendingFocusModeRef.current = 'initial';
                onOpen();
            }
            return;
        }

        if (event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            if (isOpen) {
                resolveInitialTarget('last')?.focus({ preventScroll: true });
            } else if (onOpen) {
                pendingFocusModeRef.current = 'last';
                onOpen();
            }
        }
    }, [closeAndRestoreFocus, isOpen, onOpen, resolveInitialTarget]);

    return {
        menuKeyDown,
        triggerKeyDown,
        closeAndRestoreFocus,
    };
};

export default useMenuKeyboardNav;
