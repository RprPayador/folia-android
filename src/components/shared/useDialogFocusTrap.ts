import { useEffect, useRef, type RefObject } from 'react';
import { tabTarget } from './sheetKeys';

// src/components/shared/useDialogFocusTrap.ts
// Traps Tab/Shift+Tab inside a dialog container and restores focus to the opener on close.

/** What Tab can stop at. */
const TAB_STOP_SELECTOR = 'a[href], button, input, select, textarea, [tabindex]';

export const tabStops = (panel: HTMLElement): HTMLElement[] => (
    Array.from(panel.querySelectorAll<HTMLElement>(TAB_STOP_SELECTOR)).filter(node => (
        node.tabIndex >= 0
        && !node.hasAttribute('disabled')
        && !node.closest('[inert]')
        && node.getClientRects().length > 0
    ))
);

export type UseDialogFocusTrapOptions = {
    isActive: boolean;
    containerRef: RefObject<HTMLElement | null>;
    /** Focus the container or its [data-autofocus] child when activated. Defaults to true. */
    autoFocus?: boolean;
    /** Return focus to the element active before activation when deactivated. Defaults to true. */
    restoreFocus?: boolean;
    /** Optional guard: return false to let another handler (e.g. Tab autocomplete) handle Tab. */
    shouldTrapTab?: (event: KeyboardEvent) => boolean;
};

export const useDialogFocusTrap = ({
    isActive,
    containerRef,
    autoFocus = true,
    restoreFocus = true,
    shouldTrapTab,
}: UseDialogFocusTrapOptions) => {
    const shouldTrapTabRef = useRef(shouldTrapTab);
    shouldTrapTabRef.current = shouldTrapTab;

    useEffect(() => {
        if (!isActive) {
            return undefined;
        }
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const panel = containerRef.current;

        if (autoFocus && panel && !panel.contains(document.activeElement)) {
            (panel.querySelector<HTMLElement>('[data-autofocus]') ?? panel).focus({ preventScroll: true });
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Tab') {
                return;
            }
            const currentPanel = containerRef.current;
            if (!currentPanel) {
                return;
            }
            if (shouldTrapTabRef.current && !shouldTrapTabRef.current(event)) {
                return;
            }
            // Focus is in another window that has the keyboard (e.g. Ponder stage over the dialog): Tab belongs to that window.
            const owner = document.activeElement?.closest('[data-folia-keyboard-window="true"]');
            if (owner && !owner.contains(currentPanel) && !currentPanel.contains(owner)) {
                return;
            }
            const stops = tabStops(currentPanel);
            const target = tabTarget(stops.length, stops.indexOf(document.activeElement as HTMLElement), event.shiftKey);
            if (stops.length === 0 || target !== null) {
                event.preventDefault();
                (target === null ? currentPanel : stops[target]).focus();
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('keydown', handleKeyDown);
            if (!restoreFocus) {
                return;
            }
            const active = document.activeElement;
            const currentPanel = containerRef.current;
            if (opener?.isConnected && (!active || active === document.body || currentPanel?.contains(active))) {
                opener.focus({ preventScroll: true });
            }
        };
    }, [autoFocus, containerRef, isActive, restoreFocus]);
};
