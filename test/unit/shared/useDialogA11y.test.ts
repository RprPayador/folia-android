// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useDialogA11y } from '@/components/shared/useDialogA11y';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

type DialogHarnessProps = {
    open: boolean;
    onClose: () => void;
    closeDisabled?: boolean;
    label: string;
};

const DialogHarness: React.FC<DialogHarnessProps> = ({ open, onClose, closeDisabled, label }) => {
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogA11y({ isOpen: open, panelRef: dialogRef, onClose, closeDisabled });
    if (!open) return null;
    return React.createElement(
        'div',
        { ref: dialogRef, role: 'dialog', 'aria-modal': true, 'aria-label': label, tabIndex: -1 },
        React.createElement('button', { type: 'button', 'data-testid': `${label}-first`, 'data-autofocus': '' }, 'First'),
        React.createElement('button', { type: 'button', 'data-testid': `${label}-last` }, 'Last'),
    );
};

describe('useDialogA11y', () => {
    it('moves focus into the dialog, traps Tab, closes on Escape, and restores focus to opener', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const opener = document.createElement('button');
        opener.type = 'button';
        opener.textContent = 'Open';
        document.body.appendChild(opener);
        opener.focus();
        expect(document.activeElement).toBe(opener);

        const onClose = vi.fn();
        act(() => {
            root!.render(React.createElement(DialogHarness, { open: true, onClose, label: 'alpha' }));
        });

        const first = container.querySelector<HTMLButtonElement>('[data-testid="alpha-first"]')!;
        const last = container.querySelector<HTMLButtonElement>('[data-testid="alpha-last"]')!;
        const rectList = [{ width: 40, height: 20 }] as unknown as DOMRectList;
        first.getClientRects = () => rectList;
        last.getClientRects = () => rectList;
        expect(document.activeElement).toBe(first);

        // Shift+Tab from first wraps to last.
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(last);

        // Tab from last wraps to first.
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(first);

        // Escape calls onClose.
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onClose).toHaveBeenCalledTimes(1);

        // Closing restores focus to the opener.
        act(() => {
            root!.render(React.createElement(DialogHarness, { open: false, onClose, label: 'alpha' }));
        });
        expect(document.activeElement).toBe(opener);
    });

    it('closes only the topmost stacked dialog on Escape and respects closeDisabled', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const onCloseBottom = vi.fn();
        const onCloseTop = vi.fn();

        act(() => {
            root!.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(DialogHarness, { open: true, onClose: onCloseBottom, label: 'bottom' }),
                    React.createElement(DialogHarness, { open: true, onClose: onCloseTop, label: 'top' }),
                ),
            );
        });

        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onCloseTop).toHaveBeenCalledTimes(1);
        expect(onCloseBottom).not.toHaveBeenCalled();

        // When closeDisabled is true on the topmost dialog, Escape closes neither.
        onCloseTop.mockClear();
        act(() => {
            root!.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(DialogHarness, { open: true, onClose: onCloseBottom, label: 'bottom' }),
                    React.createElement(DialogHarness, { open: true, onClose: onCloseTop, closeDisabled: true, label: 'top' }),
                ),
            );
        });
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onCloseTop).not.toHaveBeenCalled();
        expect(onCloseBottom).not.toHaveBeenCalled();
    });

    it('yields Escape to another keyboard-owning window (e.g. CommandPalette) opened over the dialog', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const onCloseDialog = vi.fn();
        const onWindowEscape = vi.fn();
        const handleWindowKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                onWindowEscape();
            }
        };
        window.addEventListener('keydown', handleWindowKeyDown);

        try {
            act(() => {
                root!.render(React.createElement(DialogHarness, { open: true, onClose: onCloseDialog, label: 'underlying' }));
            });

            // Simulate CommandPalette opening over the dialog with its own data-folia-keyboard-window="true" and focused input.
            const palette = document.createElement('div');
            palette.setAttribute('data-folia-keyboard-window', 'true');
            const paletteInput = document.createElement('input');
            palette.appendChild(paletteInput);
            document.body.appendChild(palette);
            paletteInput.focus();
            expect(document.activeElement).toBe(paletteInput);

            act(() => {
                paletteInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            });

            expect(onCloseDialog).not.toHaveBeenCalled();
            expect(onWindowEscape).toHaveBeenCalledTimes(1);
        } finally {
            window.removeEventListener('keydown', handleWindowKeyDown);
        }
    });

    it('restores focus to opener inside a background layer after inert is removed on close', () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        const onClose = vi.fn();
        const LayeredHarness: React.FC<{ open: boolean }> = ({ open }) => (
            React.createElement(
                React.Fragment,
                null,
                React.createElement(
                    'div',
                    {
                        'data-wall-handoff-layer': 'home',
                        'aria-hidden': open || undefined,
                        inert: open || undefined,
                    },
                    React.createElement('button', { type: 'button', 'data-testid': 'home-search-trigger' }, 'Search'),
                ),
                React.createElement(DialogHarness, { open, onClose, label: 'search' }),
            )
        );

        act(() => {
            root?.render(React.createElement(LayeredHarness, { open: false }));
        });

        const trigger = container.querySelector<HTMLButtonElement>('[data-testid="home-search-trigger"]');
        expect(trigger).not.toBeNull();
        trigger?.focus();
        expect(document.activeElement).toBe(trigger);

        act(() => {
            root?.render(React.createElement(LayeredHarness, { open: true }));
        });

        const homeLayer = container.querySelector<HTMLElement>('[data-wall-handoff-layer="home"]');
        const firstDialogBtn = container.querySelector<HTMLButtonElement>('[data-testid="search-first"]');
        expect(homeLayer?.hasAttribute('inert')).toBe(true);
        expect(homeLayer?.getAttribute('aria-hidden')).toBe('true');
        expect(document.activeElement).toBe(firstDialogBtn);

        act(() => {
            root?.render(React.createElement(LayeredHarness, { open: false }));
        });

        expect(homeLayer?.hasAttribute('inert')).toBe(false);
        expect(homeLayer?.getAttribute('aria-hidden')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });
});
