// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Sparkles } from 'lucide-react';
import WallToolsButton from '@/components/wall/WallToolsButton';
import LyricRuleList from '@/components/modal/lyric-filter/LyricRuleList';
import BravaisDirectoryPanel from '@/library/suites/bravais/BravaisDirectoryPanel';
import BravaisListPanel from '@/library/suites/bravais/BravaisListPanel';
import LibraryTuiRow from '@/library/suites/tui/LibraryTuiRow';
import { LibraryTuiArtistAlbumRow, LibraryTuiArtistSongRow } from '@/library/suites/tui/LibraryTuiArtistRows';
import type { SongResult } from '@/types';
import { SettingsKitThemeContext } from '@/components/modal/settings/kit/kitTheme';

type BravaisLayer = React.ComponentProps<typeof BravaisListPanel>['layer'];

// test/unit/a11y/compoundAriaSemantics.test.ts
// Verifies WCAG 2.2 compound ARIA contracts, dialog semantics, and absence of nested interactive controls.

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
    };
});

vi.mock('react-window', () => ({
    useListRef: () => ({ current: null }),
    List: ({
        rowCount,
        rowComponent: RowComponent,
        rowProps,
        className,
    }: {
        rowCount: number;
        rowComponent: React.ComponentType<Record<string, unknown>>;
        rowProps: Record<string, unknown>;
        className?: string;
    }) => React.createElement(
        'div',
        { className },
        Array.from({ length: rowCount }, (_, index) => React.createElement(RowComponent, {
            key: index,
            index,
            style: {},
            ariaAttributes: { 'aria-posinset': index + 1, 'aria-setsize': rowCount, role: 'listitem' as const },
            ...rowProps,
        })),
    ),
}));

const sampleSong: SongResult = {
    id: 'song-1',
    name: 'Nocturne',
    artists: [{ id: 'artist-1', name: 'Chopin' }],
    album: { id: 'album-1', name: 'Opus 9' },
    durationMs: 240_000,
};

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

const assertNoNestedInteractive = (scope: ParentNode) => {
    const interactive = scope.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="option"], [role="menuitem"]');
    for (const element of interactive) {
        const ancestor = element.parentElement?.closest('button, a[href], [role="button"], [role="option"], [role="menuitem"]');
        expect(ancestor, `Found nested interactive element: ${element.outerHTML}`).toBeNull();
    }
};

beforeEach(() => {
    if (typeof HTMLElement.prototype.animate !== 'function') {
        HTMLElement.prototype.animate = (() => ({
            cancel: () => undefined,
            finished: Promise.resolve(),
        })) as unknown as typeof HTMLElement.prototype.animate;
    }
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

describe('Compound ARIA semantics and dialog contracts', () => {
    it('WallToolsButton uses role="dialog", role="switch", wires trigger ARIA, and restores focus on Escape', () => {
        mount(React.createElement(WallToolsButton, {
            idPrefix: 'test-wall-tools',
            label: 'Wall tools',
            isDaylight: false,
            entries: [
                {
                    kind: 'toggle',
                    id: 'tint',
                    icon: Sparkles,
                    label: 'Poster focus tint',
                    checked: true,
                    onToggle: () => undefined,
                },
                {
                    kind: 'action',
                    id: 'look',
                    icon: Sparkles,
                    label: 'Wall transparency',
                    value: 'Partial',
                    onSelect: () => undefined,
                },
            ],
            help: React.createElement('li', null, React.createElement('span', null, 'Move'), React.createElement('kbd', null, 'Arrows')),
        }));

        const trigger = container!.querySelector<HTMLButtonElement>('button[aria-label="Wall tools"]');
        expect(trigger).not.toBeNull();
        expect(trigger?.getAttribute('aria-haspopup')).toBe('dialog');
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');

        act(() => {
            trigger?.focus();
            trigger?.click();
        });

        const dialog = document.querySelector<HTMLElement>('.lattice-tools-panel');
        expect(dialog).not.toBeNull();
        expect(dialog?.getAttribute('role')).toBe('dialog');
        expect(dialog?.getAttribute('aria-modal')).toBe('false');
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');
        expect(trigger?.getAttribute('aria-controls')).toBe(dialog?.id);

        expect(dialog?.querySelectorAll('[role="menu"], [role="menuitem"], [role="menuitemcheckbox"]').length).toBe(0);
        const switches = dialog?.querySelectorAll('[role="switch"]') ?? [];
        expect(switches.length).toBeGreaterThanOrEqual(2);

        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });

        expect(document.querySelector('.lattice-tools-panel')).toBeNull();
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger);
    });

    it('LyricRuleList places aria-haspopup="menu", aria-expanded, and aria-controls directly on the trigger button', () => {
        mount(React.createElement(
            'div',
            { className: 'st-window' },
            React.createElement(
                SettingsKitThemeContext.Provider,
                { value: { isDaylight: false } },
                React.createElement(LyricRuleList, {
                    rules: [],
                    songLines: [],
                    perRule: new Map(),
                    hasLibrary: false,
                    onChange: () => undefined,
                }),
            ),
        ));

        const trigger = container!.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
        expect(trigger).not.toBeNull();
        expect(trigger?.getAttribute('aria-expanded')).toBe('false');
        expect(container!.querySelector('span[aria-haspopup]')).toBeNull();

        if (trigger) {
            trigger.getBoundingClientRect = () => ({
                left: 100,
                top: 100,
                right: 180,
                bottom: 132,
                width: 80,
                height: 32,
                x: 100,
                y: 100,
                toJSON: () => ({}),
            }) as DOMRect;
        }

        act(() => {
            trigger?.click();
        });

        const menu = document.querySelector<HTMLElement>('[role="menu"]');
        expect(menu).not.toBeNull();
        expect(trigger?.getAttribute('aria-expanded')).toBe('true');
        expect(trigger?.getAttribute('aria-controls')).toBe(menu?.id);
    });

    it('BravaisDirectoryPanel uses role="list"/"listitem" with accessible expand toggles and keeps empty state outside role="list"', () => {
        const makeDirectoryLayer = (hasRows: boolean): BravaisLayer => ({
            key: 'home',
            kind: 'home',
            title: 'Library',
            crumbs: [{ label: 'Library' }],
            items: [],
            nowPlayingKey: null,
            seam: { title: 'Library' },
            home: {
                panel: {
                    crumb: 'Directory',
                    title: 'Folders',
                    summary: hasRows ? '1 selected' : '0 selected',
                    selectAll: { state: 'none', label: 'Select all', toggle: () => undefined },
                    rows: hasRows
                        ? [{
                            key: 'dir-1',
                            name: 'Jazz',
                            depth: 0,
                            selection: 'none',
                            expandable: true,
                            expanded: false,
                            toggleSelect: () => undefined,
                            toggleExpand: () => undefined,
                        }]
                        : [],
                    emptyLabel: 'No folders',
                    actions: [],
                    form: null,
                    feedback: null,
                },
            },
        } as unknown as BravaisLayer);

        const panelActions = {
            close: () => undefined,
            fold: () => undefined,
            locate: () => undefined,
            play: () => undefined,
        };

        mount(React.createElement(BravaisDirectoryPanel, {
            layer: makeDirectoryLayer(true),
            actions: panelActions,
        }));

        expect(container!.querySelector('[role="tree"]')).toBeNull();
        const list = container!.querySelector('[role="list"]');
        expect(list).not.toBeNull();
        expect(list?.querySelectorAll('[role="listitem"]').length).toBe(1);
        const toggle = list?.querySelector<HTMLButtonElement>('button.bravais-dir-toggle');
        expect(toggle?.getAttribute('aria-expanded')).toBe('false');
        expect(toggle?.getAttribute('aria-label')).toContain('libraryBravais.expandDirectory');
        assertNoNestedInteractive(container!);

        mount(React.createElement(BravaisDirectoryPanel, {
            layer: makeDirectoryLayer(false),
            actions: panelActions,
        }));
        expect(container!.querySelector('[role="list"]')).toBeNull();
        expect(container!.querySelector('.bravais-form-message')?.textContent).toBe('No folders');
    });

    it('BravaisListPanel uses role="list"/"listitem" with sibling interactive controls (no nested buttons)', () => {
        const layer: BravaisLayer = {
            key: 'songs',
            kind: 'collection',
            title: 'Songs',
            crumbs: [{ label: 'Library' }, { label: 'Songs' }],
            items: [{
                key: 'song-1',
                title: 'Nocturne',
                subtitle: 'Chopin',
                kind: 'song',
                playable: true,
                unavailable: false,
                badge: '4:00',
            }],
            nowPlayingKey: 'song-1',
            seam: { title: 'Songs' },
        } as unknown as BravaisLayer;

        mount(React.createElement(BravaisListPanel, {
            layer,
            depth: 0,
            actions: {
                close: () => undefined,
                fold: () => undefined,
                locate: () => undefined,
                play: () => undefined,
            },
        }));

        const list = container!.querySelector('[role="list"]');
        expect(list).not.toBeNull();
        expect(list?.querySelectorAll('[role="listitem"]').length).toBe(1);
        assertNoNestedInteractive(container!);
    });

    it('LibraryTuiRow and LibraryTuiArtistRows use role="listitem" with sibling overlay buttons and zero nested interactive controls', () => {
        mount(React.createElement(
            'div',
            { role: 'list' },
            React.createElement(LibraryTuiRow, {
                index: 0,
                style: {},
                ariaAttributes: { 'aria-posinset': 1, 'aria-setsize': 1, role: 'listitem' },
                tracks: [sampleSong],
                rowDisplayIndexes: [0],
                rowKeys: ['song-1'],
                focusedRow: 0,
                pendingKeys: new Set<string>(),
                accentBackground: '#222',
                accentColor: '#fff',
                enqueueLabel: 'Enqueue',
                unavailableLabel: 'Unavailable',
                videoLabel: 'Video',
                matchLabel: 'Match',
                onFocusRow: () => undefined,
                onPlayRow: () => undefined,
                onEnqueueRow: () => undefined,
                onOpenAlbumRow: () => undefined,
                onOpenArtistRow: () => undefined,
            }),
            React.createElement(LibraryTuiArtistSongRow, {
                song: sampleSong,
                index: 0,
                entryKey: 'song-1',
                isFocused: true,
                accentBackground: '#222',
                accentColor: '#fff',
                enqueueLabel: 'Enqueue',
                unavailableLabel: 'Unavailable',
                videoLabel: 'Video',
                artistLinks: [{ artist: { id: 'artist-1', name: 'Chopin' }, ref: { source: 'local', id: 'artist-1', name: 'Chopin' } }] as never,
                onOpenAlbum: () => undefined,
                onOpenArtist: () => undefined,
                onFocus: () => undefined,
                onPlay: () => undefined,
                onEnqueue: () => undefined,
            }),
            React.createElement(LibraryTuiArtistAlbumRow, {
                index: 0,
                style: {},
                ariaAttributes: { 'aria-posinset': 1, 'aria-setsize': 1, role: 'listitem' },
                albums: [{
                    id: 'album-1',
                    name: 'Opus 9',
                    type: 'online_album',
                    providerId: 'netease',
                    coverUrl: '',
                    trackCount: 3,
                }],
                entryKeys: ['album:album-1'],
                focusedRow: -1,
                accentBackground: '#222',
                accentColor: '#fff',
                onFocusRow: () => undefined,
                onOpenRow: () => undefined,
            }),
        ));

        const items = container!.querySelectorAll('[role="listitem"]');
        expect(items.length).toBe(3);
        expect(items[0]?.getAttribute('data-tui-focused')).toBe('true');
        expect(items[0]?.querySelector('button[aria-current="true"]')).not.toBeNull();
        expect(items[1]?.getAttribute('data-tui-focused')).toBe('true');
        expect(items[2]?.getAttribute('data-tui-focused')).toBeNull();
        assertNoNestedInteractive(container!);
    });
});
