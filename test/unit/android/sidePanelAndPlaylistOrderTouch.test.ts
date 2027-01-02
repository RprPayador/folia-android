// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SidePanelList, TrackListItem } from '../../../src/components/shared/SidePanelList';
import PlaylistOrderLists, { resolvePlaylistOrderPointerTarget } from '../../../src/components/folia-playlist-order/PlaylistOrderLists';
import FoliaPlaylistOrderDialog from '../../../src/components/folia-playlist-order/FoliaPlaylistOrderDialog';
import {
    resolveOrderStepDestination,
    stepOrderSongs,
    type OrderDraft,
    type OrderSong,
} from '../../../src/components/folia-playlist-order/playlistOrderDraft';
import {
    getAndroidBackHandlerCount,
    runAndroidBackHandlers,
} from '../../../src/platform/runtime';

// test/unit/android/sidePanelAndPlaylistOrderTouch.test.ts
// 验证经典网格 SidePanelList 的 Android 返回拦截、安全区定位与粗指针按钮可见性，
// 以及歌单排序弹窗的 Pointer Events 触屏拖拽、落点命中检测与上移/下移按钮重排逻辑。

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
            i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        motion: {
            div: React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => {
                const { children, ...rest } = props;
                const domProps: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(rest)) {
                    if (['initial', 'animate', 'exit', 'transition', 'variants'].includes(k)) {
                        continue;
                    }
                    if (k === 'style' && v && typeof v === 'object') {
                        const resolvedStyle: Record<string, unknown> = {};
                        for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
                            resolvedStyle[sk] = sv && typeof sv === 'object' && 'get' in sv && typeof (sv as { get?: unknown }).get === 'function'
                                ? (sv as { get: () => unknown }).get()
                                : sv;
                        }
                        domProps[k] = resolvedStyle;
                        continue;
                    }
                    domProps[k] = v;
                }
                return React.createElement('div', { ...domProps, ref }, children);
            }),
        },
    };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const setNativeAndroid = (enabled: boolean) => {
    const win = window as unknown as { Capacitor?: unknown };
    if (enabled) {
        win.Capacitor = {
            isNativePlatform: () => true,
            getPlatform: () => 'android',
        };
    } else {
        delete win.Capacitor;
    }
};

const makeSong = (id: string, title = `Track ${id}`): OrderSong => ({
    id,
    title,
    fileName: `${id}.flac`,
    artist: 'Artist',
});

const dispatchPointer = (
    el: Element,
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    init: { pointerId?: number; pointerType?: string; clientX?: number; clientY?: number; isPrimary?: boolean } = {},
) => {
    const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: init.clientX ?? 0,
        clientY: init.clientY ?? 0,
    }) as unknown as PointerEvent;
    Object.defineProperties(event, {
        pointerId: { value: init.pointerId ?? 1 },
        pointerType: { value: init.pointerType ?? 'touch' },
        isPrimary: { value: init.isPrimary ?? true },
    });
    el.dispatchEvent(event);
};

describe('SidePanelList Android back, safe-area & coarse pointer touch support', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    let originalResizeObserver: typeof ResizeObserver | undefined;

    beforeEach(() => {
        setNativeAndroid(true);
        originalResizeObserver = globalThis.ResizeObserver;
        globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        if (originalResizeObserver) {
            globalThis.ResizeObserver = originalResizeObserver;
        }
        setNativeAndroid(false);
        expect(getAndroidBackHandlerCount()).toBe(0);
    });

    it('registers Android back dismiss when open, applies safe-area offsets, and unregisters on close', async () => {
        const onClose = vi.fn();
        root = createRoot(container as HTMLDivElement);

        await act(async () => {
            root?.render(React.createElement(SidePanelList, {
                isOpen: true,
                onClose,
                title: 'Queue',
                items: [],
                renderItem: () => null,
                itemHeight: 56,
                isDaylight: false,
            }));
        });

        expect(getAndroidBackHandlerCount()).toBe(1);

        const panel = container?.querySelector<HTMLElement>('[data-testid="side-panel-list"]');
        expect(panel).not.toBeNull();
        expect(panel?.style.top).toContain('var(--folia-safe-top, 0px)');
        expect(panel?.style.right).toContain('var(--folia-safe-right, 0px)');
        expect(panel?.style.maxWidth).toContain('var(--folia-safe-right, 0px)');
        expect(panel?.style.bottom).toContain('var(--folia-safe-bottom, 0px)');

        const closeBtn = panel?.querySelector<HTMLButtonElement>('[data-side-panel-close="true"]');
        expect(closeBtn).not.toBeNull();
        expect(closeBtn?.className).toContain('[@media(pointer:coarse)]:min-h-11');
        expect(closeBtn?.className).toContain('[@media(pointer:coarse)]:min-w-11');

        expect(runAndroidBackHandlers()).toBe(true);
        expect(onClose).toHaveBeenCalledTimes(1);

        await act(async () => {
            root?.render(React.createElement(SidePanelList, {
                isOpen: false,
                onClose,
                title: 'Queue',
                items: [],
                renderItem: () => null,
                itemHeight: 56,
                isDaylight: false,
            }));
        });
        expect(getAndroidBackHandlerCount()).toBe(0);
    });

    it('exposes coarse-pointer visibility classes on TrackListItem collect and add-to-queue buttons', async () => {
        root = createRoot(container as HTMLDivElement);

        await act(async () => {
            root?.render(React.createElement(TrackListItem, {
                track: {
                    id: 't1',
                    name: 'Song 1',
                    artists: [{ id: 1, name: 'Artist 1' }],
                    album: { id: 1, name: 'Album 1', coverUrl: '' },
                    durationMs: 180000,
                },
                index: 0,
                style: {},
                onPlay: vi.fn(),
                onCollect: vi.fn(),
                onAddToQueue: vi.fn(),
            }));
        });

        const collectBtn = container?.querySelector<HTMLButtonElement>('[data-track-action="collect"]');
        const addBtn = container?.querySelector<HTMLButtonElement>('button[aria-label="navidrome.addToQueue"]');
        expect(collectBtn?.className).toContain('[@media(pointer:coarse)]:opacity-100');
        expect(collectBtn?.className).toContain('[@media(pointer:coarse)]:min-h-11');
        expect(collectBtn?.className).toContain('[@media(pointer:coarse)]:min-w-11');
        expect(addBtn?.className).toContain('[@media(pointer:coarse)]:opacity-100');
        expect(addBtn?.className).toContain('[@media(pointer:coarse)]:min-h-11');
        expect(addBtn?.className).toContain('[@media(pointer:coarse)]:min-w-11');
    });
});

describe('PlaylistOrderLists Pointer drag & FoliaPlaylistOrderDialog step buttons', () => {
    let container: HTMLDivElement | null = null;
    let root: Root | null = null;
    let originalResizeObserver: typeof ResizeObserver | undefined;

    beforeEach(() => {
        originalResizeObserver = globalThis.ResizeObserver;
        globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        container?.remove();
        container = null;
        if (originalResizeObserver) {
            globalThis.ResizeObserver = originalResizeObserver;
        }
    });

    it('resolves pointer drop targets accurately across list gaps, empty list, and staging area', () => {
        const listRect = { left: 0, right: 300, top: 100, bottom: 400 };
        const stageRect = { left: 320, right: 560, top: 100, bottom: 400 };
        const rows = [
            { index: 0, top: 106, height: 48 },
            { index: 1, top: 154, height: 48 },
            { index: 2, top: 202, height: 48 },
        ];
        const picked = new Set(['a']);

        // Upper half of row 1 -> gap 1; lower half of row 1 -> gap 2.
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 100, clientY: 165, source: picked, listRect, stageRect, rows, listLength: 3,
        })).toBe(1);
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 100, clientY: 190, source: picked, listRect, stageRect, rows, listLength: 3,
        })).toBe(2);

        // Above first row -> 0; below last row -> listLength.
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 100, clientY: 102, source: picked, listRect, stageRect, rows, listLength: 3,
        })).toBe(0);
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 100, clientY: 350, source: picked, listRect, stageRect, rows, listLength: 3,
        })).toBe(3);

        // Over staging container -> 'stage' when dragging songs, null when dragging 'staged'.
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 400, clientY: 200, source: picked, listRect, stageRect, rows, listLength: 3,
        })).toBe('stage');
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 400, clientY: 200, source: 'staged', listRect, stageRect, rows, listLength: 3,
        })).toBeNull();

        // Empty list accepts staged drop at gap 0.
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 100, clientY: 200, source: 'staged', listRect, stageRect, rows: [], listLength: 0,
        })).toBe(0);

        // Outside both containers -> null.
        expect(resolvePlaylistOrderPointerTarget({
            clientX: 700, clientY: 200, source: picked, listRect, stageRect, rows, listLength: 3,
        })).toBeNull();
    });

    it('supports touch Pointer drag on row handle and stage header without putting touch-none on rows', async () => {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 240 });
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 300 });
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 240 });

        const onMove = vi.fn();
        const onInsert = vi.fn();
        const draft: OrderDraft = {
            list: [makeSong('a'), makeSong('b'), makeSong('c')],
            staged: [makeSong('s1')],
        };

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(PlaylistOrderLists, {
                    draft,
                    selected: new Set<string>(),
                    onToggle: vi.fn(),
                    onMove,
                    onInsert,
                }));
            });

            const listBox = container?.querySelector<HTMLElement>('[data-testid="playlist-order-list-container"]');
            const stageBox = container?.querySelector<HTMLElement>('[data-testid="playlist-order-stage-container"]');
            const handles = container?.querySelectorAll<HTMLElement>('[data-order-drag-handle="song"]') ?? [];
            const rows = container?.querySelectorAll<HTMLElement>('[data-order-index]') ?? [];
            expect(handles.length).toBe(3);

            // Grip handle is visible on coarse pointer, expands to 44x44px, and uses touch-none; row container does NOT use touch-none.
            expect(handles[0].className).toContain('[@media(pointer:coarse)]:opacity-100');
            expect(handles[0].className).toContain('[@media(pointer:coarse)]:h-11');
            expect(handles[0].className).toContain('[@media(pointer:coarse)]:w-11');
            expect(handles[0].className).toContain('touch-none');
            expect(rows[0].className).not.toContain('touch-none');

            // Stub bounding rects for deterministic hit-testing.
            listBox!.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 240, width: 300, height: 240, x: 0, y: 0, toJSON: () => ({}) });
            stageBox!.getBoundingClientRect = () => ({ left: 320, right: 560, top: 0, bottom: 240, width: 240, height: 240, x: 320, y: 0, toJSON: () => ({}) });
            rows.forEach((row, idx) => {
                row.getBoundingClientRect = () => ({
                    left: 0, right: 300, top: idx * 48, bottom: (idx + 1) * 48, width: 300, height: 48, x: 0, y: idx * 48, toJSON: () => ({}),
                });
            });

            // Touch drag row 0 to bottom half of row 2 (gap 3).
            await act(async () => {
                dispatchPointer(handles[0], 'pointerdown', { pointerType: 'touch', clientX: 20, clientY: 20 });
            });
            expect(container?.querySelector('[data-testid="playlist-order-pointer-badge"]')).not.toBeNull();

            await act(async () => {
                dispatchPointer(handles[0], 'pointermove', { pointerType: 'touch', clientX: 20, clientY: 130 });
            });
            await act(async () => {
                dispatchPointer(handles[0], 'pointerup', { pointerType: 'touch', clientX: 20, clientY: 130 });
            });

            expect(onMove).toHaveBeenCalledTimes(1);
            expect(Array.from(onMove.mock.calls[0][0] as ReadonlySet<string>)).toEqual(['a']);
            expect(onMove.mock.calls[0][1]).toBe(3);
            expect(container?.querySelector('[data-testid="playlist-order-pointer-badge"]')).toBeNull();

            // Touch drag row 1 into staging container.
            await act(async () => {
                dispatchPointer(handles[1], 'pointerdown', { pointerType: 'touch', clientX: 20, clientY: 70 });
                dispatchPointer(handles[1], 'pointermove', { pointerType: 'touch', clientX: 400, clientY: 100 });
                dispatchPointer(handles[1], 'pointerup', { pointerType: 'touch', clientX: 400, clientY: 100 });
            });
            expect(onMove).toHaveBeenCalledTimes(2);
            expect(Array.from(onMove.mock.calls[1][0] as ReadonlySet<string>)).toEqual(['b']);
            expect(onMove.mock.calls[1][1]).toBe('stage');

            // Touch drag staging header back into list gap 1.
            const stageHandle = container?.querySelector<HTMLElement>('[data-order-drag-handle="stage"]');
            expect(stageHandle).not.toBeNull();
            await act(async () => {
                dispatchPointer(stageHandle!, 'pointerdown', { pointerType: 'touch', clientX: 360, clientY: 20 });
                dispatchPointer(stageHandle!, 'pointermove', { pointerType: 'touch', clientX: 80, clientY: 55 });
                dispatchPointer(stageHandle!, 'pointerup', { pointerType: 'touch', clientX: 80, clientY: 55 });
            });
            expect(onInsert).toHaveBeenCalledWith(1);

            // Mouse pointerdown does not start touch pointer drag (preserves HTML5 drag).
            await act(async () => {
                dispatchPointer(handles[0], 'pointerdown', { pointerType: 'mouse', clientX: 20, clientY: 20 });
            });
            expect(container?.querySelector('[data-testid="playlist-order-pointer-badge"]')).toBeNull();
        } finally {
            Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
            Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
            Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
        }
    });

    it('steps single and multi-selected songs up/down via stepOrderSongs and FoliaPlaylistOrderDialog toolbar buttons', async () => {
        const draft: OrderDraft = { list: ['a', 'b', 'c', 'd'].map(id => makeSong(id)), staged: [] };
        expect(resolveOrderStepDestination(draft.list, new Set(['a']), 'up')).toBeNull();
        expect(resolveOrderStepDestination(draft.list, new Set(['d']), 'down')).toBeNull();
        expect(stepOrderSongs(draft, new Set(['c']), 'up').list.map(s => s.id)).toEqual(['a', 'c', 'b', 'd']);
        expect(stepOrderSongs(draft, new Set(['b']), 'down').list.map(s => s.id)).toEqual(['a', 'c', 'b', 'd']);
        expect(stepOrderSongs(draft, new Set(['b', 'c']), 'up').list.map(s => s.id)).toEqual(['b', 'c', 'a', 'd']);
        expect(stepOrderSongs(draft, new Set(['b', 'c']), 'down').list.map(s => s.id)).toEqual(['a', 'd', 'b', 'c']);
        expect(stepOrderSongs(draft, new Set(['a', 'c']), 'up').list.map(s => s.id)).toEqual(['a', 'c', 'b', 'd']);

        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 240 });
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 });
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 240 });

        const onSave = vi.fn().mockResolvedValue(true);
        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(FoliaPlaylistOrderDialog, {
                    name: 'My Playlist',
                    songs: draft.list,
                    isDaylight: false,
                    onClose: vi.fn(),
                    onSave,
                }));
            });

            const findButton = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
                .find(btn => btn.textContent?.includes(text));

            const moveUpBtn = findButton('localPlaylistOrder.moveUp');
            const moveDownBtn = findButton('localPlaylistOrder.moveDown');
            expect(moveUpBtn?.disabled).toBe(true);
            expect(moveDownBtn?.disabled).toBe(true);

            // Select row 'c' (index 2).
            const rowC = document.querySelector<HTMLElement>('[data-order-index="2"] [role="checkbox"]');
            expect(rowC).not.toBeNull();
            await act(async () => {
                rowC?.click();
            });
            expect(moveUpBtn?.disabled).toBe(false);
            expect(moveDownBtn?.disabled).toBe(false);

            // Click Move Up -> ['a', 'c', 'b', 'd'].
            await act(async () => {
                moveUpBtn?.click();
            });

            // Click Save -> receives ['a', 'c', 'b', 'd'].
            const saveBtn = findButton('localMusic.save');
            expect(saveBtn?.disabled).toBe(false);
            await act(async () => {
                saveBtn?.click();
            });
            expect(onSave).toHaveBeenCalledWith(['a', 'c', 'b', 'd']);

            const toolbar = document.querySelector<HTMLElement>('[data-testid="playlist-order-toolbar"]');
            expect(toolbar).not.toBeNull();
            expect(toolbar?.className).toContain('flex-nowrap');
            expect(toolbar?.className).toContain('overflow-x-auto');
        } finally {
            Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
            Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
            Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
        }
    });

    it('distinguishes empty list from all-staged list, omits empty duration column, and removes max-w-[60%] when meta is absent', async () => {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 240 });
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 360 });
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 240 });

        try {
            root = createRoot(container as HTMLDivElement);

            // 1. Empty list with empty staging renders `noItems` instead of `listEmpty`.
            await act(async () => {
                root?.render(React.createElement(PlaylistOrderLists, {
                    draft: { list: [], staged: [] },
                    selected: new Set<string>(),
                    onToggle: vi.fn(),
                    onMove: vi.fn(),
                    onInsert: vi.fn(),
                }));
            });
            const listBox = container?.querySelector<HTMLElement>('[data-testid="playlist-order-list-container"]');
            expect(listBox?.textContent).toContain('localPlaylistOrder.noItems');
            expect(listBox?.textContent).not.toContain('localPlaylistOrder.listEmpty');

            // 2. Empty list with staged items renders `listEmpty` ("all staged").
            await act(async () => {
                root?.render(React.createElement(PlaylistOrderLists, {
                    draft: { list: [], staged: [makeSong('s1')] },
                    selected: new Set<string>(),
                    onToggle: vi.fn(),
                    onMove: vi.fn(),
                    onInsert: vi.fn(),
                }));
            });
            expect(listBox?.textContent).toContain('localPlaylistOrder.listEmpty');

            // 3. Playlist-style items without durationMs or meta omit duration column and do not clamp title to max-w-[60%].
            await act(async () => {
                root?.render(React.createElement(PlaylistOrderLists, {
                    draft: {
                        list: [
                            { id: 'p1', title: '深夜电台精选歌单', fileName: 'p1' },
                            { id: 'p2', title: '通勤节奏合集', fileName: 'p2' },
                        ],
                        staged: [],
                    },
                    selected: new Set<string>(),
                    onToggle: vi.fn(),
                    onMove: vi.fn(),
                    onInsert: vi.fn(),
                }));
            });
            expect(container?.querySelectorAll('[data-order-duration="true"]').length).toBe(0);
            const playlistTitle = container?.querySelector<HTMLElement>('[data-order-title="true"]');
            expect(playlistTitle).not.toBeNull();
            expect(playlistTitle?.className).not.toContain('max-w-[60%]');

            // 4. Song items with durationMs render the duration column.
            await act(async () => {
                root?.render(React.createElement(PlaylistOrderLists, {
                    draft: {
                        list: [{ id: 't1', title: 'Track 1', fileName: 't1.flac', artist: 'Artist', durationMs: 215_000 }],
                        staged: [],
                    },
                    selected: new Set<string>(),
                    onToggle: vi.fn(),
                    onMove: vi.fn(),
                    onInsert: vi.fn(),
                }));
            });
            const durationCell = container?.querySelector<HTMLElement>('[data-order-duration="true"]');
            expect(durationCell).not.toBeNull();
            expect(durationCell?.textContent).toBe('3:35');
        } finally {
            Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
            Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
            Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
        }
    });

    it('keeps SongRow checkbox selection and insert button as siblings without nested interactive controls', async () => {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, value: 240 });
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 400 });
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 240 });

        const onToggle = vi.fn();
        const onInsert = vi.fn();
        const draft: OrderDraft = {
            list: [makeSong('a', 'Alpha'), makeSong('b', 'Beta')],
            staged: [makeSong('s1', 'Staged')],
        };

        try {
            root = createRoot(container as HTMLDivElement);
            await act(async () => {
                root?.render(React.createElement(PlaylistOrderLists, {
                    draft,
                    selected: new Set<string>(['a']),
                    onToggle,
                    onMove: vi.fn(),
                    onInsert,
                }));
            });

            // No <button> may be nested inside a role="checkbox" container (WCAG 2.2 SC 4.1.2 / axe nested-interactive).
            expect(container?.querySelectorAll('[role="checkbox"] button').length).toBe(0);

            const row0 = container?.querySelector<HTMLElement>('[data-order-index="0"]');
            const checkbox0 = row0?.querySelector<HTMLElement>('[role="checkbox"]');
            const insertBtn0 = row0?.querySelector<HTMLButtonElement>('button[aria-label="localPlaylistOrder.insertBefore"]');
            expect(checkbox0).not.toBeNull();
            expect(insertBtn0).not.toBeNull();
            expect(checkbox0?.contains(insertBtn0 as Node)).toBe(false);
            expect(checkbox0?.getAttribute('aria-checked')).toBe('true');
            expect(checkbox0?.getAttribute('tabindex')).toBe('0');

            // Clicking or pressing Space/Enter on the checkbox toggles selection (including Shift range selection).
            await act(async () => {
                checkbox0?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
            });
            expect(onToggle).toHaveBeenCalledWith('a', 0, true);

            await act(async () => {
                checkbox0?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
            });
            expect(onToggle).toHaveBeenCalledWith('a', 0, false);

            // Clicking the sibling insert button invokes onInsert without triggering onToggle.
            onToggle.mockClear();
            await act(async () => {
                insertBtn0?.click();
            });
            expect(onInsert).toHaveBeenCalledWith(0);
            expect(onToggle).not.toHaveBeenCalled();
        } finally {
            Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
            Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
            Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
        }
    });

    it('enforces 44px Android touch targets for lattice section menu, playlist order drag handle, and SidePanelList in android.css', () => {
        const androidCss = fs.readFileSync(
            path.resolve(process.cwd(), 'src/components/android/android.css'),
            'utf8',
        );
        expect(androidCss).toMatch(/html\[data-android-app='true'\]\s+\.lattice-sections-list\s+button\s*\{[^}]*min-height:\s*44px;/s);
        expect(androidCss).toMatch(/html\[data-android-app='true'\]\s+\[data-order-drag-handle='song'\]\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/s);
        expect(androidCss).toContain("html[data-android-app='true'] [data-testid='side-panel-list'] [data-side-panel-close='true']");
        expect(androidCss).toContain("html[data-android-app='true'] [data-testid='side-panel-list'] [data-track-action='collect']");
        expect(androidCss).toContain("html[data-android-app='true'] [data-testid='side-panel-list'] [data-track-action='add-to-queue']");
    });
});
