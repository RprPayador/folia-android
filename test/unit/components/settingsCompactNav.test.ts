// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Palette, SlidersHorizontal, Volume2 } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsNavGroup, SettingsSectionId } from '../../../src/components/modal/settings/navigation/settingsNavModel';

// test/unit/components/settingsCompactNav.test.ts
// Real jsdom rendering & accessibility tests for SettingsCompactNav:
// top bar DOM order, close callback, drawer open/focus flow, single search field,
// Tab/Shift+Tab focus trap, and focus restoration to menu toggle on Escape / backdrop / selection.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type * as ReactI18next from 'react-i18next';
import type * as FramerMotion from 'framer-motion';

vi.mock('react-i18next', async importOriginal => {
    const actual = await importOriginal<typeof ReactI18next>();
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
        }),
    };
});

vi.mock('framer-motion', async importOriginal => {
    const actual = await importOriginal<typeof FramerMotion>();
    const MotionDiv = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
        function MockMotionDiv(props, ref) {
            const { children, ...rest } = props;
            const domProps: React.HTMLAttributes<HTMLDivElement> & { [key: string]: unknown } = {};
            for (const [key, value] of Object.entries(rest)) {
                if (key === 'initial' || key === 'animate' || key === 'exit' || key === 'transition') {
                    continue;
                }
                domProps[key] = value;
            }
            return React.createElement('div', { ...domProps, ref }, children);
        },
    );
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            ...actual.motion,
            div: MotionDiv,
        },
    };
});

import { SettingsCompactNav } from '../../../src/components/modal/settings/navigation/SettingsCompactNav';

const SAMPLE_GROUPS: SettingsNavGroup[] = [
    {
        id: 'interface',
        label: 'Interface',
        items: [
            { id: 'appearance', icon: Palette, label: 'Appearance' },
            { id: 'player', icon: SlidersHorizontal, label: 'Player' },
        ],
    },
    {
        id: 'audio',
        label: 'Audio',
        items: [
            { id: 'playback', icon: Volume2, label: 'Playback' },
        ],
    },
];

describe('SettingsCompactNav runtime DOM and focus management', () => {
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

    const mountNav = async (overrides: {
        activeId?: SettingsSectionId | 'help' | null;
        onSelectSection?: (sectionId: SettingsSectionId) => void;
        onSelectHelp?: () => void;
        onClose?: () => void;
    } = {}) => {
        const onSelectSection = overrides.onSelectSection ?? vi.fn();
        const onSelectHelp = overrides.onSelectHelp ?? vi.fn();
        const onQueryChange = vi.fn();
        const onSubmitQuery = vi.fn();
        const onClose = overrides.onClose ?? vi.fn();

        await act(async () => {
            root.render(React.createElement(SettingsCompactNav, {
                groups: SAMPLE_GROUPS,
                activeId: overrides.activeId ?? 'appearance',
                onSelectSection,
                onSelectHelp,
                query: '',
                onQueryChange,
                onSubmitQuery,
                isDaylight: false,
                onClose,
                closeLabel: 'Close settings',
            }));
        });

        return { onSelectSection, onSelectHelp, onClose };
    };

    it('renders menu toggle, search input, and close button in exact DOM order and fires onClose', async () => {
        const { onClose } = await mountNav();

        const menuBtn = container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-toggle"]');
        const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]');
        const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="settings-close"]');

        expect(menuBtn).not.toBeNull();
        expect(searchInput).not.toBeNull();
        expect(closeBtn).not.toBeNull();
        expect(menuBtn?.getAttribute('aria-expanded')).toBe('false');
        expect(container.querySelector('[data-testid="settings-nav-drawer"]')).toBeNull();

        if (!menuBtn || !searchInput || !closeBtn) {
            throw new Error('Expected top bar controls to be mounted');
        }
        expect(Boolean(menuBtn.compareDocumentPosition(searchInput) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
        expect(Boolean(searchInput.compareDocumentPosition(closeBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

        await act(async () => {
            closeBtn.click();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('opens drawer with aria-expanded=true, focuses first category, renders no duplicate search field, and traps Tab/Shift+Tab', async () => {
        await mountNav();

        const menuBtn = container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-toggle"]');
        await act(async () => {
            menuBtn?.click();
        });

        expect(menuBtn?.getAttribute('aria-expanded')).toBe('true');
        const drawer = container.querySelector<HTMLDivElement>('[data-testid="settings-nav-drawer"]');
        expect(drawer).not.toBeNull();
        expect(drawer?.getAttribute('role')).toBe('dialog');
        expect(drawer?.getAttribute('aria-modal')).toBe('true');

        // Drawer SideList must not render a second search field (top bar owns the only search box).
        expect(drawer?.querySelectorAll('input[type="search"]')).toHaveLength(0);
        expect(container.querySelectorAll('input[type="search"]')).toHaveLength(1);

        const navButtons = Array.from(drawer?.querySelectorAll<HTMLButtonElement>('nav button') ?? []);
        expect(navButtons.length).toBe(4);
        const firstBtn = navButtons[0];
        const lastBtn = navButtons[navButtons.length - 1];

        // Opening auto-focuses the first category button.
        expect(document.activeElement).toBe(firstBtn);

        // Shift+Tab from first wraps to last button (Help) inside the drawer.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(lastBtn);

        // Tab from last wraps back to first category button without escaping drawer.
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(firstBtn);
    });

    it('closes drawer and restores focus to menu button on Escape, backdrop click, and category/help selection', async () => {
        const { onSelectSection, onSelectHelp } = await mountNav();
        const menuBtn = container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-toggle"]');

        // 1. Escape closes drawer and restores focus to menuRef.
        await act(async () => {
            menuBtn?.click();
        });
        expect(container.querySelector('[data-testid="settings-nav-drawer"]')).not.toBeNull();

        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(container.querySelector('[data-testid="settings-nav-drawer"]')).toBeNull();
        expect(menuBtn?.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(menuBtn);

        // 2. Backdrop click closes drawer and restores focus to menuRef.
        await act(async () => {
            menuBtn?.click();
        });
        const backdrop = container.querySelector<HTMLDivElement>('[role="presentation"]');
        expect(backdrop).not.toBeNull();
        await act(async () => {
            backdrop?.click();
        });
        expect(container.querySelector('[data-testid="settings-nav-drawer"]')).toBeNull();
        expect(document.activeElement).toBe(menuBtn);

        // 3. Selecting a category calls onSelectSection, closes drawer, and restores focus to menuRef.
        await act(async () => {
            menuBtn?.click();
        });
        const playbackBtn = container.querySelector<HTMLButtonElement>('[data-settings-nav="playback"]');
        expect(playbackBtn).not.toBeNull();
        await act(async () => {
            playbackBtn?.click();
        });
        expect(onSelectSection).toHaveBeenCalledWith('playback');
        expect(container.querySelector('[data-testid="settings-nav-drawer"]')).toBeNull();
        expect(document.activeElement).toBe(menuBtn);

        // 4. Selecting Help calls onSelectHelp, closes drawer, and restores focus to menuRef.
        await act(async () => {
            menuBtn?.click();
        });
        const helpBtn = container.querySelector<HTMLButtonElement>('[data-settings-nav="help"]');
        expect(helpBtn).not.toBeNull();
        await act(async () => {
            helpBtn?.click();
        });
        expect(onSelectHelp).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[data-testid="settings-nav-drawer"]')).toBeNull();
        expect(document.activeElement).toBe(menuBtn);
    });
});
