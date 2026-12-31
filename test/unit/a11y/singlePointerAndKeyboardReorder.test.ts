// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PositionNudgeControls from '@/components/shared/PositionNudgeControls';
import { NowPlayingCardPositioner } from '@/components/app/overlays/now-playing-toast/NowPlayingCardPositioner';
import { MonetSettingsPanel } from '@/components/visualizer/monet/MonetSettingsPanel';
import ScratchpadCanvas, { type CanvasGroup } from '@/components/app/scratchpad/ScratchpadCanvas';
import type { CanvasEntry } from '@/components/app/scratchpad/ScratchpadCard';
import { canMoveSelectionInGroup, computeGroupMoveTarget } from '@/components/app/scratchpad/scratchpadReorder';
import { DEFAULT_MONET_TUNING, type SongResult } from '@/types';
import { SettingsKitThemeContext } from '@/components/modal/settings/kit/kitTheme';

// test/unit/a11y/singlePointerAndKeyboardReorder.test.ts
// Verifies single-pointer nudge controls, Monet offset slider, and Scratchpad keyboard/button reordering with focus restoration and aria-live announcements.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string, params?: Record<string, unknown>) => (
                params ? `${key}:${JSON.stringify(params)}` : key
            ),
            i18n: { language: 'en' },
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    const tagCache = new Map<string, React.ComponentType<Record<string, unknown>>>();
    const motionProxy = new Proxy({}, {
        get: (_target, prop: string) => {
            if (!tagCache.has(prop)) {
                const Comp = React.forwardRef<HTMLElement, Record<string, unknown>>(
                    ({ children, initial: _i, animate: _a, exit: _e, transition: _t, whileHover: _h, whileTap: _w, layoutId: _l, layoutDependency: _ld, layoutScroll: _ls, onAnimationComplete: _oac, ...rest }, ref) => (
                        React.createElement(prop, { ...rest, ref }, children as React.ReactNode)
                    ),
                );
                tagCache.set(prop, Comp);
            }
            return tagCache.get(prop);
        },
    });
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: motionProxy,
        animate: () => ({ stop: () => undefined }),
    };
});

if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
}

const makeSong = (id: string, name: string): SongResult => ({
    id,
    name,
    artists: [{ id: `artist-${id}`, name: 'Artist' }],
    album: { id: `album-${id}`, name: 'Album' },
    durationMs: 180_000,
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const mount = (node: React.ReactElement) => {
    if (!container) {
        container = document.createElement('div');
        document.body.appendChild(container);
    }
    if (!root) {
        root = createRoot(container);
    }
    act(() => {
        root?.render(node);
    });
};

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => {
        root?.unmount();
    });
    root = null;
    container = null;
    document.body.replaceChildren();
});

describe('PositionNudgeControls & positioning alternatives', () => {
    it('PositionNudgeControls renders directional buttons, respects boundary disable, and forwards Shift coarse flag', () => {
        const onNudge = vi.fn();
        mount(React.createElement(PositionNudgeControls, {
            axis: 'both',
            onNudge,
            disabled: { left: true, up: false, down: false, right: false },
            labels: { left: 'Left', up: 'Up', down: 'Down', right: 'Right' },
            announcement: 'Position 10, 20',
        }));

        const left = container!.querySelector<HTMLButtonElement>('button[data-position-nudge="left"]');
        const right = container!.querySelector<HTMLButtonElement>('button[data-position-nudge="right"]');
        const up = container!.querySelector<HTMLButtonElement>('button[data-position-nudge="up"]');
        const down = container!.querySelector<HTMLButtonElement>('button[data-position-nudge="down"]');
        const status = container!.querySelector<HTMLElement>('[role="status"][aria-live="polite"]');

        expect(left?.disabled).toBe(true);
        expect(right?.disabled).toBe(false);
        expect(up?.disabled).toBe(false);
        expect(down?.disabled).toBe(false);
        expect(status?.textContent).toBe('Position 10, 20');

        act(() => {
            right?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
            down?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: false }));
        });
        expect(onNudge).toHaveBeenNthCalledWith(1, 1, 0, true);
        expect(onNudge).toHaveBeenNthCalledWith(2, 0, 1, false);
    });

    it('NowPlayingCardPositioner exposes 4-way nudge buttons and polite status updates', () => {
        const onNudge = vi.fn();
        mount(React.createElement(NowPlayingCardPositioner, {
            isDaylight: false,
            onNudge,
            atBoundary: { left: false, right: true, up: false, down: false },
            currentPoint: { x: 120, y: 80 },
            announcementSeq: 1,
            onReset: () => undefined,
            onCancel: () => undefined,
            onSave: () => undefined,
        }));

        const toolbar = container!.querySelector('[role="toolbar"]');
        expect(toolbar).not.toBeNull();
        expect(toolbar?.querySelector<HTMLButtonElement>('[data-position-nudge="right"]')?.disabled).toBe(true);
        const up = toolbar?.querySelector<HTMLButtonElement>('[data-position-nudge="up"]');
        act(() => {
            up?.click();
        });
        expect(onNudge).toHaveBeenCalledWith(0, -1, false);
        const status = toolbar?.querySelector('[role="status"][aria-live="polite"]');
        expect(status?.textContent).toContain('options.stageTrackPillPositionStatus');
    });

    it('MonetSettingsPanel exposes portraitOffsetX slider (-150..0) and reset button', () => {
        const onTuningChange = vi.fn();
        mount(React.createElement(
            SettingsKitThemeContext.Provider,
            { value: { isDaylight: false } },
            React.createElement(MonetSettingsPanel, {
                t: (key: string) => key,
                isDaylight: false,
                theme: {
                    name: 'test',
                    backgroundColor: '#000000',
                    primaryColor: '#ffffff',
                    accentColor: '#ff5500',
                    secondaryColor: '#888888',
                    fontStyle: 'sans',
                    animationIntensity: 'calm',
                },
                controlCardBg: '',
                rangeInputClass: '',
                tuning: { ...DEFAULT_MONET_TUNING, portraitSource: 'cover', portraitOffsetX: -40 },
                onTuningChange,
                settings: {} as never,
            }),
        ));

        const slider = container!.querySelector<HTMLInputElement>('input[type="range"][min="-150"][max="0"]');
        expect(slider).not.toBeNull();
        expect(slider?.value).toBe('-40');

        const resetBtn = Array.from(container!.querySelectorAll<HTMLButtonElement>('button')).find(
            button => button.getAttribute('aria-label') === 'ui.reset' || button.title === 'ui.reset',
        );
        expect(resetBtn).not.toBeNull();
        expect(resetBtn?.disabled).toBe(false);
        act(() => {
            resetBtn?.click();
        });
        expect(onTuningChange).toHaveBeenCalledWith({ portraitOffsetX: 0 });
    });
});

describe('scratchpadReorder pure helpers', () => {
    it('computes single-item and multi-item move targets and returns null at boundaries', () => {
        const keys = ['a', 'b', 'c', 'd'];

        expect(computeGroupMoveTarget(keys, new Set(['a']), -1)).toBeNull();
        expect(computeGroupMoveTarget(keys, new Set(['d']), 1)).toBeNull();
        expect(canMoveSelectionInGroup(keys, new Set(['a', 'b']), -1)).toBe(false);
        expect(canMoveSelectionInGroup(keys, new Set(['c', 'd']), 1)).toBe(false);

        expect(computeGroupMoveTarget(keys, new Set(['b']), -1)).toEqual({
            orderedKeys: ['b'],
            targetIndex: 0,
            position: 1,
            total: 4,
        });
        expect(computeGroupMoveTarget(keys, new Set(['b']), 1)).toEqual({
            orderedKeys: ['b'],
            targetIndex: 2,
            position: 3,
            total: 4,
        });
        // Non-contiguous selection ['a', 'c'] moving earlier compacts 'c' before 'b'
        expect(computeGroupMoveTarget(keys, new Set(['a', 'c']), -1)).toEqual({
            orderedKeys: ['a', 'c'],
            targetIndex: 0,
            position: 1,
            total: 4,
        });
    });
});

describe('ScratchpadCanvas ARIA, keyboard reorder, and single-pointer toolbar buttons', () => {
    const buildGroups = (order: string[]): CanvasGroup<CanvasEntry>[] => [{
        key: 'g1',
        label: 'Group 1',
        entries: order.map(id => ({ key: id, song: makeSong(id, `Song ${id.toUpperCase()}`) })),
    }];

    it('exposes role="region"/role="list"/role="listitem", supports Alt+Arrow reorder with focus restoration, and exposes move-prev/move-next toolbar actions', () => {
        let order = ['a', 'b', 'c'];
        const moves: Array<{ groupKey: string; keys: string[]; targetIndex: number }> = [];

        const Harness: React.FC = () => {
            const [items, setItems] = React.useState(order);
            return React.createElement(ScratchpadCanvas<CanvasEntry>, {
                groups: buildGroups(items),
                ariaLabel: 'Scratchpad',
                playLabel: 'Play',
                onPlay: () => undefined,
                onMove: (groupKey, keys, targetIndex) => {
                    moves.push({ groupKey, keys, targetIndex });
                    const moving = new Set(keys);
                    const remaining = items.filter(k => !moving.has(k));
                    const next = [...remaining.slice(0, targetIndex), ...keys, ...remaining.slice(targetIndex)];
                    order = next;
                    setItems(next);
                },
                selectionActions: () => [],
                onEscape: () => undefined,
            });
        };

        mount(React.createElement(Harness));

        const region = container!.querySelector<HTMLElement>('[data-testid="scratchpad-canvas"]');
        expect(region?.getAttribute('role')).toBe('region');
        expect(region?.hasAttribute('aria-multiselectable')).toBe(false);

        const list = container!.querySelector<HTMLElement>('.scratchpad-grid');
        expect(list?.getAttribute('role')).toBe('list');
        expect(list?.getAttribute('aria-label')).toBe('Group 1');

        const cardItems = list?.querySelectorAll('[role="listitem"]') ?? [];
        expect(cardItems.length).toBe(3);

        // No nested interactive controls inside ScratchpadCard.
        const buttons = container!.querySelectorAll('button');
        for (const btn of buttons) {
            expect(btn.parentElement?.closest('button, [role="button"], [role="option"]')).toBeNull();
        }

        // Roving tabIndex: first card has tabIndex 0, others -1.
        const cardA = container!.querySelector<HTMLButtonElement>('button[data-scratchpad-card-button="a"]')!;
        const cardB = container!.querySelector<HTMLButtonElement>('button[data-scratchpad-card-button="b"]')!;
        expect(cardA.tabIndex).toBe(0);
        expect(cardB.tabIndex).toBe(-1);

        // Alt+ArrowRight moves 'a' after 'b', preserves focus on 'a', and announces politely.
        act(() => {
            cardA.focus();
            cardA.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
        });
        expect(order).toEqual(['b', 'a', 'c']);
        expect(moves).toEqual([{ groupKey: 'g1', keys: ['a'], targetIndex: 1 }]);
        expect(document.activeElement).toBe(
            container!.querySelector<HTMLButtonElement>('button[data-scratchpad-card-button="a"]'),
        );
        const status = container!.querySelector<HTMLElement>('[role="status"][aria-live="polite"]');
        expect(status?.textContent).toContain('scratchpad.movedPositionStatus');

        // Press Space on 'a' to select it -> selection menu shows move-prev and move-next buttons.
        act(() => {
            const focused = document.activeElement as HTMLButtonElement;
            focused.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
        });

        const menu = container!.querySelector<HTMLElement>('[data-testid="scratchpad-selection-menu"]');
        expect(menu).not.toBeNull();
        const movePrev = menu!.querySelector<HTMLButtonElement>('button[data-scratchpad-selection-action="move-prev"]');
        const moveNext = menu!.querySelector<HTMLButtonElement>('button[data-scratchpad-selection-action="move-next"]');
        expect(movePrev?.disabled).toBe(false);
        expect(moveNext?.disabled).toBe(false);

        // Clicking move-next moves 'a' to the end, disables move-next at the boundary, and hands focus to move-prev instead of document.body.
        act(() => {
            moveNext?.focus();
            moveNext?.click();
        });
        expect(order).toEqual(['b', 'c', 'a']);
        const moveNextAfter = container!.querySelector<HTMLButtonElement>('button[data-scratchpad-selection-action="move-next"]');
        const movePrevAfter = container!.querySelector<HTMLButtonElement>('button[data-scratchpad-selection-action="move-prev"]');
        expect(moveNextAfter?.disabled).toBe(true);
        expect(document.activeElement).toBe(movePrevAfter);
    });
});
