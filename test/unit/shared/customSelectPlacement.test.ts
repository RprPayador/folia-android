// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CustomSelect } from '../../../src/components/shared/CustomSelect';

// test/unit/shared/customSelectPlacement.test.ts
// Which side of its trigger a pick list opens on. A list that asks to open above goes there when
// the whole list fits there, and below when it does not: decided by how tall the list is, not by a
// fixed height. The trigger's place and the window's height are given here; jsdom lays nothing out.

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
    await act(async () => {
        root?.unmount();
    });
    host?.remove();
    root = null;
    host = null;
    for (const name of [
        '--folia-safe-top',
        '--folia-safe-right',
        '--folia-safe-bottom',
        '--folia-safe-left',
        '--android-safe-top',
        '--android-safe-right',
        '--android-safe-bottom',
        '--android-safe-left',
    ]) {
        document.documentElement.style.removeProperty(name);
    }
    vi.restoreAllMocks();
});

const WINDOW_HEIGHT = 700;
const TRIGGER_HEIGHT = 32;

/** Opens a compact list of `count` options whose trigger has `above` px of window over it. */
const sideOfList = async (count: number, above: number, preferAbove: boolean): Promise<'above' | 'below'> => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(WINDOW_HEIGHT);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        top: above, bottom: above + TRIGGER_HEIGHT, left: 900, right: 1100, width: 200, height: TRIGGER_HEIGHT, x: 900, y: above,
        toJSON: () => ({}),
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const options = Array.from({ length: count }, (_, index) => ({ value: `v${index}`, label: `Option ${index}` }));
    await act(async () => {
        root!.render(React.createElement(CustomSelect, { value: 'v0', options, onChange: () => {}, compact: true, preferAbove }));
    });
    await act(async () => {
        document.querySelector<HTMLElement>('[role="combobox"]')!.click();
    });
    const side = document.querySelector<HTMLElement>('[role="listbox"]')!.style.bottom ? 'above' : 'below';
    await act(async () => {
        root!.unmount();
    });
    host.remove();
    root = null;
    host = null;
    return side;
};

describe('the side a pick list opens on', () => {
    // A compact list is 30 px a row, 2 px between rows, 8 px of padding and a 2 px border:
    // three options are 104 px, five are 168 px. 12 px of the room go to the gap and the edge.

    it('opens above when asked to and the whole list fits there, however little room that is', async () => {
        expect(await sideOfList(3, 104 + 12, true)).toBe('above');
        expect(await sideOfList(5, 168 + 12, true)).toBe('above');
    });

    it('opens below when asked to open above and the list would be cut there', async () => {
        expect(await sideOfList(5, 168 + 12 - 1, true)).toBe('below');
        expect(await sideOfList(3, 104 + 12 - 1, true)).toBe('below');
    });

    it('opens below when not asked to open above', async () => {
        expect(await sideOfList(3, 300, false)).toBe('below');
    });
});

interface MockTriggerRect {
    top: number;
    left: number;
    width: number;
    height?: number;
}

const openMenuWithGeometry = async ({
    windowWidth,
    windowHeight,
    rect,
    count = 10,
    compact = false,
    preferAbove = false,
    safeInsets = {},
}: {
    windowWidth: number;
    windowHeight: number;
    rect: MockTriggerRect;
    count?: number;
    compact?: boolean;
    preferAbove?: boolean;
    safeInsets?: Partial<Record<'top' | 'right' | 'bottom' | 'left', string>>;
}) => {
    for (const [side, value] of Object.entries(safeInsets)) {
        if (value !== undefined) {
            document.documentElement.style.setProperty(`--folia-safe-${side}`, value);
        }
    }
    const height = rect.height ?? TRIGGER_HEIGHT;
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(windowWidth);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(windowHeight);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        top: rect.top,
        bottom: rect.top + height,
        left: rect.left,
        right: rect.left + rect.width,
        width: rect.width,
        height,
        x: rect.left,
        y: rect.top,
        toJSON: () => ({}),
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const options = Array.from({ length: count }, (_, index) => ({ value: `v${index}`, label: `Option ${index}` }));
    await act(async () => {
        root!.render(React.createElement(CustomSelect, { value: 'v0', options, onChange: () => {}, compact, preferAbove }));
    });
    await act(async () => {
        document.querySelector<HTMLElement>('[role="combobox"]')!.click();
    });
    return document.querySelector<HTMLElement>('[role="listbox"]')!;
};

describe('safe-area viewport placement', () => {
    it('keeps bottom placement inside top/bottom/left/right safe-area insets and deducts safe bottom from maxHeight', async () => {
        // Safe viewport: top >= 52 (44+8), bottom <= 558 (600-34-8), left >= 36 (28+8), right <= 368 (400-24-8).
        const listbox = await openMenuWithGeometry({
            windowWidth: 400,
            windowHeight: 600,
            rect: { top: 320, left: 10, width: 220 },
            safeInsets: { top: '44px', bottom: '34px', left: '28px', right: '24px' },
        });
        const top = Number.parseFloat(listbox.style.top);
        const left = Number.parseFloat(listbox.style.left);
        const width = Number.parseFloat(listbox.style.width);
        const maxHeight = Number.parseFloat(listbox.style.maxHeight);

        expect(top).toBe(320 + TRIGGER_HEIGHT + 4);
        expect(listbox.style.bottom).toBe('');
        // Available below = 600 - (34 + 8) - 352 - 4 = 202.
        expect(maxHeight).toBe(202);
        expect(top + maxHeight).toBeLessThanOrEqual(600 - 34 - 8);
        expect(left).toBe(28 + 8);
        expect(left + width).toBeLessThanOrEqual(400 - 24 - 8);
    });

    it('keeps top placement inside safe-area insets and deducts safe top from maxHeight', async () => {
        // Trigger near bottom safe area: spaceBelow = 600 - 42 - 360 - 4 = 194? Place lower so spaceBelow < 160.
        // rect.top = 410, bottom = 442 -> spaceBelow = 600 - 42 - 442 - 4 = 112 < 160,
        // spaceAbove = 410 - 158 - 4 = 248 (with safeTop = 150 -> topGutter = 158) -> opens 'top'.
        // Use safeTop = 200 -> topGutter = 208 -> spaceAbove = 410 - 208 - 4 = 198 (< 240).
        const listbox = await openMenuWithGeometry({
            windowWidth: 400,
            windowHeight: 600,
            rect: { top: 410, left: 260, width: 200 },
            safeInsets: { top: '200px', bottom: '34px', left: '28px', right: '24px' },
        });
        const bottom = Number.parseFloat(listbox.style.bottom);
        const left = Number.parseFloat(listbox.style.left);
        const width = Number.parseFloat(listbox.style.width);
        const maxHeight = Number.parseFloat(listbox.style.maxHeight);

        expect(listbox.style.top).toBe('');
        expect(bottom).toBe(600 - 410 + 4);
        expect(bottom).toBeGreaterThanOrEqual(34 + 8);
        expect(maxHeight).toBe(198);
        // Top edge of menu = 600 - bottom - maxHeight = 208 = safeTop + gutter.
        expect(600 - bottom - maxHeight).toBeGreaterThanOrEqual(200 + 8);
        expect(left).toBeGreaterThanOrEqual(28 + 8);
        expect(left + width).toBeLessThanOrEqual(400 - 24 - 8);
    });

    it('keeps viewport fallback placement inside top and bottom safe-area insets', async () => {
        // Short landscape viewport: 360px tall, safeTop=44, safeBottom=34 -> topGutter=52, bottomGutter=42.
        // Trigger at y=160..192 -> spaceAbove = 104 < 160, spaceBelow = 122 < 160 -> viewport placement.
        const listbox = await openMenuWithGeometry({
            windowWidth: 800,
            windowHeight: 360,
            rect: { top: 160, left: 100, width: 220 },
            safeInsets: { top: '44px', bottom: '34px', left: '48px', right: '48px' },
        });
        const top = Number.parseFloat(listbox.style.top);
        const maxHeight = Number.parseFloat(listbox.style.maxHeight);

        expect(top).toBe(44 + 8);
        expect(listbox.style.bottom).toBe('');
        // Safe viewport height = 360 - (44 + 8) - (34 + 8) = 266.
        expect(maxHeight).toBe(266);
        expect(top + maxHeight).toBeLessThanOrEqual(360 - 34 - 8);
    });

    it('clamps compact right-aligned menus inside left and right safe-area insets', async () => {
        // Landscape notch on both sides: safeLeft=48, safeRight=48 -> gutters 56 each.
        // Trigger near right edge (right=880 in 900px window) -> right clamped to 56.
        const rightEdgeListbox = await openMenuWithGeometry({
            windowWidth: 900,
            windowHeight: 600,
            rect: { top: 120, left: 720, width: 160 },
            compact: true,
            safeInsets: { top: '24px', bottom: '24px', left: '48px', right: '48px' },
        });
        expect(Number.parseFloat(rightEdgeListbox.style.right)).toBe(48 + 8);
        expect(Number.parseFloat(rightEdgeListbox.style.maxWidth)).toBe(320);

        await act(async () => {
            root!.unmount();
        });
        host!.remove();
        root = null;
        host = null;

        // Trigger near left safe area (left=60, right=200, width=140) -> available to leftGutter(56) is 144.
        const leftEdgeListbox = await openMenuWithGeometry({
            windowWidth: 900,
            windowHeight: 600,
            rect: { top: 120, left: 60, width: 140 },
            compact: true,
            safeInsets: { top: '24px', bottom: '24px', left: '48px', right: '48px' },
        });
        const right = Number.parseFloat(leftEdgeListbox.style.right);
        const maxWidth = Number.parseFloat(leftEdgeListbox.style.maxWidth);
        const minWidth = Number.parseFloat(leftEdgeListbox.style.minWidth);
        expect(right).toBe(900 - 200);
        expect(minWidth).toBe(144);
        expect(maxWidth).toBe(144);
        expect(900 - right - maxWidth).toBe(48 + 8);
    });

    it('falls back to --android-safe-* when --folia-safe-* is a CSS max() expression and does not re-read computed styles on scroll', async () => {
        document.documentElement.style.setProperty('--android-safe-top', '40px');
        document.documentElement.style.setProperty('--android-safe-bottom', '30px');
        document.documentElement.style.setProperty('--android-safe-left', '20px');
        document.documentElement.style.setProperty('--android-safe-right', '20px');
        const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');

        const listbox = await openMenuWithGeometry({
            windowWidth: 800,
            windowHeight: 360,
            rect: { top: 160, left: 10, width: 220 },
            safeInsets: {
                top: 'max(env(safe-area-inset-top, 0px), var(--android-safe-top, 0px))',
                bottom: 'max(env(safe-area-inset-bottom, 0px), var(--android-safe-bottom, 0px))',
                left: 'max(env(safe-area-inset-left, 0px), var(--android-safe-left, 0px))',
                right: 'max(env(safe-area-inset-right, 0px), var(--android-safe-right, 0px))',
            },
        });

        expect(Number.parseFloat(listbox.style.top)).toBe(40 + 8);
        expect(Number.parseFloat(listbox.style.maxHeight)).toBe(360 - (40 + 8) - (30 + 8));
        expect(Number.parseFloat(listbox.style.left)).toBe(20 + 8);

        const callsAfterOpen = computedStyleSpy.mock.calls.length;
        await act(async () => {
            window.dispatchEvent(new Event('scroll'));
        });
        expect(computedStyleSpy.mock.calls.length).toBe(callsAfterOpen);

        await act(async () => {
            window.dispatchEvent(new Event('resize'));
        });
        expect(computedStyleSpy.mock.calls.length).toBeGreaterThan(callsAfterOpen);
    });
});
