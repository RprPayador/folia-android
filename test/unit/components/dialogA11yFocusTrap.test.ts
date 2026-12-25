// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDialogA11y } from '../../../src/components/shared/useDialogA11y';

// test/unit/components/dialogA11yFocusTrap.test.ts
// Verifies useDialogA11y topmost dialog stack, Tab focus loop, Escape/AndroidBack/trapFocus options,
// and opener focus restoration.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type TestDialogProps = {
    id: string;
    isOpen: boolean;
    onClose: () => void;
    handleEscape?: boolean;
    handleAndroidBack?: boolean;
    trapFocus?: boolean;
    children?: React.ReactNode;
};

const TestDialog: React.FC<TestDialogProps> = ({
    id,
    isOpen,
    onClose,
    handleEscape = true,
    handleAndroidBack = true,
    trapFocus = true,
    children,
}) => {
    const panelRef = useRef<HTMLDivElement>(null);
    useDialogA11y({
        isOpen,
        panelRef,
        onClose,
        handleEscape,
        handleAndroidBack,
        trapFocus,
    });

    if (!isOpen) {
        return null;
    }

    return React.createElement(
        'div',
        { ref: panelRef, id, role: 'dialog', 'aria-modal': 'true', tabIndex: -1 },
        React.createElement('button', { type: 'button', id: `${id}-first` }, 'First'),
        React.createElement('button', { type: 'button', id: `${id}-last` }, 'Last'),
        children,
    );
};

describe('useDialogA11y focus trap and stack options', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
            if (this.hasAttribute('hidden') || this.style.display === 'none') {
                return [] as unknown as DOMRectList;
            }
            return [{ left: 0, top: 0, width: 100, height: 24 }] as unknown as DOMRectList;
        });
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.restoreAllMocks();
    });

    it('traps Tab and Shift+Tab inside the dialog and restores focus to opener on close', async () => {
        const onClose = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement('button', { type: 'button', id: 'opener' }, 'Open'),
                    React.createElement(TestDialog, { id: 'main', isOpen: false, onClose }),
                ),
            );
        });

        const opener = document.getElementById('opener') as HTMLButtonElement;
        opener.focus();
        expect(document.activeElement).toBe(opener);

        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement('button', { type: 'button', id: 'opener' }, 'Open'),
                    React.createElement(TestDialog, { id: 'main', isOpen: true, onClose }),
                ),
            );
        });

        const panel = document.getElementById('main')!;
        const first = document.getElementById('main-first') as HTMLButtonElement;
        const last = document.getElementById('main-last') as HTMLButtonElement;
        expect(document.activeElement).toBe(panel);

        // Tab from panel moves to first stop.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(first);

        // Shift+Tab from first wraps to last.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(last);

        // Tab from last wraps to first.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(first);

        // Escape calls onClose.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        // Closing restores focus to opener.
        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement('button', { type: 'button', id: 'opener' }, 'Open'),
                    React.createElement(TestDialog, { id: 'main', isOpen: false, onClose }),
                ),
            );
        });
        expect(document.activeElement).toBe(opener);
    });

    it('gives Escape and Tab precedence to the topmost stacked dialog', async () => {
        const onOuterClose = vi.fn();
        const onInnerClose = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(TestDialog, { id: 'outer', isOpen: true, onClose: onOuterClose }),
                    React.createElement(TestDialog, { id: 'inner', isOpen: true, onClose: onInnerClose }),
                ),
            );
        });

        const innerFirst = document.getElementById('inner-first') as HTMLButtonElement;
        const innerLast = document.getElementById('inner-last') as HTMLButtonElement;

        // Tab stays in inner dialog, never escapes to outer.
        innerLast.focus();
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(innerFirst);

        // Escape closes only inner dialog.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onInnerClose).toHaveBeenCalledTimes(1);
        expect(onOuterClose).not.toHaveBeenCalled();

        // After inner closes, outer becomes topmost again.
        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(TestDialog, { id: 'outer', isOpen: true, onClose: onOuterClose }),
                    React.createElement(TestDialog, { id: 'inner', isOpen: false, onClose: onInnerClose }),
                ),
            );
        });
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onOuterClose).toHaveBeenCalledTimes(1);
    });

    it('respects handleEscape: false and trapFocus: false without breaking stack ordering', async () => {
        const onOuterClose = vi.fn();
        const onStageClose = vi.fn();

        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(TestDialog, { id: 'outer', isOpen: true, onClose: onOuterClose }),
                    React.createElement(TestDialog, {
                        id: 'stage',
                        isOpen: true,
                        onClose: onStageClose,
                        handleEscape: false,
                    }),
                ),
            );
        });

        // Stage is topmost with handleEscape: false -> neither stage nor outer closes on Escape.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onStageClose).not.toHaveBeenCalled();
        expect(onOuterClose).not.toHaveBeenCalled();

        // Tab is still trapped inside stage.
        const stageLast = document.getElementById('stage-last') as HTMLButtonElement;
        const stageFirst = document.getElementById('stage-first') as HTMLButtonElement;
        stageLast.focus();
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(stageFirst);

        // When trapFocus is false, Tab is not intercepted by useDialogA11y.
        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(TestDialog, {
                        id: 'outer',
                        isOpen: true,
                        onClose: onOuterClose,
                        trapFocus: false,
                    }),
                ),
            );
        });
        const outerLast = document.getElementById('outer-last') as HTMLButtonElement;
        outerLast.focus();
        const tabEvent = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        await act(async () => {
            document.dispatchEvent(tabEvent);
        });
        expect(tabEvent.defaultPrevented).toBe(false);
    });
});
