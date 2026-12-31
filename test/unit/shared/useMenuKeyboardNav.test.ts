// @vitest-environment jsdom
import React, { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { useMenuKeyboardNav } from '../../../src/hooks/useMenuKeyboardNav';
import LatticeSectionFinder from '../../../src/components/app/lattice/LatticeSectionFinder';
import { ConsoleLogPanel } from '../../../src/components/shared/ConsoleLogPanel';
import type { WallSection } from '../../../src/components/app/lattice/wallLayout';
import * as consoleLogBuffer from '../../../src/utils/consoleLogBuffer';

// test/unit/shared/useMenuKeyboardNav.test.ts
// Verifies shared useMenuKeyboardNav behavior, LatticeSectionFinder & ConsoleLogPanel FilterMenu
// keyboard accessibility and ARIA contracts, and high-contrast focus ring CSS rules.

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal<typeof ReactI18next>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'en' },
        }),
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_SECTIONS: WallSection[] = [
    { key: 'sec-1', heading: 'First Section', kind: 'playlist', items: [], start: 0, count: 6 } as unknown as WallSection,
    { key: 'sec-2', heading: 'Second Section', kind: 'album', items: [], start: 6, count: 6 } as unknown as WallSection,
    { key: 'sec-3', heading: 'Third Section', kind: 'playlist', items: [], start: 12, count: 6 } as unknown as WallSection,
];

const dispatchKey = (target: EventTarget, key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
};

describe('useMenuKeyboardNav', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.body.replaceChildren();
        vi.restoreAllMocks();
    });

    const MenuHarness: React.FC<{ initialFocusSelector?: string }> = ({ initialFocusSelector }) => {
        const [isOpen, setIsOpen] = useState(false);
        const triggerRef = useRef<HTMLButtonElement>(null);
        const menuRef = useRef<HTMLDivElement>(null);

        const { menuKeyDown, triggerKeyDown } = useMenuKeyboardNav({
            isOpen,
            menuRef,
            triggerRef,
            onOpen: () => setIsOpen(true),
            onClose: () => setIsOpen(false),
            initialFocusSelector,
        });

        return React.createElement(
            'div',
            null,
            React.createElement(
                'button',
                {
                    ref: triggerRef,
                    type: 'button',
                    'data-testid': 'trigger',
                    'aria-haspopup': 'menu',
                    'aria-expanded': isOpen,
                    onClick: () => setIsOpen(open => !open),
                    onKeyDown: triggerKeyDown,
                },
                'Open Menu',
            ),
            isOpen
                ? React.createElement(
                    'div',
                    {
                        ref: menuRef,
                        role: 'menu',
                        'data-testid': 'menu',
                        onKeyDown: menuKeyDown,
                    },
                    React.createElement('button', { type: 'button', role: 'menuitem', 'data-testid': 'item-0' }, 'Item 0'),
                    React.createElement('button', { type: 'button', role: 'menuitem', disabled: true, 'data-testid': 'item-disabled' }, 'Disabled'),
                    React.createElement('button', { type: 'button', role: 'menuitem', 'aria-disabled': 'true', 'data-testid': 'item-aria-disabled' }, 'Aria Disabled'),
                    React.createElement('button', { type: 'button', role: 'menuitem', 'data-testid': 'item-1', className: 'is-current' }, 'Item 1'),
                    React.createElement('button', { type: 'button', role: 'menuitem', 'data-testid': 'item-2' }, 'Item 2'),
                )
                : null,
        );
    };

    it('opens via ArrowDown/ArrowUp, skips disabled items, wraps arrows, jumps Home/End, and restores focus on Escape/Tab', async () => {
        await act(async () => {
            root.render(React.createElement(MenuHarness, { initialFocusSelector: '.is-current' }));
        });

        const trigger = container.querySelector<HTMLButtonElement>('[data-testid="trigger"]')!;
        trigger.focus();

        // ArrowDown opens and focuses the initialFocusSelector match (.is-current -> item-1).
        await act(async () => {
            dispatchKey(trigger, 'ArrowDown');
        });
        const item0 = container.querySelector<HTMLButtonElement>('[data-testid="item-0"]')!;
        const item1 = container.querySelector<HTMLButtonElement>('[data-testid="item-1"]')!;
        const item2 = container.querySelector<HTMLButtonElement>('[data-testid="item-2"]')!;
        expect(document.activeElement).toBe(item1);

        // ArrowDown moves to item-2, then wraps to item-0, skipping disabled items.
        await act(async () => {
            dispatchKey(item1, 'ArrowDown');
        });
        expect(document.activeElement).toBe(item2);

        await act(async () => {
            dispatchKey(item2, 'ArrowDown');
        });
        expect(document.activeElement).toBe(item0);

        // ArrowDown from item-0 skips disabled & aria-disabled items to land on item-1.
        await act(async () => {
            dispatchKey(item0, 'ArrowDown');
        });
        expect(document.activeElement).toBe(item1);

        // ArrowUp from item-1 skips disabled items back to item-0, then wraps to item-2.
        await act(async () => {
            dispatchKey(item1, 'ArrowUp');
        });
        expect(document.activeElement).toBe(item0);

        await act(async () => {
            dispatchKey(item0, 'ArrowUp');
        });
        expect(document.activeElement).toBe(item2);

        // Home and End jump to first and last enabled items.
        await act(async () => {
            dispatchKey(item2, 'Home');
        });
        expect(document.activeElement).toBe(item0);

        await act(async () => {
            dispatchKey(item0, 'End');
        });
        expect(document.activeElement).toBe(item2);

        // Escape closes menu and restores focus to trigger.
        await act(async () => {
            dispatchKey(item2, 'Escape');
        });
        expect(container.querySelector('[data-testid="menu"]')).toBeNull();
        expect(document.activeElement).toBe(trigger);

        // ArrowUp on closed trigger opens and focuses last enabled item.
        await act(async () => {
            dispatchKey(trigger, 'ArrowUp');
        });
        const reopenedLast = container.querySelector<HTMLButtonElement>('[data-testid="item-2"]')!;
        expect(document.activeElement).toBe(reopenedLast);

        // Tab closes menu and restores focus to trigger.
        await act(async () => {
            dispatchKey(reopenedLast, 'Tab');
        });
        expect(container.querySelector('[data-testid="menu"]')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });
});

describe('LatticeSectionFinder keyboard navigation & focus preservation', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.body.replaceChildren();
        vi.restoreAllMocks();
    });

    it('opens via keyboard onto current section, navigates with arrows/Home/End, and restores focus on Escape/Tab', async () => {
        const onChoose = vi.fn();
        await act(async () => {
            root.render(React.createElement(LatticeSectionFinder, {
                sections: SAMPLE_SECTIONS,
                current: 1,
                onChoose,
            }));
        });

        const pill = container.querySelector<HTMLButtonElement>('button.lattice-sections-pill')!;
        expect(pill.getAttribute('aria-haspopup')).toBe('menu');
        expect(pill.getAttribute('aria-expanded')).toBe('false');

        pill.focus();
        await act(async () => {
            dispatchKey(pill, 'ArrowDown');
        });

        const menu = container.querySelector<HTMLDivElement>('.lattice-sections-list')!;
        expect(menu).not.toBeNull();
        expect(pill.getAttribute('aria-expanded')).toBe('true');
        expect(pill.getAttribute('aria-controls')).toBe(menu.id);
        expect(menu.id).toBeTruthy();

        const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'));
        expect(items).toHaveLength(3);
        expect(items[1].getAttribute('aria-current')).toBe('true');
        expect(items[0].getAttribute('aria-current')).toBeNull();
        expect(document.activeElement).toBe(items[1]);

        await act(async () => {
            dispatchKey(items[1], 'ArrowDown');
        });
        expect(document.activeElement).toBe(items[2]);

        await act(async () => {
            dispatchKey(items[2], 'Home');
        });
        expect(document.activeElement).toBe(items[0]);

        await act(async () => {
            dispatchKey(items[0], 'End');
        });
        expect(document.activeElement).toBe(items[2]);

        await act(async () => {
            dispatchKey(items[2], 'Escape');
        });
        expect(container.querySelector('.lattice-sections-list')).toBeNull();
        expect(document.activeElement).toBe(pill);
    });

    it('keeps focus on .lattice-field when opened with a mouse click (detail > 0)', async () => {
        const field = document.createElement('div');
        field.className = 'lattice-field';
        field.tabIndex = 0;
        document.body.appendChild(field);
        field.focus();

        await act(async () => {
            root.render(React.createElement(LatticeSectionFinder, {
                sections: SAMPLE_SECTIONS,
                current: 0,
                onChoose: vi.fn(),
            }));
        });

        const pill = container.querySelector<HTMLButtonElement>('button.lattice-sections-pill')!;
        await act(async () => {
            pill.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });

        expect(container.querySelector('.lattice-sections-list')).not.toBeNull();
        expect(document.activeElement).toBe(field);
    });
});

describe('ConsoleLogPanel FilterMenu keyboard navigation & ARIA semantics', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);

        vi.spyOn(consoleLogBuffer, 'isConsoleCaptureEnabled').mockReturnValue(true);
        vi.spyOn(consoleLogBuffer, 'subscribeToConsoleLog').mockReturnValue(() => undefined);
        vi.spyOn(consoleLogBuffer, 'getConsoleLogEntries').mockReturnValue([
            { id: 1, at: Date.now(), level: 'info', scope: 'Audio', text: '[Audio] ready' },
            { id: 2, at: Date.now(), level: 'error', scope: 'Network', text: '[Network] timeout' },
        ]);
    });

    afterEach(async () => {
        await act(async () => {
            root.unmount();
        });
        container.remove();
        document.body.replaceChildren();
        vi.restoreAllMocks();
    });

    it('moves focus into portalled Level and Module menus, exposes menuitemcheckbox/menuitem roles, and isolates Escape', async () => {
        const hostEscapeSpy = vi.fn();
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') hostEscapeSpy();
        });

        await act(async () => {
            root.render(React.createElement(ConsoleLogPanel, { isDaylight: false }));
        });

        const menuTriggers = Array.from(container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]'));
        expect(menuTriggers).toHaveLength(2);
        const [levelTrigger, moduleTrigger] = menuTriggers;

        // Open Module filter menu via keyboard ArrowDown.
        moduleTrigger.focus();
        await act(async () => {
            dispatchKey(moduleTrigger, 'ArrowDown');
        });

        const moduleMenu = document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="Module"]')!;
        expect(moduleMenu).not.toBeNull();
        expect(moduleTrigger.getAttribute('aria-expanded')).toBe('true');
        expect(moduleTrigger.getAttribute('aria-controls')).toBe(moduleMenu.id);

        const allBtn = moduleMenu.querySelector<HTMLButtonElement>('button[role="menuitem"]')!;
        const menuItems = Array.from(moduleMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemcheckbox"]'));
        expect(menuItems.length).toBeGreaterThanOrEqual(4); // All, None, Audio, Network
        expect(document.activeElement).toBe(allBtn);
        expect(allBtn.textContent).toBe('All');

        // Navigate with ArrowDown across All -> None -> first checkbox row.
        await act(async () => {
            dispatchKey(allBtn, 'ArrowDown');
        });
        expect(document.activeElement).toBe(menuItems[1]);
        expect(menuItems[1].getAttribute('role')).toBe('menuitem');
        expect(menuItems[1].textContent).toBe('None');

        await act(async () => {
            dispatchKey(menuItems[1], 'ArrowDown');
        });
        const firstCheckbox = menuItems[2];
        expect(document.activeElement).toBe(firstCheckbox);
        expect(firstCheckbox.getAttribute('role')).toBe('menuitemcheckbox');
        expect(firstCheckbox.getAttribute('aria-checked')).toBe('true');

        // Toggling a menuitemcheckbox keeps the multi-select menu open and flips aria-checked.
        await act(async () => {
            firstCheckbox.click();
        });
        expect(document.body.querySelector('[role="menu"][aria-label="Module"]')).not.toBeNull();
        expect(firstCheckbox.getAttribute('aria-checked')).toBe('false');

        // Escape closes only the filter menu, does NOT reach host document listener, and restores focus to trigger.
        await act(async () => {
            dispatchKey(firstCheckbox, 'Escape');
        });
        expect(document.body.querySelector('[role="menu"][aria-label="Module"]')).toBeNull();
        expect(document.activeElement).toBe(moduleTrigger);
        expect(hostEscapeSpy).not.toHaveBeenCalled();

        // Open Level menu via click and verify Tab closes and restores focus to Level trigger.
        await act(async () => {
            levelTrigger.click();
        });
        const levelMenu = document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="Level"]')!;
        expect(levelMenu).not.toBeNull();
        const levelItems = Array.from(levelMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]'));
        expect(levelItems).toHaveLength(5);
        expect(document.activeElement).toBe(levelItems[0]);

        await act(async () => {
            dispatchKey(levelItems[0], 'Tab');
        });
        expect(document.body.querySelector('[role="menu"][aria-label="Level"]')).toBeNull();
        expect(document.activeElement).toBe(levelTrigger);
    });
});

describe('Lattice high-contrast focus ring CSS contracts', () => {
    it('defines an inset 2px focus-visible outline on .lattice-sections-list buttons without outline: none', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/app/lattice/LatticeSections.css'), 'utf8');
        const match = css.match(/\.lattice-sections-list\s+button:focus-visible\s*\{([^}]*)\}/s);
        expect(match).not.toBeNull();
        const rule = match?.[1] ?? '';
        expect(rule).toContain('outline: 2px solid var(--lattice-poster-ink);');
        expect(rule).toContain('outline-offset: -2px;');
        expect(rule).not.toContain('outline: none');
    });

    it('preserves the dual-color inset focus ring on the centered now-playing RadioWall card', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/components/app/lattice/radio/RadioWall.css'), 'utf8');
        expect(css).toContain('.lattice-radio-card:focus-visible .lattice-radio-face');
        expect(css).not.toMatch(/\.lattice-radio-card\.is-now\.is-focused:focus-visible\s+\.lattice-radio-face\.is-front\s*\{\s*box-shadow:\s*none;/);
    });
});
