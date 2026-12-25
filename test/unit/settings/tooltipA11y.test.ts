// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from '../../../src/components/modal/settings/kit/Button';
import { CopyValue } from '../../../src/components/modal/settings/kit/CopyButton';
import { KIT_MOTION } from '../../../src/components/modal/settings/kit/motion';
import { Row } from '../../../src/components/modal/settings/kit/Row';
import { Tooltip } from '../../../src/components/modal/settings/kit/Tooltip';
import { Value } from '../../../src/components/modal/settings/kit/Value';
import { QuickTile } from '../../../src/components/panelTab/controls/QuickTile';
import { PanelIconButton } from '../../../src/components/panelTab/shell/PanelIconButton';

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal();
    const MotionSpan = React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement> & {
        initial?: unknown;
        animate?: unknown;
        exit?: unknown;
        transition?: unknown;
    }>(({ children, initial: _initial, animate: _animate, exit: _exit, transition: _transition, ...props }, ref) => (
        React.createElement('span', { ...props, ref }, children)
    ));
    return {
        ...(actual as Record<string, unknown>),
        AnimatePresence: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            span: MotionSpan,
        },
    };
});

// test/unit/settings/tooltipA11y.test.ts
// Verifies WCAG 2.2 SC 1.4.13 (hover grace period, Escape dismissal without closing outer modals)
// and SC 1.3.1 / SC 4.1.2 (automatic aria-describedby merging, duplicate aria-label guard, plain-text children).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fireMouseOver = (element: Element) => {
    element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
};

const fireMouseOut = (element: Element, relatedTarget: EventTarget | null = null) => {
    element.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, cancelable: true, relatedTarget }));
};

describe('Tooltip accessibility (WCAG 2.2 SC 1.4.13 / 1.3.1 / 4.1.2)', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.useFakeTimers();
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('keeps tooltip visible when pointer crosses into the tooltip within grace period, and hides after leaving', async () => {
        await act(async () => {
            root.render(
                React.createElement(Tooltip, {
                    text: 'Extended hint text',
                    children: React.createElement('button', { type: 'button' }, 'Action'),
                }),
            );
        });

        const button = container.querySelector('button');
        expect(button).not.toBeNull();
        const anchor = button!.parentElement!;

        expect(document.querySelector('[role="tooltip"]')).toBeNull();

        await act(async () => {
            fireMouseOver(anchor);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });

        const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]');
        expect(tooltip).not.toBeNull();
        expect(tooltip!.className).not.toContain('pointer-events-none');
        expect(tooltip!.id).toBeTruthy();

        // Pointer leaves anchor and enters tooltip before grace period elapses.
        await act(async () => {
            fireMouseOut(anchor, document.body);
            vi.advanceTimersByTime(Math.floor(KIT_MOTION.tooltipCloseGrace * 500));
            fireMouseOver(tooltip!);
            vi.advanceTimersByTime(KIT_MOTION.tooltipCloseGrace * 2000);
        });
        expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

        // Pointer leaves tooltip and grace period elapses -> tooltip hides.
        await act(async () => {
            fireMouseOut(tooltip!, document.body);
            vi.advanceTimersByTime(KIT_MOTION.tooltipCloseGrace * 1000);
        });
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
    });

    it('dismisses tooltip on Escape and stops propagation so outer modals stay open', async () => {
        const outerEscape = vi.fn();
        const onDocumentKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                outerEscape();
            }
        };
        document.addEventListener('keydown', onDocumentKeyDown);

        try {
            await act(async () => {
                root.render(
                    React.createElement(Tooltip, {
                        text: 'Dismissible hint',
                        children: React.createElement('button', { type: 'button' }, 'Trigger'),
                    }),
                );
            });

            const anchor = container.querySelector('button')!.parentElement!;
            await act(async () => {
                fireMouseOver(anchor);
                vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
            });
            expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

            const escapeEvent = new KeyboardEvent('keydown', {
                key: 'Escape',
                bubbles: true,
                cancelable: true,
            });
            await act(async () => {
                window.dispatchEvent(escapeEvent);
            });

            expect(escapeEvent.defaultPrevented).toBe(true);
            expect(outerEscape).not.toHaveBeenCalled();
            expect(document.querySelector('[role="tooltip"]')).toBeNull();
        } finally {
            document.removeEventListener('keydown', onDocumentKeyDown);
        }
    });

    it('hides immediately on anchor mousedown and window scroll', async () => {
        await act(async () => {
            root.render(
                React.createElement(Tooltip, {
                    text: 'Click or scroll hides me',
                    children: React.createElement('button', { type: 'button' }, 'Trigger'),
                }),
            );
        });

        const button = container.querySelector('button')!;
        const anchor = button.parentElement!;

        await act(async () => {
            fireMouseOver(anchor);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });
        expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

        await act(async () => {
            button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        });
        expect(document.querySelector('[role="tooltip"]')).toBeNull();

        await act(async () => {
            fireMouseOver(anchor);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });
        expect(document.querySelector('[role="tooltip"]')).not.toBeNull();

        await act(async () => {
            window.dispatchEvent(new Event('scroll'));
        });
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
    });

    it('binds aria-describedby only when shown and merges with existing tokens', async () => {
        await act(async () => {
            root.render(
                React.createElement(Tooltip, {
                    text: 'Supplementary description',
                    children: React.createElement('button', {
                        type: 'button',
                        'aria-describedby': 'existing-label-id',
                    }, 'Save'),
                }),
            );
        });

        const button = container.querySelector('button')!;
        const anchor = button.parentElement!;

        // Hidden: no dangling tooltip id.
        expect(button.getAttribute('aria-describedby')).toBe('existing-label-id');

        await act(async () => {
            fireMouseOver(anchor);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });

        const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(tooltip.id).toBeTruthy();
        expect(button.getAttribute('aria-describedby')).toBe(`existing-label-id ${tooltip.id}`);

        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(button.getAttribute('aria-describedby')).toBe('existing-label-id');
    });

    it('exposes tip via aria-describedby on QuickTile and text Button, while skipping duplicate aria-label on PanelIconButton and icon-only Button', async () => {
        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(QuickTile, {
                        kind: 'toggle',
                        icon: React.createElement('span', null, 'I'),
                        label: 'Loop',
                        lit: false,
                        tip: 'Toggle repeat mode',
                        onClick: () => undefined,
                    }),
                    React.createElement(
                        Row,
                        { label: 'Cache' },
                        React.createElement(Button, {
                            onClick: () => undefined,
                            tip: 'Clear cached files',
                        }, 'Clear'),
                        React.createElement(Button, {
                            onClick: () => undefined,
                            tip: 'Refresh cache',
                        }),
                    ),
                    React.createElement(PanelIconButton, {
                        label: 'Close panel',
                        onClick: () => undefined,
                        children: React.createElement('span', null, 'X'),
                    }),
                ),
            );
        });

        const buttons = Array.from(container.querySelectorAll('button'));
        const quickTileBtn = buttons[0];
        const textBtn = buttons[1];
        const iconOnlyBtn = buttons[2];
        const panelIconBtn = buttons[3];

        // QuickTile: attaches tooltip id when shown.
        await act(async () => {
            fireMouseOver(quickTileBtn.parentElement!);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });
        const quickTileTooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(quickTileBtn.getAttribute('aria-describedby')).toBe(quickTileTooltip.id);
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });

        // Text Button with tip: attaches tooltip id when shown.
        await act(async () => {
            fireMouseOver(textBtn.parentElement!);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });
        const textBtnTooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(textBtn.getAttribute('aria-describedby')).toBe(textBtnTooltip.id);
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });

        // Icon-only Button inside Row: keeps Row's labelId and does not duplicate tip into aria-describedby.
        const rowLabelId = iconOnlyBtn.getAttribute('aria-describedby');
        expect(rowLabelId).toBeTruthy();
        await act(async () => {
            fireMouseOver(iconOnlyBtn.parentElement!);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });
        const iconTooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(iconOnlyBtn.getAttribute('aria-label')).toBe('Refresh cache');
        expect(iconOnlyBtn.getAttribute('aria-describedby')).toBe(rowLabelId);
        expect(iconOnlyBtn.getAttribute('aria-describedby')).not.toContain(iconTooltip.id);
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });

        // PanelIconButton: aria-label matches tooltip text, so aria-describedby stays unset.
        await act(async () => {
            fireMouseOver(panelIconBtn.parentElement!);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });
        expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
        expect(panelIconBtn.getAttribute('aria-label')).toBe('Close panel');
        expect(panelIconBtn.getAttribute('aria-describedby')).toBeNull();
    });

    it('renders plain-text children (CopyValue and Value) safely without throwing', async () => {
        await act(async () => {
            root.render(
                React.createElement(
                    'div',
                    null,
                    React.createElement(CopyValue, { value: 'https://example.com/very/long/endpoint' }),
                    React.createElement(Value, { tip: 'Full read-only value', children: 'Truncated value' }),
                ),
            );
        });

        const spans = Array.from(container.querySelectorAll('span'));
        const valueAnchor = spans.find(node => node.textContent === 'Truncated value');
        expect(valueAnchor).toBeTruthy();

        await act(async () => {
            fireMouseOver(valueAnchor!);
            vi.advanceTimersByTime(KIT_MOTION.tooltipDelay * 1000);
        });
        const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]');
        expect(tooltip).not.toBeNull();
        expect(tooltip!.textContent).toBe('Full read-only value');
    });
});
