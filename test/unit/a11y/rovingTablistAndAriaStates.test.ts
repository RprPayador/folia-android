// @vitest-environment jsdom
import { act, createElement, useState, type FC, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ListMusic, Info } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRovingTablist } from '../../../src/hooks/useRovingTablist';
import { Segments } from '../../../src/components/panelTab/shell/Segments';
import { TabDock } from '../../../src/components/panelTab/shell/TabDock';
import { Tabs } from '../../../src/components/modal/settings/kit/Tabs';
import VolumeRow from '../../../src/components/panelTab/controls/VolumeRow';
import { GridLocateButton } from '../../../src/components/app/playing-song-locator/GridLocateButton';
import {
    resolvePlayerControlSlot,
    type PlayerControlSlotActionId,
    type PlayerControlSlotContext,
} from '../../../src/components/floating-player/playerControlSlotActions';
import { PLAYER_CONTROL_SLOT_ACTION_IDS } from '../../../src/types/playerControlSlots';
import PlayerControlSlotButton from '../../../src/components/floating-player/PlayerControlSlotButton';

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

if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
        observe(): void { /* noop */ }
        unobserve(): void { /* noop */ }
        disconnect(): void { /* noop */ }
    };
}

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

const requireEl = <T extends Element>(el: T | null | undefined, label: string): T => {
    if (!el) {
        throw new Error(`Expected element not found: ${label}`);
    }
    return el;
};

afterEach(() => {
    unmountCurrent();
});

describe('useRovingTablist', () => {
    const DemoTablist: FC<{
        orientation?: 'horizontal' | 'vertical';
        initialId?: string;
        onOuterKeyDown?: (event: ReactKeyboardEvent) => void;
    }> = ({ orientation = 'horizontal', initialId = 'a', onOuterKeyDown }) => {
        const [active, setActive] = useState(initialId);
        const tabs = [
            { id: 'a', label: 'Tab A' },
            { id: 'b', label: 'Tab B', disabled: true },
            { id: 'c', label: 'Tab C' },
            { id: 'd', label: 'Tab D' },
        ];
        const { tablistProps, getTabProps, getPanelProps } = useRovingTablist({
            tabs,
            activeId: active,
            onSelect: setActive,
            orientation,
        });

        return createElement(
            'div',
            { onKeyDown: onOuterKeyDown },
            createElement(
                'div',
                { ...tablistProps, 'aria-label': 'Demo tabs' },
                ...tabs.map(tab =>
                    createElement(
                        'button',
                        {
                            key: tab.id,
                            type: 'button',
                            disabled: tab.disabled,
                            onClick: () => setActive(tab.id),
                            ...getTabProps(tab.id),
                        },
                        tab.label,
                    ),
                ),
            ),
            createElement('div', { ...getPanelProps(active) }, `Panel ${active}`),
        );
    };

    it('implements horizontal ArrowLeft/ArrowRight wrap-around, skips disabled tabs, supports Home/End, and stops propagation', () => {
        const outerKeyDown = vi.fn();
        const el = mount(createElement(DemoTablist, { onOuterKeyDown: outerKeyDown }));
        const tabA = requireEl(el.querySelector<HTMLButtonElement>('[role="tab"]:nth-of-type(1)'), 'tabA');
        const tabB = requireEl(el.querySelector<HTMLButtonElement>('[role="tab"]:nth-of-type(2)'), 'tabB');
        const tabC = requireEl(el.querySelector<HTMLButtonElement>('[role="tab"]:nth-of-type(3)'), 'tabC');
        const tabD = requireEl(el.querySelector<HTMLButtonElement>('[role="tab"]:nth-of-type(4)'), 'tabD');

        expect(tabA.tabIndex).toBe(0);
        expect(tabB.tabIndex).toBe(-1);
        expect(tabC.tabIndex).toBe(-1);
        expect(tabD.tabIndex).toBe(-1);

        const initialPanel = requireEl(el.querySelector<HTMLElement>('[role="tabpanel"]'), 'initialPanel');
        expect(tabA.getAttribute('aria-controls')).toBe(initialPanel.id);
        expect(initialPanel.getAttribute('aria-labelledby')).toBe(tabA.id);

        act(() => {
            tabA.focus();
            tabA.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabC);
        expect(tabC.getAttribute('aria-selected')).toBe('true');
        expect(tabC.tabIndex).toBe(0);
        expect(tabA.tabIndex).toBe(-1);
        expect(outerKeyDown).not.toHaveBeenCalled();

        act(() => {
            tabC.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabD);
        expect(tabD.getAttribute('aria-selected')).toBe('true');

        // Wrap around from last to first
        act(() => {
            tabD.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabA);
        expect(tabA.getAttribute('aria-selected')).toBe('true');

        // Wrap around backwards from first to last
        act(() => {
            tabA.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabD);
        expect(tabD.getAttribute('aria-selected')).toBe('true');

        act(() => {
            tabD.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabA);
        expect(tabA.getAttribute('aria-selected')).toBe('true');
    });

    it('supports vertical orientation with ArrowDown/ArrowUp', () => {
        const el = mount(createElement(DemoTablist, { orientation: 'vertical' }));
        const tablist = requireEl(el.querySelector<HTMLElement>('[role="tablist"]'), 'tablist');
        expect(tablist.getAttribute('aria-orientation')).toBe('vertical');

        const tabA = requireEl(el.querySelector<HTMLButtonElement>('[role="tab"]:nth-of-type(1)'), 'tabA');
        const tabC = requireEl(el.querySelector<HTMLButtonElement>('[role="tab"]:nth-of-type(3)'), 'tabC');
        const tabD = requireEl(el.querySelector<HTMLButtonElement>('[role="tab"]:nth-of-type(4)'), 'tabD');

        act(() => {
            tabA.focus();
            tabA.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabC);
        expect(tabC.getAttribute('aria-selected')).toBe('true');

        act(() => {
            tabC.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabA);

        act(() => {
            tabA.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabD);
    });
});

describe('Segments, TabDock, and Settings Kit Tabs semantics', () => {
    it('keeps Segments as role="group" + aria-pressed by default and upgrades to tablist when mode="tablist"', () => {
        const onChange = vi.fn();
        const el = mount(
            createElement(
                'div',
                null,
                createElement(Segments, {
                    options: [
                        { value: 'one', label: 'One' },
                        { value: 'two', label: 'Two' },
                    ],
                    value: 'one',
                    onChange,
                }),
                createElement(TabDock, {
                    tabs: [
                        { id: 'queue', label: 'Queue', icon: ListMusic },
                        { id: 'info', label: 'Info', icon: Info },
                    ],
                    currentTab: 'queue',
                    onTabChange: onChange,
                    ariaLabel: 'Player panel tabs',
                    idPrefix: 'player-panel',
                }),
            ),
        );

        const group = requireEl(el.querySelector('[role="group"]'), 'group');
        const groupBtns = group.querySelectorAll('button');
        expect(groupBtns[0]?.getAttribute('aria-pressed')).toBe('true');
        expect(groupBtns[1]?.getAttribute('aria-pressed')).toBe('false');

        const tablist = requireEl(el.querySelector('[role="tablist"]'), 'tablist');
        expect(tablist.getAttribute('aria-label')).toBe('Player panel tabs');
        const tabs = tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]');
        expect(tabs).toHaveLength(2);
        expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
        expect(tabs[0]?.getAttribute('aria-controls')).toBe('player-panel-panel-queue');
        expect(tabs[0]?.tabIndex).toBe(0);
        expect(tabs[1]?.tabIndex).toBe(-1);

        act(() => {
            tabs[0]?.focus();
            tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        });
        expect(onChange).toHaveBeenCalledWith('info');
    });

    it('renders Tabs with roving tablist + non-color alert icon in tabs mode and preserves aria-current in contents mode', () => {
        const onSelect = vi.fn();
        const el = mount(
            createElement(
                'div',
                null,
                createElement(Tabs, {
                    activeId: 'general',
                    onSelect,
                    label: 'Settings sections',
                    idPrefix: 'settings-tabs',
                    tabs: [
                        { id: 'general', label: 'General' },
                        { id: 'updates', label: 'Updates', dot: true },
                    ],
                }),
                createElement(Tabs, {
                    contents: true,
                    activeId: 'intro',
                    onSelect,
                    label: 'Table of contents',
                    tabs: [
                        { id: 'intro', label: 'Intro' },
                        { id: 'shortcuts', label: 'Shortcuts' },
                    ],
                }),
            ),
        );

        const tablist = requireEl(el.querySelector('[role="tablist"]'), 'tablist');
        const tabs = tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]');
        expect(tabs).toHaveLength(2);
        expect(tabs[0]?.id).toBe('settings-tabs-tab-general');
        expect(tabs[0]?.getAttribute('aria-controls')).toBe('settings-tabs-panel-general');
        expect(tabs[1]?.querySelector('svg')).not.toBeNull();
        expect(tabs[1]?.querySelector('.sr-only')?.textContent?.trim()).toBe('a11y.tabNeedsAttention');

        act(() => {
            tabs[0]?.focus();
            tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        });
        expect(onSelect).toHaveBeenCalledWith('updates');

        const contentsStrip = requireEl(el.querySelector('[aria-label="Table of contents"]'), 'contentsStrip');
        expect(contentsStrip.getAttribute('role')).toBeNull();
        expect(contentsStrip.querySelector('[role="tab"]')).toBeNull();
        const currentBtn = contentsStrip.querySelector('button[aria-current="true"]');
        expect(currentBtn?.textContent).toContain('Intro');
    });
});

describe('Toggle ARIA states and non-color indicators', () => {
    const makeSlotContext = (overrides?: Partial<PlayerControlSlotContext>): PlayerControlSlotContext => ({
        loopMode: 'all',
        onToggleLoop: vi.fn(),
        onPrev: vi.fn(),
        onNext: vi.fn(),
        canPrev: true,
        canNext: true,
        onShuffle: vi.fn(),
        canShuffle: true,
        onLike: vi.fn(),
        isLiked: true,
        likeDisabled: false,
        onToggleTimeline: vi.fn(),
        hasLyrics: true,
        invokeCommandById: vi.fn(),
        canInvokeCommandById: () => true,
        ...overrides,
    });

    it('marks only loop and like player control slots as toggles with aria-pressed', () => {
        const ctx = makeSlotContext();
        const toggleActions = new Set<PlayerControlSlotActionId>(['loop', 'like']);

        for (const actionId of PLAYER_CONTROL_SLOT_ACTION_IDS) {
            const resolved = resolvePlayerControlSlot(actionId, ctx);
            const expectedToggle = toggleActions.has(actionId);
            expect(resolved.isToggle).toBe(expectedToggle);
            const el = mount(
                createElement(PlayerControlSlotButton, {
                    actionId,
                    context: ctx,
                    primaryColor: '#ffffff',
                }),
            );
            const btn = requireEl(el.querySelector('button'), `slot button ${actionId}`);
            expect(btn.getAttribute('aria-pressed')).toBe(expectedToggle ? String(resolved.active) : null);
            unmountCurrent();
        }
    });

    it('exposes aria-pressed and dynamic mute/unmute label on VolumeRow', () => {
        const el = mount(
            createElement(VolumeRow, {
                volume: 0,
                isMuted: true,
                onVolumePreview: vi.fn(),
                onVolumeChange: vi.fn(),
                onToggleMute: vi.fn(),
            }),
        );
        const btn = requireEl(el.querySelector('button'), 'VolumeRow mute button');
        expect(btn.getAttribute('aria-pressed')).toBe('true');
        expect(btn.getAttribute('aria-label')).toBe('a11y.unmute');
    });

    it('exposes aria-pressed, state-aware label, and ring+dot shape cue on GridLocateButton', () => {
        const el = mount(
            createElement(
                'div',
                null,
                createElement(GridLocateButton, {
                    isHere: true,
                    isSeeking: false,
                    accentColor: '#34d399',
                    title: 'Locate playing song',
                    onLocate: vi.fn(),
                    isDaylight: false,
                }),
                createElement(GridLocateButton, {
                    isHere: false,
                    isSeeking: false,
                    accentColor: '#34d399',
                    title: 'Locate playing song',
                    onLocate: vi.fn(),
                    isDaylight: false,
                }),
            ),
        );
        const [activeBtn, inactiveBtn] = Array.from(el.querySelectorAll('button'));
        expect(activeBtn?.getAttribute('aria-pressed')).toBe('true');
        expect(activeBtn?.getAttribute('aria-label')).toContain('a11y.playingSongInCurrentView');
        expect(activeBtn?.className).toContain('ring-2');
        expect(activeBtn?.querySelector('span[aria-hidden="true"]')).not.toBeNull();

        expect(inactiveBtn?.getAttribute('aria-pressed')).toBe('false');
        expect(inactiveBtn?.getAttribute('aria-label')).toBe('Locate playing song');
        expect(inactiveBtn?.className).not.toContain('ring-2');
    });
});
