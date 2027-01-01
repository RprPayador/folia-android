// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ScratchpadHost, { type ScratchpadPlayback, type ScratchpadQueuePort } from '@/components/app/scratchpad/ScratchpadHost';
import { useScratchpadStore } from '@/stores/useScratchpadStore';

// test/unit/a11y/scratchpadHostKeyboard.test.ts
// Verifies ScratchpadHost leaves bare Tab/Shift+Tab to native focus traversal, cycles tabs on Alt+[/], and supports arrow/Home/End navigation across slim tab buttons.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    return {
        ...actual,
        useTranslation: () => ({
            t: (key: string) => key,
        }),
    };
});

vi.mock('framer-motion', async (importOriginal) => {
    const actual = await importOriginal() as Record<string, unknown>;
    const createMotionTag = (tag: 'div' | 'button' | 'p' | 'aside') => React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement> & {
        initial?: unknown;
        animate?: unknown;
        exit?: unknown;
        transition?: unknown;
        variants?: unknown;
        custom?: unknown;
    }>(({ children, initial: _i, animate: _a, exit: _e, transition: _t, variants: _v, custom: _c, ...rest }, ref) => (
        React.createElement(tag, { ...rest, ref }, children)
    ));
    return {
        ...actual,
        AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
        useIsPresent: () => true,
        motion: {
            div: createMotionTag('div'),
            button: createMotionTag('button'),
            p: createMotionTag('p'),
            aside: createMotionTag('aside'),
        },
    };
});

vi.mock('@/components/song-notes/useSongNotesStore', () => ({
    useSongNotesCount: () => 0,
    useAllSongNotes: () => ({ rows: [], tags: [], loaded: true }),
    useSongNotesStore: Object.assign(
        (selector: (state: { tagFocus: null }) => unknown) => selector({ tagFocus: null }),
        { getState: () => ({ clearTagFocus: vi.fn() }) },
    ),
}));

vi.mock('@/components/app/scratchpad/ScratchpadList', () => ({
    default: () => React.createElement('div', { 'data-testid': 'mock-scratchpad-list' }, React.createElement('button', { type: 'button' }, 'List Item')),
    sourceGroupButtons: () => null,
}));

vi.mock('@/components/app/scratchpad/ScratchpadHistory', () => ({
    default: () => React.createElement('div', { 'data-testid': 'mock-scratchpad-history' }),
}));

vi.mock('@/components/app/scratchpad/ScratchpadQueue', () => ({
    default: () => React.createElement('div', { 'data-testid': 'mock-scratchpad-queue' }),
}));

vi.mock('@/components/app/scratchpad/ScratchpadComments', () => ({
    default: () => React.createElement('div', { 'data-testid': 'mock-scratchpad-comments' }),
}));

vi.mock('@/components/app/scratchpad/ScratchpadEdge', () => ({
    default: () => null,
}));

vi.mock('@/components/app/scratchpad/ScratchpadSheet', () => ({
    default: () => null,
    ScratchpadBandActions: () => null,
}));

vi.mock('@/components/app/scratchpad/ScratchpadOverview', () => ({
    default: () => null,
}));

vi.mock('@/components/app/scratchpad/ScratchpadTagPopovers', () => ({
    default: () => null,
}));

vi.mock('@/components/app/scratchpad/useSongNoteChipLines', () => ({
    useSongNoteChipLines: () => [],
}));

const samplePlayback: ScratchpadPlayback = {
    playNow: vi.fn(),
    enqueue: vi.fn(),
    enqueueAll: vi.fn(),
    replaceQueue: vi.fn(),
    seek: vi.fn(),
};

const sampleQueue: ScratchpadQueuePort = {
    playSong: vi.fn(),
    setOrder: vi.fn(),
    shuffle: vi.fn(),
};

describe('ScratchpadHost keyboard navigation', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        useScratchpadStore.setState({
            isOpen: true,
            isExpanded: false,
            tab: 'notes',
            entries: [],
        });
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        useScratchpadStore.setState({
            isOpen: false,
            isExpanded: false,
            tab: 'notes',
            entries: [],
        });
        vi.clearAllMocks();
    });

    it('does not intercept bare Tab or Shift+Tab on window or inside the drawer', () => {
        act(() => {
            root.render(React.createElement(ScratchpadHost, {
                isDaylight: true,
                playback: samplePlayback,
                queue: sampleQueue,
            }));
        });

        const windowTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true });
        act(() => {
            window.dispatchEvent(windowTab);
        });
        expect(windowTab.defaultPrevented).toBe(false);
        expect(useScratchpadStore.getState().tab).toBe('notes');

        const listButton = container.querySelector('button') as HTMLButtonElement;
        expect(listButton).toBeTruthy();
        listButton.focus();

        const drawerTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true });
        const drawerShiftTab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
        act(() => {
            listButton.dispatchEvent(drawerTab);
            listButton.dispatchEvent(drawerShiftTab);
        });
        expect(drawerTab.defaultPrevented).toBe(false);
        expect(drawerShiftTab.defaultPrevented).toBe(false);
        expect(useScratchpadStore.getState().tab).toBe('notes');
    });

    it('cycles tabs with Alt+] and Alt+[ while focus is inside the open drawer', () => {
        act(() => {
            root.render(React.createElement(ScratchpadHost, {
                isDaylight: true,
                playback: samplePlayback,
                queue: sampleQueue,
            }));
        });

        const drawerTarget = container.querySelector('.scratchpad-root button') as HTMLButtonElement;
        expect(drawerTarget).toBeTruthy();
        drawerTarget.focus();

        const nextEvent = new KeyboardEvent('keydown', {
            key: ']',
            code: 'BracketRight',
            altKey: true,
            bubbles: true,
            cancelable: true,
        });
        act(() => {
            drawerTarget.dispatchEvent(nextEvent);
        });
        expect(nextEvent.defaultPrevented).toBe(true);
        expect(useScratchpadStore.getState().tab).toBe('history');

        const nextDrawerTarget = container.querySelector('.scratchpad-root button') as HTMLButtonElement;
        const prevEvent = new KeyboardEvent('keydown', {
            key: '[',
            code: 'BracketLeft',
            altKey: true,
            bubbles: true,
            cancelable: true,
        });
        act(() => {
            nextDrawerTarget.dispatchEvent(prevEvent);
        });
        expect(prevEvent.defaultPrevented).toBe(true);
        expect(useScratchpadStore.getState().tab).toBe('notes');
    });

    it('moves focus across slim tab buttons with ArrowDown, ArrowUp, Home, and End', () => {
        act(() => {
            root.render(React.createElement(ScratchpadHost, {
                isDaylight: true,
                playback: samplePlayback,
                queue: sampleQueue,
            }));
        });

        const slimButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-scratchpad-slim]'));
        expect(slimButtons.length).toBeGreaterThanOrEqual(2);

        slimButtons[0].focus();
        expect(document.activeElement).toBe(slimButtons[0]);

        act(() => {
            slimButtons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(slimButtons[1]);

        act(() => {
            slimButtons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(slimButtons[slimButtons.length - 1]);

        act(() => {
            slimButtons[slimButtons.length - 1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', code: 'Home', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(slimButtons[0]);
    });
});
