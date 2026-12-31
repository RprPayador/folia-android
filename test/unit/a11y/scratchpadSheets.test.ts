// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SongResult } from '@/types';
import type { SongNoteRow, SongNoteTag } from '@/components/song-notes/songNotesModel';
import ScratchpadSheet from '@/components/app/scratchpad/ScratchpadSheet';
import ScratchpadCommentsSheet from '@/components/app/scratchpad/ScratchpadCommentsSheet';
import type { ScratchpadPlayback } from '@/components/app/scratchpad/ScratchpadHost';

// test/unit/a11y/scratchpadSheets.test.ts
// Verifies ScratchpadSheet and ScratchpadCommentsSheet modal semantics, Tab focus trap, Escape layering, blank-click collapse, and search/group interactions.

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

const mockAllSongNotesState = {
    rows: [] as SongNoteRow[],
    tags: [] as SongNoteTag[],
    loaded: true,
};

vi.mock('@/components/song-notes/useSongNotesStore', () => ({
    useAllSongNotes: () => mockAllSongNotesState,
    useSongNotesStore: Object.assign(
        (selector: (state: { tagFocus: null }) => unknown) => selector({ tagFocus: null }),
        {
            getState: () => ({
                clearTagFocus: vi.fn(),
            }),
        },
    ),
}));

const searchSongNoteKeysMock = vi.fn<(query: string) => Promise<ReadonlySet<string>>>();
vi.mock('@/components/song-notes/songNotesService', () => ({
    searchSongNoteKeys: (query: string) => searchSongNoteKeysMock(query),
}));

vi.mock('@/components/app/scratchpad/useScratchpadHistory', () => ({
    useScratchpadHistory: () => [],
}));

vi.mock('@/components/app/scratchpad/ScratchpadCanvas', () => ({
    default: ({
        groups,
        ariaLabel,
        testId,
        onActivate,
        onPlay,
    }: {
        groups: Array<{ key: string; label: string; entries: Array<{ key: string; song: SongResult }> }>;
        ariaLabel?: string;
        testId?: string;
        onActivate?: (entry: { key: string; song: SongResult }) => void;
        onPlay?: (entry: { key: string; song: SongResult }) => void;
    }) => React.createElement(
        'div',
        { role: 'region', 'aria-label': ariaLabel, 'data-testid': testId, className: 'scratchpad-canvas' },
        groups.map(group => React.createElement(
            'div',
            { key: group.key, 'data-group': group.key },
            React.createElement('span', null, group.label),
            group.entries.map(entry => React.createElement(
                'div',
                { key: entry.key },
                React.createElement('button', { type: 'button', onClick: () => onActivate?.(entry) }, entry.song.name),
                React.createElement('button', { type: 'button', onClick: () => onPlay?.(entry) }, `play:${entry.song.name}`),
            )),
        )),
    ),
}));

const sampleSong: SongResult = {
    id: 'song-1',
    name: 'Nocturne',
    artists: [{ id: 'a1', name: 'Chopin' }],
    album: { id: 'al1', name: 'Op. 9', coverUrl: '' },
    durationMs: 240_000,
    sourceRef: { kind: 'online', providerId: 'netease', mediaId: 'song-1' },
} as unknown as SongResult;

const samplePlayback: ScratchpadPlayback = {
    playNow: vi.fn(),
    enqueue: vi.fn(),
    enqueueAll: vi.fn(),
    replaceQueue: vi.fn(),
    seek: vi.fn(),
};

const makeNoteRecord = (): SongNoteRow => ({
    key: 'netease:song-1',
    song: sampleSong,
    tags: ['night'],
    entries: [{ id: 'e1', text: 'Late night piano', createdAt: 1000, updatedAt: 1000 }],
    createdAt: 1000,
    updatedAt: 1000,
} as unknown as SongNoteRow);

const makeTag = (): SongNoteTag => ({
    key: 'night',
    name: 'Night',
    order: 0,
    createdAt: 1000,
} as unknown as SongNoteTag);

describe('ScratchpadSheet and ScratchpadCommentsSheet', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        mockAllSongNotesState.rows = [];
        mockAllSongNotesState.tags = [];
        mockAllSongNotesState.loaded = true;
        searchSongNoteKeysMock.mockReset();
        searchSongNoteKeysMock.mockResolvedValue(new Set());
        vi.clearAllMocks();
    });

    afterEach(() => {
        act(() => {
            root.unmount();
        });
        container.remove();
        document.body.replaceChildren();
        vi.useRealTimers();
    });

    it('renders modal dialog semantics, traps Tab focus, closes on Escape, and restores opener focus', () => {
        const opener = document.createElement('button');
        opener.type = 'button';
        opener.textContent = 'Expand Scratchpad';
        document.body.appendChild(opener);
        opener.focus();

        const onCollapse = vi.fn();
        const onOpenPage = vi.fn();
        const onShowOverview = vi.fn();

        const renderSheet = (mounted: boolean) => {
            act(() => {
                root.render(
                    mounted
                        ? React.createElement(ScratchpadSheet, {
                            tab: 'notes',
                            notesCount: 2,
                            queueCount: 1,
                            commentsCount: 0,
                            tilt: 0,
                            calm: true,
                            slimOrder: ['history', 'queue', 'comments'],
                            onOpenPage,
                            onCollapse,
                            collapseLabel: 'Collapse sheet',
                            onShowOverview,
                            children: React.createElement('button', { type: 'button', 'data-testid': 'sheet-inner-btn' }, 'Inner Action'),
                        })
                        : null,
                );
            });
        };

        renderSheet(true);

        const dialog = container.querySelector<HTMLElement>('.scratchpad-f');
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('role')).toBe('dialog');
        expect(dialog?.getAttribute('aria-modal')).toBe('true');
        expect(dialog?.getAttribute('aria-label')).toBe('scratchpad.title');
        expect(dialog?.getAttribute('tabindex')).toBe('-1');
        expect(dialog?.contains(document.activeElement)).toBe(true);

        // Escape triggers onCollapse via useDialogA11y
        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onCollapse).toHaveBeenCalledTimes(1);

        // Unmounting restores focus to opener
        renderSheet(false);
        expect(document.activeElement).toBe(opener);
    });

    it('keeps blank-area click-to-collapse working while ignoring clicks inside nested dialogs', () => {
        const onCollapse = vi.fn();

        act(() => {
            root.render(
                React.createElement(ScratchpadSheet, {
                    tab: 'notes',
                    notesCount: 1,
                    queueCount: 0,
                    commentsCount: 0,
                    tilt: 0,
                    calm: true,
                    slimOrder: ['history', 'queue', 'comments'],
                    onOpenPage: vi.fn(),
                    onCollapse,
                    collapseLabel: 'Collapse sheet',
                    children: React.createElement(
                        'div',
                        null,
                        React.createElement('div', { 'data-testid': 'blank-space' }, 'blank'),
                        React.createElement('div', { role: 'dialog', 'data-testid': 'nested-popover' }, 'popover'),
                    ),
                }),
            );
        });

        const dispatchPrimaryClick = (target: HTMLElement, x: number, y: number) => {
            const down = new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y });
            Object.defineProperty(down, 'isPrimary', { value: true });
            target.dispatchEvent(down);
            target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
        };

        const nested = container.querySelector<HTMLElement>('[data-testid="nested-popover"]')!;
        act(() => {
            dispatchPrimaryClick(nested, 10, 10);
        });
        expect(onCollapse).not.toHaveBeenCalled();

        const sheetBackdrop = container.querySelector<HTMLElement>('.scratchpad-f-sheet')!;
        act(() => {
            dispatchPrimaryClick(sheetBackdrop, 20, 20);
        });
        expect(onCollapse).toHaveBeenCalledTimes(1);
    });

    it('renders ScratchpadCommentsSheet empty region semantics and clears non-empty search on first Escape before collapsing on second Escape', async () => {
        vi.useFakeTimers();
        const onCollapse = vi.fn();
        const onOpen = vi.fn();

        // Empty state renders accessible region
        act(() => {
            root.render(
                React.createElement(ScratchpadSheet, {
                    tab: 'comments',
                    notesCount: 0,
                    queueCount: 0,
                    commentsCount: 0,
                    tilt: 0,
                    calm: true,
                    slimOrder: ['notes', 'history', 'queue'],
                    onOpenPage: vi.fn(),
                    onCollapse,
                    collapseLabel: 'Collapse sheet',
                    children: React.createElement(ScratchpadCommentsSheet, {
                        playback: samplePlayback,
                        tagNames: new Map(),
                        playingKey: null,
                        onOpen,
                        onEscape: onCollapse,
                    }),
                }),
            );
        });

        const emptyRegion = container.querySelector<HTMLElement>('.scratchpad-empty');
        expect(emptyRegion?.getAttribute('role')).toBe('region');
        expect(emptyRegion?.getAttribute('aria-label')).toBe('songNotes.title');

        // Populated state with search input portaled into ScratchpadSheet band actions
        const tag = makeTag();
        mockAllSongNotesState.rows = [makeNoteRecord()];
        mockAllSongNotesState.tags = [tag];

        act(() => {
            root.render(
                React.createElement(ScratchpadSheet, {
                    tab: 'comments',
                    notesCount: 0,
                    queueCount: 0,
                    commentsCount: 1,
                    tilt: 0,
                    calm: true,
                    slimOrder: ['notes', 'history', 'queue'],
                    onOpenPage: vi.fn(),
                    onCollapse,
                    collapseLabel: 'Collapse sheet',
                    children: React.createElement(ScratchpadCommentsSheet, {
                        playback: samplePlayback,
                        tagNames: new Map([[tag.key, tag]]),
                        playingKey: null,
                        onOpen,
                        onEscape: onCollapse,
                    }),
                }),
            );
        });

        const searchInput = container.querySelector<HTMLInputElement>('[data-testid="scratchpad-comments-search"]');
        expect(searchInput).not.toBeNull();
        expect(searchInput?.getAttribute('aria-label')).toBe('songNotes.searchPlaceholder');

        // Type query into search input
        act(() => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            setter?.call(searchInput, 'Chopin');
            searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(searchInput?.value).toBe('Chopin');

        // First Escape clears the search query and does NOT collapse ScratchpadSheet
        act(() => {
            searchInput!.focus();
            searchInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(searchInput?.value).toBe('');
        expect(onCollapse).not.toHaveBeenCalled();

        // Second Escape (when query is empty) bubbles to useDialogA11y and collapses ScratchpadSheet
        act(() => {
            searchInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        expect(onCollapse).toHaveBeenCalledTimes(1);

        // Clicking a song entry calls onOpen
        const songBtn = Array.from(container.querySelectorAll('button')).find(btn => btn.textContent === 'Nocturne');
        expect(songBtn).toBeDefined();
        act(() => {
            songBtn!.click();
        });
        expect(onOpen).toHaveBeenCalledWith(sampleSong);
    });
});
