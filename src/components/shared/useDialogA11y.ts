import { useEffect, useRef, type RefObject } from 'react';
import { isAndroidRuntime, registerAndroidBackHandler } from '../../platform/runtime';
import { escapeCloses, tabTarget } from './sheetKeys';
import { tabStops } from './useDialogFocusTrap';

// src/components/shared/useDialogA11y.ts
// Shared dialog keyboard accessibility: topmost Escape stack, Tab focus trap, and opener focus restoration.

/** The open dialogs, the topmost last. The keyboard belongs to the topmost one. */
const openDialogs: symbol[] = [];
type OpenDialogCountListener = (count: number) => void;
const openDialogCountListeners = new Set<OpenDialogCountListener>();

const notifyOpenDialogCountListeners = (): void => {
    const count = openDialogs.length;
    for (const listener of Array.from(openDialogCountListeners)) {
        listener(count);
    }
};

/** Returns the number of currently active dialogs managed by useDialogA11y. */
export const getOpenDialogCount = (): number => openDialogs.length;

/** Subscribes to changes in the active dialog stack depth. */
export const subscribeOpenDialogCount = (
    listener: OpenDialogCountListener,
): (() => void) => {
    openDialogCountListeners.add(listener);
    return () => {
        openDialogCountListeners.delete(listener);
    };
};

export type UseDialogA11yOptions = {
    isOpen: boolean;
    panelRef: RefObject<HTMLElement | null>;
    onClose: () => void;
    closeDisabled?: boolean;
    /** Focus [data-autofocus] or the panel itself when opened. Defaults to true. */
    autoFocus?: boolean;
    /** Return focus to the element active before opening when closed. Defaults to true. */
    restoreFocus?: boolean;
    /** Optional opener ref captured before mount (for deferred dialogs whose opener becomes inert first). */
    returnFocusRef?: RefObject<HTMLElement | null>;
    /** Close the dialog on Escape when it is topmost. Defaults to true. */
    handleEscape?: boolean;
    /** Register an Android hardware/gesture Back handler while open. Defaults to true. */
    handleAndroidBack?: boolean;
    /** Trap Tab/Shift+Tab inside panelRef when topmost. Defaults to true. */
    trapFocus?: boolean;
};

export const useDialogA11y = ({
    isOpen,
    panelRef,
    onClose,
    closeDisabled = false,
    autoFocus = true,
    restoreFocus = true,
    returnFocusRef,
    handleEscape = true,
    handleAndroidBack = true,
    trapFocus = true,
}: UseDialogA11yOptions) => {
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const closeDisabledRef = useRef(closeDisabled);
    closeDisabledRef.current = closeDisabled;
    const handleEscapeRef = useRef(handleEscape);
    handleEscapeRef.current = handleEscape;
    const trapFocusRef = useRef(trapFocus);
    trapFocusRef.current = trapFocus;

    // Capture what had focus before the dialog opened, before any child with autoFocus mounts.
    const openerRef = useRef<HTMLElement | null>(null);
    const wasOpenRef = useRef(false);
    if (isOpen && !wasOpenRef.current) {
        const explicitOpener = returnFocusRef?.current;
        openerRef.current = explicitOpener?.isConnected
            ? explicitOpener
            : (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null);
    }
    wasOpenRef.current = isOpen;

    useEffect(() => {
        const panel = panelRef.current;
        if (!isOpen || !panel) {
            return undefined;
        }

        const opener = openerRef.current;
        const token = Symbol('dialog');
        openDialogs.push(token);
        notifyOpenDialogCountListeners();

        if (autoFocus && !panel.contains(document.activeElement)) {
            (panel.querySelector<HTMLElement>('[data-autofocus]') ?? panel).focus({ preventScroll: true });
        }

        // On the document, so the parts inside the dialog see a key first (an open pick list closes
        // on Escape and stops the key) and the windows listening on `window` never see it.
        const isOwnedByOtherKeyboardWindow = (event: KeyboardEvent) => {
            const activeOwner = document.activeElement?.closest('[data-folia-keyboard-window="true"]');
            if (activeOwner && !activeOwner.contains(panel) && !panel.contains(activeOwner)) {
                return true;
            }
            const targetOwner = event.target instanceof Element
                ? event.target.closest('[data-folia-keyboard-window="true"]')
                : null;
            return Boolean(targetOwner && !targetOwner.contains(panel) && !panel.contains(targetOwner));
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (openDialogs[openDialogs.length - 1] !== token) {
                return;
            }
            if (event.key === 'Escape') {
                if (!handleEscapeRef.current) {
                    return;
                }
                // Another keyboard-owning window (e.g. CommandPalette or Ponder stage opened over this modal) owns Escape.
                if (isOwnedByOtherKeyboardWindow(event)) {
                    return;
                }
                event.stopPropagation();
                const closes = escapeCloses({
                    taken: event.defaultPrevented,
                    held: event.repeat,
                    composing: event.isComposing,
                    popupOpen: panel.querySelector('[aria-haspopup][aria-expanded="true"]') !== null,
                    closeDisabled: closeDisabledRef.current,
                });
                if (closes) {
                    event.preventDefault();
                    onCloseRef.current();
                }
                return;
            }
            if (event.key === 'Tab') {
                if (!trapFocusRef.current) {
                    return;
                }
                // Focus is in another window that has the keyboard (e.g. Ponder stage opened over the dialog): Tab is that window's.
                if (isOwnedByOtherKeyboardWindow(event)) {
                    return;
                }
                const stops = tabStops(panel);
                const target = tabTarget(stops.length, stops.indexOf(document.activeElement as HTMLElement), event.shiftKey);
                if (stops.length === 0 || target !== null) {
                    event.preventDefault();
                    (target === null ? panel : stops[target]).focus();
                }
            }
        };

        document.addEventListener('keydown', handleKeyDown);
        const unregisterAndroidBack = handleAndroidBack && isAndroidRuntime()
            ? registerAndroidBackHandler(() => {
                if (openDialogs[openDialogs.length - 1] !== token) {
                    return false;
                }
                if (!closeDisabledRef.current) {
                    onCloseRef.current();
                }
                return true;
            })
            : null;
        return () => {
            unregisterAndroidBack?.();
            const index = openDialogs.lastIndexOf(token);
            if (index >= 0) {
                openDialogs.splice(index, 1);
                notifyOpenDialogCountListeners();
            }
            document.removeEventListener('keydown', handleKeyDown);
            if (!restoreFocus) {
                return;
            }
            // Give focus back if it is still inside the dialog or fell to the body; if something
            // else already took focus, leave it there.
            const active = document.activeElement;
            if (opener?.isConnected && (!active || active === document.body || panel.contains(active))) {
                opener.focus({ preventScroll: true });
            }
        };
    }, [autoFocus, handleAndroidBack, isOpen, panelRef, restoreFocus]);
};
