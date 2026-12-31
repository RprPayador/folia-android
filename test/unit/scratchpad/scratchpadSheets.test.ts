// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { SongNoteRow, SongNoteTag } from '@/components/song-notes/songNotesModel';
import type { ScratchpadPlayback } from '@/components/app/scratchpad/ScratchpadHost';

// test/unit/scratchpad/scratchpadSheets.test.ts
// Verifies ScratchpadSheet and ScratchpadCommentsSheet dialog semantics, useDialogA11y Tab trap,
// Escape dismissal, focus restoration, blank-area collapse, and comments search Escape priority.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const notesStoreMock = vi.hoisted(() => ({
    rows: [] as SongNoteRow[],
    tags: [] as SongNoteTag[],
    loaded: true,
    searchSongNoteKeys: vi.fn<(query: string) => Promise<ReadonlySet<string>>>(),
}));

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
    const createMotionTag = (tag: 'div' | 'button' | 'p') => React.forwardRef<HTMLElement, React.HTMLAttributes<HTMLElement> & {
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
        },
    };
});

vi.mock('@/components/app/scratchpad/useScratchpadHistory', () => ({
    useScratchpadHistory: () => [],
}));

vi.mock('@/components/app/scratchpad/ScratchpadCanvas', () => ({
    default: ({
        groups,
        ariaLabel,
        testId,
    }: {
        groups: Array<{ key: string; label: string; entries: Array<{ key: string }> }>;
        ariaLabel: string;
        testId?: string;
    }) => React.createElement(
        'div',
        { role: 'listbox', 'aria-label': ariaLabel, 'data-testid': testId },
        groups.map(group => React.createElement('div', { key: group.key, 'data-group': group.key }, group.label)),
    ),
}));

vi.mock('@/components/song-notes/useSongNotesStore', () => ({
    useAllSongNotes: () => ({
        rows: notesStoreMock.rows,
        tags: notesStoreMock.tags,
        loaded: notesStoreMock.loaded,
    }),
    useSongNotesStore: Object.assign(
        (selector: (state: { tagFocus: null; clearTagFocus: () => void }) => unknown) => selector({
            tagFocus: null,
            clearTagFocus: () => undefined,
        }),
        {
            getState: () => ({
                tagFocus: null,
                clearTagFocus: () => undefined,
            }),
        },
    ),
}));

vi.mock('@/components/song-notes/songNotesService', () => ({
    searchSongNoteKeys: (query: string) => notesStoreMock.searchSongNoteKeys(query),
}));

import ScratchpadSheet from '@/components/app/scratchpad/ScratchpadSheet';
import ScratchpadCommentsSheet from '@/components/app/scratchpad/ScratchpadCommentsSheet';

const sampleSong: SongResult = {
    id: 'song-1',
    name: 'Moonlit Notes',
    artists: [{ name: 'Folia Trio' }],
    album: { name: 'Night Sketches' },
    sourceRef: { kind: 'local', mediaId: 'song-1' },
} as unknown as SongResult;

const samplePlayback: ScratchpadPlayback = {
    playNow: vi.fn(),
    enqueue: vi.fn(),
    enqueueAll: vi.fn(),
    replaceQueue: vi.fn(),
    seek: vi.fn(),
};

const sampleNoteRow: SongNoteRow = {
    key: 'local:song-1',
    song: sampleSong,
    tags: ['night'],
    tagAddedAt: { night: 1700000000000 },
    commentCount: 1,
    timedCount: 0,
    updatedAt: 1700000000000,
};

const sampleTag: SongNoteTag = {
    key: 'night',
    name: 'Night',
    order: 0,
    createdAt: 1700000000000,
};

describe('ScratchpadSheet & ScratchpadCommentsSheet', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        notesStoreMock.rows = [];
        notesStoreMock.tags = [];
        notesStoreMock.loaded = true;
        notesStoreMock.searchSongNoteKeys.mockReset();
        notesStoreMock.searchSongNoteKeys.mockResolvedValue(new Set());
        vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
            return [{ width: 40, height: 20 }] as unknown as DOMRectList;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        act(() => {
            root.unmount();
        });
        container.remove();
        document.body.replaceChildren();
    });

    it('exposes modal dialog semantics, traps Tab/Shift+Tab, collapses on blank click & Escape, and restores focus', () => {
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.textContent = 'Expand Scratchpad';
        document.body.appendChild(trigger);
        trigger.focus();

        const onCollapse = vi.fn();
        const onOpenPage = vi.fn();
        const onShowOverview = vi.fn();

        act(() => {
            root.render(React.createElement(ScratchpadSheet, {
                tab: 'notes',
                notesCount: 2,
                queueCount: 1,
                commentsCount: 1,
                tilt: 0,
                calm: true,
                slimOrder: ['history', 'queue', 'comments'],
                onOpenPage,
                onCollapse,
                collapseLabel: 'Collapse canvas',
                onShowOverview,
                children: React.createElement('button', { type: 'button', 'data-testid': 'inner-sheet-btn' }, 'Inner action'),
            }));
        });

        const dialog = container.querySelector<HTMLElement>('.scratchpad-f');
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('role')).toBe('dialog');
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
        expect(dialog?.getAttribute('aria-label')).toBe('scratchpad.title');
        expect(dialog?.getAttribute('tabindex')).toBe('-1');
        expect(dialog?.contains(document.activeElement)).toBe(true);

        // Blank paper click collapses the sheet even though rootRef carries role="dialog".
        const paper = container.querySelector<HTMLElement>('.scratchpad-f-sheet')!;
        act(() => {
            paper.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 20, clientY: 20 }));
        });
        // PointerEvent with isPrimary in jsdom
        const pointerDown = new Event('pointerdown', { bubbles: true }) as PointerEvent;
        Object.defineProperties(pointerDown, {
            button: { value: 0 },
            isPrimary: { value: true },
            clientX: { value: 20 },
            clientY: { value: 20 },
        });
        act(() => {
            paper.dispatchEvent(pointerDown);
            paper.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 20, clientY: 20 }));
        });
        expect(onCollapse).toHaveBeenCalledTimes(1);

        // Clicking a non-blank band button does not trigger blank collapse.
        const innerBtn = container.querySelector<HTMLButtonElement>('[data-testid="inner-sheet-btn"]')!;
        act(() => {
            innerBtn.dispatchEvent(pointerDown);
            innerBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 20, clientY: 20 }));
        });
        expect(onCollapse).toHaveBeenCalledTimes(1);

        // Clicking the back button collapses.
        const backBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Collapse canvas"]')!;
        act(() => {
            backBtn.click();
        });
        expect(onCollapse).toHaveBeenCalledTimes(2);

        // Tab / Shift+Tab stays trapped inside dialog.
        const tabbables = Array.from(dialog!.querySelectorAll<HTMLButtonElement>('button')).filter(btn => !btn.disabled);
        expect(tabbables.length).toBeGreaterThan(1);
        const last = tabbables[tabbables.length - 1]!;
        const first = tabbables[0]!;
        last.focus();
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(first);

        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(last);

        // Escape calls onCollapse; unmounting restores focus to opener.
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onCollapse).toHaveBeenCalledTimes(3);

        act(() => {
            root.render(null);
        });
        expect(document.activeElement).toBe(trigger);
    });

    it('renders ScratchpadCommentsSheet empty state with accessible region label', () => {
        notesStoreMock.rows = [];
        notesStoreMock.tags = [];
        notesStoreMock.loaded = true;

        act(() => {
            root.render(React.createElement(ScratchpadSheet, {
                tab: 'comments',
                notesCount: 0,
                queueCount: 0,
                commentsCount: 0,
                tilt: 0,
                calm: true,
                slimOrder: ['notes', 'history', 'queue'],
                onOpenPage: vi.fn(),
                onCollapse: vi.fn(),
                collapseLabel: 'Collapse canvas',
                children: React.createElement(ScratchpadCommentsSheet, {
                    playback: samplePlayback,
                    tagNames: new Map(),
                    playingKey: null,
                    onOpen: vi.fn(),
                    onEscape: vi.fn(),
                }),
            }));
        });

        const emptyRegion = container.querySelector<HTMLElement>('.scratchpad-empty');
        expect(emptyRegion).not.toBeNull();
        expect(emptyRegion?.getAttribute('role')).toBe('region');
        expect(emptyRegion?.getAttribute('aria-label')).toBe('songNotes.title');
    });

    it('clears ScratchpadCommentsSheet search query on first Escape and collapses sheet on second Escape', async () => {
        vi.useFakeTimers();
        notesStoreMock.rows = [sampleNoteRow];
        notesStoreMock.tags = [sampleTag];
        notesStoreMock.loaded = true;
        notesStoreMock.searchSongNoteKeys.mockResolvedValue(new Set(['local:song-1']));

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.textContent = 'Open Comments';
        document.body.appendChild(trigger);
        trigger.focus();

        const onCollapse = vi.fn();

        const renderExpandedComments = () => React.createElement(ScratchpadSheet, {
            tab: 'comments',
            notesCount: 0,
            queueCount: 0,
            commentsCount: 1,
            tilt: 0,
            calm: true,
            slimOrder: ['notes', 'history', 'queue'],
            onOpenPage: vi.fn(),
            onCollapse,
            collapseLabel: 'Collapse canvas',
            children: React.createElement(ScratchpadCommentsSheet, {
                playback: samplePlayback,
                tagNames: new Map([[sampleTag.key, sampleTag]]),
                playingKey: null,
                onOpen: vi.fn(),
                onEscape: onCollapse,
            }),
        });

        act(() => {
            root.render(renderExpandedComments());
        });

        expect(container.querySelector('[data-testid="scratchpad-comments-sheet"]')).not.toBeNull();
        const searchInput = container.querySelector<HTMLInputElement>('[data-testid="scratchpad-comments-search"]');
        expect(searchInput).not.toBeNull();

        // Type into the search input using React's native value setter pattern.
        const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        act(() => {
            searchInput!.focus();
            valueSetter?.call(searchInput, 'piano');
            searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(searchInput!.value).toBe('piano');

        await act(async () => {
            await vi.advanceTimersByTimeAsync(250);
        });
        expect(notesStoreMock.searchSongNoteKeys).toHaveBeenCalledWith('piano');

        // First Escape clears the search query and does NOT collapse the sheet.
        act(() => {
            searchInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(searchInput!.value).toBe('');
        expect(onCollapse).toHaveBeenCalledTimes(0);

        // Second Escape with empty query collapses the sheet.
        act(() => {
            searchInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onCollapse).toHaveBeenCalledTimes(1);

        act(() => {
            root.render(null);
        });
        expect(document.activeElement).toBe(trigger);
    });
});
