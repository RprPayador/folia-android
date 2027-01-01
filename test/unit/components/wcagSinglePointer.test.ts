// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Command, List, Search } from 'lucide-react';
import { SlideActionButton } from '@/components/shared/SlideActionButton';
import PanelHandle from '@/components/panelTab/shell/PanelHandle';
import { OrderList } from '@/components/modal/settings/kit/OrderList';
import { Row } from '@/components/modal/settings/kit/Row';
import PlayerControlLayoutEditor from '@/components/modal/settings/pages/player/PlayerControlLayoutEditor';
import { WallToolsQueueRow, type QueueIslandRowActions, type QueueIslandRowProps } from '@/components/wall/WallToolsQueueRow';
import { useBottomDockStore } from '@/stores/useBottomDockStore';
import { usePlayerChromeSettingsStore } from '@/stores/usePlayerChromeSettingsStore';
import type { SongResult, Theme } from '@/types';

// test/unit/components/wcagSinglePointer.test.ts
// 校验 WCAG 2.2 SC 1.4.10（窄视口无裁切）与 SC 2.5.7（单指针点击替代方案）在共享滑块按钮、
// OrderList、PlayerControlLayoutEditor 与 WallToolsQueueRow 上的行为。

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement | null = null;
let root: Root | null = null;

const mount = (element: React.ReactElement): HTMLDivElement => {
    container = document.createElement('div');
    container.className = 'st-window';
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
        root!.render(element);
    });
    return container;
};

afterEach(() => {
    if (root) {
        act(() => {
            root!.unmount();
        });
        root = null;
    }
    if (container) {
        container.remove();
        container = null;
    }
    vi.restoreAllMocks();
});

describe('SlideActionButton WCAG reflow & single-pointer alternative', () => {
    it('does not shift half off-screen by default and exposes a clickable secondary button when not docked', () => {
        const onActivate = vi.fn();
        const onSlide = vi.fn();
        const host = mount(React.createElement(SlideActionButton, {
            icon: List,
            title: 'Open list',
            onActivate,
            slideIcon: Search,
            slideTitle: 'Open filter',
            onSlide,
            isDaylight: false,
            accentColor: '#ff5500',
        }));

        const wrapper = host.firstElementChild as HTMLElement;
        expect(wrapper.className).not.toContain('translate-x-1/2');
        expect(wrapper.className).toContain('translate-x-0');

        const secondary = host.querySelector<HTMLButtonElement>('button[data-slide-action-secondary]');
        expect(secondary).not.toBeNull();
        expect(secondary?.getAttribute('aria-label')).toBe('Open filter');

        act(() => {
            secondary!.click();
        });
        expect(onSlide).toHaveBeenCalledTimes(1);
        expect(onActivate).not.toHaveBeenCalled();

        const primary = host.querySelector<HTMLButtonElement>('button[aria-label="Open list"]');
        expect(primary).not.toBeNull();
        act(() => {
            primary!.click();
        });
        expect(onActivate).toHaveBeenCalledTimes(1);
    });

    it('omits the secondary button when docked', () => {
        const host = mount(React.createElement(SlideActionButton, {
            icon: List,
            title: 'Wall tools',
            onActivate: vi.fn(),
            slideIcon: Command,
            slideTitle: 'Command palette',
            onSlide: vi.fn(),
            isDaylight: true,
            accentColor: '#3366ff',
            docked: true,
        }));

        expect(host.querySelector('button[data-slide-action-secondary]')).toBeNull();
    });
});

describe('OrderList single-pointer stepper controls', () => {
    it('renders boundary-disabled prev/next buttons and reorders on click', () => {
        const onChange = vi.fn();
        const host = mount(React.createElement(OrderList, {
            items: [
                { id: 'lrc', label: 'LRC' },
                { id: 'yrc', label: 'YRC' },
                { id: 'ttml', label: 'TTML' },
            ],
            onChange,
        }));

        const chips = Array.from(host.querySelectorAll<HTMLElement>('[data-order-item]'));
        expect(chips).toHaveLength(3);

        const firstPrev = chips[0].querySelector<HTMLButtonElement>('button[data-order-move="prev"]')!;
        const firstNext = chips[0].querySelector<HTMLButtonElement>('button[data-order-move="next"]')!;
        const lastPrev = chips[2].querySelector<HTMLButtonElement>('button[data-order-move="prev"]')!;
        const lastNext = chips[2].querySelector<HTMLButtonElement>('button[data-order-move="next"]')!;

        expect(firstPrev.disabled).toBe(true);
        expect(firstNext.disabled).toBe(false);
        expect(lastPrev.disabled).toBe(false);
        expect(lastNext.disabled).toBe(true);
        expect(firstNext.getAttribute('aria-label')).toContain('LRC');

        for (const btn of [firstPrev, firstNext, lastPrev, lastNext]) {
            expect(btn.className).toContain('h-6');
            expect(btn.className).toContain('w-6');
            expect(btn.className).toContain('min-h-6');
            expect(btn.className).toContain('min-w-6');
        }

        act(() => {
            firstNext.click();
        });
        expect(onChange).toHaveBeenCalledWith(['yrc', 'lrc', 'ttml']);
    });
});

describe('Settings Row desktop target size and isLink stacking', () => {
    it('renders 24x24px .st-info-btn with wrap vertical gap and isolates clicks from isLink row onClick', () => {
        const onRowClick = vi.fn();
        const host = mount(React.createElement(Row, {
            label: 'Linked setting',
            note: 'Extra explanation',
            onClick: onRowClick,
        }));

        const row = host.querySelector<HTMLElement>('.st-row')!;
        expect(row.className).toContain('gap-y-2');

        const infoBtn = host.querySelector<HTMLButtonElement>('.st-info-btn')!;
        expect(infoBtn.className).toContain('h-6');
        expect(infoBtn.className).toContain('w-6');
        expect(infoBtn.className).toContain('min-h-6');
        expect(infoBtn.className).toContain('min-w-6');
        expect(infoBtn.className).toContain('relative');
        expect(infoBtn.className).toContain('z-[1]');
        expect(infoBtn.className).toContain('-my-0.5');
        expect(infoBtn.getAttribute('aria-expanded')).toBe('false');

        act(() => {
            infoBtn.click();
        });
        expect(infoBtn.getAttribute('aria-expanded')).toBe('true');
        expect(onRowClick).not.toHaveBeenCalled();
    });
});

describe('PlayerControlLayoutEditor single-pointer island menu', () => {
    it('opens a menu on island tile click to move left, move right, or remove', () => {
        usePlayerChromeSettingsStore.getState().handleSetPlayerControlLayout({
            primary: 'loop',
            secondary: 'lyrics-timeline',
            island: ['volume', 'like', 'shuffle'],
        });

        const host = mount(React.createElement(PlayerControlLayoutEditor));
        const firstTile = host.querySelector<HTMLButtonElement>('[data-control-tile="volume"]')!;
        expect(firstTile.getAttribute('aria-haspopup')).toBe('menu');
        expect(firstTile.getAttribute('aria-expanded')).toBe('false');

        act(() => {
            firstTile.click();
        });
        expect(firstTile.getAttribute('aria-expanded')).toBe('true');

        const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
        expect(menu).not.toBeNull();
        const items = Array.from(menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        expect(items).toHaveLength(3);
        expect(items[0].disabled).toBe(true);
        expect(items[1].disabled).toBe(false);
        expect(items[2].disabled).toBe(false);

        act(() => {
            items[1].click();
        });
        expect(usePlayerChromeSettingsStore.getState().playerCapsuleIsland).toEqual(['like', 'volume', 'shuffle']);

        const movedTile = host.querySelector<HTMLButtonElement>('[data-control-tile="volume"]')!;
        act(() => {
            movedTile.click();
        });
        const menuAfterMove = document.body.querySelector<HTMLElement>('[role="menu"]')!;
        const itemsAfterMove = Array.from(menuAfterMove.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        expect(itemsAfterMove[0].disabled).toBe(false);
        expect(itemsAfterMove[1].disabled).toBe(false);
        act(() => {
            itemsAfterMove[2].click();
        });
        expect(usePlayerChromeSettingsStore.getState().playerCapsuleIsland).toEqual(['like', 'shuffle']);
    });
});

describe('WallToolsQueueRow single-pointer move-up / move-down actions', () => {
    const songs: SongResult[] = [
        { id: 1, name: 'First', artists: [{ id: 1, name: 'A' }], album: { id: 1, name: 'Alb' }, durationMs: 1000 },
        { id: 2, name: 'Second', artists: [{ id: 2, name: 'B' }], album: { id: 2, name: 'Alb' }, durationMs: 1000 },
        { id: 3, name: 'Third', artists: [{ id: 3, name: 'C' }], album: { id: 3, name: 'Alb' }, durationMs: 1000 },
    ];

    const baseLabels: QueueIslandRowProps['labels'] = {
        unavailable: 'Unavailable',
        video: 'Video',
        moveUp: 'Move up',
        moveDown: 'Move down',
        playNext: 'Play next',
        moveToEnd: 'Move to end',
        remove: 'Remove',
        dragHandle: 'Drag to reorder',
    };

    const makeActions = (): QueueIslandRowActions => ({
        play: vi.fn(),
        playNext: vi.fn(),
        moveUp: vi.fn(),
        moveDown: vi.fn(),
        moveToEnd: vi.fn(),
        remove: vi.fn(),
        keyDown: vi.fn(),
        beginDrag: vi.fn(),
    });

    it('renders move-up and move-down with boundary disabled states and invokes callbacks', () => {
        const actions = makeActions();
        const host = mount(React.createElement(WallToolsQueueRow, {
            index: 0,
            style: {},
            ariaAttributes: { 'aria-posinset': 1, 'aria-setsize': 3, role: 'listitem' },
            playQueue: songs,
            matches: null,
            currentSongKey: null,
            playingSongKey: null,
            readOnly: false,
            drag: null,
            actions,
            labels: baseLabels,
        }));

        const up = host.querySelector<HTMLButtonElement>('[data-queue-row-action="move-up"]')!;
        const down = host.querySelector<HTMLButtonElement>('[data-queue-row-action="move-down"]')!;
        expect(up.disabled).toBe(true);
        expect(down.disabled).toBe(false);

        act(() => {
            down.click();
        });
        expect(actions.moveDown).toHaveBeenCalledWith(0);
        expect(actions.moveUp).not.toHaveBeenCalled();
    });

    it('hides move-up and move-down when readOnly or search-filtered', () => {
        const actions = makeActions();
        const filtered = mount(React.createElement(WallToolsQueueRow, {
            index: 0,
            style: {},
            ariaAttributes: { 'aria-posinset': 1, 'aria-setsize': 1, role: 'listitem' },
            playQueue: songs,
            matches: [1],
            currentSongKey: null,
            playingSongKey: null,
            readOnly: false,
            drag: null,
            actions,
            labels: baseLabels,
        }));

        expect(filtered.querySelector('[data-queue-row-action="move-up"]')).toBeNull();
        expect(filtered.querySelector('[data-queue-row-action="move-down"]')).toBeNull();
    });
});

describe('PanelHandle single-pointer command palette alternative (WCAG 2.5.7)', () => {
    const theme: Theme = {
        name: 'Test',
        backgroundColor: '#111111',
        primaryColor: '#ffffff',
        accentColor: '#3366ff',
        secondaryColor: '#999999',
        fontStyle: 'sans',
        animationIntensity: 'normal',
    };

    const unmountCurrent = () => {
        if (root) {
            act(() => {
                root!.unmount();
            });
            root = null;
        }
        if (container) {
            container.remove();
            container = null;
        }
    };

    afterEach(() => {
        useBottomDockStore.setState({ layout: 'desktop', capsule: 'none' });
    });

    it('renders a 48x48px clickable command palette button when closed and undocked, and invokes onOpenCommandPalette', () => {
        const onToggle = vi.fn();
        const onOpenCommandPalette = vi.fn();
        const host = mount(React.createElement(PanelHandle, {
            isOpen: false,
            onToggle,
            theme,
            isDaylight: false,
            showOpenPanelCloseButton: true,
            isPanelGuideHotspotActive: false,
            hideToggleButton: false,
            onOpenCommandPalette,
            isCommandPaletteOpen: false,
        }));

        const cmdBtn = host.querySelector<HTMLButtonElement>('button[data-panel-handle-command-palette]');
        expect(cmdBtn).not.toBeNull();
        expect(cmdBtn?.getAttribute('type')).toBe('button');
        expect(cmdBtn?.getAttribute('aria-label')).toBeTruthy();
        expect(cmdBtn?.className).toContain('h-12');
        expect(cmdBtn?.className).toContain('w-12');
        expect(cmdBtn?.className).toContain('pointer-events-auto');

        act(() => {
            cmdBtn!.click();
        });
        expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);
        expect(onToggle).not.toHaveBeenCalled();
    });

    it('disables pointer events on the command palette button while dragging and omits it when docked or open', () => {
        const host = mount(React.createElement(PanelHandle, {
            isOpen: false,
            onToggle: vi.fn(),
            theme,
            isDaylight: false,
            showOpenPanelCloseButton: true,
            isPanelGuideHotspotActive: false,
            hideToggleButton: false,
            onOpenCommandPalette: vi.fn(),
            isCommandPaletteOpen: false,
        }));

        const toggleBtn = host.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
        act(() => {
            toggleBtn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 100 }));
        });
        const cmdBtnWhileDragging = host.querySelector<HTMLButtonElement>('button[data-panel-handle-command-palette]');
        expect(cmdBtnWhileDragging?.className).toContain('pointer-events-none');

        unmountCurrent();

        useBottomDockStore.setState({ layout: 'compact', capsule: 'rest' });
        const dockedHost = mount(React.createElement(PanelHandle, {
            isOpen: false,
            onToggle: vi.fn(),
            theme,
            isDaylight: false,
            showOpenPanelCloseButton: true,
            isPanelGuideHotspotActive: false,
            hideToggleButton: false,
            onOpenCommandPalette: vi.fn(),
            isCommandPaletteOpen: false,
        }));
        expect(dockedHost.querySelector('button[data-panel-handle-command-palette]')).toBeNull();

        unmountCurrent();

        useBottomDockStore.setState({ layout: 'desktop', capsule: 'none' });
        const openHost = mount(React.createElement(PanelHandle, {
            isOpen: true,
            onToggle: vi.fn(),
            theme,
            isDaylight: false,
            showOpenPanelCloseButton: true,
            isPanelGuideHotspotActive: false,
            hideToggleButton: false,
            onOpenCommandPalette: vi.fn(),
            isCommandPaletteOpen: false,
        }));
        expect(openHost.querySelector('button[data-panel-handle-command-palette]')).toBeNull();
    });
});
