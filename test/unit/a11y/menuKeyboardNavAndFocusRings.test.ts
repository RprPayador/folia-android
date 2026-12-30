// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement, useRef, useState, type FC, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMenuKeyboardNav } from '../../../src/hooks/useMenuKeyboardNav';
import LatticeSectionFinder from '../../../src/components/app/lattice/LatticeSectionFinder';
import { ConsoleLogPanel } from '../../../src/components/shared/ConsoleLogPanel';
import type { WallSection } from '../../../src/components/app/lattice/wallLayout';
import {
    clearConsoleLog,
    recordMainProcessLines,
    setConsoleCaptureEnabled,
} from '../../../src/utils/consoleLogBuffer';
import { getContrastRatio } from '../../../src/utils/themeColorMath';

// test/unit/a11y/menuKeyboardNavAndFocusRings.test.ts
// Regression tests for WCAG 2.2 SC 2.4.7, SC 1.4.11, SC 2.1.1, and SC 2.4.3 across
// useMenuKeyboardNav, LatticeSectionFinder, ConsoleLogPanel FilterMenu, and wall focus rings.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, fallback?: string) => (typeof fallback === 'string' ? fallback : key),
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const mount = (node: ReactElement): HTMLDivElement => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
        root?.render(node);
    });
    return container;
};

const unmountCurrent = () => {
    if (root) {
        act(() => {
            root?.unmount();
        });
        root = null;
    }
    if (container) {
        container.remove();
        container = null;
    }
};

const dispatchKey = (target: EventTarget, key: string) => {
    act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
};

const requireEl = <T extends Element>(el: T | null | undefined, label: string): T => {
    if (!el) {
        throw new Error(`Expected element not found: ${label}`);
    }
    return el;
};

afterEach(() => {
    unmountCurrent();
    clearConsoleLog();
    localStorage.clear();
    setConsoleCaptureEnabled(true);
});

describe('useMenuKeyboardNav', () => {
    const DemoMenu: FC<{
        initialFocusSelector?: string;
        restoreFocusOnClose?: boolean;
        onOuterEscape?: () => void;
    }> = ({ initialFocusSelector, restoreFocusOnClose = true, onOuterEscape }) => {
        const [isOpen, setIsOpen] = useState(false);
        const triggerRef = useRef<HTMLButtonElement>(null);
        const menuRef = useRef<HTMLDivElement>(null);
        const { menuProps, triggerProps } = useMenuKeyboardNav({
            isOpen,
            menuRef,
            triggerRef,
            onOpen: () => setIsOpen(true),
            onClose: () => setIsOpen(false),
            initialFocusSelector,
            restoreFocusOnClose,
        });

        return createElement(
            'div',
            {
                onKeyDown: (event: React.KeyboardEvent) => {
                    if (event.key === 'Escape') onOuterEscape?.();
                },
            },
            createElement(
                'button',
                {
                    ref: triggerRef,
                    type: 'button',
                    'aria-haspopup': 'menu',
                    'aria-expanded': isOpen,
                    onClick: () => setIsOpen(open => !open),
                    onKeyDown: triggerProps.onKeyDown,
                },
                'Open Menu',
            ),
            isOpen
                ? createElement(
                    'div',
                    {
                        ref: menuRef,
                        role: 'menu',
                        onKeyDown: menuProps.onKeyDown,
                    },
                    createElement('button', { type: 'button', role: 'menuitem', disabled: true }, 'Disabled Native'),
                    createElement('button', { type: 'button', role: 'menuitem', 'data-item': 'first' }, 'First Enabled'),
                    createElement('button', { type: 'button', role: 'menuitem', 'aria-disabled': 'true' }, 'Aria Disabled'),
                    createElement('button', { type: 'button', role: 'menuitem', 'data-item': 'current', 'aria-current': 'true' }, 'Current Item'),
                    createElement('button', { type: 'button', role: 'menuitem', 'data-item': 'last' }, 'Last Enabled'),
                )
                : null,
        );
    };

    it('opens via ArrowDown/ArrowUp, skips disabled items, wraps arrows, jumps Home/End, and restores focus on Escape/Tab', () => {
        const onOuterEscape = vi.fn();
        const host = mount(createElement(DemoMenu, {
            initialFocusSelector: '[aria-current="true"]',
            onOuterEscape,
        }));

        const trigger = requireEl(host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]'), 'trigger');
        act(() => {
            trigger.focus();
        });

        // ArrowDown on closed trigger opens and focuses initialFocusSelector ([aria-current="true"]).
        dispatchKey(trigger, 'ArrowDown');
        const menu = requireEl(host.querySelector<HTMLDivElement>('[role="menu"]'), 'menu');
        const first = requireEl(menu.querySelector<HTMLButtonElement>('[data-item="first"]'), 'first');
        const current = requireEl(menu.querySelector<HTMLButtonElement>('[data-item="current"]'), 'current');
        const last = requireEl(menu.querySelector<HTMLButtonElement>('[data-item="last"]'), 'last');

        expect(document.activeElement).toBe(current);

        // ArrowDown moves to last, then wraps to first (skipping disabled & aria-disabled).
        dispatchKey(current, 'ArrowDown');
        expect(document.activeElement).toBe(last);
        dispatchKey(last, 'ArrowDown');
        expect(document.activeElement).toBe(first);

        // ArrowUp wraps back to last, then to current (skipping aria-disabled).
        dispatchKey(first, 'ArrowUp');
        expect(document.activeElement).toBe(last);
        dispatchKey(last, 'ArrowUp');
        expect(document.activeElement).toBe(current);

        // Home and End jump to first and last enabled items.
        dispatchKey(current, 'Home');
        expect(document.activeElement).toBe(first);
        dispatchKey(first, 'End');
        expect(document.activeElement).toBe(last);

        // Escape closes menu, stops propagation to outer handler, and restores focus to trigger.
        dispatchKey(last, 'Escape');
        expect(host.querySelector('[role="menu"]')).toBeNull();
        expect(document.activeElement).toBe(trigger);
        expect(onOuterEscape).not.toHaveBeenCalled();

        // ArrowUp on closed trigger opens menu and focuses last enabled item.
        dispatchKey(trigger, 'ArrowUp');
        const reopenedLast = requireEl(host.querySelector<HTMLButtonElement>('[data-item="last"]'), 'reopened last');
        expect(document.activeElement).toBe(reopenedLast);

        // Tab closes menu and restores focus to trigger.
        dispatchKey(reopenedLast, 'Tab');
        expect(host.querySelector('[role="menu"]')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    it('respects restoreFocusOnClose=false', () => {
        const host = mount(createElement(DemoMenu, { restoreFocusOnClose: false }));
        const trigger = requireEl(host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]'), 'trigger');
        act(() => {
            trigger.focus();
        });
        dispatchKey(trigger, 'ArrowDown');
        const first = requireEl(host.querySelector<HTMLButtonElement>('[data-item="first"]'), 'first');
        expect(document.activeElement).toBe(first);

        dispatchKey(first, 'Escape');
        expect(host.querySelector('[role="menu"]')).toBeNull();
        expect(document.activeElement).not.toBe(trigger);
    });
});

describe('LatticeSectionFinder keyboard navigation & ARIA', () => {
    const sections: WallSection[] = [
        { key: 'sec-1', heading: 'First Section', entries: [{ index: 0, kind: 'song' }] },
        { key: 'sec-2', heading: 'Second Section', entries: [{ index: 1, kind: 'playlist' }] },
        { key: 'sec-3', heading: 'Third Section', entries: [{ index: 2, kind: 'mix' }] },
    ];

    it('wires aria-controls and aria-current, focuses current item on keyboard open, navigates arrows, and restores focus on Escape/Tab', () => {
        const onChoose = vi.fn();
        const host = mount(createElement(LatticeSectionFinder, {
            sections,
            current: 1,
            onChoose,
        }));

        const pill = requireEl(host.querySelector<HTMLButtonElement>('.lattice-sections-pill'), 'pill');
        expect(pill.getAttribute('aria-haspopup')).toBe('menu');
        expect(pill.getAttribute('aria-expanded')).toBe('false');
        expect(pill.getAttribute('aria-controls')).toBeNull();

        act(() => {
            pill.focus();
        });
        dispatchKey(pill, 'ArrowDown');

        const menu = requireEl(host.querySelector<HTMLDivElement>('.lattice-sections-list[role="menu"]'), 'section menu');
        expect(pill.getAttribute('aria-expanded')).toBe('true');
        expect(pill.getAttribute('aria-controls')).toBe(menu.id);

        const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'));
        expect(items).toHaveLength(3);
        expect(items[1]?.getAttribute('aria-current')).toBe('true');
        expect(items[0]?.getAttribute('aria-current')).toBeNull();
        expect(document.activeElement).toBe(items[1]);

        dispatchKey(items[1]!, 'ArrowDown');
        expect(document.activeElement).toBe(items[2]);
        dispatchKey(items[2]!, 'ArrowDown');
        expect(document.activeElement).toBe(items[0]);
        dispatchKey(items[0]!, 'End');
        expect(document.activeElement).toBe(items[2]);
        dispatchKey(items[2]!, 'Home');
        expect(document.activeElement).toBe(items[0]);

        // Escape closes and returns focus to pill.
        dispatchKey(items[0]!, 'Escape');
        expect(host.querySelector('.lattice-sections-list')).toBeNull();
        expect(document.activeElement).toBe(pill);

        // ArrowUp opens at last item; Tab closes and returns focus to pill.
        dispatchKey(pill, 'ArrowUp');
        const reopenedItems = Array.from(host.querySelectorAll<HTMLButtonElement>('.lattice-sections-list button[role="menuitem"]'));
        expect(document.activeElement).toBe(reopenedItems[2]);
        dispatchKey(reopenedItems[2]!, 'Tab');
        expect(host.querySelector('.lattice-sections-list')).toBeNull();
        expect(document.activeElement).toBe(pill);
    });

    it('preserves focus on .lattice-field when opened by pointer click', () => {
        const field = document.createElement('div');
        field.className = 'lattice-field';
        field.tabIndex = 0;
        document.body.appendChild(field);

        try {
            const host = mount(createElement(LatticeSectionFinder, {
                sections,
                current: 0,
                onChoose: vi.fn(),
            }));

            act(() => {
                field.focus();
            });
            expect(document.activeElement).toBe(field);

            const pill = requireEl(host.querySelector<HTMLButtonElement>('.lattice-sections-pill'), 'pill');
            // Real mouse click carries detail >= 1 and does not move focus away from .lattice-field.
            act(() => {
                pill.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
            });

            expect(host.querySelector('.lattice-sections-list')).not.toBeNull();
            expect(document.activeElement).toBe(field);

            // Escape closes the pointer-opened menu without stealing focus from .lattice-field.
            dispatchKey(field, 'Escape');
            expect(host.querySelector('.lattice-sections-list')).toBeNull();
            expect(document.activeElement).toBe(field);
        } finally {
            field.remove();
        }
    });
});

describe('ConsoleLogPanel FilterMenu keyboard navigation & portal focus management', () => {
    it('moves focus into portalled Level and Module menus, navigates All/None/MenuRow items, preserves focus on checkbox toggle, and isolates Escape', () => {
        setConsoleCaptureEnabled(true);
        recordMainProcessLines([
            { at: Date.now() - 2000, level: 'info', text: '[Audio] engine ready' },
            { at: Date.now() - 1000, level: 'warn', text: '[Lyrics] fallback timing' },
        ]);

        const hostEscapeSpy = vi.fn();
        window.addEventListener('keydown', hostEscapeSpy);

        try {
            const host = mount(createElement(ConsoleLogPanel, { isDaylight: false }));
            const triggers = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]'));
            expect(triggers).toHaveLength(2);
            const [levelTrigger, moduleTrigger] = triggers;

            // Open Level menu via keyboard click -> portal mounts to document.body and focuses first MenuRow.
            act(() => {
                levelTrigger!.focus();
                levelTrigger!.click();
            });

            const levelMenu = requireEl(document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="Level"]'), 'Level menu');
            expect(levelTrigger!.getAttribute('aria-expanded')).toBe('true');
            expect(levelTrigger!.getAttribute('aria-controls')).toBe(levelMenu.id);

            const levelRows = Array.from(levelMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]'));
            expect(levelRows).toHaveLength(5);
            expect(document.activeElement).toBe(levelRows[0]);
            expect(levelRows[0]!.getAttribute('aria-checked')).toBe('true');

            // Navigate to second item and toggle it: menu stays open and focus stays on that item.
            dispatchKey(levelRows[0]!, 'ArrowDown');
            expect(document.activeElement).toBe(levelRows[1]);
            act(() => {
                levelRows[1]!.click();
            });
            expect(document.body.querySelector('[role="menu"][aria-label="Level"]')).not.toBeNull();
            expect(levelRows[1]!.getAttribute('aria-checked')).toBe('false');
            expect(document.activeElement).toBe(levelRows[1]);

            // Escape closes Level menu, restores focus to levelTrigger, and does not reach outer window listener.
            hostEscapeSpy.mockClear();
            dispatchKey(levelRows[1]!, 'Escape');
            expect(document.body.querySelector('[role="menu"][aria-label="Level"]')).toBeNull();
            expect(document.activeElement).toBe(levelTrigger);
            expect(hostEscapeSpy).not.toHaveBeenCalled();

            // Open Module menu via ArrowDown -> traverses All, None (role="menuitem") and module MenuRows (role="menuitemcheckbox").
            act(() => {
                moduleTrigger!.focus();
            });
            dispatchKey(moduleTrigger!, 'ArrowDown');

            const moduleMenu = requireEl(document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="Module"]'), 'Module menu');
            expect(moduleTrigger!.getAttribute('aria-controls')).toBe(moduleMenu.id);

            const allBtn = requireEl(moduleMenu.querySelector<HTMLButtonElement>('[role="menuitem"]'), 'All button');
            const moduleItems = Array.from(moduleMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]'));
            expect(moduleItems.map(item => item.getAttribute('role'))).toEqual([
                'menuitem',
                'menuitem',
                'menuitemcheckbox',
                'menuitemcheckbox',
            ]);
            expect(document.activeElement).toBe(allBtn);

            dispatchKey(allBtn, 'ArrowDown');
            expect(document.activeElement).toBe(moduleItems[1]);
            dispatchKey(moduleItems[1]!, 'ArrowDown');
            expect(document.activeElement).toBe(moduleItems[2]);
            dispatchKey(moduleItems[2]!, 'End');
            expect(document.activeElement).toBe(moduleItems[3]);

            // Tab closes Module menu and returns focus to moduleTrigger.
            dispatchKey(moduleItems[3]!, 'Tab');
            expect(document.body.querySelector('[role="menu"][aria-label="Module"]')).toBeNull();
            expect(document.activeElement).toBe(moduleTrigger);
        } finally {
            window.removeEventListener('keydown', hostEscapeSpy);
        }
    });
});

describe('Explore Wall & Radio Wall focus ring CSS contracts', () => {
    it('gives .lattice-sections-list button:focus-visible a high-contrast 2px inset outline in dark and daylight themes', () => {
        const css = readFileSync(path.resolve(process.cwd(), 'src/components/app/lattice/LatticeSections.css'), 'utf8');
        const match = css.match(/\.lattice-sections-list button:focus-visible\s*\{([^}]+)\}/);
        expect(match).not.toBeNull();
        const block = match![1]!;
        expect(block).not.toContain('outline: none');
        expect(block).toContain('outline: 2px solid var(--lattice-poster-ink)');
        expect(block).toContain('outline-offset: -2px');

        // Default dark & daylight theme tokens from wall.css meet WCAG 2.2 SC 1.4.11 (>= 3:1).
        expect(getContrastRatio('#f7f4ee', '#222120')).toBeGreaterThanOrEqual(3.0);
        expect(getContrastRatio('#1c1917', '#ededeb')).toBeGreaterThanOrEqual(3.0);
    });

    it('restores dual-color inset focus ring on centered playing radio cards in RadioWall.css', () => {
        const css = readFileSync(path.resolve(process.cwd(), 'src/components/app/lattice/radio/RadioWall.css'), 'utf8');
        expect(css).not.toContain('.lattice-radio-card.is-now.is-focused:focus-visible .lattice-radio-face.is-front { box-shadow: none; }');
        expect(css).toContain('.lattice-root .lattice-radio .lattice-radio-card:focus-visible .lattice-radio-face.is-front');
        expect(css).toContain('inset 0 0 0 1px rgb(0 0 0 / 62%)');
        expect(css).toContain('inset 0 0 0 4px var(--text-primary, #fff)');
        expect(css).toContain('.lattice-root.is-daylight .lattice-radio .lattice-radio-card:focus-visible .lattice-radio-face.is-front');
    });
});
